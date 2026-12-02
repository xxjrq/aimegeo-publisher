'use strict';

const crypto=require('crypto');
const fs=require('fs'),path=require('path');
const {requireFormalSubmit,markdownHTML,waitRead,writeEvidence,clickText,importedInlineFile,replaceInlineURL,submitOnceAndRead}=require('./zhihu-publisher');

const BAIJIAHAO_ACCOUNT_URL='https://baijiahao.baidu.com/builder/rc/settings/accountSet';

async function baijiahaoDOM(page,fn,arg){
 if(typeof page.bridgeCommand==='function')return page.bridgeCommand('evaluate',{world:'MAIN',code:'('+fn.toString()+')('+JSON.stringify(arg??null)+')'});
 return page.evaluateFunction(fn,arg);
}

async function setBaijiahaoPublicationOptions(page){return baijiahaoDOM(page,()=>{
 const ai=document.querySelector('.aigc_bjh_status')?.closest('label')?.querySelector('input[type=checkbox]'),podcast=document.querySelector('.ai_tts')?.closest('label')?.querySelector('input[type=checkbox]');
 if(!ai||!podcast)return false;if(!ai.checked)ai.click();if(podcast.checked)podcast.click();return true;
});}

async function assertBaijiahaoNativeIdentity(page,expected) {
  const read=()=>{
    const text=document.body?.innerText||'',visible=n=>Boolean(n&&n.getBoundingClientRect().width>0&&n.getBoundingClientRect().height>0);
    const id=text.match(/百家号ID[：:]\s*(\d+)/)?.[1]||'';
    const avatar=[...document.querySelectorAll('img')].find(n=>n.alt==='头像'&&n.src.includes("/bjh/portrait/"));
    return {url:location.href,user_id:id,text,avatar:avatar?.currentSrc||avatar?.src||'',
      challenge:/百度安全验证|请完成安全验证|拖动左侧滑块/.test(text)||[...document.querySelectorAll('iframe[src*=captcha],input[placeholder*=验证码]')].some(visible)};
  };
  const readState=async()=>{
    if(typeof page.bridgeCommand!=='function')return page.evaluateFunction(read);
    const args={world:'MAIN',code:'('+read.toString()+')()'};
    try{return await page.bridgeCommand('evaluate',args);}
    catch(error){
      if(page.abortSignal?.aborted||!/Browser connection closed|Execution context.*destroyed|Cannot find context|Inspected target navigated|Frame.*removed|Target closed/.test(error.message))throw error;
      return page.bridgeCommand('evaluate',args);
    }
  };
  if(!/^\d+$/.test(String(expected.userId||''))||!expected.nickname)throw new Error('百家号正式账号绑定缺少UID或昵称，未写入或提交');
  const hasNickname=s=>String(s?.text||'').split(/\r?\n/).some(line=>line.trim()===expected.nickname);
  const observed=await waitRead(readState,s=>s?.challenge
    ||Boolean(s?.user_id&&s.user_id!==String(expected.userId))
    ||s?.url===BAIJIAHAO_ACCOUNT_URL&&s?.user_id===String(expected.userId)&&hasNickname(s),15000);
  if(observed?.challenge)throw new Error('百家号平台安全验证需要本人处理，未写入或提交');
  if(!observed?.user_id||observed?.url!==BAIJIAHAO_ACCOUNT_URL)throw Object.assign(new Error('百家号账号页未就绪，身份读取不完整；原稿保留，未提交'),{code:'baijiahao_identity_read_incomplete',requires_user_action:false});
  if(observed.user_id!==String(expected.userId)||!hasNickname(observed))throw new Error('百家号原生账号UID或昵称不匹配，未写入或提交');
  if(expected.avatar){
    const avatarKey=s=>{try{const u=new URL(s,'https://baijiahao.baidu.com');return u.origin+u.pathname;}catch{return '';}};
    if(!avatarKey(observed.avatar)||avatarKey(observed.avatar)!==avatarKey(expected.avatar))throw new Error('百家号原生账号头像与正式绑定不符');
  }
  return {user_id:observed.user_id,nickname:expected.nickname,avatar:observed.avatar,url:observed.url};
}

function requireBaijiahaoNativeJob(job,article,review) {
  requireFormalSubmit(job);
  if(job.payload?.platform!=='baijiahao'||job.payload.baijiahao_submit_after_review!==true)throw new Error('百家号正式投稿须明确授权，默认仍仅存草稿');
  if(typeof review!=='function')throw new Error('百家号原生审图回调缺失，未写入或提交');
  if(!article.title||article.title!==job.payload.article_title||!article.content?.trim()
    ||crypto.createHash('sha256').update(article.content).digest('hex')!==job.payload.source_content_sha256)throw new Error('百家号原稿标题或完整正文SHA变化');
}

function baijiahaoMarkdownHTML(content) {
  return '<div style="white-space:normal">'+markdownHTML(content)
    .replace(/<table>/g,'<table style="border-collapse:collapse;width:100%">')
    .replace(/<(th|td)>/g,'<$1 style="border:1px solid #dfe3e8;padding:8px">')+'</div>';
}

async function readBaijiahaoNativeState(page,expectedHTML='') {
  const read=html=>{
    const norm=s=>String(s||'').replace(/[\s\u200b]/g,''),visible=n=>Boolean(n&&n.getBoundingClientRect().width>0&&n.getBoundingClientRect().height>0);
    const title=document.querySelector("[data-testid='news-title-input'] [contenteditable='true'],input[placeholder*='标题'],textarea[placeholder*='标题']");
    const frame=document.querySelector('iframe#ueditor_0'),body=frame?.contentDocument?.body;
    const clean=body?.cloneNode(true);
    clean?.querySelectorAll('.bjh-clear-at-out-put,.bjh-image-helper').forEach(n=>n.remove());
    clean?.querySelectorAll('.bjh-image-caption').forEach(n=>{if(n.textContent.trim()==='请点击输入图片描述（最多18字）')n.remove();});
    // UE appends an invisible caret beside an image. Ignore only that isolated
    // image-paragraph text node in the detached readback clone, preserving ZWJ
    // inside actual prose and emoji as well as the live editor itself.
    clean?.querySelectorAll('p').forEach(p=>{if([...p.children].some(n=>n.tagName==='IMG'))for(const n of [...p.childNodes])if(n.nodeType===3&&/^[\u200b\u200d\ufeff]+$/.test(n.nodeValue))n.remove();});
    // Saved code blocks render editor chrome as siblings of the actual code.
    // Normalize only the detached readback clone; never mutate the editor.
    clean?.querySelectorAll('[data-bjh-box="codeBlock"]').forEach(block=>{
      const contents=block.querySelectorAll('.cm-content');
      if(contents.length===1){
        const lines=contents[0].querySelectorAll('.cm-line');
        block.textContent=lines.length?[...lines].map(n=>n.textContent).join('\n'):contents[0].textContent;
      }
    });
    const wanted=new DOMParser().parseFromString(html,'text/html').body;
    const image=n=>({url:n.currentSrc||n.src,loaded:n.complete&&n.naturalWidth>100,width:n.naturalWidth,height:n.naturalHeight});
    const controls=[...document.querySelectorAll('button,[role=button]')].filter(visible).map(n=>({text:n.textContent.trim(),enabled:!n.disabled&&n.getAttribute('aria-disabled')!=='true'}));
    const pageText=document.body?.innerText||'';
    const editorReady=Boolean(title&&body?.getAttribute('contenteditable')==='true'
      &&Object.values(window.UE_V2?.instants||{}).some(editor=>editor.body===body&&editor.isReady));
    return {url:location.href,title:(title?.value||title?.innerText||title?.textContent||'').trim(),roots:body?1:0,editor_ready:editorReady,
      body:clean?.textContent||'',body_match:Boolean(body)&&norm(clean.textContent)===norm(wanted.textContent),
      tables:body?.querySelectorAll('table').length||0,cells:body?.querySelectorAll('th,td').length||0,
      table_rows:[...(clean?.querySelectorAll('table')||[])].map(table=>[...table.rows].map(row=>[...row.cells].map(cell=>cell.textContent))),
      expected_table_rows:[...wanted.querySelectorAll('table')].map(table=>[...table.rows].map(row=>[...row.cells].map(cell=>cell.textContent))),
      expected_tables:wanted.querySelectorAll('table').length,expected_cells:wanted.querySelectorAll('th,td').length,expected_images:wanted.querySelectorAll('img').length,
      images:[...(body?.querySelectorAll('img')||[])].map(image),
      covers:[...document.querySelectorAll('#bjhNewsCover img')].filter(n=>n.naturalWidth>100&&!/\.svg(?:\?|$)/.test(n.currentSrc||n.src)).map(image),controls,
      challenge:/百度安全验证|请完成安全验证|拖动左侧滑块/.test(pageText)||[...document.querySelectorAll('iframe[src*=captcha],input[placeholder*=验证码]')].some(visible)};
  };
  // This is a pure same-tab read. The Bridge MAIN-world reader remains
  // available when a previous native dialog detached the CDP runtime context.
  if(typeof page.bridgeCommand==='function'){
    const args={world:'MAIN',code:'('+read.toString()+')('+JSON.stringify(expectedHTML)+')'};
    const deadline=Date.now()+15000;
    try{return await page.bridgeCommand('evaluate',args,15000);}
    catch(error){
      if(page.abortSignal?.aborted||!/Browser connection closed|Execution context.*destroyed|Cannot find context|Inspected target navigated|Frame.*removed|Target closed/.test(error.message))throw error;
      // Navigation acknowledgement can precede the replacement document. Wait
      // for this exact tab's load state before the single pure-read retry.
      if(Number.isSafeInteger(page.tabId)){
        let ready=false;
        while(Date.now()<deadline){
          const remaining=deadline-Date.now();
          if(remaining<500)break;
          const tabs=await page.bridgeCommand('list_tabs',{},Math.min(2000,remaining));
          const tab=(Array.isArray(tabs)?tabs:tabs.tabs||[]).find(t=>Number(t.id)===page.tabId);
          if(!tab)throw error;
          if(tab.status==='complete'){ready=true;break;}
          await new Promise(resolve=>setTimeout(resolve,200));
        }
        if(!ready)throw error;
      }
      if(deadline-Date.now()<500)throw error;
      return page.bridgeCommand('evaluate',args,deadline-Date.now());
    }
  }
  return page.evaluateFunction(read,expectedHTML);
}

async function waitBaijiahaoSavedContent(page,html,title,{timeoutMs=15000,coverRequired=true}={}){
 const ready=s=>s?.roots===1&&s.title===title&&s.body_match===true&&s.tables===s.expected_tables&&s.cells===s.expected_cells&&s.images?.length===s.expected_images&&s.images.every(i=>i.loaded)&&(!coverRequired||s.covers?.length===1&&s.covers[0].loaded);
 const state=await waitRead(()=>readBaijiahaoNativeState(page,html),s=>s?.challenge||ready(s),timeoutMs);
 if(state?.challenge)assertBaijiahaoNativeContent(state,title);
 if(!ready(state))throw Object.assign(Error('百家号原生完整正文、表格或原图未确认，未投稿'),{code:'baijiahao_native_content_not_ready',phase:'native_pre_submit_content',native_pre_submit_verified:true,readiness_snapshot:{roots:state?.roots,title_matched:state?.title===title,body_match:state?.body_match,tables:state?.tables,expected_tables:state?.expected_tables,cells:state?.cells,expected_cells:state?.expected_cells,images:state?.images?.length,expected_images:state?.expected_images,loaded_images:state?.images?.filter(i=>i.loaded).length,covers:state?.covers?.length,loaded_covers:state?.covers?.filter(i=>i.loaded).length}});
 return state;
}

async function waitBaijiahaoEditorReady(page,{evidenceDir,timeoutMs=15000}={}) {
  const state=await waitRead(()=>readBaijiahaoNativeState(page),s=>s.editor_ready||s.challenge,timeoutMs);
  if(evidenceDir)writeEvidence(evidenceDir,'baijiahao-editor-prewrite-readback.json',{tab_id:page.tabId,readback_only:true,state});
  if(state.challenge)throw new Error('百家号平台安全验证需要本人处理，未写入或提交');
  if(!state.editor_ready)throw new Error('百家号本任务编辑器尚未就绪，原页保留且未写入');
  return state;
}

function assertBaijiahaoNativeContent(state,title) {
  if(state?.challenge)throw new Error('百家号平台安全验证需要本人处理');
  if(state?.roots!==1||state.title!==title||!state.body_match||state.tables!==state.expected_tables||state.cells!==state.expected_cells
    ||state.images.length!==state.expected_images||state.images.some(n=>!n.loaded))throw new Error('百家号原生完整正文、表格或原图未确认，未投稿');
  return state;
}

// A navigation can finish after its original debugger target has detached.
// Observe that same tab once; never repeat the navigation or a business action.
async function navigateBaijiahaoEditor(page,url,{evidenceDir,timeoutMs=15000}={}) {
  const target=new URL(url);
  if(target.origin!=='https://baijiahao.baidu.com'||target.pathname!=='/builder/rc/edit'||target.searchParams.get('type')!=='news')throw new Error('百家号编辑器导航目标不符');
  try{return await page.send('Page.navigate',{url});}
  catch(error){
    if(page.abortSignal?.aborted||!/Browser connection closed|Execution context.*destroyed|Cannot find context|Inspected target navigated|Frame.*removed|Target closed|^Command timed out after 15000ms$/.test(error.message))throw error;
    let state;
    try{state=await waitRead(()=>readBaijiahaoNativeState(page).catch(readError=>{
      if(!/Browser connection closed|Execution context.*destroyed|Cannot find context|Inspected target navigated|Frame.*removed|Target closed/.test(readError.message))throw readError;
      return null;
    }),s=>s?.url===url&&s.roots===1&&!s.challenge,timeoutMs);}catch{throw error;}
    if(state?.url!==url||state.roots!==1||state.challenge)throw error;
    if(evidenceDir)writeEvidence(evidenceDir,'baijiahao-navigation-readback.json',{tab_id:page.tabId,url,navigation_count:1,readback_only:true,roots:state.roots,recovered:true});
    return {readback_only:true};
  }
}

