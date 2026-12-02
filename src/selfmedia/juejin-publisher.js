'use strict';

const path = require('path');
const crypto = require('crypto');
const {fillNativeInput,clickText,waitRead,writeEvidence,requireFormalSubmit,pause,submitOnceAndRead,importedInlineFile,replaceInlineURL} = require('./zhihu-publisher');

function assertJuejinEmptyDraftResume(job, article, inlineImage, state) {
  const r=job.payload?.juejin_empty_draft_resume;
  if(!r)return false;
  const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
  const p=job.payload;
  if(!Number.isSafeInteger(r.previous_job_id)||r.previous_job_id<=0||!Number.isSafeInteger(Number(job.lease_job_id))||Number(job.lease_job_id)<=r.previous_job_id
    ||!Number.isSafeInteger(r.task_id)||r.task_id!==Number(job.record_id)
    ||!Number.isSafeInteger(r.source_article_id)||r.source_article_id!==Number(p.source_article_id)
    ||!Number.isSafeInteger(r.account_id)||r.account_id!==Number(p.publish_account_id)
    ||!r.platform_user_id||String(r.platform_user_id)!==String(p.platform_user_id)
    ||!/^\d+$/.test(String(r.draft_id||''))||p.juejin_resume_draft
    ||r.source_content_sha256!==p.source_content_sha256||r.source_content_sha256!==sha(article.content)
    ||r.source_assets_sha256!==p.source_assets_sha256||!/^[a-f0-9]{64}$/.test(r.source_assets_sha256||'')
    ||r.inline_sha256!==inlineImage?.sha256||!/^[a-f0-9]{64}$/.test(r.inline_sha256||'')
    ||state&&(state.url!==`https://juejin.cn/editor/drafts/${r.draft_id}`||state.title!==article.title
      ||state.editors!==1||state.titles!==1||state.body!==''||state.images!==0||state.covers!==0)) {
    throw new Error('掘金原空稿恢复绑定或原生空态变化，未上传');
  }
  return true;
}

async function readJuejinNativePublishRejection(page, previousRequestIds=new Set()) {
  const responses=(page.events||[]).filter(e=>e.method==='Network.responseReceived').map(e=>e.params);
  for(const event of responses.reverse()){
    if(previousRequestIds.has(event.requestId)||event.response?.status!==200)continue;
    let url;try{url=new URL(event.response.url);}catch{continue;}
    if(url.origin!=='https://api.juejin.cn'||url.pathname!=='/content_api/v1/article/publish')continue;
    let response;try{const raw=await page.send('Network.getResponseBody',{requestId:event.requestId});response=JSON.parse(raw.base64Encoded?Buffer.from(raw.body,'base64').toString():raw.body);}catch{continue;}
    if(response.err_no===1012&&response.err_msg==='抱歉，您的账户目前受到限制，暂时无法发布文章。'&&response.data===null){
      return {http_status:200,request_id:event.requestId,request_endpoint:url.origin+url.pathname,response};
    }
  }
  return null;
}

