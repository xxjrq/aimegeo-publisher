'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {markdownHTML,fillNativeInput,waitRead,writeEvidence,requireFormalSubmit,submitOnceAndRead,importedInlineFile,replaceInlineURL} = require('./zhihu-publisher');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const validImageURL = value => {try {const u=new URL(value);return u.protocol==='https:' && (u.hostname==='cnblogs.com'||u.hostname.endsWith('.cnblogs.com'));}catch{return false;}};

async function dropNativeFile(page,filename,selector) {
  const bytes=fs.readFileSync(filename),encoded=bytes.toString('base64'),key='__aigeo_cnblogs_'+crypto.randomUUID().replace(/-/g,'');
  try {
    await page.evaluateFunction(key=>{window[key]='';},key);
    for(let i=0;i<encoded.length;i+=196608)await page.evaluateFunction(({key,chunk})=>{window[key]+=chunk;},{key,chunk:encoded.slice(i,i+196608)});
    return await page.evaluateFunction(async({key,selector,name,expected})=>{const nodes=document.querySelectorAll(selector);if(nodes.length!==1)throw Error('博客园题图拖放区不唯一');
      const bytes=Uint8Array.from(atob(window[key]),c=>c.charCodeAt(0)),digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');if(digest!==expected)throw Error('博客园题图传输校验失败');
      const transfer=new DataTransfer();transfer.items.add(new File([bytes],name,{type:'image/png'}));for(const type of ['dragenter','dragover','drop'])nodes[0].dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:transfer}));return{sha256:digest,bytes:bytes.length};
    },{key,selector,name:path.basename(filename),expected:hash(bytes)});
  }finally{await page.evaluateFunction(key=>{delete window[key];},key).catch(()=>{});}
}

async function assertCnblogsEditorIdentity(page,{userKey,nickname}) {
  if (!/^[a-zA-Z0-9_-]+$/.test(String(userKey||''))||!nickname) throw new Error('博客园绑定账号身份缺失');
  const observed=await page.evaluateFunction(()=>{const blog=document.querySelector('#user_nav_blog_link'),nav=blog?.parentElement,
    profiles=[...(nav?.querySelectorAll('a')||[])].filter(a=>/^https:\/\/home\.cnblogs\.com\/u\/[^/]+\/$/.test(a.href));
    return{origin:location.origin,editor:/^\/posts\/edit(?:;postId=\d+)?$/.test(location.pathname),blog:blog?.href,profile_count:profiles.length,profile:profiles[0]?.href,
      nickname:profiles[0]?.textContent.trim(),logout:[...(nav?.querySelectorAll('a')||[])].filter(a=>a.textContent.trim()==='退出').length===1};});
  if(observed?.origin!=='https://i.cnblogs.com'||!observed.editor||!observed.logout||observed.profile_count!==1
    ||observed.profile!==`https://home.cnblogs.com/u/${userKey}/`||observed.blog!==`https://www.cnblogs.com/${userKey}`||observed.nickname!==nickname) {
    throw new Error('博客园当前登录账号与绑定账号不符');
  }
  return observed;
}

