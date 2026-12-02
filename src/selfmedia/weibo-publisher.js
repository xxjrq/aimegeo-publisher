'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {beginBackgroundVideoRendering}=require('../background-video-rendering');
const {markdownHTML,fillNativeInput,waitRead,pause,writeEvidence,requireFormalSubmit,submitOnceAndRead,importedInlineFile,replaceInlineURL}=require('./zhihu-publisher');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function readImageDimensions(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<24)return null;
 // PNG IHDR
 if(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&bytes.subarray(12,16).toString('ascii')==='IHDR'){
  return{width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};
 }
 // GIF87a / GIF89a
 if(bytes.subarray(0,6).toString('ascii')==='GIF87a'||bytes.subarray(0,6).toString('ascii')==='GIF89a'){
  return{width:bytes.readUInt16LE(6),height:bytes.readUInt16LE(8)};
 }
 // JPEG SOF0/SOF2
 if(bytes[0]===0xff&&bytes[1]===0xd8){
  let offset=2;
  while(offset+8<bytes.length){
   if(bytes[offset]!==0xff){offset++;continue;}
   const marker=bytes[offset+1];
   if(marker>=0xc0&&marker<=0xc3&&offset+9<bytes.length){
    return{width:bytes.readUInt16BE(offset+7),height:bytes.readUInt16BE(offset+5)};
   }
   const segLen=bytes.readUInt16BE(offset+2);
   if(segLen<2)break;
   offset+=2+segLen;
  }
 }
 return null;
}
const norm=value=>String(value||'').replace(/[\s\u200b]/g,'');
const editorSelector='.tiptap.ProseMirror[contenteditable="true"]';
const imageTool='.svg-icon-wrapper:has(path[d^="M18 4C18.6 4 19 4.4"])';
const fail=code=>Object.assign(new Error(code),{code});
function isWeiboArticleURL(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&u.hostname==='weibo.com'&&u.pathname==='/ttarticle/p/show'&&/^230940\d+$/.test(u.searchParams.get('id')||'');}catch{return false;}}
function weiboDraftId(url){try{const u=new URL(url);return u.protocol==='https:'&&u.hostname==='card.weibo.com'&&u.pathname==='/article/v5/editor'?/^#\/draft\/(\d+)$/.exec(u.hash)?.[1]||'':'';}catch{return '';}}
function isWeiboNewDraftReady(state,previousDraft=''){
 return Boolean(weiboDraftId(state.url)&&weiboDraftId(state.url)!==previousDraft&&state.roots===1&&state.title_inputs===1
  &&!state.security&&!state.title&&!norm(state.body)&&!state.images.length&&!state.covers.length&&!state.dialogs.length);
}
function weiboMarkdownHTML(content){
  // The observed Weibo table extension renders a figure and parses its table
  // as a bounded contentElement. A bare table can absorb following blocks.
  return markdownHTML(content).replace(/<table><tbody>([\s\S]*?)<\/tbody><\/table>/g,(_,rows)=>'<figure class="table weibo_editor_table" data-type="table"><table><tbody>'+rows.replace(/<(th|td)>([\s\S]*?)<\/\1>/g,(_m,tag,value)=>`<${tag}><p>${value}</p></${tag}>`)+'</tbody></table></figure>');
}
// Reobserve only these pure reads on the same page after its debugger context
// disconnects. Mutations and their acknowledgements never enter this helper.
async function readWeiboSamePage(page,read){
 try{return await read();}
 catch(error){
  if(page.abortSignal?.aborted||!/Browser connection closed|Execution context.*destroyed|Cannot find context|Inspected target navigated|Frame.*removed|Target closed/.test(error.message||''))throw error;
  return read();
 }
}
// Inspect native authentication controls, never words inside the article being published.
function snapshotWeiboSecurity(){
 const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
 const panels=[...document.querySelectorAll('[role="dialog"],[role="alert"],.n-message__content,.n-notification-main__content,[class*="captcha"],[class*="geetest"]')].filter(n=>!n.closest('.tiptap.ProseMirror')&&visible(n));
 const nativePrompt=panels.some(n=>/请先登录|登录后使用|安全验证|验证码|账号验证/.test(n.innerText||n.textContent||''));
 const password=[...document.querySelectorAll('input[type="password"]')].some(n=>!n.closest('.tiptap.ProseMirror')&&visible(n));
 const captcha=[...document.querySelectorAll('iframe[src*="captcha"],iframe[src*="geetest"]')].some(visible);
 return nativePrompt||password||captcha;
}
function withWeiboSecuritySnapshot(read){
 // Compose only fixed, local functions; article data remains a separate serialized argument.
 return new Function('input',`return (${read.toString()})({...input,security:(${snapshotWeiboSecurity.toString()})()});`);
}
async function assertWeiboEditorIdentity(page,{userId,nickname}={}, {timeoutMs=12000}={}){
  if(!/^\d+$/.test(String(userId||''))||!nickname)throw fail('weibo_expected_identity_required');
  const expectedURL=`https://weibo.com/u/${userId}`;
  const readIdentity=()=>readWeiboSamePage(page,()=>page.evaluateFunction(withWeiboSecuritySnapshot(({security})=>({url:location.href,uid:window.$CONFIG?.uid==null?'':String(window.$CONFIG.uid),accounts:[...document.querySelectorAll('a[href]')].filter(n=>/^https:\/\/weibo\.com\/u\/\d+$/.test(n.href)).map(n=>({url:n.href,nickname:n.textContent.trim()})),security}))));
  const identity=await waitRead(async()=>{
    if(page.abortSignal?.aborted)throw fail('weibo_editor_identity_unconfirmed');
    const current=await readIdentity(),url=new URL(current.url),accounts=current.accounts.filter(account=>account.nickname);
    if(url.origin!=='https://card.weibo.com'||url.pathname!=='/article/v5/editor'||current.security
      ||(current.uid&&current.uid!==String(userId))||accounts.length>1
      ||(accounts.length===1&&(accounts[0].url!==expectedURL||accounts[0].nickname!==nickname)))throw fail('weibo_editor_identity_unconfirmed');
    return accounts.length===1?current:null;
  },Boolean,timeoutMs);
  if(!identity)throw fail('weibo_editor_identity_unconfirmed');
  return{platform_user_id:String(userId),nickname,profile_url:expectedURL,public_current_uid:identity.uid||null};
}
async function readWeiboEditorState(page,html=''){
  return readWeiboSamePage(page,()=>page.evaluateFunction(withWeiboSecuritySnapshot(({html,selector,security})=>{
    const root=document.querySelector(selector),expected=new DOMParser().parseFromString(html,'text/html').body;
    const clean=node=>{const clone=node.cloneNode(true),ui='[contenteditable=false],.wb-image-btn,.wb-table-content__wrapper__control';if(clone.matches?.(ui)){clone.textContent='';return clone;}clone.querySelectorAll(ui).forEach(n=>n.remove());return clone;};
    const content=root?clean(root):null,image=n=>({url:n.currentSrc||n.src,loaded:n.complete&&n.naturalWidth>0,width:n.naturalWidth,height:n.naturalHeight});
    const rowTexts=node=>[...node.querySelectorAll('table')].map(t=>[...t.rows].map(r=>[...r.cells].map(c=>clean(c).textContent)));
    const tails=node=>[...node.querySelectorAll('table')].map(table=>{let block=table;while(block.parentElement&&block.parentElement!==node)block=block.parentElement;let text='';for(let n=block.nextElementSibling;n;n=n.nextElementSibling)text+=clean(n).textContent;return text;});
    const cover=[...document.querySelectorAll('label')].filter(n=>n.textContent.trim()==='设置封面');
    const fan=[...document.querySelectorAll('[role=checkbox]')].filter(n=>n.parentElement.textContent.includes('仅粉丝阅读全文'));
    const visible=n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(n).visibility!=='hidden'&&!n.closest('[class*="transition-leave-active"]');};
    return{url:location.href,ready_state:document.readyState,title_inputs:document.querySelectorAll('textarea[placeholder="请输入标题"]').length,title:document.querySelector('textarea[placeholder="请输入标题"]')?.value||'',summary:document.querySelector('textarea[placeholder="导语（选填）"]')?.value||'',roots:document.querySelectorAll(selector).length,body:content?.textContent||'',expected:expected.textContent,tables:root?.querySelectorAll('table').length||0,cells:root?.querySelectorAll('th,td').length||0,expected_tables:expected.querySelectorAll('table').length,expected_cells:expected.querySelectorAll('th,td').length,table_rows:root?rowTexts(root):[],expected_table_rows:rowTexts(expected),table_tails:root?tails(root):[],expected_table_tails:tails(expected),images:[...(root?.querySelectorAll('img')||[])].filter(n=>!n.classList.contains('ProseMirror-separator')&&/^(https?:|blob:)/.test(n.getAttribute('src')||'')).map(image),covers:cover.length===1?[...cover[0].parentElement.querySelectorAll('.cover-preview > img.cover-img[alt="封面"]')].map(image):[],fan_only:fan.length===1?fan[0].getAttribute('aria-checked'):null,dialogs:[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')].filter(visible).map(n=>({text:n.innerText.slice(0,500),buttons:[...n.querySelectorAll('button')].filter(visible).map(b=>({text:b.textContent.trim(),disabled:b.disabled}))})),buttons:[...document.querySelectorAll('button')].filter(visible).map(b=>({text:b.textContent.trim(),disabled:b.disabled})),security};
  }),{html,selector:editorSelector}));
}
async function clickWeiboControl(page,text,{dialog=false,timeout=10000}={}){
  const readTarget=()=>page.evaluateFunction(({text,dialog})=>{const visible=n=>n.getBoundingClientRect().width>0&&getComputedStyle(n).visibility!=='hidden'&&!n.closest('[class*="transition-leave-active"]');const dialogs=[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')].filter(visible),root=dialog?dialogs.at(-1):document;const nodes=[...(root?.querySelectorAll('button')||[])].filter(n=>n.textContent.trim()===text&&visible(n));if(nodes.length!==1)return{matches:nodes.length,enabled:false};if(nodes[0].disabled)return{matches:1,enabled:false};nodes[0].setAttribute('data-aigeo-weibo-control','true');return{matches:1,enabled:true};},{text,dialog});
  const target=await waitRead(readTarget,s=>s.matches===1&&s.enabled,timeout);
  if(target.matches!==1||!target.enabled)throw Object.assign(fail('weibo_native_control_unconfirmed'),{target_text:text,matches:Number(target.matches)||0,enabled:Boolean(target.enabled)});
  try{return await page.bridgeCommand('click',{selector:'button[data-aigeo-weibo-control="true"]',mode:'dom'},15000);}
  finally{await page.evaluateFunction(()=>document.querySelectorAll('[data-aigeo-weibo-control]').forEach(n=>n.removeAttribute('data-aigeo-weibo-control'))).catch(()=>{});}
}
async function clickWeiboImageTool(page,{timeout=10000,evidenceDir}={}){
 const readTarget=()=>page.evaluateFunction(selector=>{const nodes=[...document.querySelectorAll(selector)],candidates=nodes.map(n=>{const r=n.getBoundingClientRect(),style=getComputedStyle(n);return{visible:r.width>0&&r.height>0&&style.visibility!=='hidden'&&style.visibility!=='collapse'&&!n.closest('[class*="transition-leave-active"]'),enabled:!n.disabled&&!n.closest('[disabled],[aria-disabled="true"]')&&style.pointerEvents!=='none',width:r.width,height:r.height};}),visible=nodes.filter((_n,i)=>candidates[i].visible);if(visible.length===1&&candidates[nodes.indexOf(visible[0])].enabled)visible[0].setAttribute('data-aigeo-weibo-image-tool','true');return{matches:nodes.length,visible_matches:visible.length,enabled:visible.length===1&&candidates[nodes.indexOf(visible[0])].enabled,candidates};},imageTool);
 const target=await waitRead(readTarget,s=>s.visible_matches===1&&s.enabled,timeout);
 if(evidenceDir)writeEvidence(evidenceDir,'weibo-image-tool-readback.json',target);
 if(target.visible_matches!==1||!target.enabled)throw Object.assign(fail('weibo_native_image_tool_unconfirmed'),target);
 try{return await page.bridgeCommand('click',{selector:'[data-aigeo-weibo-image-tool="true"]',mode:'dom'},15000);}
 finally{await page.evaluateFunction(()=>document.querySelectorAll('[data-aigeo-weibo-image-tool]').forEach(n=>n.removeAttribute('data-aigeo-weibo-image-tool'))).catch(()=>{});}
}
async function readWeiboLibrary(page){return page.evaluateFunction(()=>{const d=[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')].at(-1),images=[...(d?.querySelectorAll('img')||[])];images.forEach(n=>{n.loading='eager';n.scrollIntoView({block:'nearest'});});return{text:d?.innerText||'',images:images.map(n=>({url:n.currentSrc||n.src,width:n.naturalWidth,height:n.naturalHeight,loaded:n.complete&&n.naturalWidth>100,selected:n.closest('.image-item')?.classList.contains('is-selected')===true})),selection_action_enabled:[...(d?.querySelectorAll('button')||[])].filter(n=>['插入','下一步'].includes(n.textContent.trim())&&!n.disabled).length===1,inputs:d?.querySelectorAll('input[type=file]').length||0};});}
async function refreshWeiboLibrary(page,{evidenceDir,beginRendering=beginBackgroundVideoRendering}={}){
 let release;
 try{
 const read=()=>page.evaluateFunction(()=>{const d=[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')].at(-1);return{entering:Boolean(d&&/transition-enter/.test(d.className)),document_has_focus:document.hasFocus()};});
 const initial=await read();
 if(initial.entering&&!initial.document_has_focus){release=await beginRendering(page);const ready=await waitRead(read,s=>!s.entering,5000);if(ready.entering)throw fail('weibo_native_library_render_unconfirmed');}
 const marked=await page.evaluateFunction(()=>{const d=[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')].at(-1),nodes=d?.querySelectorAll('i[role=img]:has(path[d^="M320 146s"])');if(nodes?.length!==1)return false;nodes[0].setAttribute('data-aigeo-weibo-refresh','true');return true;});
 if(!marked)throw fail('weibo_native_library_refresh_missing');
 try{await page.bridgeCommand('click',{selector:'[data-aigeo-weibo-refresh="true"]',mode:'native'},15000);}finally{await page.evaluateFunction(()=>document.querySelectorAll('[data-aigeo-weibo-refresh]').forEach(n=>n.removeAttribute('data-aigeo-weibo-refresh'))).catch(()=>{});}
 }finally{if(release)await release();}
}
function isWeiboImagePID(value,pid){try{const u=new URL(value);return /^\w+$/.test(pid)&&u.protocol==='https:'&&!u.username&&!u.password&&/^[a-z0-9-]+\.sinaimg\.cn$/i.test(u.hostname)&&new RegExp('/'+pid+'\\.(?:png|jpe?g|gif|bmp|heic)$','i').test(u.pathname);}catch{return false;}}
async function selectWeiboLibraryImage(page,image){
 if(!image.loaded||!/^https:\/\/[^/]+\.sinaimg\.cn\//.test(image.url))throw fail('weibo_uploaded_image_unconfirmed');
 // Invoke this observed native DOM handler once. A background modal may still
 // be entering at half scale, so a coordinate ACK does not prove selection.
 const clickUnselected=()=>page.evaluateFunction(url=>{const d=[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')].at(-1),images=[...(d?.querySelectorAll('img')||[])].filter(n=>(n.currentSrc||n.src)===url);if(images.length!==1)return false;const tile=images[0].closest('.image-item');if(!tile)return false;if(!tile.classList.contains('is-selected'))tile.click();return true;},image.url);
 const found=await clickUnselected();
 if(!found)throw fail('weibo_native_library_tile_unconfirmed');
 const isSelected=s=>s.images.filter(i=>i.selected).length===1&&s.images.some(i=>i.url===image.url&&i.loaded&&i.selected)&&s.selection_action_enabled;
 let selected=await waitRead(()=>readWeiboLibrary(page),isSelected,2000).catch(()=>null);
 if(!selected||!isSelected(selected)){
  await clickUnselected().catch(()=>false);
  selected=await waitRead(()=>readWeiboLibrary(page),isSelected,8000);
 }
 if(!isSelected(selected))throw fail('weibo_native_library_selection_unconfirmed');
}
function parseWeiboUploadResponse(body){
 // The native uploader sometimes wraps its JSON in this legacy iframe
 // response. Strip only that observed fixed preamble; never evaluate it or
 // search arbitrary HTML for a success-looking JSON object.
 const prefix=/^\s*<meta http-equiv="Content-Type" content="text\/html; charset=utf-8"\s*\/>\s*<script type="text\/javascript">document\.domain="sina\.com\.cn";<\/script>\s*/;
 return JSON.parse(String(body).replace(prefix,''));
}
async function readWeiboAcceptedUpload(page,sourceSHA,since){
 const net=await page.bridgeCommand('network',{cmd:'list',limit:200},10000),rows=net.requests||[];
 const relevant=rows.filter(r=>Date.parse(r.startedAt)>=since),posts=relevant.filter(r=>r.method==='POST'&&new URL(r.url).hostname==='picupload.weibo.com'&&new URL(r.url).pathname==='/interface/pic_upload.php'&&r.status===200);
 if(posts.length!==1)throw fail('weibo_upload_native_success_unconfirmed');
 const body=async r=>{const value=await page.send('Network.getResponseBody',{requestId:r.requestId});if(value.base64Encoded)throw fail('weibo_upload_response_unreadable');return parseWeiboUploadResponse(value.body);};
 const upload=await body(posts[0]),registrations=relevant.filter(r=>r.method==='POST'&&new URL(r.url).hostname==='card.weibo.com'&&new URL(r.url).pathname==='/article/v5/aj/editor/plugins/uploadpic'&&r.status===200&&Date.parse(r.startedAt)>=Date.parse(posts[0].startedAt));
 const pics=Object.values(upload.data?.pics||{});if(upload.code!=='A00006'||pics.length!==1||pics[0].ret!==1||!/^\w+$/.test(pics[0].pid)||registrations.length!==1)throw fail('weibo_upload_native_success_unconfirmed');
 const registration=await body(registrations[0]);if(registration.code!==100000)throw fail('weibo_upload_registration_unconfirmed');
 let blob;
 for(const r of relevant.filter(r=>r.url.startsWith('blob:https://card.weibo.com/')&&r.method==='GET').slice(-4)){
  try{const response=await page.send('Network.getResponseBody',{requestId:r.requestId}),bytes=Buffer.from(response.body,response.base64Encoded?'base64':'utf8');if(hash(bytes)===sourceSHA)blob={sha256:sourceSHA,bytes:bytes.length,request_id:r.requestId};
   else{ // The Bridge recorder bounds response bodies. Hash the same observed
    // page-owned blob in the browser instead of trusting truncated bytes.
    const digest=await page.evaluateFunction(async url=>{const response=await fetch(url),bytes=await response.arrayBuffer(),hash=await crypto.subtle.digest('SHA-256',bytes);return{ok:response.ok,bytes:bytes.byteLength,sha256:[...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('')};},r.url);
    if(digest.ok&&digest.sha256===sourceSHA)blob={sha256:sourceSHA,bytes:digest.bytes,request_id:r.requestId,method:'browser_fetch_existing_blob_crypto_sha256'};
   }
  }catch{}
 }
 if(!blob)throw fail('weibo_upload_source_blob_unconfirmed');
 return{source:'weibo_native_upload_readback',verified:true,source_sha256:sourceSHA,source_blob_sha256:blob.sha256,pid:pics[0].pid,native_upload:{request_id:posts[0].requestId,http_status:200,code:upload.code,ret:1},native_registration:{request_id:registrations[0].requestId,http_status:200,code:registration.code},source_blob:blob};
}
function weiboDimsMatch(img,dims){
 if(!dims||!dims.width||!dims.height)return true;
 if(!img||!(img.width>0)||!(img.height>0))return false;
 if(img.width===dims.width&&img.height===dims.height)return true;
 return img.width<=dims.width&&img.height<=dims.height&&Math.abs((img.width/img.height)-(dims.width/dims.height))<=0.02;
}
async function uploadWeiboLibraryImage(page,file,directory,role){
 const before=await readWeiboLibrary(page);if(!before.text.includes('图片库')||before.inputs!==1)throw fail('weibo_native_image_library_required');
 const bytes=fs.readFileSync(file),sourceSHA=hash(bytes),dims=readImageDimensions(bytes),extension=path.extname(file).toLowerCase(),mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.bmp':'image/bmp','.heic':'image/heic'}[extension];
 const input=await page.evaluateFunction(({extension,mime})=>{const dialogs=[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')].filter(n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(n).visibility!=='hidden';}),d=dialogs.at(-1),inputs=[...(d?.querySelectorAll('input[type=file]')||[])],n=inputs.length===1?inputs[0]:null,accept=(n?.accept||'').toLowerCase().split(',').map(s=>s.trim()).filter(Boolean),state={dialogs:dialogs.length,library:Boolean(d?.innerText.includes('图片库')),inputs:inputs.length,type:n?.type||'',accept:n?.accept||'',connected:n?.isConnected===true,disabled:!n||n.disabled||Boolean(n.closest('[disabled],[aria-disabled="true"]')),accepts_source:accept.length===0||accept.includes(extension)||Boolean(mime&&(accept.includes(mime)||accept.includes('image/*')))};state.ready=state.library&&state.inputs===1&&state.type==='file'&&state.connected&&!state.disabled&&state.accepts_source;if(state.ready)n.setAttribute('data-aigeo-weibo-upload-input','true');return state;},{extension,mime});
 writeEvidence(directory,`weibo-${role}-upload-input.json`,input);if(!input.ready)throw Object.assign(fail('weibo_native_upload_input_unconfirmed'),{input});
 const since=Date.now();writeEvidence(directory,`weibo-${role}-upload-intent.json`,{sha256:sourceSHA,bytes:bytes.length,attach_count:1,mode:'existing_native_file_input'});
 let accepted,reconciledLibraryImage=null;
 try{await page.bridgeCommand('upload',{selector:'[role="dialog"] input[type="file"][data-aigeo-weibo-upload-input="true"]',files:[file],timeoutMs:10000},15000);}
 catch(error){
  if(!/^File selection changed: expected 1 files, selected 0$/.test(error.message||''))throw error;
  try{accepted=await waitRead(async()=>{try{return await readWeiboAcceptedUpload(page,sourceSHA,since);}catch{return null;}},Boolean,6000);}catch{accepted=null;}
  if(!accepted){
   await refreshWeiboLibrary(page,{evidenceDir:directory}).catch(()=>{});
   const isValidWeiboImg=i=>i.loaded&&/^https:\/\/[^/]+\.sinaimg\.cn\//.test(i.url);
   const pickAddedFromLibrary=s=>{
    const addedByDiff=(s?.images||[]).filter(i=>!before.images.some(p=>p.url===i.url)&&isValidWeiboImg(i));
    if(addedByDiff.length===1)return addedByDiff[0];
    if(addedByDiff.length>1&&dims){
     const dimMatch=addedByDiff.find(i=>weiboDimsMatch(i,dims));
     if(dimMatch)return dimMatch;
    }
    return null;
   };
   const pickTopFromLibrary=s=>{
    const top=(s?.images||[])[0];
    if(top&&isValidWeiboImg(top)&&weiboDimsMatch(top,dims))return top;
    return null;
   };
   const addedState=await waitRead(()=>readWeiboLibrary(page),s=>Boolean(pickAddedFromLibrary(s)),6000).catch(()=>null);
   reconciledLibraryImage=pickAddedFromLibrary(addedState);
   if(!reconciledLibraryImage){
    const fallbackState=addedState||await readWeiboLibrary(page).catch(()=>null);
    reconciledLibraryImage=pickTopFromLibrary(fallbackState);
   }
   if(!reconciledLibraryImage){
    writeEvidence(directory,`weibo-${role}-selection-failed.json`,{message:error.message,readback_error:'weibo_upload_native_success_unconfirmed',library:await readWeiboLibrary(page),no_reupload:true});
    throw fail('weibo_upload_outcome_readback_only');
   }
   writeEvidence(directory,`weibo-${role}-selection-reconciled-by-library.json`,{message:error.message,image:reconciledLibraryImage,expected_dimensions:dims,no_reupload:true});
  }else{
   writeEvidence(directory,`weibo-${role}-selection-reconciled.json`,{message:error.message,...accepted,no_reupload:true});
  }
 }finally{await page.evaluateFunction(()=>document.querySelectorAll('[data-aigeo-weibo-upload-input]').forEach(n=>n.removeAttribute('data-aigeo-weibo-upload-input'))).catch(()=>{});}
 if(reconciledLibraryImage){
  await selectWeiboLibraryImage(page,reconciledLibraryImage);
  writeEvidence(directory,`weibo-${role}-upload-received.json`,{source_sha256:sourceSHA,image:reconciledLibraryImage,reconciled_by_library:true});
  return reconciledLibraryImage;
 }
 const matches=i=>accepted?isWeiboImagePID(i.url,accepted.pid):!before.images.some(p=>p.url===i.url);
 let after=await readWeiboLibrary(page);if(!after.images.some(matches))await refreshWeiboLibrary(page,{evidenceDir:directory});
 after=await waitRead(()=>readWeiboLibrary(page),s=>s.images.filter(i=>matches(i)&&i.loaded).length===1,30000);const added=after.images.filter(i=>matches(i)&&i.loaded);
 writeEvidence(directory,`weibo-${role}-upload-library-readback.json`,{accepted_pid:accepted?.pid||null,matches:added.length,before:before.images,after:after.images});
 if(added.length!==1)throw fail('weibo_uploaded_image_unconfirmed');
 const image=added[0];await selectWeiboLibraryImage(page,image);writeEvidence(directory,`weibo-${role}-upload-received.json`,{source_sha256:sourceSHA,image,...(accepted||{})});return image;
}
function assertWeiboPreparedBodyTarget(job,target){
 const p=job.payload||{},r=p.weibo_body_prepared_resume;
 if(!r||!Number.isSafeInteger(r.previous_job_id)||r.previous_job_id<=0||!Number.isSafeInteger(Number(job.lease_job_id))||Number(job.lease_job_id)<=r.previous_job_id||r.task_id!==Number(job.record_id)||r.source_article_id!==Number(p.source_article_id)||r.account_id!==Number(p.publish_account_id)||r.platform_user_id!==p.platform_user_id||!r.platform_user_id||r.body_sha256!==p.source_content_sha256||r.assets_sha256!==p.source_assets_sha256||!/^\d+$/.test(r.draft_id||'')||String(p.weibo_native_draft_id)!==r.draft_id||![r.tab_id,r.group_id,r.task_id,r.source_article_id,r.account_id].every(n=>Number.isSafeInteger(n)&&n>0)||!/^aigeo-weibo-resume[0-9]+$/.test(r.session||'')||!path.isAbsolute(r.original_evidence_dir||'')||path.basename(r.original_evidence_dir)!==`weibo-geo-publication-job-${r.previous_job_id}`||['weibo_native_resume','weibo_empty_draft_resume','weibo_prepared_resume','weibo_body_layout_resume','weibo_body_format_resume','weibo_replace_owned_draft'].some(k=>p[k]))throw fail('weibo_prepared_body_scope_changed');
 if(target&&(Number(target.id)!==r.tab_id||Number(target.groupId)!==r.group_id||target.url!==`https://card.weibo.com/article/v5/editor#/draft/${r.draft_id}`))throw fail('weibo_prepared_body_target_changed');return r;
}
function assertWeiboPreparedBodyResume(job,bound,state){
 const r=assertWeiboPreparedBodyTarget(job),dir=r.original_evidence_dir,stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw fail('weibo_resume_receipt_unsafe');
 if(['weibo-submit-intent.json','weibo-result.json','weibo-cover-upload-intent.json'].some(n=>fs.existsSync(path.join(dir,n))))throw fail('weibo_existing_submission_readback_only');
 const read=name=>{const file=path.join(dir,name),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink())throw fail('weibo_resume_receipt_unsafe');return JSON.parse(fs.readFileSync(file,'utf8'));},old=read('weibo-source-binding.json'),proof=read('weibo-inline-upload-received.json'),map=read('weibo-inline-map.json'),selection=read('weibo-controlled-selection.json');
 if(['source_article_id','task_id','body_source_sha256','title','cover_source_sha256','inline_source_sha256'].some(k=>old[k]!==bound[k]||map[k]!==bound[k])||old.job_id!==r.previous_job_id||old.draft_id!==r.draft_id||map.job_id!==old.job_id||map.draft_id!==old.draft_id||proof.verified!==true||proof.source!=='weibo_native_upload_readback'||proof.source_sha256!==bound.inline_source_sha256||proof.source_blob_sha256!==bound.inline_source_sha256||proof.source_blob?.sha256!==bound.inline_source_sha256||!(proof.source_blob.bytes>0)||proof.native_upload?.http_status!==200||proof.native_upload.code!=='A00006'||proof.native_upload.ret!==1||proof.native_registration?.http_status!==200||proof.native_registration.code!==100000||!proof.image?.loaded||!isWeiboImagePID(proof.image.url,proof.pid)||map.native_url!==proof.image.url||typeof map.source_url!=='string'||selection.task_tab_id!==r.tab_id||selection.full_selection_confirmed!==true||selection.html_paste_count!==1||selection.clipboard_rich_html!==true)throw fail('weibo_prepared_body_proof_changed');
 if(state){assertWeiboBody(state,bound.title);if(weiboDraftId(state.url)!==r.draft_id||state.images[0].url!==proof.image.url||state.covers.length||state.dialogs.length>1||state.dialogs.some(d=>!d.text.includes('正文图片')&&!d.text.includes('图片库')))throw fail('weibo_prepared_body_native_changed');}
 return{...proof,previous_job_id:r.previous_job_id,source_url:map.source_url,no_repaste:true};
}
async function openWeiboCoverLibrary(page,{evidenceDir}={}){
 const evidence={reason:'native_cover_dialog_render',window_focus_requested:false,selection_requested:false};
 const read=()=>page.evaluateFunction(()=>{const dialogs=[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')],d=dialogs.at(-1);return{dialogs:dialogs.length,text:d?.innerText||'',entering:Boolean(d&&/transition-enter/.test(d.className)),document_has_focus:document.hasFocus(),inputs:d?.querySelectorAll('input[type=file]').length||0,cover_empty:document.querySelectorAll('.cover-empty').length};});
 const timeout=e=>/^(?:Easy WebBridge 请求超时|Command timed out after 15000ms)$/.test(e.message||'');
 try{
  let state=await read();evidence.initial=state;if(state.dialogs>1||state.dialogs&&!/正文图片|图片库/.test(state.text))throw fail('weibo_cover_dialog_changed');
  if(!state.dialogs){if(state.cover_empty!==1)throw fail('weibo_empty_cover_required');evidence.open_click_count=1;try{await page.evaluateFunction(()=>document.querySelector('.cover-empty').click());}catch(error){if(!timeout(error))throw error;evidence.open_response_error=error.message;state=await read();if(state.dialogs!==1||!/正文图片|图片库/.test(state.text))throw error;}}
  state=await read();
  // Native controls, not an optional background capture, establish readiness.
  // The platform's entering class may persist on an inactive tab; never edit it.
  evidence.background_paint_count=0;
  state=await waitRead(read,s=>s.dialogs===1,5000);if(state.dialogs!==1)throw fail('weibo_cover_dialog_render_unconfirmed');
  if(state.inputs!==1){evidence.library_tab_click_count=1;try{if(!await page.evaluateFunction(()=>{const d=[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')].at(-1),tabs=[...(d?.querySelectorAll('.n-tabs-tab')||[])].filter(n=>n.textContent.trim()==='图片库');if(tabs.length!==1)return false;tabs[0].click();return true;}))throw fail('weibo_cover_library_unconfirmed');}catch(error){if(!timeout(error))throw error;evidence.library_response_error=error.message;state=await read();if(state.inputs!==1)throw error;}}
  state=await waitRead(read,s=>s.dialogs===1&&s.inputs===1,5000);evidence.ready=state;if(state.dialogs!==1||state.inputs!==1)throw fail('weibo_cover_library_unconfirmed');return state;
 }finally{writeEvidence(evidenceDir,'weibo-cover-library-readback.json',evidence);}
}
const weiboResumeBoundKeys=['source_article_id','task_id','body_source_sha256','title','cover_source_sha256','inline_source_sha256'];
// Every Weibo resume record must carry its own task, source, account, author and
// content binding. Records missing these fields are refused, never guessed.
function assertWeiboResumeBinding(job,resume,code){
 const p=job.payload||{};
 if(!resume||!Number.isSafeInteger(resume.previous_job_id)||resume.previous_job_id<=0||!Number.isSafeInteger(Number(job.lease_job_id))||Number(job.lease_job_id)<=resume.previous_job_id||!Number.isSafeInteger(resume.task_id)||resume.task_id!==Number(job.record_id)||!Number.isSafeInteger(resume.source_article_id)||resume.source_article_id!==Number(p.source_article_id)||!Number.isSafeInteger(resume.account_id)||resume.account_id!==Number(p.publish_account_id)||!resume.platform_user_id||String(resume.platform_user_id)!==String(p.platform_user_id)||!/^[a-f0-9]{64}$/.test(String(resume.body_sha256||''))||resume.body_sha256!==p.source_content_sha256||p.source_assets_sha256!=null&&resume.assets_sha256!==p.source_assets_sha256||!/^\d+$/.test(String(resume.draft_id||''))||String(p.weibo_native_draft_id)!==String(resume.draft_id)||!path.isAbsolute(resume.original_evidence_dir||'')||path.basename(resume.original_evidence_dir)!==`weibo-geo-publication-job-${resume.previous_job_id}`)throw fail(code);
 return resume;
}
function isWeiboNativeResumePageBound(resume){return resume.tab_id!=null||resume.group_id!=null||resume.session!=null;}
function assertWeiboNativeResumeTarget(job,target){
 const p=job.payload||{},r=assertWeiboResumeBinding(job,p.weibo_native_resume,'weibo_inline_resume_scope_changed');
 if(!Number.isSafeInteger(r.tab_id)||r.tab_id<=0||!Number.isSafeInteger(r.group_id)||!/^aigeo-weibo-resume\d+$/.test(String(r.session||''))||['weibo_empty_draft_resume','weibo_prepared_resume','weibo_body_layout_resume','weibo_body_format_resume','weibo_replace_owned_draft'].some(k=>p[k]))throw fail('weibo_inline_resume_scope_changed');
 if(target&&(Number(target.id)!==r.tab_id||Number(target.groupId)!==r.group_id||target.url!==`https://card.weibo.com/article/v5/editor#/draft/${r.draft_id}`))throw fail('weibo_inline_resume_target_changed');
 return r;
}
function weiboInlineResumeReceiptChanged(p,r,bound,old,proof){
 return weiboResumeBoundKeys.some(k=>old[k]!==bound[k]||proof[k]!=null&&proof[k]!==old[k])||old.draft_id!==r.draft_id||old.job_id!==r.previous_job_id
  ||proof.draft_id!=null&&proof.draft_id!==r.draft_id||proof.previous_job_id!=null&&proof.previous_job_id!==r.previous_job_id||proof.job_id!=null&&proof.job_id!==r.previous_job_id
  ||proof.task_id!=null&&proof.task_id!==bound.task_id||proof.source_article_id!=null&&proof.source_article_id!==bound.source_article_id
  ||proof.publish_account_id!=null&&Number(proof.publish_account_id)!==Number(p.publish_account_id)||proof.platform_user_id!=null&&String(proof.platform_user_id)!==String(p.platform_user_id)
  ||proof.verified!==true||proof.source!=='weibo_native_upload_readback'||proof.no_reupload!=null&&proof.no_reupload!==true
  ||proof.source_sha256!==bound.inline_source_sha256||proof.source_blob_sha256!==bound.inline_source_sha256||proof.source_blob?.sha256!==bound.inline_source_sha256||!(proof.source_blob?.bytes>0)
  ||proof.original_failure!=null&&(proof.original_failure.job_status!=='failed'||!proof.original_failure.message)
  ||proof.native_upload?.http_status!==200||proof.native_upload.code!=='A00006'||proof.native_upload.ret!==1||proof.native_registration?.http_status!==200||proof.native_registration.code!==100000
  ||!proof.image?.loaded||!isWeiboImagePID(proof.image.url,proof.pid);
}
function assertWeiboInlineResume(job,bound,state){
 const p=job.payload||{},resume=p.weibo_native_resume;if(!resume)return null;
 const r=assertWeiboResumeBinding(job,resume,'weibo_inline_resume_scope_changed'),pageBound=isWeiboNativeResumePageBound(r);
 if(p.weibo_empty_draft_resume||pageBound&&(!Number.isSafeInteger(r.tab_id)||r.tab_id<=0||!Number.isSafeInteger(r.group_id)||!/^aigeo-weibo-resume\d+$/.test(String(r.session||''))||['weibo_prepared_resume','weibo_body_layout_resume','weibo_body_format_resume','weibo_replace_owned_draft'].some(k=>p[k])))throw fail('weibo_inline_resume_scope_changed');
 const dir=r.original_evidence_dir,stat=fs.lstatSync(dir);
 if(!stat.isDirectory()||stat.isSymbolicLink())throw fail('weibo_resume_receipt_unsafe');
 if(['weibo-submit-intent.json','weibo-result.json','weibo-cover-upload-intent.json'].some(n=>fs.existsSync(path.join(dir,n))))throw fail('weibo_existing_submission_readback_only');
 const read=name=>{const filename=path.join(dir,name),st=fs.lstatSync(filename);if(!st.isFile()||st.isSymbolicLink())throw fail('weibo_resume_receipt_unsafe');return JSON.parse(fs.readFileSync(filename,'utf8'));};
 const old=read('weibo-source-binding.json'),proof=read('weibo-inline-upload-received.json');
 const tolerantBody=Boolean(p.weibo_prepared_resume||p.weibo_body_layout_resume||p.weibo_replace_owned_draft||p.weibo_body_format_resume),tolerantTables=Boolean(p.weibo_prepared_resume||p.weibo_body_layout_resume||p.weibo_replace_owned_draft);
 if(weiboDraftId(state.url)!==r.draft_id||state.security||state.roots!==1||state.title_inputs!==1||state.title!==bound.title||weiboInlineResumeReceiptChanged(p,r,bound,old,proof)
  ||!tolerantBody&&norm(state.body)||!tolerantTables&&state.tables||!tolerantTables&&state.cells
  ||pageBound&&(state.images.length!==1||state.dialogs.length||state.covers.length)
  ||!pageBound&&(state.images.length>1&&!(p.weibo_prepared_resume||p.weibo_replace_owned_draft)||state.covers.length&&!p.weibo_prepared_resume||state.dialogs.length>1||state.dialogs.some(d=>!d.text.includes('图片库')))
  ||state.images.some(i=>!i.loaded||i.url!==proof.image.url))throw fail('weibo_inline_resume_binding_changed');
 if(pageBound){
  const map=read('weibo-inline-map.json'),selection=read('weibo-controlled-selection.json');
  if(typeof map.source_url!=='string'||map.native_url!==proof.image.url||map.job_id!=null&&map.job_id!==r.previous_job_id||map.draft_id!=null&&map.draft_id!==r.draft_id||selection.task_tab_id!==r.tab_id||!selection.native_select_all||selection.full_selection_confirmed||selection.html_paste_count)throw fail('weibo_inline_resume_binding_changed');
 }
 return{...proof,previous_job_id:r.previous_job_id};
}
function assertWeiboBodyFormatResume(job,bound,state,inlineProof){
 const p=job.payload||{},r=assertWeiboResumeBinding(job,p.weibo_body_format_resume,'weibo_body_format_resume_scope_changed');
 const inlineResume=p.weibo_native_resume;
 if(!inlineResume||!inlineProof||Number(r.previous_job_id)<=Number(inlineResume.previous_job_id)||inlineProof.previous_job_id!==inlineResume.previous_job_id)throw fail('weibo_body_format_resume_scope_changed');
 const dir=r.original_evidence_dir;
 if(fs.existsSync(path.join(dir,'weibo-submit-intent.json')))throw fail('weibo_existing_submission_readback_only');
 const read=name=>{const file=path.join(dir,name),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink())throw fail('weibo_resume_receipt_unsafe');return JSON.parse(fs.readFileSync(file,'utf8'));},old=read('weibo-source-binding.json'),selection=read('weibo-controlled-selection.json'),image=read('weibo-inline-upload-reused.json');
 if(weiboResumeBoundKeys.some(k=>old[k]!==bound[k])||old.job_id!==r.previous_job_id||old.draft_id!==r.draft_id||selection.full_selection_confirmed!==true||selection.html_paste_count!==1||image.previous_job_id!==inlineResume.previous_job_id||image.no_reupload!==true||image.source_sha256!==bound.inline_source_sha256||image.image?.url!==inlineProof.image.url||!image.image.loaded||weiboDraftId(state.url)!==r.draft_id||state.roots!==1||state.title_inputs!==1||state.title!==bound.title||!norm(state.body)||norm(state.body)!==norm(state.expected)||state.expected_tables!==1||state.tables!==0||state.images.length||state.covers.length||state.dialogs.length)throw fail('weibo_body_format_resume_binding_changed');
 return{previous_job_id:r.previous_job_id,normalized_body_sha256:hash(norm(state.body)),no_reupload:true};
}
function assertWeiboEmptyDraftResume(job,bound,state){
 const p=job.payload||{},resume=p.weibo_empty_draft_resume;if(!resume)return null;
 if(p.weibo_native_resume||p.weibo_prepared_resume||p.weibo_body_layout_resume||p.weibo_body_format_resume||p.weibo_replace_owned_draft)throw fail('weibo_empty_draft_resume_scope_changed');
 const r=assertWeiboResumeBinding(job,resume,'weibo_empty_draft_resume_scope_changed');
 const dir=r.original_evidence_dir,stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw fail('weibo_resume_receipt_unsafe');
 if(fs.readdirSync(dir).some(name=>name==='weibo-submit-intent.json'||/^weibo-(inline|cover)-(upload|selection|insert)-/.test(name)))throw fail('weibo_empty_draft_resume_has_prior_upload_or_submission');
 const filename=path.join(dir,'weibo-source-binding.json'),receipt=fs.lstatSync(filename);if(!receipt.isFile()||receipt.isSymbolicLink())throw fail('weibo_resume_receipt_unsafe');
 const old=JSON.parse(fs.readFileSync(filename,'utf8'));
 const differences=weiboResumeBoundKeys.filter(k=>old[k]!==bound[k]).map(k=>({field:`source.${k}`,expected:old[k],actual:bound[k]}));
 for(const [field,actual,expected]of [['previous_job_id',old.job_id,r.previous_job_id],['previous_draft_id',old.draft_id,r.draft_id],['native_draft_id',weiboDraftId(state.url),r.draft_id],['roots',state.roots,1],['title_inputs',state.title_inputs,1],['tables',state.tables,0],['images',state.images.length,0],['covers',state.covers.length,0],['dialogs',state.dialogs.length,0],['security',state.security,false]])if(actual!==expected)differences.push({field,expected,actual});
 if(state.title!==''&&state.title!==bound.title)differences.push({field:'native_title',expected:['',bound.title],actual:state.title});
 if(norm(state.body))differences.push({field:'normalized_body_length',expected:0,actual:norm(state.body).length});
 if(differences.length)throw Object.assign(fail('weibo_empty_draft_resume_binding_changed'),{differences});
 return old;
}
const normalizedRows=rows=>JSON.stringify(rows.map(table=>table.map(row=>row.map(norm))));
function isWeiboTableTailAnomaly(state){
 const rows=state.table_rows?.[0],expected=state.expected_table_rows?.[0];
 return state.tables===1&&state.expected_tables===1&&expected?.length===6&&expected.every(r=>r.length===3)&&rows?.length===7&&rows.every(r=>r.length===3)
   &&norm(state.body)===norm(state.expected)&&normalizedRows([rows.slice(0,6)])===normalizedRows([expected])
   &&norm(rows[6][0])===norm(state.expected_table_tails?.[0])&&Boolean(norm(rows[6][0]))&&!norm(rows[6][1])&&!norm(rows[6][2])&&!norm(state.table_tails?.[0]);
}
function assertWeiboBodyLayoutResume(job,bound,state){
 const p=job.payload||{},r=assertWeiboResumeBinding(job,p.weibo_body_layout_resume,'weibo_body_layout_resume_scope_changed');
 const dir=r.original_evidence_dir;
 if(fs.existsSync(path.join(dir,'weibo-submit-intent.json')))throw fail('weibo_existing_submission_readback_only');
 const old=JSON.parse(fs.readFileSync(path.join(dir,'weibo-source-binding.json'),'utf8')),proof=JSON.parse(fs.readFileSync(path.join(dir,'weibo-body-layout-resume-proof.json'),'utf8'));
 if(weiboResumeBoundKeys.some(k=>old[k]!==bound[k]||proof[k]!==bound[k])||old.job_id!==r.previous_job_id||old.draft_id!==r.draft_id||proof.previous_job_id!==r.previous_job_id||proof.verified!==true||Number(proof.account_id)!==Number(p.publish_account_id)||proof.draft_id!==r.draft_id||proof.failure!=='weibo_complete_body_or_image_unconfirmed'||proof.normalized_body_sha256!==hash(norm(state.body))||proof.normalized_body_sha256!==hash(norm(state.expected))||proof.native_inline_url!==state.images[0]?.url||!isWeiboTableTailAnomaly(state))throw fail('weibo_body_layout_resume_binding_changed');
 return proof;
}
function assertWeiboOwnedReplacement(job,bound,state,inlineProof){
 const p=job.payload||{},r=p.weibo_native_resume;
 if(p.weibo_replace_owned_draft!==true||!inlineProof||!r||Number(job.lease_job_id)<=Number(r.previous_job_id)||weiboDraftId(state.url)!==String(p.weibo_native_draft_id)||state.roots!==1||state.title!==bound.title||!state.images.length||state.images.some(i=>!i.loaded||i.url!==inlineProof.image.url)||state.covers.length)throw fail('weibo_owned_draft_replacement_binding_changed');
 if(fs.existsSync(path.join(r.original_evidence_dir,'weibo-submit-intent.json')))throw fail('weibo_existing_submission_readback_only');
 return{normalized_body_sha256:hash(norm(state.body)),previous_job_id:Number(r.previous_job_id),authority:'replace_this_task_owned_draft_from_saved_source'};
}
function assertWeiboPreparedResume(job,bound,state,inlineProof){
 const p=job.payload||{},r=assertWeiboResumeBinding(job,p.weibo_prepared_resume,'weibo_prepared_resume_scope_changed');
 const dir=r.original_evidence_dir;
 if(fs.existsSync(path.join(dir,'weibo-submit-intent.json')))throw fail('weibo_existing_submission_readback_only');
 const old=JSON.parse(fs.readFileSync(path.join(dir,'weibo-source-binding.json'),'utf8')),proof=JSON.parse(fs.readFileSync(path.join(dir,'weibo-cover-upload-received.json'),'utf8'));
 if(weiboResumeBoundKeys.some(k=>old[k]!==bound[k]||proof[k]!=null&&proof[k]!==old[k])||old.draft_id!==r.draft_id||proof.draft_id!=null&&proof.draft_id!==r.draft_id||old.job_id!==r.previous_job_id||proof.previous_job_id!==r.previous_job_id||Number(proof.publish_account_id)!==Number(p.publish_account_id)||String(proof.platform_user_id)!==String(p.platform_user_id)||proof.source!=='weibo_native_upload_readback'||proof.verified!==true||proof.source_sha256!==bound.cover_source_sha256||proof.source_blob_sha256!==bound.cover_source_sha256||proof.native_upload?.code!=='A00006'||proof.native_upload.http_status!==200||proof.native_upload.ret!==1||proof.native_registration?.code!==100000||proof.native_registration.http_status!==200||!/^\w+$/.test(proof.pid)||state.images[0]?.url!==inlineProof.image.url||state.covers.length>1||state.covers.some(i=>!i.loaded)||weiboDraftId(state.url)!==r.draft_id)throw fail('weibo_prepared_resume_binding_changed');
 if(state.covers.length){
  const image=state.covers[0];if(!image.url.includes('/'+proof.pid+'.')){
   const cropJobId=r.crop_job_id;
   if(!Number.isSafeInteger(cropJobId)||cropJobId<=0||Number(job.lease_job_id)<=cropJobId)throw fail('weibo_prepared_crop_binding_changed');
   const cropDir=path.join(path.dirname(dir),`weibo-geo-publication-job-${cropJobId}`);if(fs.existsSync(path.join(cropDir,'weibo-submit-intent.json')))throw fail('weibo_existing_submission_readback_only');
   const crop=JSON.parse(fs.readFileSync(path.join(cropDir,'weibo-cover-crop-received.json'),'utf8'));
   if(weiboResumeBoundKeys.some(k=>crop[k]!==old[k])||crop.draft_id!==old.draft_id||crop.previous_job_id!==cropJobId||Number(crop.publish_account_id)!==Number(p.publish_account_id)||String(crop.platform_user_id)!==String(p.platform_user_id)||crop.source!=='weibo_native_crop_result_readback'||crop.verified!==true||crop.original_cover_pid!==proof.pid||crop.original_cover_source_sha256!==bound.cover_source_sha256||crop.crop_source_matched!==true||crop.confirm_click_count!==1||crop.native_upload?.code!=='A00006'||crop.native_upload.http_status!==200||crop.native_upload.ret!==1||!crop.image?.loaded||crop.image.url!==image.url||crop.image.width!==image.width||crop.image.height!==image.height||image.width!==1280||image.height!==720||!image.url.includes('/'+crop.pid+'.'))throw fail('weibo_prepared_crop_binding_changed');
  }
 }
 assertWeiboBody(state,bound.title);return proof;
}
async function pasteWeiboHTML(page,html,{evidenceDir,expectedPreviousBody,expectedImageURL,expectedImageCount,beginRendering=beginBackgroundVideoRendering}){
 let release;const evidence={reason:'controlled_editor_native_select_all',window_focus_requested:false};
 try{
  const before=await page.evaluateFunction(({selector,expectedText,url,count})=>{const roots=document.querySelectorAll(selector),root=roots[0],clone=root?.cloneNode(true);clone?.querySelectorAll('[contenteditable=false],.wb-image-btn,.wb-table-content__wrapper__control').forEach(n=>n.remove());const images=[...(root?.querySelectorAll('img')||[])].filter(n=>!n.classList.contains('ProseMirror-separator')&&/^(https?:|blob:)/.test(n.getAttribute('src')||''));if(roots.length!==1||clone.textContent.replace(/[\s\u200b]/g,'')!==expectedText.replace(/[\s\u200b]/g,'')||images.length!==count||images.some(n=>(n.currentSrc||n.src)!==url))throw Error('weibo_pre_paste_source_changed');return{document_has_focus:document.hasFocus(),platform:navigator.platform};},{selector:editorSelector,expectedText:expectedPreviousBody,url:expectedImageURL,count:expectedImageCount});
  Object.assign(evidence,before);
  if(!before.document_has_focus){release=await beginRendering(page);evidence.background_rendering=true;}
  await page.evaluateFunction(selector=>{const roots=document.querySelectorAll(selector);if(roots.length!==1)throw Error('weibo_unique_editor_required');roots[0].focus();},editorSelector);
  const mac=/Mac|iPhone|iPad/.test(before.platform||''),mod=mac?4:2,key=mac?'Meta':'Control',code=mac?'MetaLeft':'ControlLeft',vk=mac?91:17;evidence.native_select_all=mac?'Meta+A':'Control+A';
  let selectionError,aDown=false;const releases=[];
  try{
   evidence.selection_phase='modifier_down';
   await page.send('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,modifiers:mod});
   evidence.selection_phase='select_all_down';aDown=true;
   await page.send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:mod,commands:['selectAll']});
  }catch(error){selectionError=error;evidence.selection_error={phase:evidence.selection_phase,message:error.message};}
  finally{
   const release=async event=>{try{await page.send('Input.dispatchKeyEvent',event);releases.push({key:event.key,acknowledged:true});}catch(error){releases.push({key:event.key,acknowledged:false,message:error.message});}};
   if(aDown)await release({type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:mod});
   await release({type:'keyUp',key,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,modifiers:0});evidence.key_releases=releases;
  }
  if(releases.some(r=>!r.acknowledged))throw fail('weibo_native_key_release_unconfirmed');
  if(selectionError&&!/^Command timed out after 15000ms$/.test(selectionError.message||''))throw selectionError;
  await pause(250);
  const selected=await page.evaluateFunction(({selector,text,url,count})=>{const root=document.querySelector(selector),selection=getSelection();if(!root||selection?.rangeCount!==1||!root.contains(selection.anchorNode)||!root.contains(selection.focusNode))return false;const fragment=selection.getRangeAt(0).cloneContents();fragment.querySelectorAll('[contenteditable=false],.wb-image-btn,.wb-table-content__wrapper__control').forEach(n=>n.remove());const selectedImages=[...selection.getRangeAt(0).cloneContents().querySelectorAll('img')].filter(n=>!n.classList.contains('ProseMirror-separator')&&/^(https?:|blob:)/.test(n.getAttribute('src')||''));return fragment.textContent.replace(/[\s\u200b]/g,'')===text.replace(/[\s\u200b]/g,'')&&selectedImages.length===count&&selectedImages.every(n=>n.src===url);},{selector:editorSelector,text:expectedPreviousBody,url:expectedImageURL,count:expectedImageCount});
  if(!selected)throw fail('weibo_native_full_selection_unconfirmed');evidence.full_selection_confirmed=true;if(selectionError)evidence.selection_response_readback='full_native_range_confirmed_no_key_replay';
  // The native clipboard handler treats unstyled HTML containing numbered lines
  // as plain Markdown. A normal rich-text wrapper preserves the HTML branch.
  await page.evaluateFunction(({html,selector})=>{const root=document.querySelector(selector);if(document.activeElement!==root)throw Error('weibo_editor_lost_native_focus');const data=new DataTransfer();data.setData('text/html','<div style="white-space: normal">'+html+'</div>');data.setData('text/plain',new DOMParser().parseFromString(html,'text/html').body.textContent);root.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));},{html,selector:editorSelector});evidence.html_paste_count=1;evidence.clipboard_rich_html=true;
 }finally{if(release)await release();writeEvidence(evidenceDir,'weibo-controlled-selection.json',evidence);}
}
function assertWeiboBody(state,title){if(state.security||state.roots!==1||state.title!==title||norm(state.body)!==norm(state.expected)||state.tables!==state.expected_tables||state.cells!==state.expected_cells||state.images.length!==1||state.images.some(i=>!i.loaded)||normalizedRows(state.table_rows||[])!==normalizedRows(state.expected_table_rows||[])||JSON.stringify((state.table_tails||[]).map(norm))!==JSON.stringify((state.expected_table_tails||[]).map(norm)))throw fail('weibo_complete_body_or_image_unconfirmed');}
async function readWeiboCrop(page,expectedImageURL){return page.evaluateFunction(expected=>{
 const dialogs=[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')],dialog=dialogs.at(-1),canvas=dialog?.querySelector('cropper-canvas'),selection=canvas?.querySelector('cropper-selection'),image=canvas?.querySelector('cropper-image'),img=image?.shadowRoot?.querySelector('img');
 const rect=n=>{const r=n?.getBoundingClientRect();return r?{x:r.x,y:r.y,width:r.width,height:r.height}:null;},selected=rect(selection),imageRect=rect(image);let source=false;try{source=new URL(image?.getAttribute('src')).pathname===new URL(expected).pathname&&/^https:\/\/[^/]+\.sinaimg\.cn\//.test(image?.getAttribute('src'));}catch{}
 const ready=Boolean(dialog?.innerText.includes('图片裁剪')&&source&&img?.complete&&img.naturalWidth>0&&selected?.width>0&&selected.height>0&&Math.abs(selected.width/selected.height-16/9)<.02&&imageRect&&selected.x>=imageRect.x-2&&selected.y>=imageRect.y-2&&selected.x+selected.width<=imageRect.x+imageRect.width+2&&selected.y+selected.height<=imageRect.y+imageRect.height+2);
 return{ready,document_has_focus:document.hasFocus(),selected,image:imageRect,image_loaded:Boolean(img?.complete&&img.naturalWidth>0),source_matched:source,notices:[...document.querySelectorAll('.n-message__content')].map(n=>n.textContent),crop_dialog:Boolean(dialog?.innerText.includes('图片裁剪'))};
 },expectedImageURL);}
async function confirmWeiboCoverCrop(page,{evidenceDir,expectedImageURL,beginRendering=beginBackgroundVideoRendering}){
 let release;const evidence={reason:'native_cropper_background_render_initialization',window_focus_requested:false};
 try{
  let crop=await waitRead(()=>readWeiboCrop(page,expectedImageURL),s=>s.ready,1000);evidence.initial=crop;
  if(!crop.ready){release=await beginRendering(page);evidence.background_rendering=true;crop=await readWeiboCrop(page,expectedImageURL);}
  if(isWeiboZeroCropReentry(crop)){
   // Native crop initialization can run before its modal has layout. Re-enter
   // that wizard once using the already uploaded original image; never upload
   // again, force a cropper style or select the user's tab.
   await clickWeiboControl(page,'上一步',{dialog:true});
   evidence.native_back_click_count=1;
   await openWeiboCoverLibrary(page,{evidenceDir});
   let library=await readWeiboLibrary(page);
   if(!library.images.some(i=>i.url===expectedImageURL))await refreshWeiboLibrary(page,{evidenceDir});
   library=await waitRead(()=>readWeiboLibrary(page),s=>s.images.filter(i=>i.url===expectedImageURL&&i.loaded).length===1,5000);
   const same=library.images.filter(i=>i.url===expectedImageURL&&i.loaded);
   if(same.length!==1)throw fail('weibo_original_uploaded_cover_unavailable_no_reupload');
   await selectWeiboLibraryImage(page,same[0]);
   await clickWeiboControl(page,'下一步',{dialog:true});
   evidence.native_next_click_count=1;evidence.original_uploaded_cover_reused=true;
  }
  crop=await waitRead(()=>readWeiboCrop(page,expectedImageURL),s=>s.ready,10000);evidence.ready=crop;
  if(!crop.ready)throw fail('weibo_native_crop_selection_not_ready');
  await clickWeiboControl(page,'确定',{dialog:true});evidence.confirm_click_count=1;
  const result=await waitRead(()=>readWeiboEditorState(page),s=>s.covers.length===1&&s.covers[0].loaded,15000);evidence.result={covers:result.covers,fan_only:result.fan_only};
  if(result.covers.length!==1||!result.covers[0].loaded)throw fail('weibo_native_crop_result_unconfirmed');
 }finally{if(release)await release();writeEvidence(evidenceDir,'weibo-crop-readback.json',evidence);}
}
function isWeiboZeroCropReentry(crop){return !!(crop?.crop_dialog&&crop.source_matched&&crop.image_loaded
 &&crop.image?.width>0&&crop.image?.height>0&&crop.selected?.width===0&&crop.selected.height===0);}
async function readWeiboReceipt(page){return page.evaluateFunction(()=>({url:location.href,title:document.title,text:document.body.innerText.slice(0,7000),notices:[...document.querySelectorAll('.n-message__content,.n-notification-main__content')].map(n=>n.textContent.trim()),links:[...document.querySelectorAll('a[href]')].filter(n=>n.href.includes('/ttarticle/p/show')).map(n=>({text:n.textContent,url:n.href}))}));}
function readWeiboRehearsalInlineResume(job,bound,state,directory){
 if(!require('./publication-rehearsal').isPublicationRehearsal(job)||!path.isAbsolute(directory||''))throw fail('weibo_rehearsal_private_gate_required');
 if(fs.existsSync(path.join(directory,'weibo-submit-intent.json')))throw fail('weibo_existing_submission_readback_only');
 const old=JSON.parse(fs.readFileSync(path.join(directory,'weibo-source-binding.json'))),proof=JSON.parse(fs.readFileSync(path.join(directory,'weibo-inline-selection-reconciled.json')));
 if(old.job_id!=null||['source_article_id','task_id','body_source_sha256','title','cover_source_sha256','inline_source_sha256'].some(k=>old[k]!==bound[k])
   ||String(job.payload.weibo_native_draft_id)!==old.draft_id||weiboDraftId(state.url)!==old.draft_id
   ||proof.source!=='weibo_native_upload_readback'||proof.verified!==true||proof.no_reupload!==true
   ||proof.source_sha256!==bound.inline_source_sha256||proof.source_blob_sha256!==bound.inline_source_sha256||proof.source_blob?.sha256!==bound.inline_source_sha256
   ||proof.native_upload?.http_status!==200||proof.native_upload.code!=='A00006'||proof.native_upload.ret!==1
   ||proof.native_registration?.http_status!==200||proof.native_registration.code!==100000||!/^\w+$/.test(proof.pid||'')
   ||state.security||state.roots!==1||state.title_inputs!==1||state.title&&state.title!==bound.title||norm(state.body)||state.tables||state.cells
   ||state.images.length>1||state.images.some(i=>!i.loaded||!isWeiboImagePID(i.url,proof.pid))||state.covers.length||state.dialogs.length)throw fail('weibo_rehearsal_original_upload_binding_changed');
 return {...proof,rehearsal:true,image:state.images[0]||{url:'',loaded:false}};
}

async function publishWeiboArticle(page,article,options={}){
  const {job,evidenceDir,assertIdentity}=options;requireFormalSubmit(job);job.preserveTaskPageOnPublicationFailure=true;
  const review=options.review||job.payload?.weibo_native_review;
  if(typeof assertIdentity!=='function'||typeof review!=='function')throw fail('weibo_identity_and_native_review_required');
  if(!path.isAbsolute(evidenceDir||'')||!article.title||!article.content?.trim())throw fail('weibo_original_title_or_body_invalid');
  if(fs.existsSync(path.join(evidenceDir,'weibo-submit-intent.json')))throw fail('weibo_existing_submission_readback_only');
  const inline=importedInlineFile(job,article),coverPath=article.imagePaths?.[0];if(!inline||!coverPath||(article.imagePaths?.length>1&&coverPath===inline.path))throw fail('weibo_source_cover_and_inline_required');
  const coverSHA=hash(fs.readFileSync(coverPath)),bodySHA=hash(article.content),bound={source_article_id:Number(job.payload?.source_article_id),task_id:Number(job.record_id),job_id:Number(job.lease_job_id),body_source_sha256:bodySHA,title:article.title,cover_source_sha256:coverSHA,inline_source_sha256:inline.sha256};
  if(job.payload.source_content_sha256!==undefined&&job.payload.source_content_sha256!==bodySHA)throw fail('weibo_source_body_hash_changed');
  await assertIdentity();let state=await readWeiboEditorState(page);
  const nativeResumePending=Boolean(job.payload.weibo_native_resume);
  if((job.payload.weibo_empty_draft_resume||nativeResumePending)&&(state.roots===0||state.title_inputs===0||nativeResumePending&&!state.title)&&weiboDraftId(state.url)===String(job.payload.weibo_native_draft_id)){
   const first={roots:state.roots,title_inputs:state.title_inputs,ready_state:state.ready_state};
   state=await waitRead(()=>readWeiboEditorState(page),s=>s.roots!==0&&s.title_inputs!==0&&(!nativeResumePending||Boolean(s.title))||s.security||weiboDraftId(s.url)!==String(job.payload.weibo_native_draft_id),10000);
   writeEvidence(evidenceDir,'weibo-empty-draft-editor-readiness.json',{initial:first,final:{roots:state.roots,title_inputs:state.title_inputs,ready_state:state.ready_state,url:state.url}});
  }
  let draftId=weiboDraftId(state.url),expectedDraft=job.payload.weibo_native_draft_id;
  if(expectedDraft&&draftId!==String(expectedDraft))throw fail('weibo_original_draft_changed');
  if(!expectedDraft&&draftId&&(state.title||norm(state.body)||state.images.length||state.covers.length)
    &&state.buttons?.some(b=>b.text==='写文章'&&!b.disabled)){
   // The list route can restore the last stored editor. Create through the
   // native New Article control; never blank or overwrite the restored draft.
   const oldDraft=draftId;writeEvidence(evidenceDir,'weibo-restored-draft-preserved.json',{draft_id:oldDraft,title:state.title,body_sha256:hash(state.body),images:state.images,untouched:true});
   await clickWeiboControl(page,'写文章');
   state=await waitRead(()=>readWeiboEditorState(page),s=>isWeiboNewDraftReady(s,oldDraft)||s.security,15000);
   draftId=weiboDraftId(state.url);
   if(draftId===oldDraft)throw fail('weibo_new_draft_not_confirmed');
  }
  if(!draftId){if(!await page.evaluateFunction(()=>location.hash==='#/draft'))throw fail('weibo_draft_list_required');await clickWeiboControl(page,'写文章');state=await waitRead(()=>readWeiboEditorState(page),s=>isWeiboNewDraftReady(s)||s.security,15000);draftId=weiboDraftId(state.url);}
  let inlineResume=options.rehearsalInlineEvidenceDir?readWeiboRehearsalInlineResume(job,bound,state,options.rehearsalInlineEvidenceDir):assertWeiboInlineResume(job,bound,state),bodyPreparedResume;
  if(job.payload.weibo_body_prepared_resume){bodyPreparedResume=assertWeiboPreparedBodyResume(job,bound);if(inline.source_url!==bodyPreparedResume.source_url||article.content.split(inline.source_url).length!==2)throw fail('weibo_prepared_body_source_image_changed');state=await readWeiboEditorState(page,weiboMarkdownHTML(replaceInlineURL(article.content,inline,bodyPreparedResume.image.url)));bodyPreparedResume=assertWeiboPreparedBodyResume(job,bound,state);inlineResume=bodyPreparedResume;}
  let emptyDraftResume;
  try{emptyDraftResume=assertWeiboEmptyDraftResume(job,bound,state);}catch(error){if(job.payload.weibo_empty_draft_resume){writeEvidence(evidenceDir,`weibo-empty-draft-resume-rejected-${Date.now()}-${crypto.randomUUID()}.json`,{at:new Date().toISOString(),job_id:bound.job_id,code:error.code||error.message,differences:error.differences||[],bound,state});}throw error;}
  let bodyLayoutResume,preparedResume,bodyFormatResume;
  if(job.payload.weibo_body_format_resume){if(!inlineResume)throw fail('weibo_body_format_native_image_proof_required');state=await readWeiboEditorState(page,weiboMarkdownHTML(replaceInlineURL(article.content,inline,inlineResume.image.url)));bodyFormatResume=assertWeiboBodyFormatResume(job,bound,state,inlineResume);}
  else if(job.payload.weibo_prepared_resume){if(!inlineResume)throw fail('weibo_prepared_native_image_proof_required');state=await readWeiboEditorState(page,weiboMarkdownHTML(replaceInlineURL(article.content,inline,inlineResume.image.url)));preparedResume=assertWeiboPreparedResume(job,bound,state,inlineResume);}
  else if(job.payload.weibo_replace_owned_draft){if(!inlineResume)throw fail('weibo_owned_native_image_proof_required');bodyLayoutResume=assertWeiboOwnedReplacement(job,bound,state,inlineResume);}
  else if(job.payload.weibo_body_layout_resume){if(!inlineResume)throw fail('weibo_body_layout_native_image_proof_required');state=await readWeiboEditorState(page,weiboMarkdownHTML(replaceInlineURL(article.content,inline,inlineResume.image.url)));bodyLayoutResume=assertWeiboBodyLayoutResume(job,bound,state);}
  if(!draftId||state.roots!==1||!inlineResume&&!emptyDraftResume&&(state.title||norm(state.body)||state.images.length||state.covers.length||state.dialogs.length))throw fail('weibo_refusing_to_replace_nonempty_draft');
  const binding={...bound,draft_id:draftId};writeEvidence(evidenceDir,'weibo-source-binding.json',binding);job.preserveTaskPageOnPublicationFailure=true;
  if((!inlineResume||inlineResume.rehearsal&&!state.title)&&!await fillNativeInput(page,'textarea[placeholder="请输入标题"]',article.title))throw fail('weibo_native_title_write_failed');
  if(!preparedResume&&!bodyPreparedResume&&article.summary&&[...article.summary].length<=44){if(!await fillNativeInput(page,'textarea[placeholder="导语（选填）"]',article.summary))throw fail('weibo_native_summary_write_failed');}
  else writeEvidence(evidenceDir,'weibo-optional-summary.json',{omitted:true,reason:'optional_native_limit',source_summary_sha256:hash(article.summary||''),native_limit:44});
  let nativeInline,inserted;const alreadyInserted=inlineResume&&state.images.length>=1;
  if(bodyFormatResume){nativeInline=inlineResume.image;inserted=state;writeEvidence(evidenceDir,'weibo-inline-upload-reused.json',{previous_job_id:inlineResume.previous_job_id,source_sha256:inline.sha256,image:nativeInline,no_reupload:true,no_reinsert:true});}
  else if(alreadyInserted){nativeInline=state.images[0];inserted=state;writeEvidence(evidenceDir,'weibo-inline-insert-reused.json',{previous_job_id:inlineResume.previous_job_id,source_sha256:inline.sha256,image:nativeInline,no_reupload:true,no_reinsert:true});}
  else{
  await page.evaluateFunction(selector=>{const root=document.querySelector(selector);root.focus();const r=document.createRange();r.selectNodeContents(root);r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r);},editorSelector);
  if(!(inlineResume&&state.dialogs.at(-1)?.text.includes('图片库')))await clickWeiboImageTool(page,{evidenceDir});
  await waitRead(()=>readWeiboLibrary(page),s=>s.inputs===1,5000);
  const titleState=await readWeiboEditorState(page);if(weiboDraftId(titleState.url)!==draftId||titleState.title!==article.title)throw fail('weibo_native_title_readback_changed');
  const titleCounter=await page.evaluateFunction(()=>{const title=document.querySelector('textarea[placeholder="请输入标题"]');if(!title)return null;let node=title.parentElement;for(let depth=0;node&&depth<4;depth++,node=node.parentElement){const matches=[...(node.innerText||node.textContent||'').matchAll(/(\d+)\s*\/\s*(\d+)/g)];if(matches.length===1)return {used:Number(matches[0][1]),max:Number(matches[0][2])};}return null;});
  if(titleCounter&&titleCounter.used>titleCounter.max)throw fail('weibo_native_title_limit');
  if(inlineResume){const matches=i=>inlineResume.rehearsal?isWeiboImagePID(i.url,inlineResume.pid):i.url===inlineResume.image.url;let library=await readWeiboLibrary(page);if(!library.images.some(matches)){await refreshWeiboLibrary(page,{evidenceDir});}library=await waitRead(()=>readWeiboLibrary(page),s=>s.images.filter(i=>matches(i)&&i.loaded).length===1,15000);const candidates=library.images.filter(i=>matches(i)&&i.loaded);nativeInline=candidates.length===1?candidates[0]:null;if(!nativeInline)throw fail('weibo_prior_native_image_unavailable_no_reupload');await selectWeiboLibraryImage(page,nativeInline);writeEvidence(evidenceDir,'weibo-inline-upload-reused.json',{previous_job_id:inlineResume.previous_job_id,source_sha256:inline.sha256,image:nativeInline,no_reupload:true});}
  else nativeInline=await uploadWeiboLibraryImage(page,inline.path,evidenceDir,'inline');
  await clickWeiboControl(page,'插入',{dialog:true});
  inserted=await waitRead(()=>readWeiboEditorState(page),s=>s.images.length===1&&s.images[0].loaded,15000);if(inserted.images.length!==1||!inserted.images[0].loaded)throw fail('weibo_inline_native_insert_unconfirmed');
  }
  const nativeURL=bodyFormatResume?nativeInline.url:inserted.images[0].url,html=weiboMarkdownHTML(replaceInlineURL(article.content,inline,nativeURL));
  writeEvidence(evidenceDir,'weibo-inline-map.json',{...binding,source_url:inline.source_url,native_url:nativeURL,uploaded_url:nativeInline.url});
  if(bodyFormatResume)fs.writeFileSync(path.join(evidenceDir,'weibo-body-format-repair-intent.json'),JSON.stringify({...binding,previous_job_id:bodyFormatResume.previous_job_id,normalized_previous_body_sha256:bodyFormatResume.normalized_body_sha256,new_html_sha256:hash(html),native_image_url:nativeURL}),{flag:'wx',mode:0o600});
  if(bodyLayoutResume)fs.writeFileSync(path.join(evidenceDir,'weibo-body-layout-repair-intent.json'),JSON.stringify({...binding,normalized_previous_body_sha256:bodyLayoutResume.normalized_body_sha256,new_html_sha256:hash(html),previous_job_id:bodyLayoutResume.previous_job_id}),{flag:'wx',mode:0o600});
  if(!preparedResume&&!bodyPreparedResume)await pasteWeiboHTML(page,html,{evidenceDir,expectedPreviousBody:inserted.body,expectedImageURL:nativeURL,expectedImageCount:inserted.images.length});
  else writeEvidence(evidenceDir,'weibo-prepared-body-reused.json',{...binding,previous_job_id:bodyPreparedResume?.previous_job_id||preparedResume?.previous_job_id,no_repaste:true,no_reupload:true,full_body_matched:true,tables:state.tables,cells:state.cells});
  state=await waitRead(()=>readWeiboEditorState(page,html),s=>norm(s.body)===norm(s.expected)&&s.images.length===1&&s.images[0].loaded,20000);assertWeiboBody(state,article.title);
  const fan=await page.evaluateFunction(()=>{const rows=[...document.querySelectorAll('[role=checkbox]')].filter(n=>n.parentElement.textContent.includes('仅粉丝阅读全文'));if(rows.length!==1)return false;if(rows[0].getAttribute('aria-checked')==='true')rows[0].click();return true;});if(!fan)throw fail('weibo_public_full_body_control_missing');
  if(!state.covers.length){
  await openWeiboCoverLibrary(page,{evidenceDir});
  let selectedCover;
  if(preparedResume){
   const matches=image=>image.loaded&&image.url.includes('/'+preparedResume.pid+'.');let library=await readWeiboLibrary(page);
   if(!library.images.some(matches))await refreshWeiboLibrary(page);
   library=await waitRead(()=>readWeiboLibrary(page),s=>s.images.filter(matches).length===1,15000);const images=library.images.filter(matches);
   if(images.length!==1)throw fail('weibo_prior_cover_unavailable_no_reupload');selectedCover=images[0];await selectWeiboLibraryImage(page,images[0]);writeEvidence(evidenceDir,'weibo-cover-upload-reused.json',{...binding,previous_job_id:preparedResume.previous_job_id,pid:preparedResume.pid,image:images[0],no_reupload:true});
  }else selectedCover=await uploadWeiboLibraryImage(page,coverPath,evidenceDir,'cover');
  await clickWeiboControl(page,'下一步',{dialog:true});
  // Only the native cover crop confirmation is consumed here. Final publishing
  // controls are never searched or clicked until after the formal gate.
  await confirmWeiboCoverCrop(page,{evidenceDir,expectedImageURL:selectedCover.url});
  }
  return reviewAndSubmitWeiboPreparedArticle(page,article,{job,evidenceDir,assertIdentity,review,binding,html,coverPath,coverSHA,inline,bodySHA,draftId});
}
async function resumeWeiboPreparedBody(page,article,options={}){
 const {job,evidenceDir,assertIdentity,review,previousEvidenceDir,inline,coverPath,beforeNativeWrite}=options;
 requireFormalSubmit(job);
 const read=name=>{const file=path.join(previousEvidenceDir,name),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink())throw fail('weibo_prepared_body_evidence_unsafe');return JSON.parse(fs.readFileSync(file,'utf8'));};
 if(!path.isAbsolute(previousEvidenceDir||'')||!path.isAbsolute(evidenceDir||'')||typeof assertIdentity!=='function'||typeof review!=='function'||typeof beforeNativeWrite!=='function')throw fail('weibo_prepared_body_callbacks_missing');
 const old=read('weibo-source-binding.json'),map=read('weibo-inline-map.json'),upload=read('weibo-inline-upload-received.json'),bodySHA=hash(article.content),coverSHA=hash(fs.readFileSync(coverPath));
 if(!Number.isSafeInteger(old.job_id)||old.job_id>=job.lease_job_id||path.basename(previousEvidenceDir)!==`weibo-geo-publication-job-${old.job_id}`
   ||old.task_id!==job.record_id||old.source_article_id!==job.payload.source_article_id||job.payload.platform!=='weibo'||!Number.isSafeInteger(Number(job.payload.publish_account_id))
   ||!/^\d+$/.test(String(job.payload.platform_user_id||''))||old.body_source_sha256!==bodySHA||job.payload.source_content_sha256!==bodySHA
   ||old.title!==article.title||old.cover_source_sha256!==coverSHA||old.inline_source_sha256!==inline?.sha256||hash(fs.readFileSync(inline.path))!==inline.sha256
   ||map.job_id!==old.job_id||map.task_id!==old.task_id||map.source_article_id!==old.source_article_id||map.draft_id!==old.draft_id
   ||map.source_url!==inline.source_url||map.inline_source_sha256!==inline.sha256||!/^https:\/\/wx\d\.sinaimg\.cn\/large\//.test(map.native_url||'')
   ||upload.verified!==true||upload.source_blob_sha256!==inline.sha256||upload.source_sha256!==inline.sha256||upload.native_upload?.ret!==1
   ||upload.native_upload?.http_status!==200||upload.native_upload.code!=='A00006'||upload.native_registration?.http_status!==200||upload.native_registration.code!==100000
   ||['weibo-submit-intent.json','weibo-result.json','weibo-cover-upload-intent.json'].some(n=>fs.existsSync(path.join(previousEvidenceDir,n)))
   ||fs.existsSync(path.join(evidenceDir,'weibo-submit-intent.json'))||fs.existsSync(path.join(evidenceDir,'weibo-cover-upload-intent.json')))throw fail('weibo_prepared_body_binding_changed');
 await assertIdentity();const html=weiboMarkdownHTML(replaceInlineURL(article.content,inline,map.native_url)),state=await readWeiboEditorState(page,html);assertWeiboBody(state,article.title);
 if(weiboDraftId(state.url)!==old.draft_id||state.covers.length||state.dialogs.length||state.images[0].url!==map.native_url)throw fail('weibo_prepared_body_native_changed');
 await beforeNativeWrite();const binding={...old,job_id:Number(job.lease_job_id)};
 writeEvidence(evidenceDir,'weibo-source-binding.json',binding);writeEvidence(evidenceDir,'weibo-inline-map.json',{...map,job_id:Number(job.lease_job_id),original_upload_job_id:old.job_id});
 writeEvidence(evidenceDir,'weibo-prepared-body-reused.json',{...binding,original_job_id:old.job_id,no_title_write:true,no_body_paste:true,no_inline_upload:true});
 const fan=await page.evaluateFunction(()=>{const rows=[...document.querySelectorAll('[role=checkbox]')].filter(n=>n.parentElement.textContent.includes('仅粉丝阅读全文'));if(rows.length!==1)return false;if(rows[0].getAttribute('aria-checked')==='true')rows[0].click();return true;});if(!fan)throw fail('weibo_public_full_body_control_missing');
 await openWeiboCoverLibrary(page,{evidenceDir});const selectedCover=await uploadWeiboLibraryImage(page,coverPath,evidenceDir,'cover');await clickWeiboControl(page,'下一步',{dialog:true});await confirmWeiboCoverCrop(page,{evidenceDir,expectedImageURL:selectedCover.url});
 return reviewAndSubmitWeiboPreparedArticle(page,article,{job,evidenceDir,assertIdentity,review,binding,html,coverPath,coverSHA,inline,bodySHA,draftId:old.draft_id});
}
function assertWeiboUploadedCoverProof(job,binding,proof,{readOnlyFailure=false}={}){
 const p=job.payload||{};
 if(!Number.isSafeInteger(proof?.previous_job_id)||proof.previous_job_id!==binding.job_id||(readOnlyFailure?job.status!=='failed'||job.id!==proof.previous_job_id:!Number.isSafeInteger(Number(job.lease_job_id))||proof.previous_job_id>=Number(job.lease_job_id))
   ||proof.task_id!==Number(job.record_id)||proof.task_id!==binding.task_id||proof.source_article_id!==p.source_article_id||proof.source_article_id!==binding.source_article_id
   ||proof.account_id!==p.publish_account_id||proof.platform_user_id!==String(p.platform_user_id)||proof.draft_id!==binding.draft_id
   ||proof.body_sha256!==p.source_content_sha256||proof.body_sha256!==binding.body_source_sha256
   ||proof.cover_sha256!==binding.cover_source_sha256||proof.source_sha256!==binding.cover_source_sha256||proof.source_blob_sha256!==binding.cover_source_sha256
   ||proof.source_blob?.sha256!==binding.cover_source_sha256||!(proof.source_blob.bytes>0)||!proof.source_blob.request_id
   ||proof.source!=='weibo_native_upload_readback'||proof.verified!==true||!/^\w+$/.test(proof.pid||'')
   ||proof.native_upload?.http_status!==200||proof.native_upload.code!=='A00006'||proof.native_upload.ret!==1||!proof.native_upload.request_id
   ||proof.native_registration?.http_status!==200||proof.native_registration.code!==100000||!proof.native_registration.request_id)throw fail('weibo_uploaded_cover_proof_changed');
 return proof;
}
async function resumeWeiboUploadedCover(page,article,options){
 const {job,evidenceDir,assertIdentity,review,binding,html,coverPath,coverSHA,inline,bodySHA,draftId,coverUpload}=options;
 requireFormalSubmit(job);assertWeiboUploadedCoverProof(job,binding,coverUpload);
 if(typeof review!=='function'||typeof assertIdentity!=='function'||page.tabId!==coverUpload.tab_id
   ||hash(fs.readFileSync(coverPath))!==coverSHA||hash(fs.readFileSync(inline.path))!==inline.sha256
   ||hash(article.content)!==bodySHA||bodySHA!==binding.body_source_sha256||coverSHA!==binding.cover_source_sha256)throw fail('weibo_uploaded_cover_source_changed');
 await assertIdentity();const state=await readWeiboEditorState(page,html);assertWeiboBody(state,article.title);
 if(weiboDraftId(state.url)!==draftId||draftId!==coverUpload.draft_id||state.covers.length||state.fan_only!=='false'
   ||state.images.length!==1||state.images[0].url!==options.nativeInlineURL||!state.dialogs.at(-1)?.text.includes('图片库'))throw fail('weibo_uploaded_cover_original_stage_changed');
 const matches=i=>i.loaded&&isWeiboImagePID(i.url,coverUpload.pid);
 let library=await readWeiboLibrary(page);if(!library.images.some(matches))await refreshWeiboLibrary(page,{evidenceDir});
 library=await waitRead(()=>readWeiboLibrary(page),s=>s.images.filter(matches).length===1,15000);
 const images=library.images.filter(matches);if(images.length!==1)throw fail('weibo_prior_cover_unavailable_no_reupload');
 const currentBinding={...binding,job_id:Number(job.lease_job_id)};
 writeEvidence(evidenceDir,'weibo-source-binding.json',currentBinding);
 writeEvidence(evidenceDir,'weibo-cover-upload-reused.json',{...currentBinding,previous_job_id:coverUpload.previous_job_id,pid:coverUpload.pid,image:images[0],no_reupload:true,no_body_paste:true,no_inline_upload:true});
 await selectWeiboLibraryImage(page,images[0]);await clickWeiboControl(page,'下一步',{dialog:true});
 await confirmWeiboCoverCrop(page,{evidenceDir,expectedImageURL:images[0].url});
 return reviewAndSubmitWeiboPreparedArticle(page,article,{job,evidenceDir,assertIdentity,review,binding:currentBinding,html,coverPath,coverSHA,inline,bodySHA,draftId});
}
async function settleWeiboClosingCrop(page,{evidenceDir,expectedCoverURL}){
 const read=()=>page.evaluateFunction(expected=>{
  const label=[...document.querySelectorAll('label')].find(n=>n.textContent.trim()==='设置封面'),cover=label?.parentElement.querySelector('.cover-preview > img.cover-img[alt="封面"]');
  const dialogs=[...document.querySelectorAll('[role=dialog]')].filter(n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(n).visibility!=='hidden';});
  const d=dialogs[0],animations=d?[...(d.getAnimations?.()||[])].map(a=>({kind:a.constructor?.name,property:a.transitionProperty,state:a.playState,end:a.effect?.getComputedTiming().endTime})):[];
  return{visible_dialogs:dialogs.length,closing:dialogs.length===1&&d.className.includes('transition-leave-active')&&d.innerText.includes('图片裁剪'),from:Boolean(d?.className.includes('transition-leave-from')),cover_matched:Boolean(cover&&cover.complete&&cover.naturalWidth>0&&(cover.currentSrc||cover.src)===expected),animations};
 },expectedCoverURL);
 const before=await read();if(!before.visible_dialogs)return;
 if(!before.closing||!before.cover_matched)throw fail('weibo_closing_crop_not_verified');
 let afterPaint=before,primer=false;
 if(before.from||!before.animations.some(a=>a.kind==='CSSTransition'&&['opacity','transform'].includes(a.property))){
  // Exactly one background frame advances the native queued leave-from phase.
  // This diagnostic capture is never offered as the final review image.
  await page.screenshot(path.join(evidenceDir,'weibo-native-closing-transition.png'),{fullPage:true});primer=true;afterPaint=await read();
 }
 if(afterPaint.visible_dialogs&&(!afterPaint.closing||!afterPaint.cover_matched))throw fail('weibo_closing_crop_frame_unconfirmed');
 const after=await waitRead(read,x=>x.visible_dialogs===0,15000);writeEvidence(evidenceDir,'weibo-native-closing-transition.json',{before,afterPaint,after,primer_capture:primer,native_transition_only:true,no_dom_removal:true,no_style_or_class_change:true,no_activation:true});
 if(after.visible_dialogs!==0)throw fail('weibo_native_review_surface_not_ready');
}
async function publishWeiboPreparedRehearsal(page,article,{job,evidenceDir,assertIdentity,review},proof){
 requireFormalSubmit(job);const bodySHA=hash(article.content),coverSHA=hash(fs.readFileSync(proof.cover.path)),inline={...proof.inline},draftId=proof.draft_id;
 if(proof.source_job_id!==null||proof.task_id!==job.record_id||proof.source_article_id!==job.payload.source_article_id||proof.account_id!==job.payload.publish_account_id||proof.uid!==String(job.payload.platform_user_id)||bodySHA!==proof.body_sha256||bodySHA!==job.payload.source_content_sha256||proof.assets_sha256!==job.payload.source_assets_sha256||coverSHA!==proof.cover.sha256||hash(fs.readFileSync(inline.path))!==inline.sha256||typeof review!=='function'||typeof assertIdentity!=='function')throw fail('weibo_prepared_rehearsal_binding_changed');
 await assertIdentity();const html=weiboMarkdownHTML(replaceInlineURL(article.content,inline,proof.inline_native_url)),state=await readWeiboEditorState(page,html);assertWeiboBody(state,article.title);
 if(weiboDraftId(state.url)!==draftId||state.covers.length!==1||!state.covers[0].loaded||state.covers[0].url!==proof.cover_native_url||state.images[0].url!==proof.inline_native_url||state.fan_only!=='false'||state.dialogs.length)throw fail('weibo_prepared_rehearsal_native_changed');
 const binding={...proof.original_binding,job_id:Number(job.lease_job_id),original_upload_job_id:null,prepared_rehearsal_directory:proof.checkpoint_directory,no_body_paste:true,no_inline_upload:true,no_cover_upload:true};
 writeEvidence(evidenceDir,'weibo-source-binding.json',binding);writeEvidence(evidenceDir,'weibo-prepared-zero-job-source-binding.json',{current_job_id:Number(job.lease_job_id),source_job_id:null,task_id:job.record_id,source_article_id:job.payload.source_article_id,account_id:job.payload.publish_account_id,original_stage:proof.original_binding});
 return reviewAndSubmitWeiboPreparedArticle(page,article,{job,evidenceDir,assertIdentity,review,binding,html,coverPath:proof.cover.path,coverSHA,inline,bodySHA,draftId});
}
async function reviewAndSubmitWeiboPreparedArticle(page,article,{job,evidenceDir,assertIdentity,review,binding,html,coverPath,coverSHA,inline,bodySHA,draftId}){
  let state=await waitRead(()=>readWeiboEditorState(page,html),s=>s.covers.length===1&&s.covers[0].loaded&&s.fan_only==='false',15000);assertWeiboBody(state,article.title);if(state.covers.length!==1||!state.covers[0].loaded||state.fan_only!=='false')throw fail('weibo_cover_or_public_full_body_unconfirmed');
  // A leaving crop dialog is still part of the rendered surface. Wait for its
  // native removal rather than excluding its transition class or assuming a
  // preliminary capture has painted a new frame in a background tab.
  if(job.payload.publication_diagnostic_screenshots===true)await settleWeiboClosingCrop(page,{evidenceDir,expectedCoverURL:state.covers[0].url});
  writeEvidence(evidenceDir,'weibo-native-ready.json',{...binding,state});let screenshot;
  if(job.payload.publication_diagnostic_screenshots===true){screenshot=path.join(evidenceDir,'weibo-native-ready.png');await page.screenshot(screenshot,{fullPage:true});}
  const ready={...binding,source_body_sha256:bodySHA,screenshot_path:screenshot,evidence_dir:evidenceDir,native_evidence_mode:'dom_and_frozen_media_v1',frozen_images:[{role:'frozen_cover',path:coverPath,sha256:coverSHA},{role:'frozen_inline',path:inline.path,sha256:inline.sha256}],cover:state.covers[0],inline:state.images[0],full_body_matched:true,tables:state.tables,cells:state.cells,public_full_body:true};const reviewed=await review(ready);
  if(reviewed?.approved!==true)throw fail('weibo_native_visual_review_not_approved');
  await assertIdentity();state=await readWeiboEditorState(page,html);assertWeiboBody(state,article.title);if(weiboDraftId(state.url)!==draftId||state.fan_only!=='false'||state.covers.length!==1||!state.covers[0].loaded||state.covers[0].url!==ready.cover.url||state.images[0].url!==ready.inline.url||hash(fs.readFileSync(coverPath))!==coverSHA||hash(fs.readFileSync(inline.path))!==inline.sha256||hash(article.content)!==bodySHA)throw fail('weibo_pre_submit_binding_changed');
  await clickWeiboControl(page,'下一步');
  return submitWeiboFinalConfirmation(page,{job,evidenceDir,assertIdentity,binding,html});
}
async function readWeiboDeclarationControls(page){
 return page.evaluateFunction(()=>{const d=[...document.querySelectorAll('[role=dialog]:not([class*="transition-leave-active"])')].at(-1),nodes=[...(d?.querySelectorAll('label,legend,[role=checkbox],[role=radio],[role=switch],button,[aria-label]')||[])];return{controls:nodes.map(n=>({tag:n.tagName,role:n.getAttribute('role'),text:(n.getAttribute('aria-label')||n.textContent||'').trim(),checked:n.getAttribute('aria-checked')})).filter(n=>/AI|人工智能|内容声明|可见范围/.test(n.text))};});
}
async function submitWeiboFinalConfirmation(page,{job,evidenceDir,assertIdentity,binding,html}){
 requireFormalSubmit(job);if(fs.existsSync(path.join(evidenceDir,'weibo-submit-intent.json')))throw fail('weibo_existing_submission_readback_only');
  const confirmation=await waitRead(()=>readWeiboEditorState(page,html),s=>s.dialogs.some(d=>d.buttons.some(b=>['发布','确认发布'].includes(b.text)&&!b.disabled)),10000);
  writeEvidence(evidenceDir,'weibo-publication-confirmation.json',confirmation);
  const finalDialog=confirmation.dialogs.at(-1),finalButtons=finalDialog?.buttons.filter(b=>['发布','确认发布'].includes(b.text)&&!b.disabled)||[];
  if(finalButtons.length!==1)throw fail('weibo_native_final_confirmation_unconfirmed');
  // AI/originality choices must be observed and handled in the actual native
  // confirmation; unsupported or unchecked required declarations stop closed.
  const declarations=await readWeiboDeclarationControls(page);writeEvidence(evidenceDir,'weibo-declaration-controls.json',declarations);if(declarations.controls.length)throw fail('weibo_native_declaration_requires_observed_controls');
  await assertIdentity();await job.beforeSubmit();
  fs.writeFileSync(path.join(evidenceDir,'weibo-submit-intent.json'),JSON.stringify({...binding,at:new Date().toISOString(),submit_count:0}),{flag:'wx',mode:0o600});
  const result=await submitOnceAndRead(()=>clickWeiboControl(page,finalButtons[0].text,{dialog:true}),()=>readWeiboReceipt(page),receipt=>/发布成功/.test(receipt.text)||(receipt.notices||[]).some(n=>/发布成功|审核中/.test(n))||isWeiboArticleURL(receipt.url),25000);
  if(result.notClicked)throw fail('weibo_final_click_not_sent');const receipt=result.receipt,publicURL=[receipt?.url,...(receipt?.links||[]).map(x=>x.url)].find(isWeiboArticleURL)||'';
  const confirmed=Boolean(publicURL||/发布成功/.test(receipt?.text||'')||(receipt?.notices||[]).some(n=>/发布成功|审核中/.test(n)));if(confirmed)job.preserveTaskPageOnPublicationFailure=false;
  const output={success:confirmed,status:confirmed?'submitted':'submission_unknown',publication_status:confirmed?'submitted':'submission_unknown',platform:'微博',publishURL:publicURL,publishUrl:publicURL,submit_count:1,no_resubmit:true,submission_uncertain:!confirmed,message:confirmed?'微博已提交，公开状态待核验':'微博已点击一次投稿，回执待核验',evidenceDir};writeEvidence(evidenceDir,'weibo-result.json',{...output,readback:receipt,error:result.error});return output;
}
module.exports={weiboDimsMatch,isWeiboNewDraftReady,publishWeiboPreparedRehearsal,isWeiboZeroCropReentry,readWeiboRehearsalInlineResume,resumeWeiboPreparedBody,snapshotWeiboSecurity,settleWeiboClosingCrop,resumeWeiboUploadedCover,assertWeiboUploadedCoverProof,reviewAndSubmitWeiboPreparedArticle,assertWeiboPreparedBodyTarget,assertWeiboPreparedBodyResume,openWeiboCoverLibrary,readWeiboDeclarationControls,submitWeiboFinalConfirmation,assertWeiboNativeResumeTarget,publishWeiboArticle,assertWeiboEditorIdentity,readWeiboEditorState,readWeiboReceipt,isWeiboArticleURL,weiboDraftId,assertWeiboBody,clickWeiboControl,clickWeiboImageTool,assertWeiboInlineResume,assertWeiboEmptyDraftResume,readWeiboAcceptedUpload,readWeiboLibrary,refreshWeiboLibrary,uploadWeiboLibraryImage,selectWeiboLibraryImage,weiboMarkdownHTML,isWeiboTableTailAnomaly,assertWeiboBodyLayoutResume,assertWeiboOwnedReplacement,assertWeiboPreparedResume,pasteWeiboHTML,readWeiboCrop,confirmWeiboCoverCrop};