function requireBaijiahaoEmptyNavigationResume(job,target) {
  const p=job.payload||{},r=p.baijiahao_empty_navigation_resume;
  if(r?.authorization==='verified_prewrite_failure_same_empty_page_v1'){
    if(!path.isAbsolute(r.proof_path||''))throw Error('百家号原任务零写入恢复证明路径无效');
    const bytes=fs.readFileSync(r.proof_path),proof=JSON.parse(bytes);
    if(bytes.length>65536||!path.isAbsolute(proof.failure_evidence?.path||''))throw Error('百家号原任务零写入恢复证明无效');
    const failureBytes=fs.readFileSync(proof.failure_evidence.path),failure=JSON.parse(failureBytes);
    const digest=v=>crypto.createHash('sha256').update(v).digest('hex');
    const state=proof.current_state;
    if(!path.isAbsolute(r.proof_path||'')||digest(bytes)!==r.proof_sha256
      ||digest(failureBytes)!==proof.failure_evidence.sha256
      ||proof.user_id!==2||proof.task_id!==job.record_id||proof.source_article_id!==p.source_article_id
      ||proof.account_id!==p.publish_account_id||proof.platform_user_id!==String(p.platform_user_id)
      ||proof.body_sha256!==p.source_content_sha256||proof.assets_sha256!==p.source_assets_sha256
      ||proof.previous_job_id!==r.previous_job_id||Number(job.lease_job_id)<=r.previous_job_id
      ||proof.tab_id!==r.tab_id||proof.group_id!==r.group_id||proof.final_submit_count!==0
      ||failure.job_id!==r.previous_job_id||failure.task_id!==job.record_id
      ||failure.source_article_id!==p.source_article_id||failure.account_id!==p.publish_account_id
      ||failure.tab_id!==r.tab_id||failure.source_binding_reached!==false
      ||failure.prewrite_failure_verified!==true||failure.final_intent_exists!==false
      ||!['native_editor','account_read'].includes(failure.phase)
      ||!state?.editor_ready||state.title.trim()||state.body.trim()||state.images.length||state.covers.length||state.challenge
      ||state.url!==r.url||r.url!=='https://baijiahao.baidu.com/builder/rc/edit?type=news'
      ||Number(target?.id)!==r.tab_id||target?.groupId!==r.group_id||target?.url!==r.url
      ||Date.now()-Date.parse(proof.observed_at)>15*60000||!Number.isFinite(Date.parse(proof.observed_at)))throw Error('百家号原任务零写入恢复证明变化');
    for(const name of ['baijiahao-source-binding.json','baijiahao-inline-upload-intent.json','baijiahao-submit-intent.json']){
      if(fs.existsSync(path.join(r.original_evidence_dir,name)))throw Error('百家号原任务已有平台写入，禁止空稿恢复');
    }
    return r;
  }
  if(r&&r.authorization==='zero_submit_'+r.previous_job_id+'_same_empty_page'){
    const hex=/^[a-f0-9]{64}$/;
    if(!Number.isSafeInteger(r.previous_job_id)||r.previous_job_id<=0||!Number.isSafeInteger(Number(job.lease_job_id))||Number(job.lease_job_id)<=r.previous_job_id
      ||!Number.isSafeInteger(r.tab_id)||r.tab_id<=0||!Number.isSafeInteger(r.group_id)||r.group_id<0||!r.session
      ||!path.isAbsolute(r.original_evidence_dir||'')
      ||r.task_id!==job.record_id||r.source_article_id!==p.source_article_id||r.account_id!==p.publish_account_id
      ||String(p.platform_user_id)!==String(r.platform_user_id)
      ||!hex.test(String(r.body_sha256||''))||r.body_sha256!==p.source_content_sha256
      ||!hex.test(String(r.assets_sha256||''))||r.assets_sha256!==p.source_assets_sha256
      ||r.url!=='https://baijiahao.baidu.com/builder/rc/edit?type=news'
      ||Number(target?.id)!==r.tab_id||target?.groupId!==r.group_id||target?.url!==r.url
      ||p.baijiahao_saved_draft_resume||p.baijiahao_native_resume||p.baijiahao_native_target)throw new Error('百家号同任务原空稿恢复绑定不符');
    for(const name of ['baijiahao-source-binding.json','baijiahao-inline-upload-intent.json','baijiahao-submit-intent.json'])
      if(fs.existsSync(path.join(r.original_evidence_dir,name)))throw new Error('百家号原任务已有平台写入，禁止空稿恢复');
    return r;
  }
  throw new Error('百家号同任务原空稿恢复绑定不符');
}

async function readBaijiahaoVerifiedIdentityCheckpoint(page,job,expected,{evidenceDir}={}){
 const r=job.payload?.baijiahao_live_prewrite_resume,lease=Number(job.lease_job_id);
 if(!r||!Number.isSafeInteger(lease)||lease<=0||Number(r.lease_job_id)!==lease||Number(r.tab_id)!==Number(page.tabId)
  ||!Number.isSafeInteger(Number(r.identity_tab_id))||!/^[a-f0-9]{64}$/.test(r.identity_sha256||'')
  ||r.task_id!==job.record_id||r.source_article_id!==job.payload.source_article_id||r.account_id!==job.payload.publish_account_id
  ||String(expected?.userId||'')!==String(job.payload.platform_user_id||''))throw Error('百家号身份检查点绑定不符');
 const dir=path.isAbsolute(r.identity_evidence_dir||'')?r.identity_evidence_dir:evidenceDir;
 if(!path.isAbsolute(dir||''))throw Error('百家号身份检查点证据目录不符');
 const raw=fs.readFileSync(path.join(dir,'baijiahao-identity-verified.json'));
 if(crypto.createHash('sha256').update(raw).digest('hex')!==r.identity_sha256)throw Error('百家号本次身份成功值变化');
 const checkpoint=JSON.parse(raw),identity=checkpoint.identity;
 if(checkpoint.tab_id!==r.identity_tab_id||!Number.isFinite(Date.parse(checkpoint.at))||!identity?.user_id||!identity.nickname||identity.url!==BAIJIAHAO_ACCOUNT_URL
  ||String(expected.userId)!==String(identity.user_id)||expected.nickname!==identity.nickname
  ||(Date.now()-Date.parse(checkpoint.at)>15*60000&&job.baijiahaoLiveAfterCoverResume!==true&&job.baijiahaoPrepared773AfterCover!==true))throw Error('百家号本次身份成功值不符');
 const tabs=await page.bridgeCommand('list_tabs',{}),target=tabs.find(t=>t.id===page.tabId);
 if(tabs.some(t=>t.id===r.identity_tab_id)||target?.groupId!==Number(r.group_id)||!target.url.startsWith('https://baijiahao.baidu.com/builder/rc/edit?type=news'))throw Error('百家号身份子页未退出或原稿页变化');
 const observed=await page.bridgeCommand('evaluate',{world:'MAIN',code:'({url:location.href,avatar:[...document.images].find(n=>n.alt==="头像"&&n.src.includes("/bjh/portrait/"))?.src||"",challenge:/百度安全验证|请完成安全验证|拖动左侧滑块/.test(document.body?.innerText||"" )})'});
 const key=v=>{const u=new URL(v);return u.origin+u.pathname;};
 if(observed.challenge||key(observed.avatar)!==key(identity.avatar)||key(expected.avatar)!==key(identity.avatar))throw Error('百家号原profile身份连续性不符');
 if(evidenceDir)writeEvidence(evidenceDir,'baijiahao-identity-checkpoint-readback.json',{at:new Date().toISOString(),job_id:lease,task_id:job.record_id,source_article_id:job.payload.source_article_id,tab_id:page.tabId,identity_tab_id:r.identity_tab_id,identity_original_at:checkpoint.at,identity_sha256:r.identity_sha256,user_id:identity.user_id,nickname:identity.nickname,closed_confirmed:true,no_identity_reopen:true,readback_only:true});
 return identity;
}

async function closeBaijiahaoIdentityPage({close,readTabs,identity,owned,targetId,evidenceDir}){
 if(owned!==true)throw Error('百家号身份子页不属于本任务，未关闭');
 try{return await close();}catch(error){
  const uncertainCloseAck=error.bridgeAction==='close_tab'&&error.bridgeFailureKind==='timeout'&&error.message==='Easy WebBridge 请求超时';
  if((!uncertainCloseAck&&!/Browser connection closed|Target closed/.test(error.message))||!identity?.user_id||!identity?.nickname)throw error;
  const tabs=await readTabs();if(!Array.isArray(tabs)||tabs.some(t=>Number(t.id)===Number(targetId)))throw error;
  if(evidenceDir)writeEvidence(evidenceDir,'baijiahao-identity-close-readback.json',{at:new Date().toISOString(),tab_id:Number(targetId),identity_verified:true,user_id:identity.user_id,nickname:identity.nickname,owned_task_page:true,closed_confirmed:true,close_count:1,readback_only:true});
  return{closed_confirmed:true,readback_only:true};
 }
}

function requireBaijiahaoLivePrewriteResume(job,target){
 const p=job.payload||{},r=p.baijiahao_live_prewrite_resume,lease=Number(job.lease_job_id),hex=/^[a-f0-9]{64}$/;
 if(!r||!Number.isSafeInteger(lease)||lease<=0||Number(r.lease_job_id)!==lease
   ||!Number.isSafeInteger(Number(r.original_failed_job_id))||Number(r.original_failed_job_id)<=0||Number(r.original_failed_job_id)>=lease
   ||!Number.isSafeInteger(Number(r.tab_id))||Number(r.tab_id)<=0||!Number.isSafeInteger(Number(r.group_id))||Number(r.group_id)<0||!r.session
   ||r.task_id!==job.record_id||r.source_article_id!==p.source_article_id||r.account_id!==p.publish_account_id
   ||String(p.platform_user_id)!==String(r.platform_user_id)
   ||!hex.test(String(r.body_sha256||''))||r.body_sha256!==p.source_content_sha256
   ||!hex.test(String(r.assets_sha256||''))||r.assets_sha256!==p.source_assets_sha256
   ||r.url!=='https://baijiahao.baidu.com/builder/rc/edit?type=news'||Number(target?.id)!==Number(r.tab_id)||target?.groupId!==Number(r.group_id)||target?.url!==r.url
   ||p.baijiahao_saved_draft_resume||p.baijiahao_empty_navigation_resume||p.baijiahao_native_resume||p.baijiahao_native_target)throw Error('百家号同作业零写原页绑定不符');
 const dir=path.isAbsolute(r.original_evidence_dir||'')?r.original_evidence_dir:path.join(require('os').homedir(),'aigeo-client/evidence/self-media/baijiahao-geo-publication-job-'+lease);
 const failure=JSON.parse(fs.readFileSync(path.join(dir,'baijiahao-execution-failure.json')));
 if(failure.job_id!==lease||failure.task_id!==job.record_id||failure.source_article_id!==p.source_article_id||failure.tab_id!==Number(r.tab_id)||!['native_editor','account_read'].includes(failure.phase)||failure.source_binding_reached!==false||failure.prewrite_failure_verified!==true||failure.final_intent_exists!==false
   ||fs.existsSync(path.join(dir,'baijiahao-source-binding.json'))||fs.existsSync(path.join(dir,'baijiahao-submit-intent.json')))throw Error('百家号原页已经写入，只能读取检查点');
 return r;
}