async function publishCnblogsArticle(page, article, {job,evidenceDir,assertIdentity}) {
  requireFormalSubmit(job);
  if (typeof assertIdentity!=='function') throw new Error('博客园账号身份核验回调缺失');
  if (!article.title || !article.content?.trim()) throw new Error('博客园原稿标题或正文缺失');
  if (fs.existsSync(path.join(evidenceDir,'cnblogs-submit-intent.json'))) throw new Error('博客园已有提交意图，只能回读');
  job.preserveTaskPageOnUploadFailure=true;
  await page.send('Page.navigate',{url:'https://i.cnblogs.com/posts/edit'});
  const ready=await waitRead(()=>page.evaluateFunction(()=>({title:document.querySelector('#post-title')?.value,body:document.querySelector('#md-editor')?.value,
    editor:!!document.querySelector('#md-editor'),logged_in:[...document.querySelectorAll('#user_nav_blog_link')].some(n=>!!n.parentElement?.querySelector('a[href*="home.cnblogs.com/u/"]'))})),v=>v?.editor&&v.logged_in);
  if (!ready?.editor||!ready.logged_in) throw new Error('博客园 Markdown 编辑器未就绪，请检查登录或安全验证');
  if (ready.title||ready.body) throw new Error('博客园目标不是空白新稿，未覆盖');
  await assertIdentity();
  const inline=importedInlineFile(job,article);
  let content=article.content;
  if (inline) {
    const opened=await page.evaluateFunction(()=>{const nodes=document.querySelectorAll('li[title="上传图片(Ctrl + I)"]');if(nodes.length!==1)return false;nodes[0].click();return true;});
    if(!opened||!await waitRead(()=>page.evaluateFunction(()=>document.querySelectorAll('.ant-modal cnb-image-uploader input[type=file]').length),n=>n===1))throw new Error('博客园原生正文图上传对话框未就绪');
    await page.uploadFiles([inline.path],'.ant-modal cnb-image-uploader input[type=file]');
    let mapped=await waitRead(()=>page.evaluateFunction(()=>{
      const modalBtns=[...document.querySelectorAll('.ant-modal .ant-modal-footer button, .ant-modal cnb-image-uploader button')].filter(b=>!b.disabled&&/^(确定|插入|确认上传)$/.test((b.innerText||'').trim()));
      if(modalBtns.length===1)modalBtns[0].click();
      const value=document.querySelector('#md-editor')?.value||'';
      return [...value.matchAll(/!\[[^\]]*\]\((https:\/\/[^\s)]+)(?:\s+=\d*x\d*)?\)/g)].map(m=>m[1]);
    }),v=>v?.length===1,6000);
    if (mapped?.length!==1) {
      const hasDrop=await page.evaluateFunction(()=>document.querySelectorAll('.ant-modal [cnbdropfile]').length===1).catch(()=>false);
      if (hasDrop) await dropNativeFile(page,inline.path,'.ant-modal [cnbdropfile]').catch(()=>null);
      mapped=await waitRead(()=>page.evaluateFunction(()=>{
        const modalBtns=[...document.querySelectorAll('.ant-modal .ant-modal-footer button, .ant-modal cnb-image-uploader button')].filter(b=>!b.disabled&&/^(确定|插入|确认上传)$/.test((b.innerText||'').trim()));
        if(modalBtns.length===1)modalBtns[0].click();
        const value=document.querySelector('#md-editor')?.value||'';
        return [...value.matchAll(/!\[[^\]]*\]\((https:\/\/[^\s)]+)(?:\s+=\d*x\d*)?\)/g)].map(m=>m[1]);
      }),v=>v?.length===1,19000);
    }
    if (mapped?.length!==1||!validImageURL(mapped[0])) {
      const debug=await page.evaluateFunction(()=>({
        editor_tail:(document.querySelector('#md-editor')?.value||'').slice(-500),
        modal_text:(document.querySelector('.ant-modal')?.innerText||'').slice(0,500),
        modal_buttons:[...document.querySelectorAll('.ant-modal button')].map(b=>({text:(b.innerText||'').trim(),disabled:b.disabled})),
      })).catch(()=>null);
      writeEvidence(evidenceDir,'cnblogs-inline-upload-debug.json',{mapped,debug});
      throw new Error('博客园原生正文图 URL 未唯一确认');
    }
    content=replaceInlineURL(article.content,inline,mapped[0]);
    writeEvidence(evidenceDir,'cnblogs-inline-map.json',{source_url:inline.source_url,source_sha256:inline.sha256,native_url:mapped[0],verified:true});
  }
  if (!await fillNativeInput(page,'#post-title',article.title)||!await fillNativeInput(page,'#md-editor',content)
    ||!await fillNativeInput(page,'#summary',String(article.summary||''))) throw new Error('博客园原生标题、正文或原摘要写入回读失败');
  const settings=await page.evaluateFunction(()=>{const ai=document.querySelector('#post-is-aigc'),pub=document.querySelector('#isPublished'),access=document.querySelector('#post-access-0');
    if(!ai||!pub||!access)return false;if(!ai.checked)ai.click();if(!pub.checked)pub.click();if(!access.checked)access.click();return ai.checked&&pub.checked&&access.checked;});
  if (!settings) throw new Error('博客园 AI 声明或公开发布选项未确认');
  if (article.imagePaths?.length) {
    const trigger=await page.evaluateFunction(()=>{const a=[...document.querySelectorAll('.featured-image-input a')].filter(n=>n.innerText.trim()==='插入题图');if(a.length!==1)return false;a[0].setAttribute('data-aigeo-cnblogs-cover','true');return true;});
    if (!trigger) throw new Error('博客园题图上传入口不唯一');
    await page.evaluateFunction(()=>document.querySelector('[data-aigeo-cnblogs-cover="true"]').click());
    if(!await waitRead(()=>page.evaluateFunction(()=>document.querySelectorAll('.modal-upload-featured-image button[cnbselectfiletrigger]').length),n=>n===1))throw new Error('博客园原生题图上传对话框未就绪');
    const coverUpload=await dropNativeFile(page,article.imagePaths[0],'.modal-upload-featured-image [cnbdropfile]');
    writeEvidence(evidenceDir,'cnblogs-cover-file.json',coverUpload);
    const confirm=await waitRead(()=>page.evaluateFunction(()=>{const buttons=[...document.querySelectorAll('.modal-upload-featured-image .ant-modal-footer button')].filter(n=>n.innerText.trim()==='确定'&&!n.disabled);return buttons.length===1;}),Boolean);
    if(!confirm)throw new Error('博客园题图原生处理未完成');
    const confirmed=await page.evaluateFunction(()=>{const buttons=[...document.querySelectorAll('.modal-upload-featured-image .ant-modal-footer button')].filter(n=>n.innerText.trim()==='确定'&&!n.disabled);if(buttons.length!==1)return false;buttons[0].click();return true;});
    if(!confirmed)throw new Error('博客园题图确定按钮不唯一');
    const cover=await waitRead(()=>page.evaluateFunction(()=>{const i=document.querySelector('.description-input-featured-image-preview-container img');return {loaded:i?.complete&&i.naturalWidth>100,url:i?.currentSrc||'',width:i?.naturalWidth,height:i?.naturalHeight};}),v=>v?.loaded);
    if (!cover?.loaded||!validImageURL(cover.url)) throw new Error('博客园题图原生加载未确认');
    writeEvidence(evidenceDir,'cnblogs-cover.json',cover);
  }
  return finishCnblogsArticle(page,article,{job,evidenceDir,assertIdentity},content);
}

