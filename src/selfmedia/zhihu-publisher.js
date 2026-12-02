'use strict';

const fs = require('fs');
const path = require('path');
const {selectTaskTabForNativeUpload}=require('../cdp-client');
const crypto = require('crypto');
const {buildCsdnImportedImageExpectation,preflightCsdnBodyLogoFiles} = require('./csdn-body-images');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const norm = value => String(value || '').replace(/\s+/g, '');
function isZhihuPublishedURL(value){try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='zhuanlan.zhihu.com'&&!u.username&&!u.password&&/^\/p\/\d+\/?$/.test(u.pathname);}catch{return false;}}
function writeEvidence(dir, name, value) {
  fs.mkdirSync(dir, {recursive:true});
  fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2), {mode:0o600});
}
async function waitRead(read, accepts, timeout = 20000) {
  const end = Date.now() + timeout;
  let result;
  do { result = await read(); if (accepts(result)) return result; await pause(700); } while (Date.now() < end);
  return result;
}
async function readZhihuBodyState(page, html) {
  return page.evaluateFunction(html=>{
    const expected=new DOMParser().parseFromString(html,'text/html').body.textContent;
    const root=document.querySelector('.public-DraftEditor-content'),clone=root?.cloneNode(true);
    clone?.querySelectorAll('figcaption').forEach(n=>n.remove());
    // Zhihu decorates editable links with an icon and a U+200B text node.
    // Discard only that observed UI wrapper on the clone, retaining link text
    // and any zero-width characters authored in the actual article.
    clone?.querySelectorAll('a.Link.ztext-link[data-editable="true"][data-draft-title] > span > svg.ZDI--Link24').forEach(svg=>{
      const icon=svg.parentElement;
      if(icon.textContent==='\u200b'&&[...icon.childNodes].every(n=>n===svg||n.nodeType===3&&n.textContent==='\u200b'))icon.remove();
    });
    return {expected,actual:clone?.textContent||'',title:document.querySelector('textarea[placeholder*="请输入标题"]')?.value};
  },html);
}
async function submitOnceAndRead(click, read, accepts, timeout = 25000) {
  let clicked;
  try { clicked = await click(); } catch (error) {return {uncertain:true,error:String(error.message || error)};}
  if (!clicked) return {notClicked:true};
  const end=Date.now()+timeout;
  let receipt,lastError;
  do {
    try {receipt=await read();lastError=null;if(accepts(receipt))return {receipt};}
    catch(error){lastError=error;if(error.name==='AbortError')break;}
    const remaining=end-Date.now();
    if(remaining<=0)break;
    // Navigation can destroy the old document after the one publish click.
    // Re-read within the same deadline; never repeat the click.
    await pause(Math.min(700,remaining));
  }while(Date.now()<end);
  return lastError?{uncertain:true,receipt,error:String(lastError.message||lastError)}:{receipt};
}
async function clickText(page, text, scope = 'body') {
  return page.evaluateFunction(({text,scope}) => {
    const root = document.querySelector(scope);
    const buttons = [...(root?.querySelectorAll('button,[role=button]') || [])]
      .filter(el => el.textContent.trim().replace(/\u200b/g,'') === text && !el.disabled && el.getBoundingClientRect().width > 0);
    if (buttons.length !== 1) return false;
    buttons[0].click(); return true;
  }, {text,scope});
}
function requireFormalSubmit(job) {
  if (require('./publication-rehearsal').isPublicationRehearsal(job) && job.action === 'rehearse' && !job.lease_job_id
      && Number.isSafeInteger(Number(job.record_id)) && Number(job.record_id)>0 && typeof job.beforeSubmit==='function') return;
  if (!job || job.module_key !== 'publish.self_tasks' || job.action !== 'publish'
      || !Number.isSafeInteger(Number(job.record_id)) || Number(job.record_id)<=0
      || !Number.isSafeInteger(Number(job.lease_job_id)) || Number(job.lease_job_id)<=0
      || !(Number(job.id)===Number(job.lease_job_id) || String(job.id) === `geo-publication-job-${Number(job.lease_job_id)}`)
      || typeof job.beforeSubmit !== 'function') throw new Error('正式发布任务及提交意图门禁缺失，未写入平台');
}
// Text and structure are mapped into the native editor; saved source stays intact.
function markdownHTML(content) {
  const esc = value => value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const inline = value => esc(value).replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>')
    .replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,'<a href="$2">$1</a>');
  let code = false, table = false;
  const rows = String(content).split(/\r?\n/), result = [];
  rows.forEach((line,index) => {
    const tableLine = /^\s*\|.*\|\s*$/.test(line);
    if (table && !tableLine) {result.push('</tbody></table>');table=false;}
    if (!code && tableLine) {
      if (/^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(line)) return;
      const header = !table;
      if (header) {result.push('<table><tbody>');table=true;}
      result.push('<tr>'+line.trim().slice(1,-1).split('|').map(cell=>`<${header?'th':'td'}>${inline(cell.trim())}</${header?'th':'td'}>`).join('')+'</tr>');return;
    }
    const render = () => {
    if (/^```/.test(line)) {code = !code; return code ? '<pre><code>' : '</code></pre>';}
    if (code) return esc(line)+'\n';
    if (!line.trim()) return '';
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`;
    const image = line.match(/^!\[([^\]]*)\]\((https:\/\/[^\s)]+)\)$/);
    if (image) return `<p><img src="${esc(image[2])}" alt="${esc(image[1])}"></p>`;
    const list = line.match(/^\s*(?:[-*]|\d+[.)])\s+(.+)$/);
    if (list) return `<ul><li>${inline(list[1])}</li></ul>`;
    if (/^>\s?/.test(line)) return `<blockquote>${inline(line.replace(/^>\s?/,''))}</blockquote>`;
    return `<p>${inline(line)}</p>`;
    };
    result.push(render());
  });
  if (table) result.push('</tbody></table>');
  return result.join('\n');
}
function importedInlineFile(job,article) {
  const expectation = buildCsdnImportedImageExpectation(job.payload || {},article.content);
  if (!expectation) {
    const binding = job.payload?.saved_article_media;
    if (!['baijiahao', 'weibo'].includes(job.payload?.platform) || !binding) return null;
    const digest = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
    if (binding.source_article_id !== job.payload.source_article_id || binding.body_sha256 !== job.payload.source_content_sha256
      || digest(article.content) !== binding.body_sha256 || /!\[[^\]]*\]\(/.test(article.content)) throw Error('保存原文配图绑定不符');
    const files = (article.imagePaths || []).map(filename => ({path: filename, sha256: digest(require('node:fs').readFileSync(filename))}));
    const inline = files.filter(file => file.sha256 === binding.inline_sha256), covers = files.filter(file => file.sha256 === binding.cover_sha256);
    if (inline.length !== 1 || covers.length !== 1 || binding.inline_sha256 === binding.cover_sha256
      || (job.payload.platform === 'weibo' && files[0].sha256 !== binding.cover_sha256)) throw Error('保存原图字节不符');
    return {...inline[0], append_to_body: true};
  }
  const file = preflightCsdnBodyLogoFiles(article.imagePaths || [],expectation);
  return {...expectation,path:file.path};
}
function replaceInlineURL(content,image,url) {
  if (image.append_to_body === true) {
    if (/!\[[^\]]*\]\(/.test(content) || !/^https:\/\//.test(url)) throw Error('原生保存正文图映射不符');
    return content + '\n\n![](' + url + ')';
  }
  const old = `](${image.source_url})`, replacement = `](${url})`;
  if (content.split(old).length !== 2 || !/^https:\/\//.test(url)) throw new Error('原生正文图映射不唯一');
  return content.replace(old,replacement);
}
async function readZhihuNativeLayout(page){return page.evaluateFunction(()=>{
  const images=[...document.querySelectorAll('.public-DraftEditor-content figure img')];
  images.forEach(img=>{img.loading='eager';img.scrollIntoView({block:'center'});});
  return{roots:document.querySelectorAll('.public-DraftEditor-content').length,tables:document.querySelectorAll('.public-DraftEditor-content table').length,cells:document.querySelectorAll('.public-DraftEditor-content th,.public-DraftEditor-content td').length,
    images:images.filter(img=>img.complete&&img.naturalWidth>100).map(img=>img.currentSrc||img.src),image_states:images.map(img=>({loaded:img.complete,width:img.naturalWidth,height:img.naturalHeight,path:new URL(img.currentSrc||img.src).pathname}))};
});}

async function clearZhihuEditorForPaste(page,{emptyRetainedOnly=false}={}){
  if(emptyRetainedOnly){const empty=await page.evaluateFunction(()=>{const root=document.querySelector('.public-DraftEditor-content'),clone=root?.cloneNode(true);clone?.querySelectorAll('figcaption').forEach(n=>n.remove());return !!clone&&!clone.textContent.trim()&&!root.querySelector('table')&&root.querySelectorAll('figure').length===1&&root.querySelectorAll('img').length===1;});if(!empty)throw Error('知乎原空正文已变化，未覆盖');}
  const selected=await page.evaluateFunction(()=>{const el=document.querySelector('.public-DraftEditor-content');if(!el)return false;el.focus();return document.execCommand('selectAll');});
  if(!selected)throw new Error('知乎原生正文选择失败，未覆盖');
  // Let Draft commit selectionchange, then let its key handler remove atomic
  // images. Background CDP key input can acknowledge without reaching Draft.
  await pause(250);
  const removedAtomic=await page.evaluateFunction(()=>{const root=document.querySelector('.public-DraftEditor-content'),clone=root?.cloneNode(true);clone?.querySelectorAll('figcaption').forEach(n=>n.remove());
    const figures=[...(root?.querySelectorAll('figure')||[])],buttons=[...(root?.querySelectorAll('figure .ImageDelete-button')||[])];
    if(!clone||clone.textContent.replace(/[\s\u200b]/g,'')||root.querySelector('table')||figures.length!==1||buttons.length!==1)return false;
    buttons[0].click();return true;
  });
  if(emptyRetainedOnly&&!removedAtomic)throw Error('知乎原空正文保留图片未能安全替换，未粘贴');
  if(!removedAtomic)await page.evaluateFunction(()=>{const el=document.querySelector('.public-DraftEditor-content');if(!el)throw Error('native_editor_missing');
    document.dispatchEvent(new Event('selectionchange'));
    for(const type of ['keydown','keyup'])el.dispatchEvent(new KeyboardEvent(type,{key:'Backspace',code:'Backspace',keyCode:8,which:8,bubbles:true,cancelable:true}));
  });
  const cleared=await waitRead(()=>page.evaluateFunction(()=>{const root=document.querySelector('.public-DraftEditor-content');return !!root&&!!root.querySelector('[data-contents]')&&!root.textContent.trim()&&!root.querySelector('figure,img,table');}),Boolean,5000);
  if(!cleared)throw new Error('知乎原生正文未完整清空，未粘贴或提交');
  return true;
}

function zhihuLayoutExpectation(html){return{tables:(html.match(/<table>/g)||[]).length,cells:(html.match(/<(?:th|td)>/g)||[]).length,images:(html.match(/<img /g)||[]).length};}

function assertZhihuPendingBodyResume(job,resume) {
  if (resume?.stage !== 'body_image_pending') return false;
  if (!Number.isSafeInteger(resume.previous_job_id)||resume.previous_job_id<=0||!Number.isSafeInteger(Number(job.lease_job_id))||Number(job.lease_job_id)<=resume.previous_job_id
    ||!Number.isSafeInteger(resume.task_id)||resume.task_id!==Number(job.record_id)
    ||!Number.isSafeInteger(resume.source_article_id)||resume.source_article_id!==Number(job.payload?.source_article_id)
    ||!/^\d+$/.test(String(resume.draft_id||''))) throw new Error('知乎未完成正文阶段续接绑定变化');
  return true;
}
const zeroJobPreparedBindings=new WeakMap();
function assertZhihuPreparedResume(job,resume){
 if(resume?.stage!=='prepared_body')return false;
 const zero=zeroJobPreparedBindings.get(job);if(zero){if(resume.previous_job_id!==zero.source_job_id||resume.draft_id!==zero.native_draft_id||resume.source_article_id!==zero.source_article_id||resume.publish_account_id!==zero.account_id||resume.source_content_sha256!==zero.body_sha256||resume.source_assets_sha256!==zero.assets_sha256||resume.inline_sha256!==zero.inline.sha256||resume.native_image_path_sha256!==zero.native_inline_path_sha256)throw Error('知乎零作业原准备稿恢复绑定变化');return true;}
 if(!Number.isSafeInteger(resume.previous_job_id)||resume.previous_job_id<=0||!Number.isSafeInteger(Number(job.lease_job_id))||Number(job.lease_job_id)<=resume.previous_job_id||resume.source_article_id!==Number(job.payload?.source_article_id)||resume.source_content_sha256!==job.payload.source_content_sha256||resume.source_assets_sha256!==job.payload.source_assets_sha256||!Number.isSafeInteger(resume.rejection_receipt_id)||resume.rejection_receipt_id<=0||!Number.isSafeInteger(resume.publish_account_id)||resume.publish_account_id!==Number(job.payload.publish_account_id)||!/^[a-f0-9]{64}$/.test(resume.native_image_path_sha256||''))throw new Error('知乎已完整原稿恢复绑定变化');
 return true;
}
function assertZhihuBodyImageResume(job,resume){
 if(resume?.stage!=='body_image_ready')return false;
 if(!Number.isSafeInteger(resume.previous_job_id)||resume.previous_job_id<=0||!Number.isSafeInteger(Number(job.lease_job_id))||Number(job.lease_job_id)<=resume.previous_job_id
   ||resume.source_article_id!==Number(job.payload?.source_article_id)||resume.source_content_sha256!==job.payload.source_content_sha256||resume.source_assets_sha256!==job.payload.source_assets_sha256
   ||resume.publish_account_id!==Number(job.payload.publish_account_id)||!Number.isSafeInteger(resume.failure_receipt_id)||resume.failure_receipt_id<=0
   ||!/^\d+$/.test(String(resume.draft_id))||!/^[a-f0-9]{64}$/.test(resume.native_image_path_sha256||'')||!/^[a-f0-9]{64}$/.test(resume.zero_submit_proof_sha256||'')
   ||resume.confirmed_no_platform_submission!==true)throw new Error('知乎已上传正文图恢复绑定变化');
 return true;
}
async function prepareZhihuBodyImageInsertion(page) {
  const selected=await page.evaluateFunction(()=>{
    const roots=[...document.querySelectorAll('.public-DraftEditor-content')],inputs=document.querySelectorAll('input[type=file][accept^="image/webp"]');
    const root=roots[0];
    if(roots.length!==1||inputs.length!==1||root.querySelector('img,figure,table')||root.textContent.replace(/[\s\u200b]/g,''))return false;
    root.focus();const range=document.createRange();range.selectNodeContents(root);range.collapse(false);
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);return true;
  });
  if(!selected)throw new Error('知乎正文图插入位置不唯一或正文非空，未上传');
  // Draft reads its selection before its asynchronous image decoder runs.
  // Let selectionchange commit before attaching the one native input file.
  await pause(250);
  const ready=await page.evaluateFunction(()=>{const root=document.querySelector('.public-DraftEditor-content'),s=getSelection();return Boolean(root&&root.contains(document.activeElement)&&s?.rangeCount===1&&root.contains(s.anchorNode)&&root.contains(s.focusNode));});
  if(!ready)throw new Error('知乎原生正文图插入选择未就绪，未上传');
  return true;
}

async function fillNativeInput(page, selector, value) {
  return page.evaluateFunction(({selector,value}) => {
    const nodes = [...document.querySelectorAll(selector)];
    if (nodes.length !== 1) return false;
    const el = nodes[0];
    el.focus();
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);
    el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));
    return el.value === value;
  }, {selector,value});
}
async function readZhihuCoverState(page) {
  return page.evaluateFunction(() => {
    const visible = el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
    const buttons = [...document.querySelectorAll('button')].filter(el => visible(el) && !el.disabled)
      .map(el => el.textContent.trim().replace(/\u200b/g,''));
    return {
      images: [...document.querySelectorAll('img[alt="封面图"]')]
        .filter(img => img.complete && img.naturalWidth > 100).map(img => img.currentSrc || img.src),
      complete: buttons.filter(text => text === '完成').length,
      confirm: buttons.filter(text => text === '确定').length,
      file_counts: [...document.querySelectorAll('input.UploadPicture-input')].map(el => el.files?.length || 0)
    };
  });
}
async function captureZhihuPreview(page,filename){
  if(typeof page.bridgeCommand!=='function')return page.screenshot(filename);
  const metrics=await page.send('Page.getLayoutMetrics',{}),size=metrics.cssContentSize||metrics.contentSize;
  const shot=await page.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:true,
    clip:{x:0,y:0,width:size.width,height:size.height,scale:1}});
  if(!shot?.data)throw new Error('知乎原生预览截图为空');
  fs.writeFileSync(filename,Buffer.from(shot.data,'base64'),{mode:0o600});
}
async function waitZhihuCover(page, {timeout = 30000, interval = 700} = {}) {
  const end = Date.now() + timeout, clicked = new Set();
  let observed;
  do {
    observed = await readZhihuCoverState(page);
    if (observed.images?.length === 1) return {...observed, clicked: [...clicked]};
    // Upload completion and crop controls arrive asynchronously. Never consume
    // the one crop/confirmation click before the corresponding control exists.
    for (const [field,text] of [['complete','完成'],['confirm','确定']]) {
      if (observed[field] === 1 && !clicked.has(text)) {
        if (await clickText(page,text)) clicked.add(text);
        break;
      }
    }
    await pause(interval);
  } while (Date.now() < end);
  return {...observed, clicked: [...clicked]};
}
async function clickZhihuObservedPublishButton(page,{url,title,job,evidenceDir}){
 const intent=path.join(evidenceDir,'zhihu-submit-click.json');if(fs.existsSync(intent))throw Error('知乎本作业最终按钮已调用，只能回读');
 writeEvidence(evidenceDir,'zhihu-submit-click.json',{job_id:job.id,at:new Date().toISOString(),expected_url:url||null,expected_title:title,attempt_count:1,mode:'observed_native_dom_button'});
 const observed=await page.evaluateFunction(({url,title})=>{
  if(location.origin!=='https://zhuanlan.zhihu.com'||url&&location.href!==url||document.querySelector('textarea[placeholder*="请输入标题"]')?.value!==title)return{clicked:false,reason:'saved_draft_changed'};
  const rows=[...document.querySelectorAll('button')].filter(b=>{const r=b.getBoundingClientRect(),s=getComputedStyle(b);return (b.innerText||b.textContent||'').trim()==='发布'&&!b.disabled&&b.getAttribute('aria-disabled')!=='true'&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&s.pointerEvents!=='none';});
  if(rows.length!==1)return{clicked:false,reason:'publish_control_not_unique'};
  const button=rows[0],r=button.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);if(!hit||!(hit===button||button.contains(hit)))return{clicked:false,reason:'publish_control_obscured'};
  button.click();return{clicked:true,button_event_dispatched:true};
 },{url:url||null,title});
 writeEvidence(evidenceDir,'zhihu-submit-click-ack.json',{job_id:job.id,at:new Date().toISOString(),observation:observed||null});
 if(!observed||typeof observed.clicked!=='boolean')throw Error('知乎最终按钮响应未确认，只能回读');
 return observed.clicked;
}
function assertZhihuCompleteBodyProof(job,proof){
 const p=job.payload||{};
 if(proof?.native_complete_body_before_cover_verified!==true)return false;
 if(proof.original_failed_job_verified!==true||!Number.isSafeInteger(proof.source_job_id)||proof.source_job_id<=0||!Number.isSafeInteger(proof.task_id)||proof.task_id!==Number(job.record_id)
  ||!Number.isSafeInteger(proof.source_article_id)||proof.source_article_id!==Number(p.source_article_id)||!Number.isSafeInteger(proof.account_id)||proof.account_id!==Number(p.publish_account_id)
  ||!Number.isSafeInteger(job.lease_job_id)||job.lease_job_id<=proof.source_job_id
  ||!/^\d+$/.test(String(proof.native_draft_id||''))||proof.first_cover_upload_required!==true||!Number.isSafeInteger(proof.failure_receipt_id)||proof.failure_receipt_id<=0||!/^[a-f0-9]{64}$/.test(proof.zero_submit_proof_sha256||''))throw Error('知乎原完整正文首次封面恢复绑定不符');
 return true;
}
function assertZhihuEmptyBodyProof(job,proof){
 const p=job.payload||{};
 if(proof?.native_empty_body_with_retained_inline_verified!==true)return false;
 if(proof.native_complete_body_before_cover_verified||proof.original_failed_job_verified!==true||!Number.isSafeInteger(proof.source_job_id)||proof.source_job_id<=0||!Number.isSafeInteger(proof.task_id)||proof.task_id!==Number(job.record_id)
  ||!Number.isSafeInteger(proof.source_article_id)||proof.source_article_id!==Number(p.source_article_id)||!Number.isSafeInteger(proof.account_id)||proof.account_id!==Number(p.publish_account_id)
  ||!Number.isSafeInteger(job.lease_job_id)||job.lease_job_id<=proof.source_job_id
  ||!/^\d+$/.test(String(proof.native_draft_id||''))||proof.restore_empty_body_once!==true||proof.first_cover_upload_required!==true||!Number.isSafeInteger(proof.failure_receipt_id)||proof.failure_receipt_id<=0||!/^[a-f0-9]{64}$/.test(proof.zero_submit_proof_sha256||''))throw Error('知乎原空正文保留图恢复绑定不符');
 return true;
}
async function zhihuBodyTransferSelection(page,job,resume){
 if(resume?.restore_empty_body_once===true){
  if(!assertZhihuBodyImageResume(job,resume)||!Number.isSafeInteger(resume.task_id)||resume.task_id!==Number(job.record_id)||resume.preserve_complete_body!==false)throw Error('知乎原空正文后台写入绑定变化');
  return{selected:false,reason:'exact_saved_empty_body_dom_transfer',restore:async()=>({restored:false,reason:'background_publication_required'})};
 }
 return selectTaskTabForNativeUpload(page,{focus:false});
}
async function publishZhihuPreparedArticle(page,article,options,proof){
 const {job}=options,p=job.payload||{},hash=v=>crypto.createHash('sha256').update(v).digest('hex'),restoreEmpty=assertZhihuEmptyBodyProof(job,proof),bodyOnly=restoreEmpty||assertZhihuCompleteBodyProof(job,proof);
 const failedReady=proof?.original_failed_job_verified===true&&(proof.native_ready_before_identity_failure_verified===true||bodyOnly)&&Number.isSafeInteger(proof.source_job_id)&&proof.source_job_id>0&&proof.source_job_id<job.lease_job_id;
 if((proof?.source_job_id!==null&&!failedReady)||proof.platform!=='zhihu'||proof.task_id!==job.record_id||proof.source_article_id!==p.source_article_id||proof.account_id!==p.publish_account_id||proof.uid!==String(p.platform_user_id)||proof.body_sha256!==hash(article.content)||proof.body_sha256!==p.source_content_sha256||proof.assets_sha256!==p.source_assets_sha256||!/^https:\/\/zhuanlan\.zhihu\.com\/p\/\d+\/edit$/.test(proof.url||'')||proof.url!==`https://zhuanlan.zhihu.com/p/${proof.native_draft_id}/edit`||![proof.native_inline_path_sha256,...(bodyOnly?[]:[proof.native_cover_path_sha256])].every(v=>/^[a-f0-9]{64}$/.test(v||''))||!Number.isSafeInteger(job.lease_job_id)||job.lease_job_id<=0)throw Error('知乎零作业原准备稿正式绑定不符');
 const current=await waitRead(()=>page.evaluateFunction(()=>({url:location.href,title:document.querySelector('textarea[placeholder*="请输入标题"]')?.value,roots:document.querySelectorAll('.public-DraftEditor-content').length,updates:[...document.querySelectorAll('button')].some(b=>b.innerText?.trim()==='更新')})),v=>v?.url===proof.url&&v.title===article.title&&v.roots===1,10000);
 if(current?.url!==proof.url||current.title!==article.title||current.roots!==1||current.updates)throw Error('知乎原准备稿不是准确未发布保存稿');
 const previous=p.zhihu_resume_draft;if(previous)throw Error('知乎准备稿不能混入旧正式恢复');
 if(bodyOnly){
  const cover=await readZhihuCoverState(page),coverCandidates=await page.evaluateFunction(()=>document.querySelectorAll('img[alt="封面图"]').length);if(coverCandidates||cover.images.length||cover.file_counts.some(n=>n>0))throw Error('知乎首次封面恢复发现已有封面，未覆盖');
  if(restoreEmpty){const observed=await readZhihuBodyState(page,markdownHTML(article.content)),layout=await page.evaluateFunction(()=>({tables:document.querySelectorAll('.public-DraftEditor-content table').length,cells:document.querySelectorAll('.public-DraftEditor-content th,.public-DraftEditor-content td').length}));if(observed.title!==article.title||observed.actual.trim()||layout.tables||layout.cells)throw Error('知乎原空正文已变化，未覆盖');}
  p.zhihu_resume_draft={stage:'body_image_ready',previous_job_id:proof.source_job_id,draft_id:proof.native_draft_id,task_id:job.record_id,source_article_id:proof.source_article_id,publish_account_id:proof.account_id,source_content_sha256:proof.body_sha256,source_assets_sha256:proof.assets_sha256,inline_sha256:proof.inline.sha256,native_image_path_sha256:proof.native_inline_path_sha256,failure_receipt_id:proof.failure_receipt_id,zero_submit_proof_sha256:proof.zero_submit_proof_sha256,confirmed_no_platform_submission:true,preserve_complete_body:!restoreEmpty,restore_empty_body_once:restoreEmpty};
 }else{zeroJobPreparedBindings.set(job,proof);p.zhihu_resume_draft={stage:'prepared_body',previous_job_id:proof.source_job_id,draft_id:proof.native_draft_id,source_article_id:proof.source_article_id,publish_account_id:proof.account_id,source_content_sha256:proof.body_sha256,source_assets_sha256:proof.assets_sha256,inline_sha256:proof.inline.sha256,native_image_path_sha256:proof.native_inline_path_sha256};}
 writeEvidence(options.evidenceDir,failedReady?'zhihu-prepared-original-job-binding.json':'zhihu-prepared-zero-job-binding.json',{...proof,current_job_id:job.lease_job_id,no_body_paste:!restoreEmpty,restore_original_empty_body_once:restoreEmpty,no_inline_upload:true,no_cover_upload:!bodyOnly});
 try{return await publishZhihuArticle(page,article,options)}finally{zeroJobPreparedBindings.delete(job);delete p.zhihu_resume_draft;}
}
async function publishZhihuArticle(page, article, options) {
  const {job,evidenceDir,assertIdentity} = options;
  requireFormalSubmit(job);
  if (typeof assertIdentity !== 'function') throw new Error('知乎账号身份核验回调缺失');
  if (!article.title || !article.content?.trim()) throw new Error('知乎原稿标题或正文缺失');
  const resume=job.payload?.zhihu_resume_draft;
  if(resume && (!/^\d+$/.test(String(resume.draft_id)) || resume.source_article_id!==Number(job.payload.source_article_id)
      || resume.source_content_sha256!==job.payload.source_content_sha256)) throw new Error('知乎续接草稿绑定变化');
  const pendingBodyResume=assertZhihuPendingBodyResume(job,resume),preparedResume=assertZhihuPreparedResume(job,resume),bodyImageResume=assertZhihuBodyImageResume(job,resume);
  job.preserveTaskPageOnPublicationFailure=true;
  const editorURL=resume?`https://zhuanlan.zhihu.com/p/${resume.draft_id}/edit`:'https://zhuanlan.zhihu.com/write';
  if(!resume||!await page.evaluateFunction(url=>location.href===url,editorURL))await page.send('Page.navigate',{url:editorURL});
  const ready = await waitRead(() => page.evaluateFunction(() => Boolean(document.querySelector('.public-DraftEditor-content'))), Boolean);
  if (!ready) throw new Error('知乎编辑器未就绪；请检查登录或安全验证');
  if(pendingBodyResume){
    const readEmpty=()=>page.evaluateFunction(({url,title})=>{const root=document.querySelector('.public-DraftEditor-content');return location.href===url
      &&document.querySelector('textarea[placeholder*="请输入标题"]')?.value===title&&document.querySelectorAll('.public-DraftEditor-content').length===1
      &&!!root&&!root.textContent.replace(/[\s\u200b]/g,'')&&!root.querySelector('img,figure,table')
      &&/草稿/.test(document.body.innerText.slice(-500))&&![...document.querySelectorAll('button')].some(b=>b.innerText.trim()==='更新')&&!document.querySelector('iframe[src*="captcha"]');},
    {url:`https://zhuanlan.zhihu.com/p/${resume.draft_id}/edit`,title:article.title});
    const empty=await waitRead(readEmpty,Boolean,10000);
    if(!empty)throw new Error('知乎未完成阶段原草稿已变化，未上传或粘贴');
    await assertIdentity();
  }else if(preparedResume||bodyImageResume){if(!await page.evaluateFunction(title=>document.querySelector('textarea[placeholder*="请输入标题"]')?.value===title,article.title))throw new Error('知乎完整原稿标题变化，未覆盖');}
  else if (!await fillNativeInput(page,'textarea[placeholder*="请输入标题"]',article.title)) throw new Error('知乎原生标题写入失败');
  const inlineImage = importedInlineFile(job,article);
  if(resume && resume.inline_sha256!==inlineImage?.sha256)throw new Error('知乎续接原图摘要变化');
  let renderedContent = article.content;
  if (inlineImage) {
    if(!resume||pendingBodyResume){
      await prepareZhihuBodyImageInsertion(page);
      writeEvidence(evidenceDir,'zhihu-body-image-upload.json',{phase:'attach_intent',source_sha256:inlineImage.sha256,attach_calls:1,selection_ready:true});
      await page.uploadFiles([inlineImage.path],'input[type=file][accept^="image/webp"]');
    }
    let imageState;
    const images = await waitRead(async () => {imageState=await page.evaluateFunction(() => {
      const rows=[...document.querySelectorAll('.public-DraftEditor-content figure img')];
      rows.forEach(img=>{img.loading='eager';img.scrollIntoView({block:'center'});});
      return{raw_count:rows.length,images:rows.filter(img=>img.complete&&img.naturalWidth>100&&/(?:zhimg\.com|pic-private\.zhihu\.com)$/.test(new URL(img.src).hostname))
        .map(img=>({url:img.currentSrc||img.src,width:img.naturalWidth,height:img.naturalHeight})),states:rows.map(img=>({complete:img.complete,width:img.naturalWidth,height:img.naturalHeight,path:new URL(img.currentSrc||img.src).pathname}))};
    });return imageState.images;}, rows=>rows?.length===1&&imageState.raw_count===1);
    writeEvidence(evidenceDir,'zhihu-body-image-readback.json',{source_sha256:inlineImage.sha256,...imageState});
    if (images?.length !== 1 || imageState.raw_count!==1) throw new Error('知乎原生正文图未唯一加载，未提交');
    if(resume?.native_image_path_sha256&&crypto.createHash('sha256').update(new URL(images[0].url).pathname).digest('hex')!==resume.native_image_path_sha256)throw new Error('知乎续接原生正文图路径与已上传原图不一致');
    renderedContent = replaceInlineURL(article.content,inlineImage,images[0].url);
    writeEvidence(evidenceDir,'zhihu-inline-map.json',{source_url:inlineImage.source_url,source_sha256:inlineImage.sha256,native_url:images[0].url,verified:true,reused:Boolean(resume)});
  }
  const html = markdownHTML(renderedContent);
  const readBody=()=>readZhihuBodyState(page,html);
  let body=await readBody();
  if(norm(body.actual)!==norm(body.expected)){
    if(preparedResume||bodyImageResume&&resume.preserve_complete_body===true)throw new Error('知乎完整原稿正文变化，未重新粘贴或提交');
    const nativeSelection=await zhihuBodyTransferSelection(page,job,resume);
    try {
    // Native browser selection updates Draft's selection state; a DOM Range alone
    // leaves the editor's own selection stale. Reuse the already uploaded URL.
    await clearZhihuEditorForPaste(page,{emptyRetainedOnly:resume?.restore_empty_body_once===true});
    await pause(250);
    await page.evaluateFunction(()=>{const el=document.querySelector('.public-DraftEditor-content');el.focus();return document.execCommand('selectAll');});
    await pause(250);
    const pasted=await page.evaluateFunction(html=>{
      const el=document.querySelector('.public-DraftEditor-content');el.focus();
      const data=new DataTransfer();data.setData('text/html',html);
      data.setData('text/plain',new DOMParser().parseFromString(html,'text/html').body.textContent);
      el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));return true;
    },html);
    if(!pasted)throw new Error('知乎原生正文粘贴失败');
    body=await waitRead(readBody,result=>String(result?.actual||'').replace(/\s+/g,'')===String(result?.expected||'').replace(/\s+/g,''));
    } catch(error){
      const observed=await readZhihuNativeLayout(page).catch(()=>({unavailable:true}));
      writeEvidence(evidenceDir,'zhihu-layout.json',{stage:'body_transfer',expected:zhihuLayoutExpectation(html),observed,error:error.message});
      if(error.message==='知乎原生正文未完整清空，未粘贴或提交')writeEvidence(evidenceDir,'adapter-pre-submit-proof.json',{
        pre_submit_failure_verified:true,submit_count:0,user_id:Number(job.user_id),source_article_id:Number(job.payload.source_article_id),task_id:Number(job.record_id),
        job_id:Number(job.lease_job_id),account_id:Number(job.payload.publish_account_id),platform:'zhihu',body_sha256:crypto.createHash('sha256').update(article.content).digest('hex'),
        assets_sha256:job.payload.source_assets_sha256,error_message:error.message,body_paste_count:0});
      throw error;
    } finally {const restored=await nativeSelection.restore();writeEvidence(evidenceDir,'zhihu-body-selection.json',{tab_id:nativeSelection.tab_id,focus_requested:false,prior_active_tab_id:nativeSelection.prior_active_tab_id,...restored});}
  }
  if (norm(body?.actual) !== norm(body?.expected) || body?.title !== article.title) throw new Error('知乎正文或标题逐字回读不一致，未提交');
  const expectedLayout=zhihuLayoutExpectation(html),expectedTables=expectedLayout.tables,expectedCells=expectedLayout.cells;
  const layout = await waitRead(() => readZhihuNativeLayout(page),value=>value?.roots===1&&value?.tables===expectedTables&&value?.cells===expectedCells&&value?.images?.length===expectedLayout.images);
  writeEvidence(evidenceDir,'zhihu-layout.json',{expected:expectedLayout,observed:layout});
  if (layout.roots!==1||layout.tables!==expectedTables||layout.cells!==expectedCells||layout.images.length!==expectedLayout.images) throw new Error('知乎原文表格或正文图缺失，未提交');
  let statement=await page.evaluateFunction(()=>[...document.querySelectorAll('button')].some(n=>n.textContent.includes('包含 AI 辅助创作')));
  if(!statement){
    await clickText(page,'无声明');
    statement=await page.evaluateFunction(()=>{const rows=[...document.querySelectorAll('[role=option]')].filter(n=>n.textContent.trim()==='包含 AI 辅助创作 作者对内容负责');if(rows.length!==1)return false;rows[0].click();return true;});
  }
  if(!statement)throw new Error('知乎原生 AI 辅助创作声明未确认');
  if (article.imagePaths?.length) {
    await clickText(page,'发布设置');
    try {
      const already=resume&&(await readZhihuCoverState(page)).images.length===1;
      const zero=zeroJobPreparedBindings.get(job);if(zero){const urls=(await readZhihuCoverState(page)).images;if(urls.length!==1||crypto.createHash('sha256').update(new URL(urls[0]).pathname).digest('hex')!==zero.native_cover_path_sha256)throw Error('知乎原准备稿封面变化，未重新上传');}
      if(!already&&preparedResume)throw new Error('知乎完整原稿封面缺失，未重新上传或提交');
      if(!already)await page.uploadFiles([article.imagePaths[0]],'input.UploadPicture-input');
      const cover = await waitZhihuCover(page);
      writeEvidence(evidenceDir,'zhihu-cover.json',{loaded:cover.images?.length===1,...cover});
      if (cover.images?.length!==1) throw new Error('知乎封面原生上传未回读，未提交');
    } catch(error) {
      writeEvidence(evidenceDir,'zhihu-cover-failure.json',{error:error.message,observed:await readZhihuCoverState(page).catch(()=>({unavailable:true}))});
      await page.screenshot(path.join(evidenceDir,'zhihu-cover-failed.png')).catch(()=>{});
      throw error;
    }
  }
  if(!zeroJobPreparedBindings.has(job))await captureZhihuPreview(page,path.join(evidenceDir,'zhihu-ready.png'));
  writeEvidence(evidenceDir,'zhihu-ready.json',{title:article.title,body_match:true,body_sha256:crypto.createHash('sha256').update(article.content).digest('hex')});
  if (typeof assertIdentity === 'function') await assertIdentity();
  await job.beforeSubmit();
  const currentSubmitURL=await page.evaluateFunction(()=>location.href),submitDraftId=/^https:\/\/zhuanlan\.zhihu\.com\/p\/(\d+)\/edit(?:[?#]|$)/.exec(currentSubmitURL||'')?.[1]||resume?.draft_id;
  const {confirmedZhihuSubmitObservation,startZhihuSubmitNetwork}=require('./zhihu-submit-network');
  const submitObserver=submitDraftId?await startZhihuSubmitNetwork(page,evidenceDir,submitDraftId):null;
  writeEvidence(evidenceDir,'zhihu-submit-intent.json',{job_id:job.id,at:new Date().toISOString(),submit_count:0});
  // A lost acknowledgement can only be read back; it must never click again.
  const finalClick=()=>clickZhihuObservedPublishButton(page,{url:resume?editorURL:null,title:article.title,job,evidenceDir});
  job.preserveTaskPageOnPublicationFailure=true;
  let submitted;
  try { submitted = await submitOnceAndRead(finalClick, async () => {await submitObserver?.capture();const apiConfirmed=submitDraftId?confirmedZhihuSubmitObservation(submitObserver?.getObservation(),submitDraftId):null;const pageState=await page.evaluateFunction(() => ({url:location.href,text:document.body.innerText.slice(-6000),
    links:[...document.querySelectorAll('a[href]')].filter(a=>/zhuanlan\.zhihu\.com\/p\/\d+/.test(a.href)).map(a=>a.href)}));return {...pageState,api_confirmed:apiConfirmed};},
  value => isZhihuPublishedURL(value?.url || '') || /发布成功|已发布|审核中|审核通过/.test(value?.text || '') || Boolean(value?.api_confirmed?.confirmed), 90000);
  } catch(error){await submitObserver?.capture();await submitObserver?.stop();throw error;} finally {
    // The observed DOM button is already bound to this exact saved draft.
    // No upload, tab selection, ownership adoption or active-tab restoration
    // belongs between the durable intent and this one final DOM event.
    writeEvidence(evidenceDir,'zhihu-submit-selection.json',{tab_id:page.tabId,selected:false,restored:false,focus_requested:false,reason:'native_dom_final_requires_no_tab_selection'});
  }
  if (submitted.notClicked) {await submitObserver?.stop();throw new Error('知乎发布按钮不唯一或不可用，未提交');}
  const receipt = submitted.receipt;
  const apiConfirmed = receipt?.api_confirmed || (submitDraftId ? confirmedZhihuSubmitObservation(submitObserver?.getObservation(), submitDraftId) : null);
  const domUrl = isZhihuPublishedURL(receipt?.url||'')?receipt.url:'';
  const url = domUrl || (apiConfirmed?.url && isZhihuPublishedURL(apiConfirmed.url) ? apiConfirmed.url : '');
  const confirmed = Boolean(url || /发布成功|已发布|审核中/.test(receipt?.text || '') || apiConfirmed?.confirmed);
  if(!confirmed){
    const network=await page.bridgeCommand('network',{cmd:'list',limit:200},10000).catch(()=>null);
    if(network?.requests)writeEvidence(evidenceDir,'zhihu-submit-network.json',network.requests.filter(n=>/publish|articles|draft|captcha|verify/.test(n.url||'')).map(n=>({requestId:n.requestId,method:n.method,path:(()=>{try{return new URL(n.url).pathname}catch{return ''}})(),status:n.status,failed:n.failed,finishedAt:n.finishedAt})));
    await page.screenshot(path.join(evidenceDir,'zhihu-after-submit.png')).catch(()=>{});
    await submitObserver?.capture();
  }
  await submitObserver?.stop();
  if(confirmed)job.preserveTaskPageOnPublicationFailure=false;
  const output = {success:confirmed,status:confirmed?'submitted':'submission_unknown',platform:'知乎',publishURL:url,publishUrl:url,
    management_url:receipt?.url || '',submit_count:1,no_resubmit:true,submission_uncertain:!confirmed,
    api_confirmed:Boolean(apiConfirmed?.confirmed),
    message:confirmed?'知乎已提交，公开状态待核验':'知乎已点击一次投稿，回执待核验',evidenceDir};
  writeEvidence(evidenceDir,'zhihu-result.json',{...output,readback:receipt});
  return output;
}

module.exports = {zhihuBodyTransferSelection,assertZhihuEmptyBodyProof,assertZhihuCompleteBodyProof,clickZhihuObservedPublishButton,publishZhihuPreparedArticle,readZhihuBodyState,captureZhihuPreview,assertZhihuBodyImageResume,assertZhihuPreparedResume,assertZhihuPendingBodyResume,prepareZhihuBodyImageInsertion,readZhihuCoverState,waitZhihuCover,clearZhihuEditorForPaste,zhihuLayoutExpectation,isZhihuPublishedURL,publishZhihuArticle, markdownHTML, fillNativeInput, clickText, waitRead, writeEvidence, requireFormalSubmit, pause,submitOnceAndRead,importedInlineFile,replaceInlineURL};