async function publishBaijiahaoNativeArticle(page,article,{job,evidenceDir,review,identity,assertIdentity}) {
  requireBaijiahaoNativeJob(job,article,review);
  if(job.payload.delivery_goal==='save_draft'){
    if(typeof job.assertDeliveryLease!=='function')throw new Error('草稿交付缺少有效执行资格校验');
    await job.assertDeliveryLease();
  }
  const intent=path.join(evidenceDir,'baijiahao-submit-intent.json');
  if(fs.existsSync(intent))throw new Error('百家号已有最终提交意图，禁止重投');
  job.preserveTaskPageOnPublicationFailure=true;
  if(job.executionState)job.executionState.preserveTaskPageOnPublicationFailure=true;
  const inline=importedInlineFile(job,article);
  const coverPath=article.imagePaths?.[0];
  if(!inline||!coverPath||coverPath===inline.path)throw new Error('百家号原正文图或封面资产缺失');
  const coverSHA=crypto.createHash('sha256').update(fs.readFileSync(coverPath)).digest('hex');
  const coverAsset=job.payload.image_assets?.find(n=>n.sha256===coverSHA);
  if(!coverAsset||coverSHA===inline.sha256)throw new Error('百家号原封面SHA变化');
  if(job.baijiahaoAfterCoverResume===true){const saved=job.payload.baijiahao_saved_draft_resume;if(!saved||!Number.isSafeInteger(Number(job.lease_job_id))||Number(job.lease_job_id)<=Number(saved.previous_job_id))throw new Error('百家号已确认封面续接范围不符');return withBaijiahaoSavedDraftSelection(page,job,evidenceDir,()=>completeBaijiahaoSavedDraftAfterCover(page,article,{job,evidenceDir,review,identity,assertIdentity},inline,coverPath,coverSHA));}
  if(job.payload.baijiahao_saved_draft_resume)return withBaijiahaoSavedDraftSelection(page,job,evidenceDir,()=>publishBaijiahaoSavedDraft(page,article,{job,evidenceDir,review,identity,assertIdentity},inline,coverPath,coverSHA));
  let state=await readBaijiahaoNativeState(page);
  if(job.payload.baijiahao_empty_navigation_resume){
    const r=job.payload.baijiahao_empty_navigation_resume;
    requireBaijiahaoEmptyNavigationResume(job,{id:page.tabId,groupId:r.group_id,url:state.url});
    if(String(identity.user_id)!==String(job.payload.platform_user_id)||state.title.trim()||state.body.trim()||state.images.length||state.covers.length||state.challenge)throw new Error('百家号原任务空稿状态变化');
  }
  if(!state.url.startsWith('https://baijiahao.baidu.com/builder/rc/edit?'))await navigateBaijiahaoEditor(page,'https://baijiahao.baidu.com/builder/rc/edit?type=news',{evidenceDir});
  state=await waitBaijiahaoEditorReady(page,{evidenceDir});
  if(job.payload.baijiahao_restored_source&&(state.title||state.body.trim()||state.images.length||state.covers.length))return publishBaijiahaoRestoredSource(page,article,{job,evidenceDir,review,identity,assertIdentity},inline,coverPath,coverSHA);
  const resume=job.payload.baijiahao_native_resume;
  if(resume){const prev=Number(resume.previous_job_id),lease=Number(job.lease_job_id);
   if(!Number.isSafeInteger(prev)||prev<=0||!Number.isSafeInteger(lease)||lease===prev
     ||!Number.isSafeInteger(Number(resume.tab_id))||Number(resume.tab_id)<=0||!path.isAbsolute(resume.original_evidence_dir||'')
     ||String(identity.user_id)!==String(job.payload.platform_user_id)
     ||(resume.task_id!=null&&resume.task_id!==job.record_id)||(resume.source_article_id!=null&&resume.source_article_id!==job.payload.source_article_id)
     ||(resume.account_id!=null&&resume.account_id!==job.payload.publish_account_id))throw new Error('百家号本任务已上传内图恢复绑定不符');}
  const originalEvidence=resume?resume.original_evidence_dir:evidenceDir;
  const priorUploadFile=path.join(originalEvidence,'baijiahao-inline-upload-intent.json');
  const priorBindingFile=path.join(originalEvidence,'baijiahao-source-binding.json');
  if(resume&&fs.existsSync(path.join(originalEvidence,'baijiahao-submit-intent.json')))throw new Error('百家号原稿已有最终提交意图，禁止重投');
  let uploadedInline=false;
  if(fs.existsSync(priorUploadFile)&&fs.existsSync(priorBindingFile)){
    const prior=JSON.parse(fs.readFileSync(priorBindingFile)),upload=JSON.parse(fs.readFileSync(priorUploadFile));
    const native=await readBaijiahaoInlineUpload(page,inline.sha256);
    uploadedInline=Number(prior.job_id)===Number(resume?.previous_job_id||job.lease_job_id)&&prior.task_id===job.record_id&&prior.source_article_id===job.payload.source_article_id&&prior.account_id===job.payload.publish_account_id&&prior.tab_id===page.tabId&&prior.uid===identity.user_id&&prior.title===article.title&&prior.body_sha256===job.payload.source_content_sha256&&prior.inline_sha256===inline.sha256&&prior.cover_sha256===coverSHA&&upload.source_sha256===inline.sha256&&native.ready&&native.source_sha256===inline.sha256;
    writeEvidence(evidenceDir,'baijiahao-inline-reuse-readback.json',{previous_job_id:prior.job_id,...native,verified:uploadedInline,no_reupload:true});
  }
  if(state.roots!==1||(state.title&&(!uploadedInline||state.title!==article.title))||state.body.trim()||state.images.length||state.covers.length||state.challenge)throw new Error('百家号本任务编辑器不是已核验空稿，未覆盖');
  if(fs.existsSync(priorUploadFile)&&!uploadedInline)throw new Error('百家号原生正文图已有上传意图但不能确认，禁止重传');
  writeEvidence(evidenceDir,'baijiahao-source-binding.json',{job_id:job.lease_job_id,task_id:job.record_id,source_article_id:job.payload.source_article_id,account_id:job.payload.publish_account_id,uid:identity.user_id,title:article.title,body_sha256:job.payload.source_content_sha256,inline_sha256:inline.sha256,cover_sha256:coverSHA,tab_id:page.tabId,url:state.url});
  if(!uploadedInline){
  const titleReady=await page.evaluateFunction(()=>{const n=document.querySelector("[data-testid='news-title-input'] [contenteditable='true']");if(!n)return false;n.focus();return true;});
  if(!titleReady)throw new Error('百家号原生标题输入不可用');
  await page.send('Input.insertText',{text:article.title});
  await page.evaluateFunction(()=>{const b=document.querySelector('#ueditor_0')?.contentDocument?.body;b?.focus();});
  const opened=await page.evaluateFunction(()=>{const n=document.querySelector('.edui-for-insertimage .edui-button-body');if(!n)return false;n.click();return true;});
  if(!opened)throw new Error('百家号正文图片原生控件不可用');
  const inlineSelector='.cheetah-ui-pro-image-modal input[name=media][type=file][accept^="image/"]';
  const inputReady=await waitRead(()=>page.evaluateFunction(s=>document.querySelectorAll(s).length===1,inlineSelector),Boolean,10000);
  if(!inputReady)throw new Error('百家号正文图原生文件输入不唯一');
  writeEvidence(evidenceDir,'baijiahao-inline-upload-intent.json',{source_sha256:inline.sha256,path:inline.path});
  }
  const inlineSelector='.cheetah-ui-pro-image-modal input[name=media][type=file][accept^="image/"]';
  let inlineUploadError;if(!uploadedInline)try{await page.uploadFiles([inline.path],inlineSelector);}catch(error){inlineUploadError=error;}
  const modalReady=await waitRead(()=>readBaijiahaoInlineUpload(page),s=>s.ready,15000);
  if(!modalReady?.ready){if(inlineUploadError)throw inlineUploadError;throw new Error('百家号原生正文图未加载，未重传');}
  if(inlineUploadError&&!/File selection changed: expected 1 files, selected 0/.test(inlineUploadError.message))throw inlineUploadError;
  if(!await clickText(page,'确认','.cheetah-ui-pro-image-modal'))throw new Error('百家号原生正文图上传确认未就绪，未重传');
  state=await waitRead(()=>readBaijiahaoNativeState(page),s=>s.images.length===1&&s.images[0].loaded,15000);
  const nativeURL=state.images[0]?.url;
  if(state.images.length!==1||!state.images[0].loaded||!isBaijiahaoNativeImageURL(nativeURL))throw new Error('百家号唯一原生正文图片URL未确认');
  writeEvidence(evidenceDir,'baijiahao-inline-map.json',{source_sha256:inline.sha256,source_url:inline.source_url,native_url:nativeURL,verified:true});
  return completeBaijiahaoNativeArticle(page,article,{job,evidenceDir,review,identity,assertIdentity,draftOnly:job.payload.delivery_goal==='save_draft'},inline,nativeURL,coverPath,coverSHA);
}

function requireBaijiahaoRestoredSource(job,article,identity,inline,coverPath,coverSHA){
 const proof=job.payload.baijiahao_restored_source;
 if(!job.payload.manual_retry_authorization_id||!proof||!Number.isSafeInteger(job.payload.submission_retry_review?.last_failed_job_id)||!Number.isSafeInteger(proof.original_job_id)||proof.original_job_id>=job.lease_job_id
  ||proof.original_job_id>job.payload.submission_retry_review?.last_failed_job_id
  ||!path.isAbsolute(proof.original_directory||'')||!isBaijiahaoNativeImageURL(proof.cover_url))throw Error('百家号人工核查原稿承接授权不符');
 const original=proof.original_directory;
 if(path.basename(original)!=='baijiahao-geo-publication-job-'+proof.original_job_id||fs.existsSync(path.join(original,'baijiahao-submit-intent.json')))throw Error('百家号原稿已有最终意图或证据目录变化');
 const binding=JSON.parse(fs.readFileSync(path.join(original,'baijiahao-source-binding.json'))),map=JSON.parse(fs.readFileSync(path.join(original,'baijiahao-inline-map.json'))),failure=JSON.parse(fs.readFileSync(path.join(original,'baijiahao-execution-failure.json'))),upload=JSON.parse(fs.readFileSync(path.join(original,'baijiahao-cover-upload-intent.json')));
 if(binding.job_id!==proof.original_job_id||binding.task_id!==job.record_id||binding.source_article_id!==job.payload.source_article_id||binding.account_id!==job.payload.publish_account_id
  ||binding.uid!==identity.user_id||binding.title!==article.title||binding.body_sha256!==job.payload.source_content_sha256
  ||binding.inline_sha256!==inline.sha256||binding.cover_sha256!==coverSHA||upload.source_sha256!==coverSHA
  ||!map.verified||map.source_sha256!==inline.sha256||failure.job_id!==proof.original_job_id||failure.task_id!==job.record_id
  ||failure.source_article_id!==job.payload.source_article_id||failure.account_id!==job.payload.publish_account_id||failure.final_intent_exists!==false
  ||crypto.createHash('sha256').update(fs.readFileSync(coverPath)).digest('hex')!==coverSHA
  ||crypto.createHash('sha256').update(fs.readFileSync(inline.path)).digest('hex')!==inline.sha256)throw Error('百家号人工核查原稿或冻结素材变化');
 return {proof,binding,map};
}

async function publishBaijiahaoRestoredSource(page,article,options,inline,coverPath,coverSHA){
 const {job,evidenceDir,identity}=options,{proof,binding,map}=requireBaijiahaoRestoredSource(job,article,identity,inline,coverPath,coverSHA);
 let html=baijiahaoMarkdownHTML(replaceInlineURL(article.content,inline,map.native_url));
 // Restoring editor widgets and their image loads can finish after UE is ready.
 const state=await waitRead(()=>readBaijiahaoNativeState(page,html),s=>s.body_match&&s.title===article.title&&s.images.length===s.expected_images&&s.images.every(i=>i.loaded),15000);
 writeEvidence(evidenceDir,'baijiahao-restored-readback.json',{tab_id:page.tabId,title_matches:state.title===article.title,body_match:state.body_match,tables:state.tables,expected_tables:state.expected_tables,cells:state.cells,expected_cells:state.expected_cells,images:state.images,expected_images:state.expected_images,covers:state.covers,challenge:state.challenge});
 assertBaijiahaoNativeContent(state,article.title);
 const expectedURL='https://baijiahao.baidu.com/builder/rc/edit?type=news'+(proof.draft_id?'&article_id='+proof.draft_id:'');
 if(proof.draft_id!=null&&!/^\d+$/.test(proof.draft_id))throw Error('百家号人工核查草稿ID不符');
 if(state.url!==expectedURL||state.images.length!==1
  ||!state.images[0].loaded||state.covers.length!==1||!state.covers[0].loaded||state.covers[0].url!==proof.cover_url)throw Error('百家号自动恢复的原稿内容或原图封面不符，未覆盖');
 const nativeURL=state.images[0].url;
 if(nativeURL!==map.native_url){
  const cached=proof.inline_digest;
  const digest=cached?.url===nativeURL&&cached.status===200&&cached.sha256===inline.sha256?cached:await readBaijiahaoImageDigest(page,nativeURL);
  if(digest.status!==200||digest.sha256!==inline.sha256)throw Error('百家号保存后原图字节变化');
  writeEvidence(evidenceDir,'baijiahao-restored-inline-digest.json',{native_url:nativeURL,...digest,no_reupload:true});
  html=baijiahaoMarkdownHTML(replaceInlineURL(article.content,inline,nativeURL));
 }
 writeEvidence(evidenceDir,'baijiahao-source-binding.json',{...binding,job_id:job.lease_job_id,previous_job_id:proof.original_job_id,tab_id:page.tabId,no_body_paste:true,no_inline_upload:true,no_cover_upload:true});
 writeEvidence(evidenceDir,'baijiahao-inline-map.json',{...map,native_url:nativeURL});
 if(proof.draft_id)return finishBaijiahaoSavedArticle(page,article,options,inline,nativeURL,coverPath,coverSHA,{html,state,draftID:proof.draft_id,saved:{url:state.url}});
 if(!await setBaijiahaoPublicationOptions(page))throw Error('百家号人工核查原稿声明控件缺失');
 if(!await clickText(page,'存草稿'))throw Error('百家号人工核查原稿保存控件缺失');
 const saved=await waitRead(()=>readBaijiahaoNativeState(page,html),s=>/^\d+$/.test(new URL(s.url).searchParams.get('article_id')||''),15000);
 assertBaijiahaoNativeContent(saved,article.title);
 const draftID=new URL(saved.url).searchParams.get('article_id');
 if(!/^\d+$/.test(draftID||''))throw Error('百家号人工核查原稿保存ID未确认');
 return finishBaijiahaoSavedArticle(page,article,options,inline,nativeURL,coverPath,coverSHA,{html,state:saved,draftID,saved:{url:saved.url}});
}

async function verifyBaijiahaoReviewedInline({page,approvedURL,currentURL,sourceSHA,stageSHA,readDigest=readBaijiahaoImageDigest}){
 if(currentURL===approvedURL)return null;
 if(!/^[a-f0-9]{64}$/.test(stageSHA||'')||!isBaijiahaoNativeImageURL(currentURL))throw Error('百家号原图地址变化缺少同stage审核绑定');
 const digest=await readDigest(page,currentURL);
 if(digest.status!==200||digest.sha256!==sourceSHA)throw Error('百家号审核后原图片字节变化');
 return {stage_sha256:stageSHA,approved_url:approvedURL,current_url:currentURL,source_sha256:sourceSHA,...digest,no_reupload:true};
}

function isBaijiahaoNativeImageURL(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&((/\.(?:bdstatic|bcebos)\.com$/.test(u.hostname))||(u.hostname==='baijiahao.baidu.com'&&u.pathname==='/bjh/picproxy'&&u.searchParams.has('param')&&u.searchParams.get('param').length>20));}catch{return false;}}

async function completeBaijiahaoNativeArticle(page,article,{job,evidenceDir,review,identity,assertIdentity,draftOnly=false},inline,nativeURL,coverPath,coverSHA){
  if(!draftOnly||job.payload.delivery_goal==='save_draft')requireBaijiahaoNativeJob(job,article,review);
  else if(job.payload.baijiahao_user_authorized_completion!==true||job.status!=='failed'||!Number.isSafeInteger(Number(job.lease_job_id))||Number(job.lease_job_id)<=0
    ||!Number.isSafeInteger(Number(job.record_id))||!Number.isSafeInteger(Number(job.payload.source_article_id))||!Number.isSafeInteger(Number(job.payload.publish_account_id))
    ||String(identity.user_id)!==String(job.payload.platform_user_id)||article.title!==job.payload.article_title||crypto.createHash('sha256').update(article.content).digest('hex')!==job.payload.source_content_sha256)throw new Error('百家号用户授权同稿补全范围不符');
  const intent=path.join(evidenceDir,'baijiahao-submit-intent.json');
  if(fs.existsSync(intent))throw new Error('百家号已有最终提交意图，禁止改稿或重投');
  const binding=JSON.parse(fs.readFileSync(path.join(evidenceDir,'baijiahao-source-binding.json')));
  let state=await readBaijiahaoNativeState(page);
  if(binding.job_id!==job.lease_job_id||binding.task_id!==job.record_id||binding.source_article_id!==job.payload.source_article_id||binding.account_id!==job.payload.publish_account_id||binding.uid!==identity.user_id||binding.title!==article.title||binding.body_sha256!==job.payload.source_content_sha256||binding.inline_sha256!==inline.sha256||binding.cover_sha256!==coverSHA||binding.tab_id!==page.tabId||state.title!==article.title||state.body.trim()||state.images.length!==1||state.images[0].url!==nativeURL||!state.images[0].loaded||state.covers.length||!isBaijiahaoNativeImageURL(nativeURL)||crypto.createHash('sha256').update(fs.readFileSync(coverPath)).digest('hex')!==coverSHA)throw new Error('百家号已插图本任务空正文与原来源绑定不符，未覆盖');
  const html=baijiahaoMarkdownHTML(replaceInlineURL(article.content,inline,nativeURL));
  const pasted=await page.evaluateFunction(html=>{const d=document.querySelector('#ueditor_0')?.contentDocument,b=d?.body;if(!b)return false;b.focus();const r=d.createRange();r.selectNodeContents(b);const s=d.getSelection();s.removeAllRanges();s.addRange(r);const ok=d.execCommand('insertHTML',false,html);b.dispatchEvent(new Event('input',{bubbles:true}));return ok;},html);
  if(!pasted)throw new Error('百家号完整原文原生粘贴失败');
  state=await waitRead(()=>readBaijiahaoNativeState(page,html),s=>s.body_match&&s.images.every(n=>n.loaded),15000);
  assertBaijiahaoNativeContent(state,article.title);
  return completeBaijiahaoCoverAndSave(page,article,{job,evidenceDir,review,identity,assertIdentity,draftOnly},inline,nativeURL,coverPath,coverSHA,html);
}