async function resumeCnblogsPreparedArticle(page,article,{job,evidenceDir,assertIdentity,previousEvidenceDir}) {
  requireFormalSubmit(job);
  if(typeof assertIdentity!=='function'||!path.isAbsolute(previousEvidenceDir||''))throw new Error('博客园原生已准备稿恢复证据缺失');
  if(fs.existsSync(path.join(evidenceDir,'cnblogs-submit-intent.json'))||fs.existsSync(path.join(previousEvidenceDir,'cnblogs-submit-intent.json')))throw new Error('博客园已有提交意图，只能回读');
  const inline=importedInlineFile(job,article),mapping=JSON.parse(fs.readFileSync(path.join(previousEvidenceDir,'cnblogs-inline-map.json'),'utf8')),cover=JSON.parse(fs.readFileSync(path.join(previousEvidenceDir,'cnblogs-cover-file.json'),'utf8'));
  if(!inline||mapping.source_sha256!==inline.sha256||mapping.source_url!==inline.source_url||!validImageURL(mapping.native_url)||cover.sha256!==hash(fs.readFileSync(article.imagePaths[0])))throw new Error('博客园已准备原文图片绑定变化');
  await assertIdentity();
  const content=replaceInlineURL(article.content,inline,mapping.native_url),image=await page.evaluateFunction(()=>{const i=document.querySelector('.description-input-featured-image-preview-container img');return{loaded:i?.complete&&i.naturalWidth>100,url:i?.currentSrc,width:i?.naturalWidth,height:i?.naturalHeight};});
  if(!image.loaded||!validImageURL(image.url))throw new Error('博客园已准备题图未加载');
  writeEvidence(evidenceDir,'cnblogs-cover.json',image);writeEvidence(evidenceDir,'cnblogs-inline-map.json',mapping);
  writeEvidence(evidenceDir,'cnblogs-prepared-resume.json',{previousEvidenceDir,body_sha256:hash(article.content),cover_sha256:cover.sha256,no_repeated_body_or_upload:true});
  return finishCnblogsArticle(page,article,{job,evidenceDir,assertIdentity},content);
}

