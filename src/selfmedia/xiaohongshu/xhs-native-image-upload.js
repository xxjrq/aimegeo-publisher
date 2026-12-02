'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=code=>Object.assign(new Error(code),{code});

// Keep native paste, network/DOM reconciliation and safe duplicate selection
// in the same background MAIN world.
function evaluateXhsNative(page,fn,...args){
  return typeof page.bridgeCommand==='function'
    ?page.bridgeCommand('evaluate',{code:'('+fn.toString()+')(...'+JSON.stringify(args)+')',world:'MAIN'})
    :page.evaluateFunction(fn,...args);
}
async function readXhsNativeImageHashes(page,sources,{timeoutMs=4000,retryTimeout=true}={}){
  const read=()=>evaluateXhsNative(page,async ({sources,timeoutMs})=>{
    const current=[...document.querySelectorAll('.tiptap.ProseMirror[contenteditable=true] img')].map(i=>i.currentSrc||i.src);
    if(JSON.stringify(current)!==JSON.stringify(sources))throw Error('xhs_native_image_sources_changed');
    return Promise.all(sources.map(async src=>{const url=new URL(src);if(url.protocol!=='https:'||!/(^|\.)xhscdn\.com$/.test(url.hostname))throw Error('xhs_native_image_origin_changed');const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);try{const response=await fetch(src,{signal:controller.signal});if(!response.ok)throw Error('xhs_native_image_unreadable');const digest=await crypto.subtle.digest('SHA-256',await response.arrayBuffer());return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');}finally{clearTimeout(timer);}}));
  },{sources,timeoutMs});
  try{return await read();}catch(error){if(!retryTimeout||!/timed out|timeout|超时/i.test(String(error.message||error)))throw error;return read();}
}

function readXhsNativeImageUpload(){
  const roots=document.querySelectorAll('.tiptap.ProseMirror[contenteditable=true]'),root=roots[0];
  if(roots.length!==1)return {root_count:roots.length};
  const clone=root.cloneNode(true);clone.querySelectorAll('[data-dom-type="image"]').forEach(node=>node.remove());
  const images=[...root.querySelectorAll('img')];
  const selected=[...root.querySelectorAll('.ProseMirror-selectednode[data-dom-type="image"]')];
  return {root_count:1,body_text:clone.textContent,images:images.map(image=>({src:image.currentSrc||image.src,width:image.naturalWidth,height:image.naturalHeight,loaded:image.complete===true})),
    selected_count:selected.length,selected_image_indices:selected.flatMap(node=>images.flatMap((image,index)=>node.contains(image)?[index]:[]))};
}
function beginXhsImageTransfer({slot}){if(Object.prototype.hasOwnProperty.call(globalThis,slot))throw Error('xhs_image_transfer_slot_exists');globalThis[slot]=[];return{created:true};}
function appendXhsImageTransfer({slot,index,chunk}){const chunks=globalThis[slot];if(!Array.isArray(chunks)||chunks.length!==index||typeof chunk!=='string'||chunk.length>256*1024)throw Error('xhs_image_transfer_chunk_invalid');chunks.push(chunk);return{received:index+1};}
function clearXhsImageTransfer({slot}){delete globalThis[slot];return{cleared:!Object.prototype.hasOwnProperty.call(globalThis,slot)};}
async function pasteXhsNativeImage({slot,filename,sha256,chunkCount}){
  const roots=document.querySelectorAll('.tiptap.ProseMirror[contenteditable=true]');if(roots.length!==1)throw Error('xhs_image_editor_not_unique');
  const root=roots[0];root.focus();const selection=getSelection(),range=document.createRange();range.selectNodeContents(root);range.collapse(false);selection.removeAllRanges();selection.addRange(range);
  const chunks=globalThis[slot];if(!Array.isArray(chunks)||chunks.length!==chunkCount)throw Error('xhs_image_transfer_incomplete');
  const bytes=Uint8Array.from(atob(chunks.join('')),value=>value.charCodeAt(0)),digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
  if(digest!==sha256)throw Error('xhs_image_transfer_hash_mismatch');const file=new File([bytes],filename,{type:'image/png'}),data=new DataTransfer();data.items.add(file);
  root.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));return{dispatched:true,file_count:data.files.length};
}
function normalizeXhsPreSubmitFailure(error,gateUsed){
  if(gateUsed)return null;
  const raw=error?.code||'xhs_native_preparation_failed',code=/^[A-Za-z0-9_-]{1,100}$/.test(raw)?raw:'xhs_native_preparation_failed';
  return{success:false,status:'failed',publication_status:'failed',failure_kind:'native_preparation',failure_code:code,error_code:code,
    message:String(error?.message||error||code).slice(0,500),submit_count:0,submission_uncertain:false,no_resubmit:false,requires_user_action:false};
}
function selectXhsLastExtraImage({count,src}){
  const roots=document.querySelectorAll('.tiptap.ProseMirror[contenteditable=true]'),root=roots[0],images=[...root?.querySelectorAll('img')||[]];
  if(roots.length!==1||images.length!==count||(images.at(-1).currentSrc||images.at(-1).src)!==src)throw Error('xhs_extra_image_changed');
  const image=images.at(-1);root.focus();image.scrollIntoView({block:'center'});const r=image.getBoundingClientRect();
  if(!r.width||!r.height)throw Error('xhs_extra_image_not_visible');
  const event={bubbles:true,cancelable:true,button:0,buttons:1,clientX:r.x+r.width/2,clientY:r.y+r.height/2,detail:1};
  image.dispatchEvent(new MouseEvent('mousedown',event));image.dispatchEvent(new MouseEvent('mouseup',{...event,buttons:0}));
  return {mouse_events:2,index:count-1};
}
function deleteXhsSelectedExtraImage({count,src}){
  const roots=document.querySelectorAll('.tiptap.ProseMirror[contenteditable=true]'),root=roots[0],images=[...root?.querySelectorAll('img')||[]];
  const selected=[...root?.querySelectorAll('.ProseMirror-selectednode[data-dom-type="image"]')||[]];
  if(roots.length!==1||images.length!==count||selected.length!==1||!selected[0].contains(images.at(-1))||(images.at(-1).currentSrc||images.at(-1).src)!==src)throw Error('xhs_extra_image_selection_unconfirmed');
  root.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',code:'Backspace',keyCode:8,which:8,bubbles:true,cancelable:true}));
  return {backspace_events:1};
}

async function uploadXhsNativeImageOnce(page,filename,options={}){
  if(!path.isAbsolute(filename||'')||typeof page?.evaluateFunction!=='function'||typeof page?.bridgeCommand!=='function')throw fail('xhs_native_image_input_required');
  const stat=fs.lstatSync(filename),bytes=fs.readFileSync(filename);
  if(!stat.isFile()||stat.isSymbolicLink()||bytes.length<24||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw fail('xhs_native_png_required');
  const source={sha256:hash(bytes),width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};
  const wait=options.wait||((ms)=>new Promise(resolve=>setTimeout(resolve,ms))),now=options.now||Date.now;
  // 1MB 级 PNG 走代理环境时，小红书 PUT 可能在 20s 内没有任何回调；上限放宽到
  // 120s/45s，仍由调用方按需覆盖，避免把"慢"误判成"卡死"。
  const totalBudgetMs=Math.min(120000,Math.max(10000,options.totalBudgetMs??120000)),idleBudgetMs=Math.min(45000,Math.max(10000,options.idleBudgetMs??45000));
  const operationDeadline=now()+totalBudgetMs,remaining=()=>{const ms=operationDeadline-now();if(ms<=0)throw fail('xhs_native_image_upload_timeout');return ms;};
  const evidence={source,paste_calls:0,delete_calls:0,steps:[],started_at:new Date().toISOString()},id=randomUUID();
  const write=()=>{if(path.isAbsolute(options.evidenceDir||''))fs.writeFileSync(path.join(options.evidenceDir,'xhs-native-image-'+id+'.json'),JSON.stringify(evidence,null,2)+'\n',{mode:0o600});};
  const read=()=>evaluateXhsNative(page,readXhsNativeImageUpload);
  const slot="__aigeo_image_transfer_"+id.replaceAll("-","");let before,networkBefore=new Set(),transferStarted=false;
  const sameImage=(left,right)=>left?.src===right?.src&&left?.width===right?.width&&left?.height===right?.height&&left?.loaded===right?.loaded;
  const assertUnchanged=state=>{
    if(state.root_count!==1||state.body_text!==before.body_text||!Array.isArray(state.images)||before.images.some((image,index)=>!sameImage(image,state.images[index])))throw fail('xhs_native_image_changed_source');
  };
  const valid=image=>image?.loaded===true&&image.width===source.width&&image.height===source.height&&/^https:\/\//.test(image.src||'');
  const network=async()=>{
    if(typeof page?.bridgeCommand!=='function')throw fail('xhs_native_upload_network_read_required');
    const result=await page.bridgeCommand('network',{cmd:'list',limit:200});
    return Array.isArray(result?.requests)?result.requests:[];
  };
  const uploadRequests=rows=>rows.filter(row=>{
    let url;try{url=new URL(row.url)}catch{return false}
    return /(^|\.)ros-upload(?:-[a-z0-9]+)?\.(?:xiaohongshu\.com|xhscdn\.com)$/i.test(url.hostname)&&url.pathname.startsWith('/spectrum/');
  });
  const settle=async(startedAt)=>{
    const deadline=operationDeadline;let lastProgress=now(),lastSignature='',stable=0,previousCount=-1,networkCompleteSince=0,state;
    for(;;){
      if(options.signal?.aborted)throw options.signal.reason||fail('xhs_native_image_cancelled');
      state=await read();assertUnchanged(state);evidence.last_state=state;
      const delta=state.images.length-before.images.length;if(delta<0||delta>2)throw fail('xhs_native_image_count_unexpected');
      const rows=uploadRequests(await network()).filter(row=>!networkBefore.has(String(row.requestId))
        &&(!Date.parse(row.startedAt||'')||Date.parse(row.startedAt)>=startedAt-1000));
      const requests=rows.map(row=>({method:row.method,status:row.status,failed:row.failed===true,
        finished:Boolean(row.finishedAt),response_bytes:Number.isFinite(row.encodedDataLength)?row.encodedDataLength:null}));
      const puts=rows.filter(row=>row.method==='PUT'),resourcePaths=[...new Set(puts.map(row=>new URL(row.url).pathname))];
      const signature=JSON.stringify({images:state.images.map(image=>[image.src,image.width,image.height,image.loaded]),requests,resource_count:resourcePaths.length});
      if(signature!==lastSignature){lastSignature=signature;lastProgress=now();evidence.progress_at=new Date().toISOString();evidence.upload_requests=requests;write();}
      const failed=rows.some(row=>row.failed===true);
      if(failed)throw fail('xhs_native_upload_network_failed');
      if(resourcePaths.length>2)throw fail('xhs_native_image_count_unexpected');
      const networkComplete=resourcePaths.length>0&&resourcePaths.every(resourcePath=>{
        const resourcePuts=puts.filter(row=>new URL(row.url).pathname===resourcePath);
        if(resourcePuts.some(row=>!row.finishedAt||Number(row.status)<200||Number(row.status)>=300))return false;
        // The current native editor also uses complete single PUT uploads.
        // Multipart uploads keep their observed POST completion requirement.
        const posts=rows.filter(row=>row.method==='POST'&&new URL(row.url).pathname===resourcePath);
        if(resourcePuts.length===1&&posts.length===0&&new URL(resourcePuts[0].url).search==='')return true;
        const latestPutStartedAt=Math.max(...resourcePuts.map(row=>Date.parse(row.startedAt||'')));
        const latestPutFinishedAt=Math.max(...resourcePuts.map(row=>Date.parse(row.finishedAt||'')));
        return rows.some(finalize=>finalize.method==='POST'&&new URL(finalize.url).pathname===resourcePath
          &&Date.parse(finalize.startedAt||'')>=latestPutStartedAt&&finalize.finishedAt
          &&Date.parse(finalize.finishedAt)>=latestPutFinishedAt&&Number(finalize.status)>=200&&Number(finalize.status)<300);
      });
      if(networkComplete){if(!networkCompleteSince)networkCompleteSince=now();}else networkCompleteSince=0;
      // One paste can produce several platform resources and delayed editor
      // nodes. Do not begin the next source image until every resource has a
      // corresponding loaded DOM image; the identical extra node is removed
      // only after its bytes are verified below.
      const imagesReady=delta===resourcePaths.length&&delta>=1&&state.images.slice(before.images.length).every(valid);
      stable=imagesReady&&delta===previousCount?stable+1:imagesReady?1:0;
      previousCount=delta;
      evidence.last_state=state;evidence.network_complete=networkComplete;
      if(networkComplete&&stable>=3&&now()-networkCompleteSince>=1500)return{state,requests:rows};
      if(now()>=deadline)throw fail('xhs_native_image_upload_timeout');
      if(now()-lastProgress>=idleBudgetMs)throw fail('xhs_native_image_upload_stalled');
      await wait(Math.min(300,Math.max(1,Math.min(deadline-now(),idleBudgetMs-(now()-lastProgress)))));
    }
  };
  try{
    before=await read();if(before.root_count!==1||!Array.isArray(before.images))throw fail('xhs_image_editor_not_unique');
    if(options.signal?.aborted)throw options.signal.reason||fail('xhs_native_image_cancelled');
    await page.bridgeCommand('network',{cmd:'start'});
    const existingNetwork=await network();networkBefore=new Set(existingNetwork.map(row=>String(row.requestId)));
    evidence.before=before;write();
    const base64=bytes.toString('base64'),chunkSize=256*1024,chunkCount=Math.ceil(base64.length/chunkSize);transferStarted=true;
    await evaluateXhsNative(page,beginXhsImageTransfer,{slot});
    for(let index=0;index<chunkCount;index++){if(options.signal?.aborted)throw options.signal.reason||fail('xhs_native_image_cancelled');await evaluateXhsNative(page,appendXhsImageTransfer,{slot,index,chunk:base64.slice(index*chunkSize,(index+1)*chunkSize)});}
    evidence.transfer={chunk_count:chunkCount,chunk_size_limit:chunkSize,sha256:source.sha256};write();
    const startedAt=now();remaining();evidence.paste_calls=1;write();
    try{evidence.steps.push({phase:'single_native_paste',result:await evaluateXhsNative(page,pasteXhsNativeImage,{slot,filename:path.basename(filename),sha256:source.sha256,chunkCount})});}
    catch(error){if(!/timed out|timeout|超时/i.test(String(error.message||error)))throw error;evidence.steps.push({phase:'paste_response_lost',readback_only:true});}
    write();
    const settled=await settle(startedAt);let state=settled.state;
    let uploadedHashes=await readXhsNativeImageHashes(page,state.images.map(image=>image.src),{timeoutMs:Math.min(4000,remaining()),retryTimeout:false});
    // Hashing yields to the platform's delayed upload handler. Reconcile the
    // same one-paste outcome; never repeat the paste to recover a late image.
    const afterHash=await read();assertUnchanged(afterHash);
    if(afterHash.images.length!==state.images.length){
      if(afterHash.images.length!==before.images.length+2||!afterHash.images.slice(before.images.length).every(valid))throw fail('xhs_native_image_count_unexpected');
      state=afterHash;uploadedHashes=await readXhsNativeImageHashes(page,state.images.map(image=>image.src),{timeoutMs:Math.min(4000,remaining()),retryTimeout:false});
    }
    if(uploadedHashes.slice(before.images.length).some(value=>value!==source.sha256))throw fail('xhs_native_uploaded_bytes_unconfirmed');
    evidence.uploaded_hashes=uploadedHashes.slice(before.images.length);write();
    if(state.images.length===before.images.length+2){
      evidence.duplicate_hashes=uploadedHashes.slice(-2);write();
      const target={count:state.images.length,src:state.images.at(-1).src};
      remaining();
      evidence.steps.push({phase:'select_extra',result:await evaluateXhsNative(page,selectXhsLastExtraImage,target)});write();
      const selected=await read();assertUnchanged(selected);
      evidence.steps.push({phase:'selected_readback',state:selected});write();
      if(selected.selected_count!==1||selected.selected_image_indices?.length!==1||selected.selected_image_indices[0]!==target.count-1)throw fail('xhs_extra_image_selection_unconfirmed');
      evidence.delete_calls=1;write();
      evidence.steps.push({phase:'delete_extra',result:await evaluateXhsNative(page,deleteXhsSelectedExtraImage,target)});write();
      const deadline=Math.min(operationDeadline,now()+10000);let stable=0;
      while(now()<deadline){state=await read();assertUnchanged(state);if(state.images.length===before.images.length+1&&valid(state.images.at(-1))){stable++;if(stable>=3)break;}else stable=0;await wait(250);}
    }
    assertUnchanged(state);
    if(state.images.length!==before.images.length+1||!valid(state.images.at(-1)))throw fail('xhs_native_image_unconfirmed');
    evidence.success=true;evidence.after=state;write();
    return {ok:true,uploaded:1,deduplicated:evidence.delete_calls===1,source,native_image:state.images.at(-1)};
  }catch(error){evidence.success=false;evidence.error={code:error.code||'xhs_native_image_failed',message:String(error.message||error)};write();throw error;}
  finally{if(transferStarted){try{await evaluateXhsNative(page,clearXhsImageTransfer,{slot});evidence.transfer_cleared=true;}catch(error){evidence.transfer_cleared=false;evidence.cleanup_error=String(error.message||error);}write();}}
}
module.exports={uploadXhsNativeImageOnce,readXhsNativeImageUpload,pasteXhsNativeImage,selectXhsLastExtraImage,deleteXhsSelectedExtraImage,evaluateXhsNative,readXhsNativeImageHashes,normalizeXhsPreSubmitFailure};