async function completeBaijiahaoCoverAndSave(page,article,{job,evidenceDir,review,identity,assertIdentity,draftOnly,coverReplacement},inline,nativeURL,coverPath,coverSHA,html){
  let state;
  const missing=[];let cropScreenshot='',releaseRendering;
  try{
  releaseRendering=await require('../background-video-rendering').beginBackgroundVideoRendering(page);
  const coverOpened=coverReplacement?await page.evaluateFunction(()=>{const a=[...document.querySelectorAll('#bjhNewsCover *')].filter(n=>n.childElementCount===0&&n.textContent.trim()==='更换'&&n.getBoundingClientRect().width>0);if(a.length!==1)return false;a[0].click();return true;}):await openBaijiahaoCover(page);
  if(!coverOpened)throw new Error('百家号原生封面控件不可用');
  const coverSelector='[class*=tabsModal][role=dialog] input[data-aigeo-native-cover-input="true"]';
  if(!await waitRead(()=>prepareBaijiahaoCoverInput(page),s=>s.ready,10000).then(s=>s.ready))throw new Error('百家号原生本地上传封面文件输入不唯一');
  writeEvidence(evidenceDir,'baijiahao-cover-upload-intent.json',{source_sha256:coverSHA,path:coverPath});
  let coverUploadError;try{await page.uploadFiles([coverPath],coverSelector);}catch(error){coverUploadError=error;}
  // The modal already contains a loaded body image and a "确定 (1)" button.
  // Neither proves that the newly attached cover has entered the selection.
  const selected=await selectBaijiahaoCoverBySHA(page,coverSHA);
  writeEvidence(evidenceDir,'baijiahao-cover-selected-source.json',selected);
  if(!selected.ready){if(coverUploadError)throw coverUploadError;throw new Error('百家号当前封面来源尚未选中');}
  if(coverUploadError&&!/File selection changed: expected 1 files, selected 0/.test(coverUploadError.message))throw coverUploadError;
  if(job.payload.publication_diagnostic_screenshots===true){cropScreenshot=path.join(evidenceDir,'baijiahao-cover-crop.png');await page.screenshot(cropScreenshot);}
  if(!await confirmBaijiahaoCover(page))throw new Error('百家号原生封面确认不可用');
  const replaced=async()=>{const s=await readBaijiahaoNativeState(page,html);const dialogs=coverReplacement?await baijiahaoDOM(page,()=>[...document.querySelectorAll('[role=dialog]')].filter(n=>n.getBoundingClientRect().width>0&&n.getBoundingClientRect().height>0).length):0;return{...s,cover_dialogs:dialogs};};
  state=await waitRead(replaced,s=>s.covers.length===1&&(!coverReplacement||s.cover_dialogs===0&&s.covers[0].loaded&&s.covers[0].url!==coverReplacement.previous_url),10000);
  if(state.covers.length!==1||coverReplacement&&(state.cover_dialogs!==0||!state.covers[0].loaded||state.covers[0].url===coverReplacement.previous_url))throw new Error('百家号单图封面未确认');
  }catch(error){
    missing.push('封面上传或落位未确认：'+error.message);
    writeEvidence(evidenceDir,'baijiahao-cover-unconfirmed.json',{message:error.message,submit_count:0});
    if(job.payload.publication_diagnostic_screenshots===true)await page.screenshot(path.join(evidenceDir,'baijiahao-cover-unconfirmed.png')).catch(()=>{});
    await clickText(page,'取消','[class*=tabsModal][role=dialog]').catch(()=>false);
  }finally{if(releaseRendering)await releaseRendering();}
  if(!await setBaijiahaoPublicationOptions(page))throw new Error('百家号原生AI声明或播客控件缺失');
  state=await waitBaijiahaoSavedContent(page,html,article.title,{coverRequired:missing.length===0});
  if(!await clickText(page,'存草稿'))throw new Error('百家号原生存草稿控件不可用');
  const saved=await waitRead(()=>readBaijiahaoNativeState(page,html),s=>/^\d+$/.test(new URL(s.url).searchParams.get('article_id')||''),15000);
  const draftID=new URL(saved.url).searchParams.get('article_id');
  if(!/^\d+$/.test(draftID||''))throw new Error('百家号保存后未取得原生草稿ID');
  await navigateBaijiahaoEditor(page,saved.url,{evidenceDir});
  state=await waitBaijiahaoSavedContent(page,html,article.title,{coverRequired:missing.length===0});
  return finishBaijiahaoSavedArticle(page,article,{job,evidenceDir,review,identity,assertIdentity,draftOnly},inline,nativeURL,coverPath,coverSHA,{html,state,draftID,saved,missing,cropScreenshot});
}

// Complete an unchanged unsaved body after reconnecting. Never paste the body
// or upload the inline again; a previous cover intent also forbids this path.
async function resumeBaijiahaoCompleteBody(page,article,options,inline,coverPath,coverSHA,prepared){
 const {job,evidenceDir,identity}=options;requireBaijiahaoNativeJob(job,article,options.review);
 const original=path.join(path.dirname(evidenceDir),'baijiahao-geo-publication-job-'+prepared.previous_job_id);
 const savedRejected=prepared.phase==='saved_body_after_cover_rejection'&&/^\d+$/.test(prepared.draft_id||'');
 const adaptation=prepared.cover_adaptation,originalCoverSHA=adaptation?.input_sha256||coverSHA;
 if(adaptation&&(!savedRejected||adaptation.method!=='same_geometry_jpeg_quality95_444_after_http413'
   ||adaptation.output_path!==coverPath||adaptation.output_sha256!==coverSHA||adaptation.no_crop!==true||adaptation.no_resize!==true
   ||adaptation.source_record_unchanged!==true||adaptation.quality!==95||adaptation.chroma_subsampling!=='4:4:4'
   ||adaptation.output_bytes>=1024*1024||adaptation.output_bytes!==fs.statSync(coverPath).size
   ||crypto.createHash('sha256').update(fs.readFileSync(adaptation.input_path)).digest('hex')!==originalCoverSHA))throw Error('百家号被拒封面编码适配证明变化');
 if(!Number.isSafeInteger(prepared.previous_job_id)||prepared.previous_job_id>=job.lease_job_id
   ||path.basename(evidenceDir)!=='baijiahao-geo-publication-job-'+job.lease_job_id||prepared.original_evidence_dir!==original
   ||prepared.job_id!==job.lease_job_id||prepared.task_id!==job.record_id||prepared.tab_id!==page.tabId
   ||!(prepared.phase==='complete_body_before_first_cover'||savedRejected)||prepared.final_submit_count!==0)throw Error('百家号缺封面原稿续接证明不符');
 if(savedRejected){
  if(!path.isAbsolute(prepared.rejection_proof_path||''))throw Error('百家号封面拒绝证明缺失');
  const bytes=fs.readFileSync(prepared.rejection_proof_path),proof=JSON.parse(bytes),detailBytes=fs.readFileSync(proof.response_detail_path),detail=JSON.parse(detailBytes);
  if(crypto.createHash('sha256').update(bytes).digest('hex')!==prepared.rejection_proof_sha256
    ||crypto.createHash('sha256').update(detailBytes).digest('hex')!==proof.response_detail_sha256
    ||proof.job_id!==prepared.previous_job_id||proof.task_id!==job.record_id||proof.source_article_id!==job.payload.source_article_id
    ||proof.account_id!==job.payload.publish_account_id||proof.cover_sha256!==originalCoverSHA||proof.draft_id!==prepared.draft_id
    ||proof.final_submit_count!==0||proof.submission_uncertain!==false
    ||!(detail.status===413||detail.status===200&&detail.mimeType==='text/html'&&new URL(detail.url).pathname==='/builder/rc/edit'&&proof.local_attachment_only===true&&proof.saved_cover_count===0&&proof.media_storage_write_count===0)
    ||detail.method!=='POST'
    ||new URL(detail.url).origin!=='https://baijiahao.baidu.com'||detail.requestId!==proof.request_id)throw Error('百家号封面原生拒绝证明变化');
 }
 for(const dir of [original,evidenceDir])for(const name of ['baijiahao-submit-intent.json','baijiahao-cover-upload-intent.json']){
  if(dir===original&&savedRejected&&name==='baijiahao-cover-upload-intent.json')continue;
  if(fs.existsSync(path.join(dir,name)))throw Error('百家号原稿已有封面上传或最终意图，禁止重传');
 }
 const binding=JSON.parse(fs.readFileSync(path.join(original,'baijiahao-source-binding.json'))),map=JSON.parse(fs.readFileSync(path.join(original,'baijiahao-inline-map.json')));
 if(savedRejected&&JSON.parse(fs.readFileSync(path.join(original,'baijiahao-cover-upload-intent.json'))).source_sha256!==originalCoverSHA)throw Error('百家号原拒绝封面来源变化');
 if(binding.job_id!==prepared.previous_job_id||binding.task_id!==job.record_id||binding.source_article_id!==job.payload.source_article_id
   ||binding.account_id!==job.payload.publish_account_id||binding.uid!==identity.user_id||binding.title!==article.title
   ||binding.body_sha256!==job.payload.source_content_sha256||binding.inline_sha256!==inline.sha256||binding.cover_sha256!==originalCoverSHA
   ||!map.verified||map.source_sha256!==inline.sha256||!isBaijiahaoNativeImageURL(map.native_url)
   ||crypto.createHash('sha256').update(fs.readFileSync(coverPath)).digest('hex')!==coverSHA
   ||crypto.createHash('sha256').update(fs.readFileSync(inline.path)).digest('hex')!==inline.sha256)throw Error('百家号缺封面原稿来源绑定变化');
 const observed=await readBaijiahaoNativeState(page);
 if(savedRejected&&observed.images[0]?.url!==map.native_url){
  const cached=prepared.inline_digest;
  const digest=cached?.native_url===observed.images[0]?.url&&cached.matched===true&&cached.digest?.status===200&&cached.digest.sha256===inline.sha256
    ?cached.digest:await readBaijiahaoImageDigest(page,observed.images[0]?.url);
  if(digest.status!==200||digest.sha256!==inline.sha256)throw Error('百家号保存后原配图字节变化');
  map.native_url=observed.images[0].url;
 }
 const html=baijiahaoMarkdownHTML(replaceInlineURL(article.content,inline,map.native_url)),state=await readBaijiahaoNativeState(page,html);
 assertBaijiahaoNativeContent(state,article.title);
 const dialogs=await baijiahaoDOM(page,()=>[...document.querySelectorAll('[role=dialog]')].filter(n=>n.getBoundingClientRect().width>0&&n.getBoundingClientRect().height>0).length);
 if(state.url!=='https://baijiahao.baidu.com/builder/rc/edit?type=news'+(savedRejected?'&article_id='+prepared.draft_id:'')||state.images.length!==1||state.images[0].url!==map.native_url
   ||!state.images[0].loaded||state.covers.length||dialogs)throw Error('百家号缺封面原生检查点变化');
 writeEvidence(evidenceDir,'baijiahao-source-binding.json',{...binding,cover_sha256:coverSHA,...(adaptation?{original_cover_sha256:originalCoverSHA,runtime_cover_adaptation:adaptation}:{}),job_id:job.lease_job_id,previous_job_id:binding.job_id,original_tab_id:binding.tab_id,tab_id:page.tabId,no_body_paste:true,no_inline_upload:true});
 writeEvidence(evidenceDir,'baijiahao-inline-map.json',map);
 writeEvidence(evidenceDir,'baijiahao-prepared-source-binding.json',{...prepared,no_body_paste:true,no_inline_upload:true,first_cover_upload:!savedRejected,previous_cover_rejected:savedRejected});
 return completeBaijiahaoCoverAndSave(page,article,options,inline,map.native_url,coverPath,coverSHA,html);
}