async function publishJuejinArticle(page, article, options) {
  const {job,evidenceDir,assertIdentity} = options;
  requireFormalSubmit(job);
  if (typeof assertIdentity !== 'function') throw new Error('掘金账号身份核验回调缺失');
  if (!article.title || !article.content?.trim()) throw new Error('掘金原稿标题或正文缺失');
  const resume=job.payload?.juejin_resume_draft;
  const emptyResume=job.payload?.juejin_empty_draft_resume;
  const inlineImage=importedInlineFile(job,article);
  if(emptyResume)assertJuejinEmptyDraftResume(job,article,inlineImage);
  if(resume&&(!/^\d+$/.test(String(resume.draft_id))||resume.source_article_id!==Number(job.payload.source_article_id)||resume.source_content_sha256!==job.payload.source_content_sha256))throw new Error('掘金续接草稿绑定变化');
  await page.send('Page.navigate',{url:resume||emptyResume?`https://juejin.cn/editor/drafts/${(resume||emptyResume).draft_id}`:'https://juejin.cn/editor/drafts/new?v=2'});
  const ready = await waitRead(() => page.evaluateFunction(({emptyResume,title}) => Boolean(document.querySelector('.CodeMirror')?.CodeMirror)
    &&(!emptyResume||document.querySelector('input.title-input')?.value===title),{emptyResume:Boolean(emptyResume),title:article.title}), Boolean);
  if (!ready) throw new Error('掘金编辑器未就绪；请检查登录或安全验证');
  if(emptyResume){
    const state=await page.evaluateFunction(()=>({url:location.href,title:document.querySelector('input.title-input')?.value,
      titles:document.querySelectorAll('input.title-input').length,editors:document.querySelectorAll('.CodeMirror').length,
      body:document.querySelector('.CodeMirror')?.CodeMirror?.getValue(),images:document.querySelectorAll('.bytemd-preview img').length,
      covers:[...document.querySelectorAll('.coverselector_container img')].filter(n=>n.naturalWidth>100&&!/\.svg(?:\?|$)/.test(n.currentSrc)).length}));
    assertJuejinEmptyDraftResume(job,article,inlineImage,state);
  }
  if (!await fillNativeInput(page,'input.title-input',article.title)) throw new Error('掘金原生标题写入失败');
  if(resume&&resume.inline_sha256!==inlineImage?.sha256)throw new Error('掘金续接原图摘要变化');
  let renderedContent=article.content;
  if (inlineImage) {
    if(!resume)await pasteJuejinInlineOnce(page,inlineImage,{job,evidenceDir});
    const imageState = await waitRead(() => page.evaluateFunction(() => {
      const value=document.querySelector('.CodeMirror')?.CodeMirror?.getValue() || '';
      const matches=[...value.matchAll(/!\[[^\]]*\]\((https:\/\/[^\s)]+)\)/g)];
      const images=[...document.querySelectorAll('.bytemd-preview img')].filter(img=>img.complete&&img.naturalWidth>100);
      return {urls:matches.map(match=>match[1]),images:images.map(img=>img.currentSrc)};
    }), value=>value?.urls?.length===1&&value?.images?.length===1);
    if (imageState?.urls?.length!==1 || imageState?.images?.length!==1) throw new Error('掘金正文图原生URL及加载未唯一确认');
    renderedContent=replaceInlineURL(article.content,inlineImage,imageState.urls[0]);
    writeEvidence(evidenceDir,'juejin-inline-map.json',{source_url:inlineImage.source_url,source_sha256:inlineImage.sha256,native_url:imageState.urls[0],verified:true});
  }
  const body = await page.evaluateFunction(content => {
    const editor = document.querySelector('.CodeMirror')?.CodeMirror;
    if (!editor) return {ok:false};
    editor.setValue(content); editor.save?.();
    return {ok:editor.getValue() === content};
  }, renderedContent);
  if (!body?.ok) throw new Error('掘金编辑器非空或正文回读不一致，未覆盖');
  const layout=await waitRead(()=>page.evaluateFunction(()=>({tables:document.querySelectorAll('.bytemd-preview table').length,
    images:[...document.querySelectorAll('.bytemd-preview img')].filter(img=>img.complete&&img.naturalWidth>100).map(img=>img.currentSrc)})),
    value=>(!inlineImage||value?.images?.length===1)&&(!/\n\|.*\|\n\|\s*---/.test(article.content)||value?.tables===1));
  if ((inlineImage&&layout?.images?.length!==1)||(/\n\|.*\|\n\|\s*---/.test(article.content)&&layout?.tables!==1)) throw new Error('掘金正文图或表格原生预览缺失，未提交');
  if (!await clickText(page,'发布','.publish-popup')) throw new Error('掘金发布设置按钮未找到');
  const selected = await page.evaluateFunction(() => {
    const category = [...document.querySelectorAll('.category-list .item')].filter(e=>e.textContent.trim()==='人工智能');
    if (category.length !== 1) return false;
    category[0].click(); return true;
  });
  if (!selected) throw new Error('掘金人工智能分类不可用');
  await page.evaluateFunction(()=>{const input=document.querySelector('.publish-popup .form-item:nth-child(3) .tag-input input.byte-select__input');input?.click();});
  await fillNativeInput(page,'.publish-popup .form-item:nth-child(3) .tag-input input.byte-select__input','人工智能');
  const tag = await waitRead(() => page.evaluateFunction(() => {
    const rows = [...document.querySelectorAll('.byte-select-dropdown.tag-select-add-margin .byte-select-option')].filter(e=>e.getBoundingClientRect().width>0);
    return rows.map(e=>e.textContent.trim());
  }), rows => rows?.some(x=>/人工智能|AI/.test(x)));
  const tagChoice = tag?.find(x=>x==='人工智能') || tag?.find(x=>/^AI$|人工智能/.test(x));
  if (!tagChoice || !await clickText(page,tagChoice,'.byte-select-dropdown.tag-select-add-margin')) throw new Error('掘金相关标签未找到，未提交');
  const nativeSummary=await page.evaluateFunction(()=>{const n=document.querySelector('.publish-popup .summary-box textarea');return n?{value:n.value,maxLength:n.maxLength,required:n.required}:null;});
  const summarySelection=selectJuejinSummary(article.summary,nativeSummary);
  if(summarySelection.mode==='source'&&article.summary&&!await fillNativeInput(page,'.publish-popup .summary-box textarea',summarySelection.value))throw new Error('掘金原摘要写入失败');
  if(summarySelection.mode==='native_default')writeEvidence(evidenceDir,'juejin-optional-summary.json',{omitted:true,reason:'native_summary_limit',source_summary_sha256:crypto.createHash('sha256').update(String(article.summary||'')).digest('hex'),native_limit:nativeSummary.maxLength,native_value:nativeSummary.value,source_unchanged:true});
  if (article.imagePaths?.length) {
    const coverAlready=resume&&await page.evaluateFunction(()=>[...document.querySelectorAll('.coverselector_container img')].some(i=>i.complete&&i.naturalWidth>100&&!/\.svg(?:\?|$)/.test(i.currentSrc)));
    if(!coverAlready){
      try{await page.uploadFiles([article.imagePaths[0]],'.coverselector_container input[type=file]');}
      catch(error){
        const cropReady=await waitRead(()=>page.evaluateFunction(()=>Boolean(document.querySelector('.preview-box img.preview-image')?.naturalWidth>100)),Boolean,10000);
        if(!/File selection changed: expected 1 files, selected 0/.test(error.message)||!cropReady)throw error;
      }
    }
    await pause(1000);
    await clickText(page,'确定');
    await clickText(page,'完成');
    const cover = await waitRead(() => page.evaluateFunction(() => [...document.querySelectorAll('.coverselector_container img')]
      .filter(img=>img.complete && img.naturalWidth>100 && !/\.svg(?:\?|$)/.test(img.currentSrc)).map(img=>img.currentSrc)), rows => rows?.length > 0);
    if (!cover?.length) throw new Error('掘金封面未加载，未提交');
    writeEvidence(evidenceDir,'juejin-cover.json',{loaded:true,images:cover});
  }
  const verified = await page.evaluateFunction(({title,content}) => ({title:document.querySelector('input.title-input')?.value===title,
    body:document.querySelector('.CodeMirror')?.CodeMirror?.getValue()===content,
    category:[...document.querySelectorAll('.category-list .item')].filter(e=>/active|selected/.test(e.className)).map(e=>e.textContent.trim()),
    summary:document.querySelector('.summary-box textarea')?.value,href:location.href}), {...article,content:renderedContent});
  if (!verified.title || !verified.body || verified.summary!==summarySelection.value) throw new Error('掘金提交前标题、正文或摘要字段变化，未提交');
  if(job.payload?.publication_diagnostic_screenshots===true)await page.screenshot(path.join(evidenceDir,'juejin-ready.png'));
  writeEvidence(evidenceDir,'juejin-ready.json',{...verified,title:article.title,body_sha256:crypto.createHash('sha256').update(article.content).digest('hex')});
  if (typeof assertIdentity === 'function') await assertIdentity();
  await job.beforeSubmit();
  writeEvidence(evidenceDir,'juejin-submit-intent.json',{job_id:job.id,at:new Date().toISOString(),submit_count:0});
  if (typeof page.ensureNetworkCapture === 'function') await page.ensureNetworkCapture().catch(() => undefined);
  const previousRequestIds=new Set((page.events||[]).filter(e=>e.method==='Network.responseReceived').map(e=>e.params?.requestId));
  const submitted = await submitOnceAndRead(() => clickText(page,'确定并发布','.publish-popup'), async () => {
    const [dom,rejection]=await Promise.all([page.evaluateFunction(() => ({url:location.href,text:document.body.innerText.slice(-6000),
      links:[...document.querySelectorAll('a[href]')].filter(a=>/juejin\.cn\/post\/\d+/.test(a.href)).map(a=>a.href)})),readJuejinNativePublishRejection(page,previousRequestIds)]);
    return {...dom,...(rejection?{native_rejection:rejection}:{})};
  }, value => Boolean(value?.native_rejection) || /\/post\/\d+/.test(value?.url || '') || /发布成功|审核中|发布完成/.test(value?.text || ''),90000);
  if (submitted.notClicked) throw new Error('掘金最终投稿按钮不可用，未提交');
  const receipt = submitted.receipt;
  const rejection=receipt?.native_rejection;
  if(rejection)writeEvidence(evidenceDir,'juejin-native-publish-rejection.json',{job_id:job.lease_job_id,task_id:job.record_id,source_article_id:job.payload.source_article_id,publish_account_id:job.payload.publish_account_id,draft_id:receipt.url?.match(/\/drafts\/(\d+)/)?.[1],submit_count:1,no_resubmit:true,...rejection});
  await page.screenshot(path.join(evidenceDir,'juejin-after-submit.png')).catch(()=>{});
  const url = /\/post\/\d+/.test(receipt?.url || '') ? receipt.url : receipt?.links?.[0] || '';
  const confirmed = !rejection&&Boolean(url || /发布成功|审核中|发布完成/.test(receipt?.text || ''));
  const output = {success:confirmed,status:confirmed?'submitted':rejection?'needs_user_action':'submission_unknown',platform:'掘金',publishURL:url,publishUrl:url,
    management_url:receipt?.url || '',submit_count:1,no_resubmit:true,submission_uncertain:!confirmed&&!rejection,
    ...(rejection?{submitted:false,platform_response_status:'rejected_account_restriction',native_rejection:rejection}:{}),
    message:confirmed?'掘金已提交，公开状态待核验':rejection?`掘金原生投稿被拒绝：${rejection.response.err_msg}（err_no 1012；已点击1次，不重投）`:'掘金已点击一次投稿，回执待核验',evidenceDir};
  writeEvidence(evidenceDir,'juejin-result.json',{...output,readback:receipt});
  return output;
}