async function saveCnblogsPreparedDraft(page,article,{evidenceDir,content}) {
  const intent=path.join(evidenceDir,'cnblogs-draft-save-intent.json');
  if(fs.existsSync(intent))throw Error('博客园本次保存请求已有记录，先读回原草稿，不能重按保存');
  // Angular commits updateOn:blur fields after the event turn. Complete that
  // turn before toggling publish options, which can rerender the form.
  await page.evaluateFunction(()=>document.activeElement?.blur?.());
  const ready=await page.evaluateFunction(({title,content})=>{const pub=document.querySelector('#isPublished'),button=document.querySelector('button[data-el-locator="saveDraftBtn"]');
    if(document.querySelector('#post-title')?.value!==title||document.querySelector('#md-editor')?.value!==content||!pub||!button||button.disabled)return false;
    if(pub.checked)pub.click();return !pub.checked;},{title:article.title,content});
  if(!ready)throw Error('博客园原稿存草稿前校验失败');
  writeEvidence(evidenceDir,'cnblogs-draft-save-intent.json',{at:new Date().toISOString(),title:article.title,body_sha256:hash(content),final_submit_count:0,is_published:false});
  const clicked=await page.evaluateFunction(()=>{const b=document.querySelector('button[data-el-locator="saveDraftBtn"]');if(!b||b.disabled||document.querySelector('#isPublished')?.checked)return false;b.click();return true;});
  if(!clicked)throw Error('博客园原生存草稿按钮未就绪');
  const saved=await waitRead(()=>page.evaluateFunction(()=>({url:location.href,text:document.body?.innerText||''})),s=>/posts\/edit[?;]postId=\d+/.test(s.url)||new URL(s.url).pathname==='/posts'||/草稿.*保存|保存成功/.test(s.text),15000);
  let url=/posts\/edit[?;]postId=\d+/.test(saved?.url||'')?saved.url:'';
  if(!url){
    await page.send('Page.navigate',{url:'https://i.cnblogs.com/posts?cfg=512'});
    const match=await waitRead(()=>page.evaluateFunction(readCnblogsSavedDraftLinks,article.title),rows=>rows.length===1,15000);
    if(match?.length!==1)throw Error('博客园保存稿ID尚未唯一确认，保留原保存意图');url=match[0];
  }
  if(!/^https:\/\/i\.cnblogs\.com\/posts\/edit[?;]postId=\d+(?:#postBody)?$/.test(url))throw Error('博客园原保存稿URL无效');
  writeEvidence(evidenceDir,'cnblogs-persisted-draft.json',{url,title:article.title,source_body_sha256:hash(article.content),native_body_sha256:hash(content),submitted:false,submit_count:0});
  await page.send('Page.navigate',{url});
  const read=await waitRead(()=>page.evaluateFunction(()=>({title:document.querySelector('#post-title')?.value,body:document.querySelector('#md-editor')?.value})),s=>s.title===article.title&&s.body===content,15000);
  if(read.title!==article.title||read.body!==content)throw Error('博客园服务器保存稿回读不符');return url;
}

function readCnblogsSavedDraftLinks(title){return[...document.querySelectorAll('tr.post-list-item')].filter(row=>row.querySelector('.post-title-content')?.textContent.trim()===title&&row.querySelector('[title="草稿"]')).flatMap(row=>[...row.querySelectorAll('a[href]')].filter(a=>a.textContent.trim()==='编辑'&&/^https:\/\/i\.cnblogs\.com\/posts\/edit[?;]postId=\d+$/.test(a.href)).map(a=>a.href));}

async function resumeCnblogsSavedPreparedArticle(page,article,{job,evidenceDir,assertIdentity,proof}){
  requireFormalSubmit(job);if(!/^https:\/\/i\.cnblogs\.com\/posts\/edit;postId=\d+$/.test(proof.saved_draft_url||''))throw Error('博客园保存稿URL绑定缺失');
  const inline=importedInlineFile(job,article),map=JSON.parse(fs.readFileSync(path.join(proof.native_directory,'cnblogs-inline-map.json'))),cover=JSON.parse(fs.readFileSync(path.join(proof.native_directory,'cnblogs-cover.json')));if(!inline)throw Error('博客园正文原图绑定缺失');const content=replaceInlineURL(article.content,inline,map.native_url);
  if((await page.evaluateFunction(()=>location.href))!==proof.saved_draft_url)await page.send('Page.navigate',{url:proof.saved_draft_url});
  const ready=await waitRead(()=>page.evaluateFunction(()=>({title:document.querySelector('#post-title')?.value,body:document.querySelector('#md-editor')?.value})),r=>r.title===article.title&&r.body===content,15000);
  if(ready.title!==article.title||ready.body!==content)throw Error('博客园原保存稿正文变化，未重贴');await assertIdentity();
  const readCover=()=>page.evaluateFunction(()=>{const i=document.querySelector('.description-input-featured-image-preview-container img');return{url:i?.currentSrc||i?.src,loaded:i?.complete&&i.naturalWidth>100}});
  let loaded=await readCover();
  if(!loaded.url&&proof.repair_missing_cover_before_save===true){
    const legacy='<img class="desc_img" src="'+cover.url+'">'+String(article.summary||'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    if(legacy.length>500||!await fillNativeInput(page,'#summary',legacy))throw Error('博客园原题图引用恢复失败，未上传');
    await saveCnblogsPreparedDraft(page,article,{evidenceDir,content});
  }
  loaded=await waitRead(readCover,r=>r.loaded&&r.url===cover.url,10000);if(!loaded.loaded||loaded.url!==cover.url)throw Error('博客园原保存题图未加载，未上传');
  if(!await fillNativeInput(page,'#summary',String(article.summary||'')))throw Error('博客园原摘要未恢复');
  await page.evaluateFunction(()=>document.activeElement?.blur?.());
  await page.evaluateFunction(()=>{for(const id of ['post-is-aigc','isPublished','post-access-0']){const n=document.getElementById(id);if(n&&!n.checked)n.click();}});
  writeEvidence(evidenceDir,'cnblogs-saved-draft-resumed.json',{previous_job_id:proof.recovered_from_failed_job_id,draft_url:proof.saved_draft_url,no_body_paste:true,no_inline_upload:true,no_cover_upload:true});
  return resumeCnblogsPreparedArticle(page,article,{job,evidenceDir,assertIdentity,previousEvidenceDir:proof.native_directory});
}

async function restoreCnblogsPreparedArticle(page,article,{job,evidenceDir,assertIdentity,proof}) {
  requireFormalSubmit(job);await assertIdentity();
  const mapping=JSON.parse(fs.readFileSync(path.join(proof.native_directory,'cnblogs-inline-map.json'))),cover=JSON.parse(fs.readFileSync(path.join(proof.native_directory,'cnblogs-cover.json')));
  const inline=importedInlineFile(job,article);if(!inline)throw Error('博客园原正文图片绑定缺失');const content=replaceInlineURL(article.content,inline,mapping.native_url);
  const originalFailed=proof.original_failed_job_verified===true&&proof.completed_layout_before_capture===true&&Number.isSafeInteger(proof.source_job_id)&&proof.source_job_id>0&&proof.source_job_id<job.lease_job_id;
  if(!originalFailed){const old=JSON.parse(fs.readFileSync(path.join(proof.native_directory,'cnblogs-ready.json')));if(proof.source_job_id!==null||old.source_body_sha256!==hash(article.content)||old.native_body_sha256!==hash(content)||old.source_summary_sha256!==hash(article.summary||''))throw Error('博客园原准备稿恢复来源不符');}
  if(mapping.source_sha256!==inline.sha256||!validImageURL(cover.url)||proof.body_sha256!==hash(article.content))throw Error('博客园原准备稿恢复来源不符');
  const current=await page.evaluateFunction(()=>({title:document.querySelector('#post-title')?.value,body:document.querySelector('#md-editor')?.value,backup:localStorage.getItem('auto-save-1')}));
  if(current.title||current.body)throw Error('博客园恢复目标非空，未覆盖');
  writeEvidence(evidenceDir,'cnblogs-previous-local-backup.json',{backup:current.backup,restoring_source_article_id:job.payload.source_article_id});
  // The official editor supports its legacy description-image format and
  // extracts img.desc_img into featuredImage when reopening a saved draft.
  // This reuses the already uploaded URL; no image file is uploaded again.
  const legacy='<img class="desc_img" src="'+cover.url+'">'+String(article.summary||'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  if(legacy.length>500||!await fillNativeInput(page,'#post-title',article.title)||!await fillNativeInput(page,'#md-editor',content)||!await fillNativeInput(page,'#summary',legacy))throw Error('博客园原准备稿字段恢复失败');
  await saveCnblogsPreparedDraft(page,article,{evidenceDir,content});
  const image=await waitRead(()=>page.evaluateFunction(()=>{const i=document.querySelector('.description-input-featured-image-preview-container img')||document.querySelector('#featuredImagePreview');return{loaded:!!i?.complete&&i.naturalWidth>100,url:i?.currentSrc||i?.src};}),i=>i.loaded&&i.url===cover.url,10000);
  if(!image.loaded||image.url!==cover.url||!await fillNativeInput(page,'#summary',String(article.summary||'')))throw Error('博客园原题图URL未从保存稿恢复');
  await page.evaluateFunction(()=>{for(const id of ['post-is-aigc','isPublished','post-access-0']){const n=document.getElementById(id);if(n&&!n.checked)n.click();}});
  writeEvidence(evidenceDir,'cnblogs-restored-preparation.json',{source_job_id:proof.source_job_id,job_id:job.lease_job_id,task_id:job.record_id,original_native_directory:proof.native_directory,body_restored_once:true,no_inline_upload:true,no_cover_upload:true,cover_url:cover.url});
  return finishCnblogsArticle(page,article,{job,evidenceDir,assertIdentity},content);
}

function cnblogsLayoutExpectation(content){const html=markdownHTML(content);return{tables:(html.match(/<table>/g)||[]).length,images:(html.match(/<img /g)||[]).length};}

async function finishCnblogsArticle(page,article,{job,evidenceDir,assertIdentity},content) {
  if(require('./publication-rehearsal').isPublicationRehearsal(job)){
    const url=await saveCnblogsPreparedDraft(page,article,{evidenceDir,content}),mapping=JSON.parse(fs.readFileSync(path.join(evidenceDir,'cnblogs-inline-map.json')));
    const inline=importedInlineFile(job,article),runtime={schema_version:1,user_id:2,source_job_id:null,platform:'cnblogs',task_id:job.record_id,source_article_id:job.payload.source_article_id,account_id:job.payload.publish_account_id,uid:String(job.payload.username||job.payload.platform_user_key||''),body_sha256:hash(article.content),assets_sha256:job.payload.source_assets_sha256,native_directory:evidenceDir,cover:{path:article.imagePaths[0],sha256:hash(fs.readFileSync(article.imagePaths[0]))},inline:{path:inline.path,sha256:inline.sha256},url,tab_id:page.tabId,runtime_owned:true,restore_native_body:false};
    writeEvidence(evidenceDir,'prepared-native-manifest.json',runtime);require('./publication-rehearsal').recordPublicationRehearsalRuntime(job,runtime);
    await page.evaluateFunction(()=>{const pub=document.querySelector('#isPublished');if(pub&&!pub.checked)pub.click();});
  }
  await page.evaluateFunction(()=>{const f=document.querySelector('.preview-content');if(f?.parentElement?.hidden){const tools=[...document.querySelectorAll('li[title^="实时预览"]')].filter(n=>n.getClientRects().length>0);if(tools.length===1)tools[0].click();}return true;});
  const expectedLayout=cnblogsLayoutExpectation(content);
  const layout=await waitRead(()=>page.evaluateFunction(()=>{const d=document.querySelector('.preview-content')?.contentDocument;return{ready:!!d?.body,tables:d?.querySelectorAll('table').length||0,images:[...d?.querySelectorAll('img')||[]].filter(i=>i.complete&&i.naturalWidth>100).map(i=>({width:i.naturalWidth,height:i.naturalHeight,url:i.currentSrc}))};}),v=>v?.ready&&v?.tables===expectedLayout.tables&&v?.images?.length===expectedLayout.images);
  writeEvidence(evidenceDir,'cnblogs-layout.json',{...layout,expected:expectedLayout});
  if(!layout?.ready||layout.tables!==expectedLayout.tables||layout.images?.length!==expectedLayout.images)throw new Error('博客园原生预览图表不完整');
  const verified=await page.evaluateFunction(({title,content,summary})=>({title:document.querySelector('#post-title')?.value===title,
    body:document.querySelector('#md-editor')?.value===content,summary:document.querySelector('#summary')?.value===summary,
    ai:document.querySelector('#post-is-aigc')?.checked,published:document.querySelector('#isPublished')?.checked,public:document.querySelector('#post-access-0')?.checked,
    final_count:[...document.querySelectorAll('button[data-el-locator="publishBtn"]')].filter(n=>['发布','发布草稿'].includes(n.innerText.trim())&&!n.disabled).length}),{title:article.title,content,summary:String(article.summary||'')});
  if (!verified.title||!verified.body||!verified.summary||!verified.ai||!verified.published||!verified.public||verified.final_count!==1) throw new Error('博客园提交前原文或发布选项变化');
  // Native field and preview readback establish readiness. Capturing a whole
  // background editor is diagnostic only and must not block its final action.
  if(job.diagnosticScreenshots===true)await page.screenshot(path.join(evidenceDir,'cnblogs-ready.png')).catch(()=>{});
  writeEvidence(evidenceDir,'cnblogs-ready.json',{...verified,title:article.title,source_body_sha256:hash(article.content),native_body_sha256:hash(content),source_summary_sha256:hash(String(article.summary||''))});
  await assertIdentity();await job.beforeSubmit();
  writeEvidence(evidenceDir,'cnblogs-submit-intent.json',{job_id:job.id,at:new Date().toISOString(),submit_count:0});
  const submitted=await submitOnceAndRead(()=>page.evaluateFunction(()=>{const rows=[...document.querySelectorAll('button[data-el-locator="publishBtn"]')].filter(n=>['发布','发布草稿'].includes(n.innerText.trim())&&!n.disabled);if(rows.length!==1)return false;rows[0].click();return true;}),
    ()=>page.evaluateFunction(title=>({url:location.href,text:document.body.innerText.slice(-16000),title_seen:document.body.innerText.includes(title),links:[...document.querySelectorAll('a[href]')].filter(a=>/^https:\/\/www\.cnblogs\.com\/[^/]+\/p\/\d+(?:\.html)?(?:\?|$)/.test(a.href)).map(a=>({url:a.href,title:a.innerText.trim()}))}),article.title),
    v=>/发布成功|已发布|发布完成|审核中/.test(v?.text||'')||/^https:\/\/www\.cnblogs\.com\/[^/]+\/p\/\d+(?:\.html)?/.test(v?.url||''),25000);
  if(submitted.notClicked)throw new Error('博客园唯一最终按钮不可用，未提交');
  const receipt=submitted.receipt,url=/^https:\/\/www\.cnblogs\.com\/[^/]+\/p\/\d+(?:\.html)?/.test(receipt?.url||'')?receipt.url:receipt?.links?.find(x=>x.title===article.title)?.url||'',confirmed=!!url||/发布成功|发布完成/.test(receipt?.text||'');
  if(!confirmed)await page.screenshot(path.join(evidenceDir,'cnblogs-after-submit.png')).catch(()=>{});
  const result={success:confirmed,status:confirmed?'submitted':'submission_unknown',platform:'博客园',publishURL:url,publishUrl:url,management_url:receipt?.url||'',submit_count:1,no_resubmit:true,submission_uncertain:!confirmed,message:confirmed?'博客园已提交，公开状态待核验':'博客园已点击一次投稿，回执待核验',evidenceDir};
  writeEvidence(evidenceDir,'cnblogs-result.json',{...result,readback:receipt});if(confirmed)job.preserveTaskPageOnUploadFailure=false;return result;
}

module.exports={readCnblogsSavedDraftLinks,resumeCnblogsSavedPreparedArticle,saveCnblogsPreparedDraft,restoreCnblogsPreparedArticle,cnblogsLayoutExpectation,publishCnblogsArticle,resumeCnblogsPreparedArticle,assertCnblogsEditorIdentity};