async function finishBaijiahaoSavedArticle(page,article,{job,evidenceDir,review,identity,assertIdentity,draftOnly},inline,nativeURL,coverPath,coverSHA,{html,state,draftID,saved,missing=[],cropScreenshot=''}){
  if(job.payload.delivery_goal==='save_draft')draftOnly=true;
  const intent=path.join(evidenceDir,'baijiahao-submit-intent.json');
  if(fs.existsSync(intent))throw new Error('百家号已有最终提交意图，禁止重投');
  const draftResult={success:true,status:'draft_saved',manual_publish:draftOnly===true,requires_user_action:false,submitted:false,submit_count:0,platform:'百家号',platform_article_id:draftID,management_url:saved.url,evidenceDir,draft_reopened:true,quality_warnings:missing,message:missing.length?'百家号完整原文、表格与内图已保存同稿并重开核验，'+missing.join('；'):'百家号完整原文、表格、内图与封面已保存同稿并重开核验，尚未提交'};
  writeEvidence(evidenceDir,'baijiahao-draft-saved.json',{...draftResult,state});
  if(!await setBaijiahaoPublicationOptions(page))throw new Error('百家号重开后AI声明或播客控件缺失');
  const form=await waitRead(()=>baijiahaoDOM(page,()=>({ai:!!document.querySelector('.aigc_bjh_status')?.closest('label')?.querySelector('input[type=checkbox]')?.checked,podcast:!!document.querySelector('.ai_tts')?.closest('label')?.querySelector('input[type=checkbox]')?.checked,single_cover:!!document.querySelector('input[name=cover][value=one]')?.checked,publish_ready:!!document.querySelector('button[data-testid=publish-btn]:not([disabled])')})),f=>f.ai&&!f.podcast,5000);
  let screenshot,tableScreenshot;
  if(job.payload.publication_diagnostic_screenshots===true){screenshot=path.join(evidenceDir,'baijiahao-ready.png');await page.screenshot(screenshot,{fullPage:true});tableScreenshot=path.join(evidenceDir,'baijiahao-table.png');await page.screenshot(tableScreenshot);}
  const ready={job_id:job.lease_job_id,task_id:job.record_id,source_article_id:job.payload.source_article_id,title:article.title,uid:identity.user_id,draft_id:draftID,management_url:saved.url,source_body_sha256:job.payload.source_content_sha256,screenshot_path:screenshot,table_screenshot_path:tableScreenshot,cover_crop_screenshot_path:cropScreenshot||undefined,evidence_dir:evidenceDir,native_evidence_mode:'dom_and_frozen_media_v1',frozen_images:[{role:'frozen_cover',path:coverPath,sha256:coverSHA},{role:'frozen_inline',path:inline.path,sha256:inline.sha256}],full_body_matched:true,tables:state.tables,cells:state.cells,inline:state.images,cover:state.covers,form};
  writeEvidence(evidenceDir,'baijiahao-native-ready.json',ready);
  if(draftOnly&&job.payload.delivery_goal==='save_draft'&&!missing.length&&form.ai&&!form.podcast&&form.single_cover){
    if(typeof job.assertDeliveryLease!=='function')throw new Error('草稿交付缺少有效执行资格校验');
    await job.assertDeliveryLease();
    const approved=await review(ready);if(approved?.approved!==true)return {...draftResult,success:false,message:'草稿交付审核未通过'};
    identity=await assertIdentity();state=await readBaijiahaoNativeState(page,html);assertBaijiahaoNativeContent(state,article.title);
    return {...draftResult,manual_publish:false,native_save_confirmed:true,submission_uncertain:false,message:'投递成功：平台已确认保存完整草稿'};
  }
  if(draftOnly||missing.length||!form.ai||form.podcast||!form.single_cover||!form.publish_ready)return {...draftResult,quality_warnings:[...missing,...(!form.ai?['AI内容声明未确认']:[]),...(form.podcast?['自动播客未关闭']:[]),...(!form.publish_ready?['原生发表控件不可用']:[])]};
  const approved=await review(ready);
  if(approved?.approved!==true)return draftResult;
  identity=await assertIdentity();
  state=await readBaijiahaoNativeState(page,html);assertBaijiahaoNativeContent(state,article.title);
  if(new URL(state.url).searchParams.get('article_id')!==draftID||state.covers.length!==1||state.covers[0].url!==ready.cover[0].url||crypto.createHash('sha256').update(fs.readFileSync(coverPath)).digest('hex')!==coverSHA||crypto.createHash('sha256').update(fs.readFileSync(inline.path)).digest('hex')!==inline.sha256)throw new Error('百家号审核后同稿或原图片变化');
  const rewrittenInline=await verifyBaijiahaoReviewedInline({page,approvedURL:ready.inline[0].url,currentURL:state.images[0].url,sourceSHA:inline.sha256,stageSHA:approved.stage_sha256});
  if(rewrittenInline)writeEvidence(evidenceDir,'baijiahao-reviewed-inline-url-equivalence.json',rewrittenInline);
  await job.beforeSubmit();
  fs.writeFileSync(intent,JSON.stringify({...ready,created_at:new Date().toISOString()}),{flag:'wx',mode:0o600});
  const outcome=await submitOnceAndRead(()=>page.evaluateFunction(()=>{const a=[...document.querySelectorAll('button[data-testid=publish-btn]')].filter(n=>!n.disabled&&n.getBoundingClientRect().width>0);if(a.length!==1)return false;a[0].click();return true;}),()=>page.evaluateFunction(()=>({url:location.href,text:document.body?.innerText||'',links:[...document.querySelectorAll('a[href]')].map(n=>n.href).filter(s=>/^https:\/\/baijiahao\.baidu\.com\/s\?id=\d+/.test(s))})),r=>/发布成功|提交成功|已提交审核/.test(r.text),20000);
  writeEvidence(evidenceDir,'baijiahao-native-submit-result.json',outcome);
  if(outcome.notClicked)return draftResult;
  if(outcome.receipt&&/发布成功|提交成功|已提交审核/.test(outcome.receipt.text)){
    job.preserveTaskPageOnPublicationFailure=false;if(job.executionState)job.executionState.preserveTaskPageOnPublicationFailure=false;
    return {...draftResult,status:'submitted',submitted:true,manual_publish:false,submit_count:1,publishURL:outcome.receipt.links[0]||'',message:'百家号原生单次投稿已受理，等待平台审核'};
  }
  await page.screenshot(path.join(evidenceDir,'baijiahao-submit-result.png')).catch(()=>{});
  return {...draftResult,success:false,status:'needs_user_action',submission_uncertain:true,no_resubmit:true,submit_count:1,message:'百家号已单次点击原生发布，受理回读未明确；完整同稿保留，禁止重复投稿'};
}

async function resumeBaijiahaoPreparedArticle(page,article,options,inline,coverPath,coverSHA,prepared){
  const {job,evidenceDir,identity,review}=options;
  requireBaijiahaoNativeJob(job,article,review);
  const beforeSave=prepared.phase==='cover_selected_before_save'&&prepared.draft_id==null
    &&Number.isSafeInteger(prepared.original_job_id)&&prepared.original_job_id<job.lease_job_id
    &&prepared.cover_selection_sha256===coverSHA;
  const checkpointOnly=prepared.phase==='complete_body_before_save'&&prepared.checkpoint_only===true
    &&prepared.draft_id==null&&Number.isSafeInteger(prepared.original_job_id)&&prepared.original_job_id<job.lease_job_id;
  if((prepared.checkpoint_only===true||prepared.phase==='complete_body_before_save')&&!checkpointOnly)throw Error('百家号完整正文保存检查点证明不符');
  const interruptedReview=prepared.resume_evidence_suffix==='interrupted-ready'&&!prepared.original_job_id
    &&path.basename(evidenceDir)==='interrupted-ready'&&path.basename(path.dirname(evidenceDir))==='baijiahao-geo-publication-job-'+job.lease_job_id
    &&prepared.source_evidence_dir===path.dirname(evidenceDir);
  if((prepared.resume_evidence_suffix||prepared.source_evidence_dir)&&!interruptedReview)throw Error('百家号原准备证据目录绑定不符');
  const sourceEvidenceDir=interruptedReview?prepared.source_evidence_dir:prepared.original_job_id?path.join(path.dirname(evidenceDir),'baijiahao-geo-publication-job-'+prepared.original_job_id):evidenceDir;
  if(fs.existsSync(path.join(sourceEvidenceDir,'baijiahao-submit-intent.json')))throw Error('百家号原稿已有最终意图，禁止恢复');
  const binding=JSON.parse(fs.readFileSync(path.join(sourceEvidenceDir,'baijiahao-source-binding.json')));
  const map=JSON.parse(fs.readFileSync(path.join(sourceEvidenceDir,'baijiahao-inline-map.json')));
  const upload=JSON.parse(fs.readFileSync(path.join(sourceEvidenceDir,'baijiahao-cover-upload-intent.json')));
  if(binding.job_id!==(prepared.original_job_id||job.lease_job_id)||prepared.original_job_id>=job.lease_job_id||binding.task_id!==job.record_id||binding.source_article_id!==job.payload.source_article_id
    ||binding.account_id!==job.payload.publish_account_id||binding.uid!==identity.user_id||binding.title!==article.title
    ||binding.body_sha256!==job.payload.source_content_sha256||binding.inline_sha256!==inline.sha256||binding.cover_sha256!==coverSHA
    ||binding.tab_id!==page.tabId||prepared.job_id!==job.lease_job_id||prepared.task_id!==job.record_id
    ||prepared.tab_id!==page.tabId||!(/^\d+$/.test(prepared.draft_id)||beforeSave||checkpointOnly)||prepared.final_submit_count!==0
    ||!map.verified||map.source_sha256!==inline.sha256||upload.source_sha256!==coverSHA
    ||crypto.createHash('sha256').update(fs.readFileSync(coverPath)).digest('hex')!==coverSHA
    ||crypto.createHash('sha256').update(fs.readFileSync(inline.path)).digest('hex')!==inline.sha256)throw Error('百家号同作业完整稿续接绑定变化');
  const current=await readBaijiahaoNativeState(page),nativeURL=current.images[0]?.url;
  if(!isBaijiahaoNativeImageURL(nativeURL))throw Error('百家号同稿原图URL无效');
  if(nativeURL!==map.native_url){
    const digest=await readBaijiahaoImageDigest(page,nativeURL);
    if(digest.status!==200||digest.sha256!==inline.sha256)throw Error('百家号保存后原图字节不匹配');
    writeEvidence(evidenceDir,'baijiahao-prepared-inline-readback.json',{native_url:nativeURL,source_sha256:inline.sha256,...digest,no_reupload:true});
  }
  const html=baijiahaoMarkdownHTML(replaceInlineURL(article.content,inline,nativeURL));
  const state=await readBaijiahaoNativeState(page,html);assertBaijiahaoNativeContent(state,article.title);
  if(checkpointOnly){
    if(state.url!=='https://baijiahao.baidu.com/builder/rc/edit?type=news'||state.covers.length)throw Error('百家号完整正文保存检查点变化');
    const dialogs=await baijiahaoDOM(page,()=>[...document.querySelectorAll('[role=dialog]')].filter(n=>n.getBoundingClientRect().width>0&&n.getBoundingClientRect().height>0).length);
    if(dialogs)throw Error('百家号原生弹窗尚未离场，未保存');
    // Preserve the existing complete body and inline before repairing its missing
    // cover. This checkpoint deliberately never calls review or beforeSubmit.
    if(!await clickText(page,'存草稿'))throw Error('百家号原稿保存控件缺失');
    const saved=await waitRead(()=>readBaijiahaoNativeState(page,html),s=>/^\d+$/.test(new URL(s.url).searchParams.get('article_id')||''),15000);
    assertBaijiahaoNativeContent(saved,article.title);
    const draftID=new URL(saved.url).searchParams.get('article_id');
    if(!/^\d+$/.test(draftID||'')||saved.images[0]?.url!==nativeURL||saved.covers.length)throw Error('百家号原稿保存结果绑定不符');
    writeEvidence(evidenceDir,'baijiahao-prepared-source-binding.json',{...binding,current_job_id:job.lease_job_id,original_job_id:prepared.original_job_id,draft_id:draftID,no_body_paste:true,no_inline_upload:true,no_cover_upload:true,checkpoint_only:true});
    const result={success:true,status:'draft_saved',publication_status:'draft_saved',submitted:false,manual_publish:false,requires_user_action:false,submit_count:0,submission_uncertain:false,native_draft_id:draftID,management_url:saved.url,complete_saved_draft_preserved:true,body_matched:true,tables:saved.tables,cells:saved.cells,missing_cover:true,checkpoint_only:true,no_body_paste:true,no_inline_upload:true,no_cover_upload:true,message:'百家号原完整正文与内图已保存同一草稿；缺失封面待同任务修复，未投稿'};
    writeEvidence(evidenceDir,'baijiahao-draft-saved.json',{...result,state:saved});return result;
  }
  if(beforeSave){
    if(state.url!=='https://baijiahao.baidu.com/builder/rc/edit?type=news'||state.covers.length)throw Error('百家号原已选封面阶段变化');
    const selected=await readBaijiahaoSelectedCover(page);
    if(!selected.ready||selected.source_sha256!==coverSHA)throw Error('百家号已选封面字节不匹配，未重传');
    writeEvidence(evidenceDir,'baijiahao-prepared-cover-selection.json',selected);
    if(!await confirmBaijiahaoCover(page))throw Error('百家号原已选封面确认未就绪');
    const completed=await waitRead(()=>readBaijiahaoNativeState(page,html),s=>s.covers.length===1&&s.covers[0].loaded,10000);
    assertBaijiahaoNativeContent(completed,article.title);
    if(completed.covers.length!==1||!completed.covers[0].loaded)throw Error('百家号原封面尚未落位');
    if(!await setBaijiahaoPublicationOptions(page))throw Error('百家号同稿声明控件缺失');
    if(!await clickText(page,'存草稿'))throw Error('百家号原稿保存控件缺失');
    const saved=await waitRead(()=>readBaijiahaoNativeState(page,html),s=>/^\d+$/.test(new URL(s.url).searchParams.get('article_id')||''),15000);
    const draftID=new URL(saved.url).searchParams.get('article_id');
    if(!/^\d+$/.test(draftID||''))throw Error('百家号原稿保存ID未确认');
    writeEvidence(evidenceDir,'baijiahao-prepared-source-binding.json',{...binding,current_job_id:job.lease_job_id,original_job_id:prepared.original_job_id,draft_id:draftID,no_body_paste:true,no_inline_upload:true,no_cover_upload:true});
    return finishBaijiahaoSavedArticle(page,article,options,inline,nativeURL,coverPath,coverSHA,{html,state:saved,draftID,saved,cropScreenshot:''});
  }
  const url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+prepared.draft_id;
  if(state.url!==url||state.images[0]?.url!==nativeURL||state.covers.length!==1||!state.covers[0].loaded)throw Error('百家号同作业原稿或封面变化');
  if(prepared.saved_ready_after_wait_verified===true&&(prepared.original_job_id!==1086||job.record_id!==2384||job.payload.source_article_id!==2299||prepared.draft_id!=='1880307349484637334'))throw Error('百家号保存等待恢复证明不符');
  writeEvidence(evidenceDir,'baijiahao-prepared-source-binding.json',{...binding,current_job_id:job.lease_job_id,original_job_id:prepared.original_job_id||job.lease_job_id,...(prepared.saved_ready_after_wait_verified?{source_job_id:1086,draft_id:prepared.draft_id,original_directory:sourceEvidenceDir}:{}),no_body_paste:true,no_inline_upload:true,no_cover_upload:true});
  return finishBaijiahaoSavedArticle(page,article,options,inline,nativeURL,coverPath,coverSHA,{html,state,draftID:prepared.draft_id,saved:{url},cropScreenshot:''});
}