function selectJuejinSummary(summary,native){
 const source=String(summary||'');
 if(!native||!Number.isInteger(native.maxLength)||native.maxLength<=0||native.maxLength>2000||typeof native.value!=='string')throw Error('掘金原生摘要控件限制未确认');
 if(source&&source.length<=native.maxLength)return {mode:'source',value:source};
 if(native.value.length<=native.maxLength&&(!native.required||native.value.trim()))return {mode:'native_default',value:native.value};
 throw Error('原摘要超过平台限制且没有可用的原生默认摘要，未截断或提交');
}

async function pasteJuejinInlineOnce(page,inline,{evidenceDir,job}){
 requireFormalSubmit(job);
 const fs=require('fs'),bytes=fs.readFileSync(inline.path);
 if(crypto.createHash('sha256').update(bytes).digest('hex')!==inline.sha256)throw Error('juejin_original_inline_changed');
 const intent=path.join(evidenceDir,'juejin-inline-paste-intent.json');
 fs.writeFileSync(intent,JSON.stringify({source_sha256:inline.sha256,bytes:bytes.length,source_article_id:job.payload.source_article_id,task_id:job.record_id,paste_intent:true,paste_calls:0,final_calls:0}),{flag:'wx',mode:0o600});
 const slot='__aigeoJuejinImage_'+crypto.randomUUID().replaceAll('-',''),base64=bytes.toString('base64');
 try{
   await page.evaluateFunction(key=>{if(Object.hasOwn(window,key))throw Error('image_transfer_exists');window[key]=[];},slot);
   for(let at=0;at<base64.length;at+=262144)await page.evaluateFunction(({key,chunk})=>window[key].push(chunk),{key:slot,chunk:base64.slice(at,at+262144)});
   const dispatched=await page.evaluateFunction(async({key,sha})=>{
     const editor=document.querySelector('.CodeMirror')?.CodeMirror;
     if(!editor||editor.getValue()!==''||document.querySelectorAll('.bytemd-preview img').length)throw Error('juejin_original_empty_body_changed');
     const raw=atob(window[key].join('')),data=Uint8Array.from(raw,c=>c.charCodeAt(0)),digest=await crypto.subtle.digest('SHA-256',data);
     if([...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('')!==sha)throw Error('image_transfer_changed');
     const transfer=new DataTransfer();transfer.items.add(new File([data],'inline.png',{type:'image/png'}));
     editor.focus();editor.getInputField().dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}));
     return {paste_calls:1,source_sha256:sha};
   },{key:slot,sha:inline.sha256});
   writeEvidence(evidenceDir,'juejin-inline-paste-dispatched.json',{...dispatched,final_calls:0});
   return dispatched;
 }finally{await page.evaluateFunction(key=>delete window[key],slot).catch(()=>{});}
}
function isJuejinSingleInlineDraft(value){return /^\s*!\[[^\]]*\]\(https:\/\/[^\s)]+\)\s*$/.test(value||'');}

module.exports = {pasteJuejinInlineOnce,isJuejinSingleInlineDraft,selectJuejinSummary,publishJuejinArticle,assertJuejinEmptyDraftResume,readJuejinNativePublishRejection};