// Correct only an explicitly rejected saved cover. The immutable old job,
// complete native body and inline image remain the source of this tail.
async function publishBaijiahaoCoverOnlyRepair(page,article,options,proof){
 const {job,evidenceDir,identity}=options;requireBaijiahaoNativeJob(job,article,options.review);
 const hash=v=>crypto.createHash('sha256').update(v).digest('hex'),b=JSON.parse(fs.readFileSync(path.join(proof.original_directory,'baijiahao-source-binding.json'))),map=JSON.parse(fs.readFileSync(path.join(proof.original_directory,'baijiahao-inline-map.json')));
 const reviewBytes=fs.readFileSync(proof.rejected_review_path),review=JSON.parse(reviewBytes),d=proof.cover_derivation;
 if(proof.original_directory!==path.join(path.dirname(evidenceDir),'baijiahao-geo-publication-job-823')||path.basename(evidenceDir)!=='baijiahao-geo-publication-job-'+job.lease_job_id||proof.cover_only_repair_verified!==true||proof.source_job_id!==823||job.lease_job_id<=823||proof.task_id!==2317||job.record_id!==2317||proof.source_article_id!==2297||job.payload.source_article_id!==2297||proof.account_id!==job.payload.publish_account_id||proof.uid!==identity.user_id
  ||proof.body_sha256!==job.payload.source_content_sha256||proof.assets_sha256!==job.payload.source_assets_sha256||hash(article.content)!==proof.body_sha256||proof.tab_id!==page.tabId||proof.draft_id!=='1879926731992519435'||proof.url!=='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+proof.draft_id
  ||b.job_id!==823||b.task_id!==2317||b.source_article_id!==2297||b.uid!==identity.user_id||b.body_sha256!==proof.body_sha256||b.inline_sha256!==proof.inline.sha256||b.cover_sha256!==proof.original_cover.sha256||b.title!==article.title||!map.verified||map.source_sha256!==proof.inline.sha256
  ||review.approved!==false||review.job_id!==823||review.task_id!==2317||review.source_article_id!==2297||hash(reviewBytes)!==proof.rejected_review_sha256||review.stage_sha256!==proof.rejected_stage_sha256
  ||d?.method!=='contain_complete_original_cover_no_crop'||d.source_sha256!==b.cover_sha256||d.sha256!==proof.cover.sha256||d.path!==proof.cover.path||d.width!==2048||d.height!==1536||d.source_article_id!==2297||d.body_sha256!==b.body_sha256)throw Error('百家号原封面修复绑定变化');
 for(const f of [proof.original_cover,proof.inline,proof.cover])if(hash(fs.readFileSync(f.path))!==f.sha256)throw Error('百家号原封面修复素材变化');
 for(const dir of [proof.original_directory,evidenceDir])for(const name of ['baijiahao-submit-intent.json','baijiahao-native-submit-result.json'])if(fs.existsSync(path.join(dir,name)))throw Error('百家号原稿已有最终意图');
 if(fs.existsSync(path.join(evidenceDir,'baijiahao-cover-upload-intent.json')))throw Error('百家号本次修复封面已有上传意图');
 const current=await readBaijiahaoNativeState(page),nativeURL=current.images[0]?.url;
 if(!isBaijiahaoNativeImageURL(nativeURL)||hash(new URL(nativeURL).pathname)!==proof.native_inline_path_sha256)throw Error('百家号原正文图变化，未重传');
 const inline={...proof.inline,source_url:map.source_url},html=baijiahaoMarkdownHTML(replaceInlineURL(article.content,inline,nativeURL)),state=await readBaijiahaoNativeState(page,html);assertBaijiahaoNativeContent(state,article.title);
 if(state.url!==proof.url||state.challenge||state.images.length!==1||!state.images[0].loaded||state.covers.length!==1||!state.covers[0].loaded||hash(new URL(state.covers[0].url).pathname)!==proof.rejected_cover_path_sha256)throw Error('百家号原保存稿或被拒封面变化');
 writeEvidence(evidenceDir,'baijiahao-source-binding.json',{...b,job_id:job.lease_job_id,previous_job_id:823,tab_id:page.tabId,native_draft_id:proof.draft_id,original_cover_sha256:b.cover_sha256,cover_sha256:proof.cover.sha256,runtime_cover_adaptation:d,no_body_paste:true,no_inline_upload:true});
 writeEvidence(evidenceDir,'baijiahao-inline-map.json',{...map,native_url:nativeURL});
 writeEvidence(evidenceDir,'baijiahao-cover-only-repair-binding.json',{...proof,current_job_id:job.lease_job_id,no_body_paste:true,no_inline_upload:true,original_cover_retained:true});
 return completeBaijiahaoCoverAndSave(page,article,{...options,coverReplacement:{previous_url:state.covers[0].url}},inline,nativeURL,proof.cover.path,proof.cover.sha256,html);
}

// An unleased preparation test can resume its exact complete native draft. It
// cannot use this path to paste content, upload media or obtain a final click.
async function publishBaijiahaoPreparedRehearsal(page,article,options,proof){
 const {job,evidenceDir,identity,review}=options;
 requireBaijiahaoNativeJob(job,article,review);
 if(proof?.schema_version!==1||proof.source_job_id!==null||proof.user_id!==2||proof.platform!=='baijiahao'||proof.task_id!==job.record_id||proof.source_article_id!==job.payload.source_article_id||proof.account_id!==job.payload.publish_account_id
  ||proof.uid!==identity.user_id||proof.uid!==String(job.payload.platform_user_id)||proof.body_sha256!==job.payload.source_content_sha256||proof.assets_sha256!==job.payload.source_assets_sha256
  ||proof.tab_id!==page.tabId||proof.url!=='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+proof.draft_id
  ||!path.isAbsolute(proof.original_directory||'')||!path.isAbsolute(proof.checkpoint_directory||''))throw Error('百家号零作业预演稿正式承接绑定不符');
 const binding=JSON.parse(fs.readFileSync(path.join(proof.original_directory,'baijiahao-source-binding.json'))),map=JSON.parse(fs.readFileSync(path.join(proof.original_directory,'baijiahao-inline-map.json')));
 if(binding.job_id!=null||binding.task_id!==job.record_id||binding.source_article_id!==proof.source_article_id||binding.account_id!==proof.account_id||binding.uid!==identity.user_id||binding.title!==article.title||binding.body_sha256!==proof.body_sha256
  ||binding.inline_sha256!==proof.inline.sha256||binding.cover_sha256!==proof.cover.sha256||!map.verified||map.source_sha256!==proof.inline.sha256)throw Error('百家号预演原稿上传绑定变化');
 for(const dir of [proof.original_directory,proof.checkpoint_directory,evidenceDir])for(const name of ['baijiahao-submit-intent.json','native-submit-intent.json','before-submit.json'])if(fs.existsSync(path.join(dir,name)))throw Error('百家号预演原稿已有最终意图');
 for(const media of [proof.inline,proof.cover])if(crypto.createHash('sha256').update(fs.readFileSync(media.path)).digest('hex')!==media.sha256)throw Error('百家号预演冻结媒体变化');
 const current=await readBaijiahaoNativeState(page),nativeURL=current.images[0]?.url;
 if(!isBaijiahaoNativeImageURL(nativeURL))throw Error('百家号原保存稿内图缺失');
 if(nativeURL!==map.native_url){const digest=await readBaijiahaoImageDigest(page,nativeURL);if(digest.status!==200||digest.sha256!==proof.inline.sha256)throw Error('百家号原保存稿内图字节变化');writeEvidence(evidenceDir,'baijiahao-prepared-inline-readback.json',{...digest,native_url:nativeURL,no_reupload:true});}
 const inline={...proof.inline,source_url:map.source_url},html=baijiahaoMarkdownHTML(replaceInlineURL(article.content,inline,nativeURL)),state=await readBaijiahaoNativeState(page,html);assertBaijiahaoNativeContent(state,article.title);
 if(state.url!==proof.url||state.challenge||state.images.length!==1||!state.images[0].loaded||state.covers.length!==1||!state.covers[0].loaded||state.covers[0].url!==proof.ready.cover[0].url)throw Error('百家号预演同稿完整性变化');
 writeEvidence(evidenceDir,'baijiahao-prepared-zero-job-source-binding.json',{...binding,current_job_id:job.lease_job_id,source_job_id:null,tab_id:page.tabId,draft_id:proof.draft_id,original_directory:proof.original_directory,checkpoint_directory:proof.checkpoint_directory,no_body_paste:true,no_inline_upload:true,no_cover_upload:true});
 return finishBaijiahaoSavedArticle(page,article,options,inline,nativeURL,proof.cover.path,proof.cover.sha256,{html,state,draftID:proof.draft_id,saved:{url:state.url},cropScreenshot:''});
}

async function resumeBaijiahaoRehearsalPrepared(page,article,options,inline,coverPath,coverSHA,originalEvidenceDir){
 const {job,evidenceDir,identity,review,assertIdentity}=options;
 if(!require('./publication-rehearsal').isPublicationRehearsal(job))throw Error('baijiahao_rehearsal_private_gate_required');
 if(typeof assertIdentity!=='function'||typeof review!=='function')throw Error('baijiahao_rehearsal_callbacks_required');
 const binding=JSON.parse(fs.readFileSync(path.join(originalEvidenceDir,'baijiahao-source-binding.json')));
 const map=JSON.parse(fs.readFileSync(path.join(originalEvidenceDir,'baijiahao-inline-map.json')));
 if(binding.job_id!=null||binding.task_id!==job.record_id||binding.source_article_id!==job.payload.source_article_id
   ||binding.account_id!==job.payload.publish_account_id||binding.uid!==identity.user_id||binding.title!==article.title
   ||binding.body_sha256!==job.payload.source_content_sha256||binding.body_sha256!==crypto.createHash('sha256').update(article.content).digest('hex')
   ||binding.inline_sha256!==inline.sha256||map.source_sha256!==inline.sha256||!map.verified
   ||binding.cover_sha256!==coverSHA||crypto.createHash('sha256').update(fs.readFileSync(coverPath)).digest('hex')!==coverSHA
   ||crypto.createHash('sha256').update(fs.readFileSync(inline.path)).digest('hex')!==inline.sha256
   ||[originalEvidenceDir,evidenceDir].some(d=>fs.existsSync(path.join(d,'baijiahao-submit-intent.json'))))throw Error('baijiahao_rehearsal_original_binding_changed');
 await assertIdentity();
 const html=baijiahaoMarkdownHTML(replaceInlineURL(article.content,inline,map.native_url));
 let state=await readBaijiahaoNativeState(page,html);assertBaijiahaoNativeContent(state,article.title);
 if(state.images.length!==1||state.images[0].url!==map.native_url||state.challenge)throw Error('baijiahao_rehearsal_original_native_changed');
 writeEvidence(evidenceDir,'baijiahao-rehearsal-source-binding.json',{...binding,original_tab_id:binding.tab_id,tab_id:page.tabId,original_evidence_dir:originalEvidenceDir,no_body_paste:true,no_inline_upload:true,no_cover_upload:true});
 if(!state.covers.length){
   const selected=await readBaijiahaoSelectedCover(page);
   if(!selected.ready||selected.source_sha256!==coverSHA)throw Error('baijiahao_rehearsal_selected_cover_changed');
   writeEvidence(evidenceDir,'baijiahao-rehearsal-selected-cover.json',selected);
   if(!await confirmBaijiahaoCover(page))throw Error('baijiahao_rehearsal_cover_confirmation_missing');
   state=await waitRead(()=>readBaijiahaoNativeState(page,html),s=>s.covers.length===1&&s.covers[0].loaded,10000);
 }
 if(state.covers.length!==1||!state.covers[0].loaded)throw Error('baijiahao_rehearsal_cover_not_loaded');
 if(!await setBaijiahaoPublicationOptions(page))throw Error('baijiahao_rehearsal_options_missing');
 let draftID=new URL(state.url).searchParams.get('article_id');
 if(!/^\d+$/.test(draftID||'')){
   if(!await clickText(page,'存草稿'))throw Error('baijiahao_rehearsal_save_missing');
   state=await waitRead(()=>readBaijiahaoNativeState(page,html),s=>/^\d+$/.test(new URL(s.url).searchParams.get('article_id')||''),15000);
   draftID=new URL(state.url).searchParams.get('article_id');
 }
 if(!/^\d+$/.test(draftID||''))throw Error('baijiahao_rehearsal_saved_id_missing');
 assertBaijiahaoNativeContent(state,article.title);
 return finishBaijiahaoSavedArticle(page,article,options,inline,map.native_url,coverPath,coverSHA,{html,state,draftID,saved:{url:state.url}});
}

async function selectBaijiahaoCoverBySHA(page,expectedSHA){
 if(!/^[a-f0-9]{64}$/.test(expectedSHA))throw Error('百家号封面来源SHA无效');
 const key='__aigeoCoverChoice_'+crypto.randomBytes(8).toString('hex');
 const evaluate=code=>typeof page.bridgeCommand==='function'?page.bridgeCommand('evaluate',{world:'MAIN',code})
   :typeof page.evaluate==='function'?page.evaluate(code):page.evaluateFunction(code=>(0,eval)(code),code);
 const available=await waitRead(()=>evaluate('(()=>{const d=document.querySelector("[class*=tabsModal][role=dialog]");return [...(d?.querySelectorAll("[class*=imgWrapper] img")||[])].some(n=>{const u=n.currentSrc||n.src;return n.complete&&n.naturalWidth>100&&(u.startsWith("blob:https://baijiahao.baidu.com/")||u.startsWith("data:image/"))})})()'),Boolean,15000);
 if(!available)return{ready:false,reason:'new_cover_tile_not_loaded'};
 const start=({key,expectedSHA})=>{
  const d=document.querySelector('[class*=tabsModal][role=dialog]'),images=[...(d?.querySelectorAll('[class*=imgWrapper] img')||[])].filter(n=>n.complete&&n.naturalWidth>100),urls=[...new Set(images.map(n=>n.currentSrc||n.src).filter(u=>u.startsWith('blob:https://baijiahao.baidu.com/')||u.startsWith('data:image/')))];
  window[key]={pending:true,ready:false,candidate_count:urls.length};
  Promise.all(urls.map(async url=>{const r=await fetch(url);if(!r.ok)return null;const b=await r.arrayBuffer(),digest=await crypto.subtle.digest('SHA-256',b);return{url,sha:[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('')};}))
   .then(rows=>{const found=rows.filter(r=>r?.sha===expectedSHA);if(found.length!==1){Object.assign(window[key],{pending:false,matched_sources:found.length});return;}
    const nodes=images.filter(n=>(n.currentSrc||n.src)===found[0].url);if(nodes.length!==1){Object.assign(window[key],{pending:false,matched_nodes:nodes.length});return;}
    const tile=nodes[0].closest('[class*=imgWrapper]');if(!tile){window[key].pending=false;return;}
    const others=[...d.querySelectorAll('[class*=imgWrapper][class*=selectedItem]')].filter(n=>n!==tile);
    for(const other of others)other.click();
    setTimeout(()=>{if(!tile.className.includes('selectedItem'))tile.click();Object.assign(window[key],{pending:false,url:found[0].url,sha256:expectedSHA,selection_requested:true});},0);
   }).catch(e=>Object.assign(window[key],{pending:false,error:e.message}));
  return true;
 };
 await evaluate('('+start.toString()+')('+JSON.stringify({key,expectedSHA})+')');
 try{
  const hashed=await waitRead(()=>evaluate('(()=>{const s=window['+JSON.stringify(key)+'];return s?{pending:s.pending,selection_requested:s.selection_requested,candidate_count:s.candidate_count,error:s.error}:null})()'),s=>s&&!s.pending,15000);
  if(!hashed?.selection_requested)return{...hashed,ready:false};
  return await waitRead(()=>evaluate('('+((key)=>{const s=window[key],d=document.querySelector('[class*=tabsModal][role=dialog]'),selected=[...(d?.querySelectorAll('[class*=selectedItem] img')||[])],preview=[...(d?.querySelectorAll('[class*=coverItem] img')||[])],match=n=>n?.complete&&n.naturalWidth>100&&(n.currentSrc||n.src)===s.url;return{ready:selected.length===1&&preview.length===1&&match(selected[0])&&match(preview[0]),selected_count:selected.length,preview_count:preview.length,source_sha256:s.sha256};}).toString()+')('+JSON.stringify(key)+')'),s=>s.ready,10000);
 }finally{await evaluate('delete window['+JSON.stringify(key)+']').catch(()=>{});}
}

async function readBaijiahaoSelectedCover(page){
  const key='__aigeoSelectedCover_'+crypto.randomBytes(8).toString('hex');
  const evaluate=code=>typeof page.bridgeCommand==='function'?page.bridgeCommand('evaluate',{world:'MAIN',code}):page.evaluate(code);
  // Start the real File read synchronously, then poll compact results. Never
  // leave the extension's per-tab queue awaiting a background File promise.
  const start=key=>{
    const d=document.querySelector('[class*=tabsModal][role=dialog]');
    const inputs=[...(d?.querySelectorAll('input[data-aigeo-native-cover-input=true]')||[])];
    const file=inputs.length===1&&inputs[0].files?.length===1?inputs[0].files[0]:null;
    const loaded=n=>n.complete&&n.naturalWidth>100;
    const selected=[...(d?.querySelectorAll('[class*=selectedItem] img')||[])].filter(loaded);
    const preview=[...(d?.querySelectorAll('[class*=coverItem] img')||[])].filter(loaded);
    const selectedURL=selected.length===1?(selected[0].currentSrc||selected[0].src):'';
    const sameBlob=selected.length===1&&preview.length===1&&selectedURL===(preview[0].currentSrc||preview[0].src)
      &&selectedURL.startsWith('blob:https://baijiahao.baidu.com/');
    const images=[...(d?.querySelectorAll('img')||[])].filter(loaded);
    const buttons=[...(d?.querySelectorAll('button')||[])].filter(n=>/^确定(?:\s*\(1\))?$/.test(n.textContent.trim())&&!n.disabled&&n.getBoundingClientRect().width>0);
    const readable=!!file||sameBlob;
    window[key]={ready:readable&&images.length>0&&buttons.length===1,pending:readable,preview_count:images.length,
      selected_count:selected.length,selected_preview_matched:sameBlob,confirm_count:buttons.length,file_bytes:file?.size||0,
      source_kind:file?'selected_file':sameBlob?'selected_blob':'unavailable'};
    if(readable)(file?file.arrayBuffer():fetch(selectedURL).then(r=>{if(!r.ok)throw Error('selected_blob_unavailable');return r.arrayBuffer();}))
      .then(bytes=>{window[key].file_bytes=bytes.byteLength;return crypto.subtle.digest('SHA-256',bytes);})
      .then(digest=>Object.assign(window[key],{pending:false,source_sha256:[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('')}))
      .catch(e=>Object.assign(window[key],{pending:false,ready:false,error:e.message}));
    return true;
  };
  await evaluate('('+start.toString()+')('+JSON.stringify(key)+')');
  try{return await waitRead(()=>evaluate('window['+JSON.stringify(key)+']'),s=>s&&!s.pending,15000);}
  finally{await evaluate('delete window['+JSON.stringify(key)+']').catch(()=>{});}
}

async function readBaijiahaoImageDigest(page,url){
  if(!isBaijiahaoNativeImageURL(url))throw Error('百家号原图校验URL不符');
  const key='__aigeoImageDigest_'+crypto.randomBytes(8).toString('hex');
  const evaluate=code=>page.bridgeCommand('evaluate',{world:'MAIN',code});
  await evaluate('(()=>{const key='+JSON.stringify(key)+',url='+JSON.stringify(url)+';window[key]={pending:true};fetch(url,{credentials:"include"}).then(async r=>{const bytes=await r.arrayBuffer();window[key]={status:r.status,bytes:bytes.byteLength,sha256:[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(n=>n.toString(16).padStart(2,"0")).join("")};}).catch(e=>{window[key]={error:e.message}});return true;})()');
  try{return await waitRead(()=>evaluate('window['+JSON.stringify(key)+']'),r=>r&&!r.pending,15000);}
  finally{await evaluate('delete window['+JSON.stringify(key)+']').catch(()=>{});}
}

async function readBaijiahaoInlineUpload(page,expectedSHA){return page.evaluateFunction(async expectedSHA=>{const d=document.querySelector('.cheetah-ui-pro-image-modal');const thumbnails=[...(d?.querySelectorAll('[role=image]')||[])].filter(n=>/^url\(["']?blob:https:\/\/baijiahao\.baidu\.com\//.test(n.style.backgroundImage));const ready=!!d&&/1张上传成功/.test(d.textContent)&&thumbnails.length===1;let sha='';if(ready&&expectedSHA){const file=d.querySelector('input[name=media][type=file]')?.files?.[0];const blobURL=thumbnails[0].style.backgroundImage.match(/url\(["']?(blob:[^"')]+)["']?\)/)?.[1];const bytes=file?await file.arrayBuffer():await(await fetch(blobURL)).arrayBuffer();sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');}return{ready,thumbnail_count:thumbnails.length,source_sha256:sha};},expectedSHA);}

async function prepareBaijiahaoCoverInput(page){return page.evaluateFunction(()=>{const d=document.querySelector('[class*=tabsModal][role=dialog]');const inputs=[...(d?.querySelectorAll('input[name=media][type=file][accept^="image/"]:not([multiple])')||[])].filter(n=>n.isConnected&&!n.disabled);const labelled=inputs.filter(n=>n.parentElement.textContent.trim()==='本地上传');const candidates=labelled.length?labelled:inputs.length===1?inputs:[];if(candidates.length===1)candidates[0].setAttribute('data-aigeo-native-cover-input','true');return{ready:candidates.length===1,count:inputs.length,labelled:labelled.length};});}

async function withBaijiahaoCoverSelection(page,run){
 const control=page.control,tabId=Number(page.tabId);
 if(!page.controlUri||!(control?.ownedTabIds instanceof Set)||!control.ownedTabIds.has(tabId))return run();
 const bridge=require('../easy-webbridge-client'),command=(action,args)=>bridge.command(control.browserId,action,args,{base:control.base});
 const tabs=await command('list_tabs',{}),target=tabs.find(t=>Number(t.id)===tabId);
 if(!target)throw new Error('百家号本任务封面页已关闭');
 {
  // Background pages can reject an awaited rAF promise while their ordinary
  // DOM reads remain available. Keep the settling delay; the caller checks
  // the real modal/input or uses the native click's hit test afterwards.
  await new Promise(resolve=>setTimeout(resolve,1800));
  return await run();
 }
}

async function openBaijiahaoCover(page){return withBaijiahaoCoverSelection(page,async()=>{
 const read=()=>page.evaluateFunction(()=>Boolean(document.querySelector('[class*=tabsModal][role=dialog]')));
 if(await read())return true;
 let error;
 try{
  const opened=await page.evaluateFunction(()=>{const a=[...document.querySelectorAll('#bjhNewsCover *')].filter(n=>n.childElementCount===0&&n.textContent.trim()==='选择封面');if(a.length!==1)return false;a[0].click();return true;});
  if(!opened)return false;
 }catch(e){if(!/Browser connection closed|Execution context.*destroyed|Cannot find context|Target closed/.test(e.message))throw e;error=e;}
 const opened=await waitRead(()=>read().catch(e=>{if(!/Browser connection closed|Execution context.*destroyed|Cannot find context|Target closed/.test(e.message))throw e;return false;}),Boolean,10000);
 if(!opened&&error)throw error;
 return Boolean(opened);
});}
async function confirmBaijiahaoCover(page){return withBaijiahaoCoverSelection(page,async()=>{
 const ready=await page.evaluateFunction(()=>{const d=document.querySelector('[class*=tabsModal][role=dialog]');const a=[...(d?.querySelectorAll('button')||[])].filter(n=>/^确定(?:\s*\(1\))?$/.test(n.textContent.trim())&&!n.disabled&&n.getBoundingClientRect().width>0);if(a.length!==1)return false;a[0].setAttribute('data-aigeo-cover-confirm','true');return true;});
 if(!ready)return false;
 return page.evaluateFunction(()=>{const button=document.querySelector('[class*=tabsModal][role=dialog] button[data-aigeo-cover-confirm="true"]');if(!button)return false;button.click();return true;});
});}

function isBaijiahaoSavedDraftRuntimeBinding(r){
 if(!r||typeof r!=='object')return false;
 if(!Number.isSafeInteger(r.previous_job_id)||r.previous_job_id<=0)return false;
 if(!/^\d+$/.test(String(r.draft_id||'')))return false;
 if(!Number.isSafeInteger(r.tab_id)||r.tab_id<=0)return false;
 if(!Number.isSafeInteger(r.group_id)||r.group_id<0)return false;
 if(r.management_url!=='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+r.draft_id)return false;
 if(!Number.isSafeInteger(r.task_id)||!Number.isSafeInteger(r.source_article_id)||!Number.isSafeInteger(r.account_id))return false;
 if(!/^[a-f0-9]{64}$/.test(String(r.body_sha256||'')))return false;
 if(!path.isAbsolute(r.original_evidence_dir||'')||!String(r.authorization||'').trim())return false;
 if(r.handoff_file!=null&&(typeof r.handoff_file!=='string'||!/^[A-Za-z0-9._-]+$/.test(r.handoff_file)||r.handoff_file.includes('..')))return false;
 if(r.browser_restart_rebind===true&&(!Number.isSafeInteger(r.previous_tab_id)||r.previous_tab_id<=0||!Number.isSafeInteger(r.previous_group_id)||r.previous_group_id<0))return false;
 if(r.browser_restart_rebind!==true&&(r.previous_tab_id!=null||r.previous_group_id!=null))return false;
 return true;
}

function resolveBaijiahaoSavedDraftHandoff(r){
 // Prefer an explicitly named handoff file; otherwise probe the two standard
 // evidence shapes so historical resume records keep resolving their own file.
 if(r.handoff_file!=null&&(!/^[A-Za-z0-9._-]+$/.test(String(r.handoff_file))||String(r.handoff_file).includes('..')))throw new Error('百家号已保存同稿恢复交接文件名无效');
 const candidates=r.handoff_file?[r.handoff_file]:['baijiahao-draft-saved.json','baijiahao-user-draft-only-handoff.json'];
 for(const name of candidates){
  const file=path.join(r.original_evidence_dir,name);
  if(fs.existsSync(file))return JSON.parse(fs.readFileSync(file));
 }
 throw new Error('百家号已保存同稿恢复交接证据缺失');
}

function requireBaijiahaoSavedDraftResume(job,tabId,identity,handoff){
 const r=job.payload?.baijiahao_saved_draft_resume,p=job.payload||{},lease=Number(job.lease_job_id);
 if(!r||!isBaijiahaoSavedDraftRuntimeBinding(r)||Number(tabId)!==r.tab_id||!Number.isSafeInteger(lease)||lease<=0||lease===r.previous_job_id
  ||r.task_id!==job.record_id||p.source_article_id!==r.source_article_id||p.publish_account_id!==r.account_id
  ||r.body_sha256!==p.source_content_sha256||String(p.platform_user_id)!==String(identity?.user_id||'')
  ||!handoff||handoff.submit_count!==0||handoff.platform_article_id!==r.draft_id)throw new Error('百家号已保存同稿恢复绑定不符');
 const hex=/^[a-f0-9]{64}$/;
 if(handoff.status==='draft_saved'){
  const b=handoff.original_binding;
  if(r.authorization!=='zero_submit_'+r.previous_job_id+'_same_saved_draft'||handoff.draft_reopened!==true
   ||handoff.management_url!==r.management_url||!handoff.state?.body_match||!Number.isSafeInteger(handoff.state.tables)||!Number.isSafeInteger(handoff.state.cells)
   ||!b||b.job_id!==r.previous_job_id||b.task_id!==job.record_id||b.source_article_id!==p.source_article_id||b.account_id!==p.publish_account_id
   ||String(b.uid)!==String(identity.user_id)||b.tab_id!==r.tab_id||b.body_sha256!==p.source_content_sha256
   ||!hex.test(String(b.inline_sha256||''))||!hex.test(String(b.cover_sha256||'')))throw new Error('百家号已保存同稿恢复绑定不符');
 }else if(handoff.mode==='user_authorized_draft_only'){
  if(handoff.source_job_id!==r.previous_job_id||handoff.task_id!==job.record_id||handoff.source_article_id!==p.source_article_id
   ||handoff.account_id!==p.publish_account_id||String(handoff.uid)!==String(identity.user_id)||handoff.source_body_sha256!==p.source_content_sha256)throw new Error('百家号已保存同稿恢复绑定不符');
 }else throw new Error('百家号已保存同稿恢复绑定不符');
 return r;
}

async function withBaijiahaoSavedDraftSelection(page,job,evidenceDir,run){
 const bridge=require('../easy-webbridge-client'),control=page.control,r=job.payload.baijiahao_saved_draft_resume;
 if(!control?.browserId||!isBaijiahaoSavedDraftRuntimeBinding(r)||Number(page.tabId)!==r.tab_id||job.record_id!==r.task_id)throw new Error('百家号借用原稿后台绑定不符');
 const command=(action,args)=>bridge.command(control.browserId,action,args,{base:control.base}),tabs=await command('list_tabs',{}),target=tabs.find(t=>t.id===r.tab_id);
 if(target?.groupId!==r.group_id||target.url!=='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+r.draft_id)throw new Error('百家号借用原稿页面变化');
 writeEvidence(evidenceDir,'baijiahao-saved-background.json',{tab_id:target.id,background:true,selection_requested:false,focus:false,borrowed_page_not_adopted:job.borrowedNativeTaskPage===true});
 return run();
}

async function publishBaijiahaoSavedDraft(page,article,{job,evidenceDir,review,identity,assertIdentity},inline,coverPath,coverSHA){
 requireBaijiahaoNativeJob(job,article,review);
 const r=job.payload.baijiahao_saved_draft_resume,handoff=resolveBaijiahaoSavedDraftHandoff(r);
 if(handoff.status==='draft_saved'){handoff.original_binding=JSON.parse(fs.readFileSync(path.join(r.original_evidence_dir,'baijiahao-source-binding.json')));handoff.inline=handoff.state.images;handoff.cover_source_sha256=handoff.original_binding.cover_sha256;}
 requireBaijiahaoSavedDraftResume(job,page.tabId,identity,handoff);
 for(const dir of [r.original_evidence_dir,evidenceDir])if(fs.existsSync(path.join(dir,'baijiahao-submit-intent.json')))throw new Error('百家号原稿已有最终提交意图，禁止重投');
 if(handoff.inline?.length!==1||handoff.cover_source_sha256!==coverSHA)throw new Error('百家号原图历史绑定变化');
 const nativeURL=handoff.inline[0].url,html=baijiahaoMarkdownHTML(replaceInlineURL(article.content,inline,nativeURL));
 const read=()=>readBaijiahaoNativeState(page,html),check=state=>{
  assertBaijiahaoNativeContent(state,article.title);
  if(new URL(state.url).searchParams.get('article_id')!==r.draft_id||state.images[0]?.url!==nativeURL
   ||(handoff.state&&(state.tables!==handoff.state.tables||state.cells!==handoff.state.cells)))throw new Error('百家号已存原稿正文或原生ID变化');
  return state;
 };
 let state=check(await read());
 writeEvidence(evidenceDir,'baijiahao-source-binding.json',{job_id:job.lease_job_id,task_id:job.record_id,source_article_id:job.payload.source_article_id,account_id:job.payload.publish_account_id,uid:identity.user_id,title:article.title,body_sha256:job.payload.source_content_sha256,inline_sha256:inline.sha256,cover_sha256:coverSHA,tab_id:page.tabId,native_draft_id:r.draft_id,previous_job_id:r.previous_job_id,no_body_paste:true,no_inline_upload:true});
 if(!state.covers.length){
  let modal=await page.evaluateFunction(()=>Boolean(document.querySelector('[class*=tabsModal][role=dialog]')));
  if(!modal&&!await openBaijiahaoCover(page))throw new Error('百家号原生封面控件不可用');
  const uploadIntent=path.join(evidenceDir,'baijiahao-cover-upload-intent.json');let uploadError;
  const restartUpload=r.browser_restart_rebind===true&&!modal&&fs.existsSync(uploadIntent);
  if(fs.existsSync(uploadIntent)&&!restartUpload){
   const prior=JSON.parse(fs.readFileSync(uploadIntent));if(prior.source_sha256!==coverSHA)throw new Error('百家号已上传封面来源变化，未重传');
   writeEvidence(evidenceDir,'baijiahao-cover-reused.json',{source_sha256:coverSHA,no_reupload:true});
  }else{
   const files=await waitRead(()=>prepareBaijiahaoCoverInput(page),s=>s.ready,10000);
   if(!files?.ready)throw new Error('百家号原生封面本地上传输入未确认');
   const currentIntent=restartUpload?path.join(evidenceDir,'baijiahao-cover-restart-upload-intent.json'):uploadIntent;
   fs.writeFileSync(currentIntent,JSON.stringify({source_sha256:coverSHA,path:coverPath,reason:'saved_draft_has_no_cover_and_old_unconfirmed_upload_not_retained',browser_restart_rebind:restartUpload,tab_id:page.tabId,prior_upload_intent:restartUpload?uploadIntent:null,created_at:new Date().toISOString()}),{flag:'wx',mode:0o600});
   try{await page.uploadFiles([coverPath],'[class*=tabsModal][role=dialog] input[data-aigeo-native-cover-input="true"]');}catch(error){uploadError=error;}
  }
  const dimensions=fs.readFileSync(coverPath),width=dimensions.readUInt32BE(16),height=dimensions.readUInt32BE(20);
  const loaded=await waitRead(()=>page.evaluateFunction(({width,height})=>[...document.querySelectorAll('[class*=tabsModal][role=dialog] img')].some(n=>n.complete&&n.naturalWidth===width&&n.naturalHeight===height),{width,height}),Boolean,20000);
  if(!loaded){if(uploadError)throw uploadError;throw new Error('百家号冻结原封面预览未确认，未重传');}
  const crop=path.join(evidenceDir,'baijiahao-cover-crop.png');await page.screenshot(crop);
  if(!await confirmBaijiahaoCover(page))throw new Error('百家号原封面裁剪确认控件不可用');
  state=check(await waitRead(read,s=>s.covers.length===1&&s.covers[0].loaded,15000));
 }
 return completeBaijiahaoSavedDraftAfterCover(page,article,{job,evidenceDir,review,identity,assertIdentity},inline,coverPath,coverSHA);
}

async function completeBaijiahaoSavedDraftAfterCover(page,article,{job,evidenceDir,review,identity,assertIdentity},inline,coverPath,coverSHA){
 requireBaijiahaoNativeJob(job,article,review);
 const liveTail=job.baijiahaoLiveAfterCoverResume===true||job.baijiahaoPrepared773AfterCover===true;
 const readyResume=job.baijiahaoLiveReadyResume===true||job.baijiahaoPrepared773ReadyResume===true;
 let r,handoff;
 if(liveTail){
  const live=job.payload.baijiahao_live_prewrite_resume,lease=Number(job.lease_job_id);
  if(!live||!Number.isSafeInteger(lease)||lease<=0||Number(live.lease_job_id)!==lease||Number(live.tab_id)!==Number(page.tabId)||!Number.isSafeInteger(Number(live.group_id))
   ||live.task_id!==job.record_id||live.source_article_id!==job.payload.source_article_id||live.account_id!==job.payload.publish_account_id
   ||String(identity.user_id)!==String(job.payload.platform_user_id)||!/^[a-f0-9]{64}$/.test(job.payload.source_content_sha256||'')||!/^[a-f0-9]{64}$/.test(job.payload.source_assets_sha256||'')
   ||!/^\d+$/.test(String(live.draft_id||'')))throw Error('百家号同作业已写原稿尾段绑定不符');
  r={previous_job_id:lease,draft_id:live.draft_id,original_evidence_dir:evidenceDir};
  const map=JSON.parse(fs.readFileSync(path.join(evidenceDir,'baijiahao-inline-current-binding.json'))),cover=JSON.parse(fs.readFileSync(path.join(evidenceDir,'baijiahao-cover-completion-loaded.json')));
  if(!map.verified||!map.no_reupload||map.urls?.length!==2||map.urls.some(x=>x.status!==200||x.sha256!==inline.sha256)||map.source_sha256!==inline.sha256||map.source_url!==inline.source_url||cover.source_sha256!==coverSHA)throw Error('百家号原图映射或封面源变化');
  handoff={inline:[{url:map.native_url}],cover_source_sha256:coverSHA,management_url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+r.draft_id};
 }else{
  r=job.payload.baijiahao_saved_draft_resume;handoff=resolveBaijiahaoSavedDraftHandoff(r);
  if(handoff.status==='draft_saved'){handoff.original_binding=JSON.parse(fs.readFileSync(path.join(r.original_evidence_dir,'baijiahao-source-binding.json')));handoff.inline=handoff.state.images;handoff.cover_source_sha256=handoff.original_binding.cover_sha256;}
  requireBaijiahaoSavedDraftResume(job,page.tabId,identity,handoff);
 }
 for(const dir of [r.original_evidence_dir,evidenceDir])if(fs.existsSync(path.join(dir,'baijiahao-submit-intent.json')))throw new Error('百家号原稿已有最终提交意图，禁止重投');
 const binding=JSON.parse(fs.readFileSync(path.join(evidenceDir,'baijiahao-source-binding.json')));
 if(binding.job_id!==job.lease_job_id||binding.task_id!==job.record_id||binding.source_article_id!==job.payload.source_article_id||binding.account_id!==job.payload.publish_account_id||binding.uid!==identity.user_id||binding.body_sha256!==job.payload.source_content_sha256||binding.cover_sha256!==coverSHA||binding.inline_sha256!==inline.sha256||binding.tab_id!==page.tabId||(!liveTail&&(binding.native_draft_id!==r.draft_id||!binding.no_body_paste||!binding.no_inline_upload))||handoff.cover_source_sha256!==coverSHA)throw new Error('百家号封面后续接原稿绑定变化');
 const nativeURL=handoff.inline[0].url,html=baijiahaoMarkdownHTML(replaceInlineURL(article.content,inline,nativeURL));
 const read=()=>readBaijiahaoNativeState(page,html),check=state=>{assertBaijiahaoNativeContent(state,article.title);if(new URL(state.url).searchParams.get('article_id')!==r.draft_id||state.images[0]?.url!==nativeURL)throw new Error('百家号封面后续接原生内容变化');return state;};
 let state=check(await read());
 if(state.covers.length!==1||!state.covers[0].loaded)throw new Error('百家号原单图封面未确认');
 const setOptions=()=>setBaijiahaoPublicationOptions(page);
 const readForm=()=>page.evaluateFunction(()=>({ai:!!document.querySelector('.aigc_bjh_status')?.closest('label')?.querySelector('input[type=checkbox]')?.checked,podcast:!!document.querySelector('.ai_tts')?.closest('label')?.querySelector('input[type=checkbox]')?.checked,single_cover:!!document.querySelector('input[name=cover][value=one]')?.checked,publish_ready:!!document.querySelector('button[data-testid=publish-btn]:not([disabled])')}));
 if(!readyResume){
 if(!await setOptions())throw new Error('百家号原生AI声明或播客控件缺失');
 await waitRead(readForm,f=>f.ai&&!f.podcast,5000);
 if(!await clickText(page,'存草稿'))throw new Error('百家号同稿保存控件不可用');
 await new Promise(resolve=>setTimeout(resolve,1200));
  await navigateBaijiahaoEditor(page,handoff.management_url,{evidenceDir});
 state=check(await waitRead(read,s=>s.roots===1&&s.body_match&&s.covers.length===1&&s.images.every(n=>n.loaded),15000));
 if(!await setOptions())throw new Error('百家号重开后AI声明控件缺失');
 }
 const form=await waitRead(readForm,f=>f.ai&&!f.podcast&&f.publish_ready,5000);
 if(!form.ai||form.podcast||!form.single_cover||!form.publish_ready)throw new Error('百家号原生AI声明、普通图文或发布状态未确认');
 const screenshot=path.join(evidenceDir,'baijiahao-ready.png');
 if(!readyResume)await page.screenshot(screenshot,{fullPage:!liveTail});
 let tableScreenshot=liveTail?screenshot:path.join(evidenceDir,'baijiahao-table.png');
 if(!liveTail){await page.evaluateFunction(()=>document.querySelector('#ueditor_0')?.contentDocument?.querySelector('table')?.scrollIntoView({block:'center'}));await page.screenshot(tableScreenshot);}
 let coverScreenshot=liveTail?path.join(evidenceDir,'baijiahao-cover-current.png'):path.join(evidenceDir,'baijiahao-cover-crop.png');
 if(!fs.existsSync(coverScreenshot)){await page.evaluateFunction(()=>document.querySelector('#bjhNewsCover')?.scrollIntoView({block:'center'}));coverScreenshot=path.join(evidenceDir,'baijiahao-cover-current.png');await page.screenshot(coverScreenshot);}
 if(!fs.existsSync(screenshot)||!fs.existsSync(coverScreenshot))throw Error('百家号本次截图缺失');
 const ready={job_id:job.lease_job_id,task_id:job.record_id,source_article_id:job.payload.source_article_id,title:article.title,uid:identity.user_id,draft_id:r.draft_id,management_url:handoff.management_url,source_body_sha256:job.payload.source_content_sha256,screenshot_path:screenshot,table_screenshot_path:tableScreenshot,cover_crop_screenshot_path:coverScreenshot,full_body_matched:true,tables:state.tables,cells:state.cells,inline:state.images,cover:state.covers,form,no_body_paste:true,no_inline_upload:true};
 writeEvidence(evidenceDir,'baijiahao-native-ready.json',ready);
 if((await review(ready))?.approved!==true)throw new Error('百家号本次原稿审图未通过，未提交');
 await assertIdentity();state=check(await read());const finalForm=await readForm();
 if(state.covers.length!==1||state.covers[0].url!==ready.cover[0].url||!finalForm.ai||finalForm.podcast||!finalForm.publish_ready)throw new Error('百家号审图后封面或AI声明变化');
 await job.beforeSubmit();
 const intent=path.join(evidenceDir,'baijiahao-submit-intent.json');fs.writeFileSync(intent,JSON.stringify({...ready,created_at:new Date().toISOString()}),{flag:'wx',mode:0o600});
 const outcome=await submitOnceAndRead(()=>page.evaluateFunction(()=>{const a=[...document.querySelectorAll('button[data-testid=publish-btn]')].filter(n=>!n.disabled&&n.getBoundingClientRect().width>0);if(a.length!==1)return false;a[0].click();return true;}),()=>page.evaluateFunction(()=>({url:location.href,text:document.body?.innerText||'',links:[...document.querySelectorAll('a[href]')].map(n=>n.href).filter(s=>/^https:\/\/baijiahao\.baidu\.com\/s\?id=\d+/.test(s))})),v=>/发布成功|提交成功|已提交审核/.test(v.text),20000);
 writeEvidence(evidenceDir,'baijiahao-native-submit-result.json',outcome);
 const accepted=!!outcome.receipt&&/发布成功|提交成功|已提交审核/.test(outcome.receipt.text);
 if(!accepted)await page.screenshot(path.join(evidenceDir,'baijiahao-submit-result.png')).catch(()=>{});
 // A borrowed user page is preserved even after acceptance; a page this
 // client adopted from its own failed job is released normally.
 if(accepted&&!job.borrowedNativeTaskPage){job.preserveTaskPageOnPublicationFailure=false;if(job.executionState)job.executionState.preserveTaskPageOnPublicationFailure=false;}
 return {success:accepted,status:accepted?'submitted':outcome.notClicked?'draft_saved':'needs_user_action',submitted:accepted,submit_count:outcome.notClicked?0:1,manual_publish:false,no_resubmit:!outcome.notClicked,submission_uncertain:!accepted&&!outcome.notClicked,platform:'百家号',platform_article_id:r.draft_id,management_url:handoff.management_url,publishURL:outcome.receipt?.links?.[0]||'',evidenceDir,borrowed_user_page_preserved:true,message:accepted?'百家号原生单次投稿已受理，等待平台审核':'百家号同稿原生投稿待回读，禁止重复点击'};
}

module.exports={verifyBaijiahaoReviewedInline,requireBaijiahaoRestoredSource,waitBaijiahaoSavedContent,publishBaijiahaoCoverOnlyRepair,publishBaijiahaoPreparedRehearsal,selectBaijiahaoCoverBySHA,resumeBaijiahaoCompleteBody,resumeBaijiahaoRehearsalPrepared,readBaijiahaoSelectedCover,readBaijiahaoImageDigest,resumeBaijiahaoPreparedArticle,readBaijiahaoVerifiedIdentityCheckpoint,closeBaijiahaoIdentityPage,requireBaijiahaoLivePrewriteResume,completeBaijiahaoSavedDraftAfterCover,withBaijiahaoSavedDraftSelection,waitBaijiahaoEditorReady,setBaijiahaoPublicationOptions,openBaijiahaoCover,navigateBaijiahaoEditor,requireBaijiahaoEmptyNavigationResume,isBaijiahaoSavedDraftRuntimeBinding,requireBaijiahaoSavedDraftResume,resolveBaijiahaoSavedDraftHandoff,publishBaijiahaoSavedDraft,prepareBaijiahaoCoverInput,confirmBaijiahaoCover,isBaijiahaoNativeImageURL,completeBaijiahaoNativeArticle,readBaijiahaoInlineUpload,publishBaijiahaoNativeArticle,BAIJIAHAO_ACCOUNT_URL,assertBaijiahaoNativeIdentity,requireBaijiahaoNativeJob,baijiahaoMarkdownHTML,readBaijiahaoNativeState,assertBaijiahaoNativeContent};
