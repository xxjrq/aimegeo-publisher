const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {markdownToXhsHtml} = require('./xhs-editor-writer');
const {selectXhsLastExtraImage,deleteXhsSelectedExtraImage,readXhsNativeImageUpload,evaluateXhsNative,readXhsNativeImageHashes} = require('./xhs-native-image-upload');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value)
  ? `[${value.map(canonical).join(',')}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
const fail = code => Object.assign(new Error(code), {code});
const json = filename => {const s = fs.lstatSync(filename);if (!s.isFile() || s.isSymbolicLink()) throw fail('xhs_unsafe_receipt');return JSON.parse(fs.readFileSync(filename, 'utf8'));};
const write = (directory, name, value, exclusive = false) => fs.writeFileSync(path.join(directory, name+'.json'), JSON.stringify(value,null,2)+'\n', {mode:0o600,...(exclusive?{flag:'wx'}:{})});
const imageSelector = '.menu-item:has(svg path[d^="M6.91635 8.25017"])';

// Existing Bridge page evaluation avoids a stalled CDP awaitPromise in hidden
// editors. This is only for reads, always bound to the same page's tabId.
function evaluateXhsReadOnly(page,fn,...args){
  return typeof page.bridgeCommand==='function'
    ?page.bridgeCommand('evaluate',{code:'('+fn.toString()+')(...'+JSON.stringify(args)+')',world:'MAIN'})
    :page.evaluateFunction(fn,...args);
}


function nativeLongHTML(article) {
  let source=article.content;
  if(article.importedArticle?.schema_version===1&&article.importedArticle.source_markdown_sha256===hash(source)){
    const lines=source.split('\n'),output=[],cells=line=>line.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(cell=>cell.trim());let fence='';
    for(let index=0;index<lines.length;index++){
      const marker=/^\s*(`{3,}|~{3,})/.exec(lines[index]);
      if(marker){if(!fence)fence=marker[1][0];else if(fence===marker[1][0])fence='';output.push(lines[index]);continue;}
      if(fence){output.push(lines[index]);continue;}
      if(lines[index].trim().startsWith('|')&&/^\s*\|?\s*:?-{3,}/.test(lines[index+1]||'')){
        const headers=cells(lines[index]);index++;
        while(index+1<lines.length&&lines[index+1].trim().startsWith('|')){
          const row=cells(lines[++index]);if(row.length!==headers.length)throw fail('xhs_imported_table_shape_changed');
          output.push('',row.map((cell,column)=>`${headers[column]}：${cell}`).join('；'),'');
        }
      }else output.push(lines[index].replace(/!\[([^\]]*)\]\([^)]+\)/g,'$1'));
    }
    source=output.join('\n');
  }
  return markdownToXhsHtml(source);
}

function verifyXhsNativeText(article, nativeText) {
  if (nativeText?.mode === 'standard_article') {
    const bodyHash = hash(article.content);
    if (typeof nativeText.title !== 'string' || !nativeText.title.trim() || [...nativeText.title].length > 20 || /[\r\n]/.test(nativeText.title)
      || typeof nativeText.summary !== 'string' || [...nativeText.summary].length > 1000) throw fail('xhs_reviewed_native_text_required');
    return {
      mode: 'standard_article',
      title: nativeText.title,
      summary: nativeText.summary,
      body_sha256: bodyHash,
      native_text_sha256: hash(canonical({ title: nativeText.title, summary: nativeText.summary })),
    };
  }
  if(nativeText?.mode==='existing_article'){
    const bodyHash=hash(article.content);
    if(!Number.isSafeInteger(article.sourceArticleId)||article.sourceArticleId<=0
      ||nativeText.source_article_id!==article.sourceArticleId||nativeText.body_sha256!==bodyHash
      ||nativeText.summary!==article.summary||typeof nativeText.summary!=='string'||[...nativeText.summary].length>1000
      ||typeof nativeText.title!=='string'||!nativeText.title.trim()||[...nativeText.title].length>20||/[\r\n]/.test(nativeText.title))throw fail('xhs_existing_article_text_binding_changed');
    return {mode:'existing_article',source_article_id:article.sourceArticleId,title:nativeText.title,summary:nativeText.summary,
      body_sha256:bodyHash,native_text_sha256:hash(canonical({title:nativeText.title,summary:nativeText.summary}))};
  }
  if (nativeText?.mode === 'saved_source') {
    const qa = json(nativeText.qa_path), titles = json(nativeText.title_qa_path);
    if (hash(fs.readFileSync(nativeText.qa_path)) !== nativeText.qa_sha256
      || hash(fs.readFileSync(nativeText.title_qa_path)) !== nativeText.title_qa_sha256
      || !/^PASS/.test(qa.status || '') || titles.status !== 'SHIP'
      || titles.main_title !== article.title || nativeText.source_article_id !== article.sourceArticleId
      || nativeText.body_sha256 !== hash(article.content) || nativeText.summary !== article.summary
      || nativeText.title !== titles.platform_titles?.xiaohongshu?.title
      || typeof nativeText.title !== 'string' || !nativeText.title || [...nativeText.title].length > 20
      || /[\r\n]/.test(nativeText.title) || [...nativeText.summary].length > 1000) throw fail('xhs_saved_source_text_binding_changed');
    return {mode: 'saved_source', title: nativeText.title, summary: nativeText.summary,
      body_sha256: nativeText.body_sha256, native_text_sha256: hash(canonical({title: nativeText.title, summary: nativeText.summary})),
      qa_sha256: nativeText.qa_sha256, title_qa_sha256: nativeText.title_qa_sha256};
  }
  if(nativeText?.mode==='imported_article'){
    const bodyHash=hash(article.content)
    // Retained bindings store normalized native text. Recover its omitted ID
    // from the current source only after the complete body version matches.
    if(nativeText.source_article_id===undefined&&nativeText.body_sha256===bodyHash)
      nativeText={...nativeText,source_article_id:article.sourceArticleId};
    if(article.importedArticle?.schema_version!==1||article.importedArticle.source_markdown_sha256!==bodyHash
      ||nativeText.source_article_id!==article.sourceArticleId||nativeText.body_sha256!==bodyHash
      ||typeof nativeText.title!=='string'||!nativeText.title||[...nativeText.title].length>20||/[\r\n]/.test(nativeText.title)
      ||typeof nativeText.summary!=='string'||[...nativeText.summary].length>1000)throw fail('xhs_imported_native_text_binding_changed')
    return {title:nativeText.title,summary:nativeText.summary,mode:'imported_article',body_sha256:bodyHash,
      native_text_sha256:hash(canonical({title:nativeText.title,summary:nativeText.summary}))}
  }
  if (!nativeText || typeof nativeText.title!=='string' || !nativeText.title || [...nativeText.title].length > 20 || typeof nativeText.summary !== 'string'
    || [...nativeText.summary].length > 1000 || /[\r\n]/.test(nativeText.title) || !path.isAbsolute(nativeText.approvalPath || '')) throw fail('xhs_reviewed_native_text_required');
  const approval = json(nativeText.approvalPath), review = json(approval.review_receipt);
  const bodyHash = hash(article.content), textHash = hash(canonical({title:nativeText.title,summary:nativeText.summary}));
  if (approval.schema_version !== 1 || approval.platform !== 'xiaohongshu' || approval.approved !== true
    || approval.source_article_id !== article.sourceArticleId || approval.source_title !== article.title
    || approval.source_summary_sha256 !== hash(article.summary || '') || approval.body_sha256 !== bodyHash
    || approval.native_text_sha256 !== textHash || approval.metadata?.executor !== 'codex' || !approval.metadata.sessionId
    || !Number.isFinite(Date.parse(approval.reviewed_at)) || !approval.reviewer
    || review.approved !== true || review.source_article_id !== article.sourceArticleId || review.body_sha256 !== bodyHash
    || review.native_text_sha256 !== textHash || review.output?.approved !== true || !Number.isFinite(review.output.confidence) || review.output.confidence < .8
    || !Array.isArray(review.output.issues) || review.output.issues.length || review.metadata?.executor !== 'codex'
    || review.metadata.sessionId !== approval.metadata.sessionId) throw fail('xhs_native_text_review_changed');
  return {title:nativeText.title,summary:nativeText.summary,native_text_sha256:textHash,approval_sha256:hash(canonical(approval)),
    review_receipt_sha256:hash(canonical(review)),metadata:approval.metadata};
}

function sourceImageFiles(files) {
  if (!Array.isArray(files) || !files.length || files.length > 6) throw fail('xhs_source_images_required');
  return files.map(filename => {
    if (!path.isAbsolute(filename)) throw fail('xhs_absolute_image_path_required');
    const b = fs.readFileSync(filename);
    const isPng = b.length >= 24 && b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    if (isPng) return { path: filename, sha256: hash(b), width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    const { decodeImageSource } = require('../imported-article-media');
    const decoded = decodeImageSource(filename);
    return { path: filename, sha256: decoded.sha256, width: decoded.width || 0, height: decoded.height || 0 };
  });
}

async function readXhsLongContent(page, article, formatted = false) {
  return evaluateXhsReadOnly(page,(expected) => {
    const norm = value => String(value || '').replace(/\s+/g,'');
    const x = document.createElement('div');x.innerHTML = expected.html;
    const roots = expected.formatted ? [...document.querySelectorAll('.editor-item-new .tiptap.ProseMirror')]
      : [...document.querySelectorAll('.tiptap.ProseMirror[contenteditable=true]')];
    const title = expected.formatted ? document.querySelector('.cover-container [data-dom-type=title]')?.textContent
      : document.querySelector('textarea[placeholder="输入标题"]')?.value;
    const text = roots.map(n => n.textContent).join('');
    const images = roots.flatMap(n => [...n.querySelectorAll('img')]).map(i => ({src:i.currentSrc||i.src,width:i.naturalWidth,height:i.naturalHeight,
      loaded:i.complete === true, displayed:i.getBoundingClientRect().width > 0}));
    return {url:location.href,title,title_matched:expected.formatted?norm(title)===norm(expected.title):title === expected.title,body_matched:roots.length > 0 && norm(text) === norm(x.textContent),
      body_text:text,body_length:text.length,images,body_pages:roots.length,
      cover_media_count:expected.formatted ? document.querySelectorAll('.cover-container img,.cover-container [data-dom-type=cover]').length : 0,
      cover_summary:expected.formatted ? document.querySelector('.cover-container [data-dom-type=summary]')?.textContent?.trim() || '' : '',
      buttons:[...document.querySelectorAll('button')].map(n=>({text:n.innerText.trim(),disabled:n.disabled})).filter(n=>n.text)};
  }, {title:article.title,html:nativeLongHTML(article),formatted});
}

async function readXhsFinalCardsOnce(page,cache) {
  const value=await evaluateXhsReadOnly(page,async cached => {
    const imgs = [...document.querySelectorAll('img.img.preview')];
    const entries=await Promise.all(imgs.map(async(image,index)=>{
      if (!image.complete || !image.naturalWidth || !image.naturalHeight)return {card:{loaded:false}};
      const src = image.currentSrc || image.src, url = new URL(src);
      if (!(url.protocol === 'blob:' && url.origin === location.origin || url.protocol === 'https:' && /(^|\.)xhscdn\.com$/.test(url.hostname))) throw Error('unbound_native_card_origin');
      const old=cached[index];
      // Blob URLs are immutable. Reuse only this flow's same source, order,
      // dimensions and loaded state; HTTPS still requires a fresh byte read.
      if(url.protocol==='blob:'&&old?.src===src&&old.card.loaded===true&&old.card.width===image.naturalWidth&&old.card.height===image.naturalHeight)return old;
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),4000);let bytes;try{const r=await fetch(src,{signal:controller.signal});if(!r.ok)throw Error('native_card_unreadable');bytes=await r.arrayBuffer();}finally{clearTimeout(timer);}
      const digest = await crypto.subtle.digest('SHA-256',bytes);
      return {src,card:{sha256:[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join(''),width:image.naturalWidth,height:image.naturalHeight,loaded:true,bytes:bytes.byteLength}};
    }));
    const title = document.querySelector('input[placeholder*="填写标题"]')?.value || '';
    const e = document.querySelector('.tiptap.ProseMirror[contenteditable=true]');
    const caption = e?.innerText?.trim() || '', text = document.body.innerText || '';
    const host = document.querySelector('xhs-publish-btn');
    const limit = document.querySelector('.title-area .status')?.textContent?.match(/\d+\s*\/\s*(\d+)/);
    return {url:location.href,title,caption,cards:entries.map(entry=>entry.card),card_cache:entries,public_visible:text.includes('公开可见'),
      image_limit:limit ? Number(limit[1]) : null,image_editor:text.includes('图片编辑'),final_host:!!host,disabled:host?.getAttribute('submit-disabled') !== 'false'};
  },cache?.page===page?cache.entries:[]);
  if(cache){cache.page=page;cache.entries=value.card_cache;}
  delete value.card_cache;return value;
}

// The native card conversion can finish while its background CDP response
// times out. Read the same owned page after real rendering; never repeat Next.
async function readXhsFinalCards(page, options = {}) {
  try { return await readXhsFinalCardsOnce(page,options.cache); }
  catch (error) {
    if (!/timed out|超时/i.test(error.message) || typeof page.bridgeCommand !== 'function'
      || !Number.isSafeInteger(page.tabId) || !page.control?.ownedTabIds?.has(page.tabId)) throw error;
    // Publication policy forbids selecting tabs, including focus:false. Only
    // repeat this read against the same page; never replay a native action.
    await (options.sleep|| (ms=>new Promise(r=>setTimeout(r,ms))))(450);
    const state=await readXhsFinalCardsOnce(page,options.cache);
    if(options.evidenceDir)write(options.evidenceDir,'xhs-long-card-readback',{tab_id:page.tabId,background_only:true});
    return state;
  }
}

// A file paste can finish its second native upload after the first image has
// already loaded. Settle the same editor before pagination; never upload again.
async function settleXhsLongImages(page, article, files, received, options = {}) {
  const sleep=options.sleep || (ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  const same=(a,b)=>a?.src===b?.src&&a?.width===b?.width&&a?.height===b?.height&&a?.loaded===b?.loaded;
  let stable=0,deleted=false;
  for(let attempt=0;attempt<40;attempt++){
    if(options.signal?.aborted)throw fail('xhs_long_cancelled');
    const state=await readXhsLongContent(page,article);
    if(!state.title_matched||!state.body_matched||received.images.some((image,index)=>!same(image,state.images[index])))throw fail('xhs_long_upload_source_changed');
    if(state.images.length===files.length){
      if(++stable>=9)return state;
    }else{
      stable=0;
      if(deleted||state.images.length!==files.length+1)throw fail('xhs_long_extra_image_unconfirmed');
      const extra=state.images.at(-1),original=state.images[files.length-1],source=files.at(-1);
      if(!extra.loaded||extra.width!==source.width||extra.height!==source.height)throw fail('xhs_long_extra_image_unconfirmed');
      const hashes=await evaluateXhsReadOnly(page,async sources=>{
        const images=[...document.querySelectorAll('.tiptap.ProseMirror[contenteditable=true] img')];
        const current=images.slice(-2).map(image=>image.currentSrc||image.src);
        if(JSON.stringify(current)!==JSON.stringify(sources))throw Error('xhs_extra_image_changed');
        const result=[];
        for(const src of sources){const url=new URL(src);if(url.protocol!=='https:'||!/(^|\.)xhscdn\.com$/.test(url.hostname))throw Error('xhs_extra_image_origin_changed');const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),4000);try{const response=await fetch(src,{signal:controller.signal});if(!response.ok)throw Error('xhs_extra_image_unreadable');const digest=await crypto.subtle.digest('SHA-256',await response.arrayBuffer());result.push([...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join(''));}finally{clearTimeout(timer);}}
        return result;
      },[original.src,extra.src]);
      if(hashes.length!==2||hashes.some(value=>value!==source.sha256))throw fail('xhs_long_extra_image_unconfirmed');
      const target={count:state.images.length,src:extra.src};
      if(options.evidenceDir)write(options.evidenceDir,`xhs-long-delayed-image-${files.length-1}-intent`,{state,source,hashes,target},true);
      await evaluateXhsNative(page,selectXhsLastExtraImage,target);
      const selected=await evaluateXhsReadOnly(page,readXhsNativeImageUpload);
      if(selected.selected_count!==1||selected.selected_image_indices?.length!==1||selected.selected_image_indices[0]!==target.count-1)throw fail('xhs_extra_image_selection_unconfirmed');
      const beforeDelete=await readXhsLongContent(page,article);
      if(!beforeDelete.title_matched||!beforeDelete.body_matched||beforeDelete.images.length!==state.images.length||state.images.some((image,index)=>!same(image,beforeDelete.images[index])))throw fail('xhs_long_upload_source_changed');
      await evaluateXhsNative(page,deleteXhsSelectedExtraImage,target);
      deleted=true;
    }
    await sleep(250);
  }
  throw fail('xhs_long_upload_settle_unconfirmed');
}

// This proof reconciles a completed upload whose response was lost. It never
// pastes, uploads, formats or changes a saved draft while gathering evidence.
async function readXhsBodyRecovery(page,article,files,{draftId,platformUserId}={}){
  const body=await readXhsLongContent(page,article);
  if(!body.title_matched||!body.body_matched||![files.length,files.length+1].includes(body.images.length)
    ||body.images.some((image,index)=>{const source=files[Math.min(index,files.length-1)];return !image.loaded||image.width!==source.width||image.height!==source.height;}))throw fail('xhs_body_recovery_source_changed');
  const imageHashes=await readXhsNativeImageHashes(page,body.images.map(image=>image.src));
  if(imageHashes.some((sha,index)=>sha!==files[Math.min(index,files.length-1)].sha256))throw fail('xhs_body_recovery_image_bytes_changed');
  const nativeDraft=await readXhsSavedLongBody(page,article,{draftId,platformUserId,body});
  return {body,image_hashes:imageHashes,native_draft:nativeDraft};
}

async function readXhsSavedLongBody(page,article,{draftId,platformUserId,body}){
  return evaluateXhsReadOnly(page,async expected=>await new Promise((resolve,reject)=>{
    const q=indexedDB.open('draft-database-v1');q.onerror=()=>reject(Error('xhs_body_draft_unreadable'));
    q.onsuccess=()=>{const db=q.result,r=db.transaction('article-draft','readonly').objectStore('article-draft').get(expected.draftId);
      r.onerror=()=>{db.close();reject(Error('xhs_body_draft_unreadable'));};
      r.onsuccess=()=>{try{const d=r.result,a=d?.content?.articleStore,text=[],sources=[];
        const visit=node=>{if(!node)return;if(typeof node.text==='string')text.push(node.text);if(node.type==='image')for(const image of node.attrs?.imgs||[])sources.push(image.src);for(const child of node.content||[])visit(child);};visit(a?.richJson);
        if(d?.draftId!==expected.draftId||d?.uid!==expected.uid||a?.articleTitle!==expected.title||text.join('')!==expected.bodyText||JSON.stringify(sources)!==JSON.stringify(expected.sources))throw Error('xhs_body_saved_draft_changed');
        resolve({draft_id:d.draftId,uid:d.uid,title:a.articleTitle,body_text:text.join(''),image_sources:sources});
      }catch(error){reject(error);}finally{db.close();}};
    };
  }),{draftId,uid:platformUserId,title:article.title,bodyText:body.body_text,sources:body.images.map(image=>image.src)});
}

async function captureXhsBodyRecovery(page,article,options){
  const binding=json(options.bindingPath),files=sourceImageFiles(article.images),cover=sourceImageFiles([options.coverImage.path])[0],c=options.stageContext;
  if(binding.source_article_id!==article.sourceArticleId||binding.source_title!==article.title||binding.body_sha256!==hash(article.content)
    ||canonical(binding.images)!==canonical(files.map(({sha256,width,height})=>({sha256,width,height})))
    ||canonical(binding.cover_source)!==canonical({sha256:cover.sha256,width:cover.width,height:cover.height})
    ||!c.browserId||![c.tabId,c.groupId,c.taskRecordId,c.accountId,c.jobId].every(Number.isSafeInteger)||!options.draftId||!options.platformUserId)throw fail('xhs_body_recovery_binding_changed');
  const readback=await readXhsBodyRecovery(page,article,files,options);
  const proof={schema_version:1,platform:'xiaohongshu',recovery_phase:'body_before_format',source_article_id:article.sourceArticleId,
    source_task_record_id:c.taskRecordId,source_job_id:c.jobId,publish_account_id:c.accountId,source_title:article.title,body_sha256:binding.body_sha256,
    created_for_task:true,submitted:false,browser_id:c.browserId,tab_id:c.tabId,group_id:c.groupId,url:readback.body.url,native_draft_id:options.draftId,
    platform_user_id:options.platformUserId,source_images:binding.images,cover_source:binding.cover_source,...readback};
  write(options.evidenceDir,'xhs-long-body-recovery-proof',proof,true);return proof;
}

async function recoverXhsLongBody(page,article,files,proof,directory,options){
  const current=await readXhsBodyRecovery(page,article,files,{draftId:proof.native_draft_id,platformUserId:proof.platform_user_id});
  if(canonical(current)!==canonical({body:proof.body,image_hashes:proof.image_hashes,native_draft:proof.native_draft}))throw fail('xhs_body_recovery_readback_changed');
  // settleXhsLongImages checks both final image hashes before its one native
  // selection/Backspace and preserves the complete text and original prefix.
  const result=await settleXhsLongImages(page,article,files,{images:current.body.images.slice(0,files.length)},{...options,evidenceDir:directory});
  write(directory,'xhs-long-body-resume',{proof,current,result,no_repeated_body_or_upload:true},true);return result;
}

async function readXhsFormattedImageHashes(page, expected) {
  return evaluateXhsReadOnly(page,async sources=>{
    const images=[...document.querySelectorAll('.editor-item-new .tiptap.ProseMirror img')];
    if(JSON.stringify(images.map(i=>i.currentSrc||i.src))!==JSON.stringify(sources))throw Error('xhs_formatted_images_changed');
    const hashes=[];
    for(const src of sources){const url=new URL(src);if(url.protocol!=='https:'||!/(^|\.)xhscdn\.com$/.test(url.hostname))throw Error('xhs_formatted_image_origin_changed');const response=await fetch(src);if(!response.ok)throw Error('xhs_formatted_image_unreadable');const digest=await crypto.subtle.digest('SHA-256',await response.arrayBuffer());hashes.push([...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join(''));}
    return hashes;
  },expected.images.map(i=>i.src));
}

async function captureXhsFormattedRecovery(page, article, options) {
  const binding=json(options.bindingPath),failed=json(options.failurePath),files=sourceImageFiles(article.images),cover=sourceImageFiles([options.coverImage.path])[0],c=options.stageContext;
  if(binding.source_article_id!==article.sourceArticleId||binding.source_title!==article.title||binding.body_sha256!==hash(article.content)
    ||canonical(binding.images)!==canonical(files.map(({sha256,width,height})=>({sha256,width,height})))
    ||canonical(binding.cover_source)!==canonical({sha256:cover.sha256,width:cover.width,height:cover.height})
    ||!c.browserId||![c.tabId,c.groupId,c.taskRecordId,c.accountId,c.jobId].every(Number.isSafeInteger)||!options.draftId)throw fail('xhs_formatted_recovery_binding_changed');
  const current=await readXhsLongContent(page,article,true);
  if(!current.body_matched||!current.title_matched||current.cover_media_count!==0||current.cover_summary
    ||current.body_text!==failed.body_text||current.title!==failed.title||canonical(current.images)!==canonical(failed.images)
    ||current.images.length!==files.length+1)throw fail('xhs_formatted_recovery_draft_changed');
  const hashes=await readXhsFormattedImageHashes(page,current),expected=[...files.map(f=>f.sha256),files.at(-1).sha256];
  if(canonical(hashes)!==canonical(expected))throw fail('xhs_formatted_duplicate_bytes_unconfirmed');
  const proof={schema_version:1,platform:'xiaohongshu',recovery_phase:'formatted_body',source_article_id:article.sourceArticleId,source_task_record_id:c.taskRecordId,
    source_job_id:c.jobId,publish_account_id:c.accountId,source_title:article.title,body_sha256:binding.body_sha256,created_for_task:true,submitted:false,
    browser_id:c.browserId,tab_id:c.tabId,group_id:c.groupId,url:current.url,source_images:binding.images,cover_source:binding.cover_source,
    native_draft_id:options.draftId,formatted:current,formatted_image_hashes:hashes,created_at:new Date().toISOString()};
  write(options.evidenceDir,'xhs-long-formatted-recovery-proof',proof,true);
  return path.join(options.evidenceDir,'xhs-long-formatted-recovery-proof.json');
}

async function recoverXhsFormattedBody(page,article,files,proof,directory) {
  const current=await readXhsLongContent(page,article,true),expectedHashes=[...files.map(f=>f.sha256),files.at(-1).sha256];
  if(!current.title_matched||!current.body_matched||current.cover_media_count!==0||current.cover_summary||current.images.length!==files.length+1
    ||current.body_text!==proof.formatted.body_text||current.title!==proof.formatted.title||canonical(current.images)!==canonical(proof.formatted.images)
    ||canonical(proof.formatted_image_hashes)!==canonical(expectedHashes)||canonical(await readXhsFormattedImageHashes(page,current))!==canonical(expectedHashes))throw fail('xhs_formatted_recovery_draft_changed');
  write(directory,'xhs-long-formatted-duplicate-intent',{source_job_id:proof.source_job_id,native_draft_id:proof.native_draft_id,current,hashes:expectedHashes},true);
  const target={count:current.images.length,src:current.images.at(-1).src};
  await page.evaluateFunction(target=>{
    const images=[...document.querySelectorAll('.editor-item-new .tiptap.ProseMirror img')],image=images.at(-1),root=image?.closest('.tiptap.ProseMirror'),wrapper=image?.closest('[data-node-view-wrapper]');
    if(images.length!==target.count||(image?.currentSrc||image?.src)!==target.src||!root||root.getAttribute('contenteditable')!=='true'||!wrapper||!root.contains(wrapper)||wrapper.querySelectorAll('img').length!==1||!wrapper.querySelector('[data-dom-type=image]')?.contains(image))throw Error('xhs_formatted_extra_image_changed');
    root.focus();image.scrollIntoView({block:'center'});const r=image.getBoundingClientRect();if(!r.width||!r.height)throw Error('xhs_formatted_extra_image_not_visible');
    const event={bubbles:true,cancelable:true,button:0,buttons:1,clientX:r.x+r.width/2,clientY:r.y+r.height/2,detail:1};
    wrapper.dispatchEvent(new MouseEvent('mousedown',event));wrapper.dispatchEvent(new MouseEvent('mouseup',{...event,buttons:0}));
  },target);
  const selected=await readXhsLongContent(page,article,true);
  if(!selected.body_matched||!selected.title_matched||canonical(selected.images)!==canonical(current.images))throw fail('xhs_formatted_recovery_selection_changed');
  await page.evaluateFunction(target=>{
    const roots=[...document.querySelectorAll('.editor-item-new .tiptap.ProseMirror')],images=roots.flatMap(n=>[...n.querySelectorAll('img')]),image=images.at(-1);
    const root=image?.closest('.tiptap.ProseMirror'),wrapper=image?.closest('[data-node-view-wrapper]');
    // Paginated long articles keep one independent Tiptap selection per page.
    // Only the focused editor's exact last image node may receive Backspace.
    const selected=[...root?.querySelectorAll('.ProseMirror-selectednode')||[]];
    if(images.length!==target.count||(image?.currentSrc||image?.src)!==target.src||document.activeElement!==root||selected.length!==1||selected[0]!==wrapper||wrapper.querySelectorAll('img').length!==1||!wrapper.querySelector('[data-dom-type=image]')?.contains(image))throw Error('xhs_formatted_extra_selection_unconfirmed');
    root.dispatchEvent(new KeyboardEvent('keydown',{key:'Backspace',code:'Backspace',keyCode:8,which:8,bubbles:true,cancelable:true}));
  },target);
  let result;
  for(let i=0;i<40;i++){
    result=await readXhsLongContent(page,article,true);
    if(!result.body_matched||!result.title_matched||result.cover_media_count!==0||result.cover_summary)throw fail('xhs_formatted_recovery_content_changed');
    if(result.images.length===files.length&&canonical(result.images)===canonical(current.images.slice(0,-1))){write(directory,'xhs-long-formatted-duplicate-received',result,true);return result;}
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  throw fail('xhs_formatted_recovery_delete_unconfirmed');
}

function verifyXhsLongVisualReview(article, cards, approvalPath) {
  if(!path.isAbsolute(approvalPath||''))throw fail('xhs_independent_native_visual_required');
  const approval=json(approvalPath),review=json(approval.review_receipt);
  if(approval.schema_version!==1||approval.platform!=='xiaohongshu'||approval.source_article_id!==article.sourceArticleId
    ||approval.body_sha256!==hash(article.content)||canonical(approval.cards)!==canonical(cards)||!approval.reviewer
    ||!Number.isFinite(Date.parse(approval.reviewed_at))||approval.metadata?.executor!=='codex'||!approval.metadata.sessionId
    ||review.output?.approved!==true||!Number.isFinite(review.output.confidence)||review.output.confidence<.8
    ||!Array.isArray(review.output.issues)||review.output.issues.length||review.metadata?.executor!=='codex'
    ||review.metadata.sessionId!==approval.metadata.sessionId)throw fail('xhs_native_visual_review_changed');
  const frozen=json(review.frozenPath);
  if(frozen.phase!=='frozen'||frozen.input_hash!==review.inputHash||frozen.metadata?.sessionId!==review.metadata.sessionId
    ||frozen.metadata?.executor!=='codex'||!Number.isFinite(Date.parse(frozen.completed_at)))throw fail('xhs_native_visual_receipt_unfrozen');
  return {approval_sha256:hash(canonical(approval)),review_sha256:hash(canonical(review)),session_id:review.metadata.sessionId};
}

async function exportXhsFinalCards(page, directory, expected, options={}) {
  if(canonical((await readXhsFinalCards(page,{cache:options.cardCache})).cards)!==canonical(expected))throw fail('xhs_native_export_changed');
  const ordered=[];
  for(let index=0;index<expected.length;index++){
    const prefix=path.join(directory,`native-card-${String(index+1).padStart(2,'0')}`),existing=['png','jpg'].map(ext=>prefix+'.'+ext).filter(file=>fs.existsSync(file));
    if(existing.length>1)throw fail('xhs_native_export_changed');
    const reuse=(options.verifiedExports||[]).find(image=>image.sha256===expected[index].sha256&&image.width===expected[index].width&&image.height===expected[index].height&&image.bytes===expected[index].bytes);
    const retained=existing[0]||reuse?.path;
    let bytes,r;
    if(retained){
      if(!path.isAbsolute(retained))throw fail('xhs_native_export_changed');const stat=fs.lstatSync(retained);
      if(!stat.isFile()||stat.isSymbolicLink())throw fail('xhs_native_export_changed');bytes=fs.readFileSync(retained);r={width:expected[index].width,height:expected[index].height};
    }else{
    const read=()=>evaluateXhsReadOnly(page,async index=>{const i=document.querySelectorAll('img.img.preview')[index];if(!i?.complete)throw Error('native_card_not_loaded');const b=await(await fetch(i.currentSrc||i.src)).arrayBuffer();let s='';for(const n of new Uint8Array(b))s+=String.fromCharCode(n);return {base64:btoa(s),width:i.naturalWidth,height:i.naturalHeight};},index);
    try{r=await read();}catch(error){if(!/timed out|timeout|超时/i.test(String(error.message||error)))throw error;r=await read();}
    bytes=Buffer.from(r.base64,'base64');
    }
    if(hash(bytes)!==expected[index].sha256||r.width!==expected[index].width||r.height!==expected[index].height||bytes.length!==expected[index].bytes)throw fail('xhs_native_export_changed');
    const ext=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'png':bytes.subarray(0,3).toString('hex')==='ffd8ff'?'jpg':null;
    if(!ext)throw fail('xhs_native_export_format_unsupported');
    const filename=path.join(directory,`native-card-${String(index+1).padStart(2,'0')}.${ext}`);
    if(fs.existsSync(filename)){
      const stat=fs.lstatSync(filename);
      if(!stat.isFile()||stat.isSymbolicLink()||!fs.readFileSync(filename).equals(bytes))throw fail('xhs_native_export_changed');
    }else fs.writeFileSync(filename,bytes,{flag:'wx',mode:0o600});
    ordered.push({index:index+1,path:filename,...expected[index],role:index===0?'approved_cover_vertical':index===1?'native_full_title':'native_complete_body'});
  }
  const orderedPath=path.join(directory,'xhs-long-ordered-images.json');
  if(fs.existsSync(orderedPath)){
    if(canonical(json(orderedPath))!==canonical(ordered))throw fail('xhs_native_export_changed');
  }else write(directory,'xhs-long-ordered-images',ordered,true);
  return ordered;
}

// Common stage serialization also finishes a lost export response. It only
// reads existing cards and writes local receipts; it never replays preparation.
async function persistXhsLongStage(page,article,options){
  const {binding,formatted,final,evidenceDir:directory}=options,nativeText=binding.native_text;
  if(binding.source_article_id!==article.sourceArticleId||binding.source_title!==article.title||binding.body_sha256!==hash(article.content)
    ||!formatted.body_matched||!formatted.title_matched||formatted.cover_media_count!==0
    ||final.title!==nativeText.title||final.caption!==nativeText.summary||!final.public_visible||!final.image_editor||final.disabled
    ||!final.cards?.length||final.cards.some(card=>!card.loaded)||final.cards[0].sha256!==binding.cover_source.sha256&&!options.nativeSavedCover)throw fail('xhs_qualified_stage_required');
  const current=await readXhsFinalCards(page,{cache:options.cardCache});
  if(canonical(current)!==canonical(final))throw fail('xhs_final_native_readback_changed');
  let proofPath,ordered;
  if(options.stageContext){
    const c=typeof options.stageContext==='function'?await options.stageContext():options.stageContext;
    if(!c.browserId||![c.tabId,c.groupId,c.taskRecordId,c.accountId].every(Number.isSafeInteger))throw fail('xhs_retained_stage_identity_required');
    ordered=await exportXhsFinalCards(page,directory,final.cards,{verifiedExports:options.verifiedExports,cardCache:options.cardCache});
    const proof={schema_version:1,platform:'xiaohongshu',source_article_id:article.sourceArticleId,source_task_record_id:c.taskRecordId,publish_account_id:c.accountId,
      source_job_id:options.sourceJobId||c.jobId||null,source_title:article.title,body_sha256:binding.body_sha256,created_for_task:true,submitted:false,
      browser_id:c.browserId,tab_id:c.tabId,group_id:c.groupId,url:final.url,cards:final.cards,source_images:binding.images,cover_source:binding.cover_source,
      formatted,ordered_images:ordered,created_at:new Date().toISOString(),native_draft_id:options.nativeDraftId||null};
    write(directory,'xhs-long-retained-proof',proof,true);proofPath=path.join(directory,'xhs-long-retained-proof.json');
  }else if(options.publish)throw fail('xhs_retained_stage_identity_required');
  write(directory,'xhs-long-stage',{status:'draft_ready',requires_native_visual_review:true,resume_proof_path:proofPath,ordered_images:ordered||null},true);
  return {success:true,status:'draft_ready',message:'原生长文卡片待视觉审核',submit_count:0,requires_native_visual_review:true,resume_proof_path:proofPath,ordered_images:ordered,
    source_title:article.title,native_title:nativeText.title,native_text:nativeText,evidenceDir:directory};
}

async function prependXhsLastCard(page,count,sleep = ms => new Promise(r=>setTimeout(r,ms))){
  const key='__aigeoXhsBackgroundDrag';let started=false;
  try{
    await page.evaluateFunction(({key,count})=>{
      const cards=[...document.querySelectorAll('.flex-list [data-draggable=true]')];
      if(cards.length!==count||count<2||window[key])throw Error('xhs_native_card_sort_unavailable');
      const source=cards.at(-1),r=source.getBoundingClientRect();
      if(r.width<=0||r.height<=0)throw Error('xhs_native_card_sort_unavailable');
      window[key]={source,cards,data:new DataTransfer(),x:r.x+r.width/2,y:r.y+r.height/2};
      source.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,pointerId:1,pointerType:'mouse',isPrimary:true,button:0,buttons:1,clientX:r.x+r.width/2,clientY:r.y+r.height/2}));
    },{key,count});started=true;await sleep(50);
    const data=await page.evaluateFunction(key=>{const o=window[key];o.source.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:o.data,clientX:o.x,clientY:o.y}));return {types:[...o.data.types],items:[...o.data.types].map(type=>({type,data:o.data.getData(type)}))};},key);
    if(!data?.types?.length)throw fail('xhs_native_drag_data_unconfirmed');
    await sleep(50);
    for(let index=count-2;index>=0;index--){await page.evaluateFunction(({key,index})=>{const o=window[key],target=o.cards[index],r=target.getBoundingClientRect();target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:o.data,clientX:r.x+Math.min(15,r.width/4),clientY:r.y+r.height/2}));},{key,index});await sleep(50);}
    await page.evaluateFunction(key=>{const o=window[key],target=o.cards[0],r=target.getBoundingClientRect();target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:o.data,clientX:r.x+Math.min(15,r.width/4),clientY:r.y+r.height/2}));},key);
    await sleep(50);
    const moved=await page.evaluateFunction(key=>{const o=window[key],cards=[...document.querySelectorAll('.flex-list [data-draggable=true]')];return cards.length===o.cards.length&&cards[0]===o.source&&cards.slice(1).every((n,i)=>n===o.cards[i]);},key);
    if(!moved)throw fail('xhs_native_portrait_sort_unconfirmed');
  }finally{
    if(started)await page.evaluateFunction(key=>{const o=window[key];if(!o)return;o.source.dispatchEvent(new DragEvent('dragend',{bubbles:true,cancelable:true,dataTransfer:o.data}));o.source.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,cancelable:true,pointerId:1,pointerType:'mouse',isPrimary:true,button:0,buttons:0}));document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,button:0,buttons:0}));delete window[key];},key);
  }
}

// Saved drafts re-encode preview PNGs. Verify the original uploaded File in the
// native draft before reusing that preview, rather than uploading a second cover.
async function verifyXhsSavedCover(page,draftId,cover,article,userId,previewSHA) {
  if(!draftId||!userId)return false;
  return evaluateXhsReadOnly(page,input=>new Promise((resolve,reject)=>{const q=indexedDB.open('draft-database-v1');q.onerror=()=>reject(Error('xhs_saved_cover_unreadable'));q.onsuccess=()=>{const db=q.result,r=db.transaction('article-draft','readonly').objectStore('article-draft').get(input.draftId);r.onerror=()=>{db.close();reject(Error('xhs_saved_cover_unreadable'))};r.onsuccess=async()=>{try{const d=r.result;if(d?.uid!==input.userId||d.content?.articleStore?.articleTitle!==input.title){resolve(false);return}const matches=[];for(const i of d.content.draftStore.imgList||[]){if(i.fileMetadata?.width!==input.width||i.fileMetadata?.height!==input.height||!i.file?.arrayBuffer)continue;const digest=await crypto.subtle.digest('SHA-256',await i.file.arrayBuffer());if([...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('')===input.sha256){const previews=[...document.querySelectorAll('img.img.preview')].filter(p=>p.naturalWidth===input.width&&p.naturalHeight===input.height);if(previews.length!==1)continue;const blob=await(await fetch(previews[0].currentSrc||previews[0].src)).blob(),previewDigest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());if([...new Uint8Array(previewDigest)].map(n=>n.toString(16).padStart(2,'0')).join('')!==input.previewSHA)continue;const pixelBytes=async file=>{const image=await createImageBitmap(file),canvas=new OffscreenCanvas(image.width,image.height),ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);image.close();return ctx.getImageData(0,0,canvas.width,canvas.height).data},a=await pixelBytes(i.file),b=await pixelBytes(blob);if(a.length!==b.length||!a.every((v,j)=>v===b[j]))continue;matches.push({native_draft_id:d.draftId,uid:d.uid,file_id:i.fileId,source_sha256:input.sha256,preview_sha256:input.previewSHA,pixels_matched:true,width:input.width,height:input.height});}}resolve(matches.length===1?matches[0]:false)}catch(e){reject(e)}finally{db.close()}}}}),{draftId,userId,title:article.title,sha256:cover.sha256,width:cover.width,height:cover.height,previewSHA});
}

async function prepareXhsLongResumeTarget(http, resumePath, expected) {
  const bridge = require('../../easy-webbridge-client'), {getPages} = require('../../cdp-client');
  if (!bridge.isControlUri(http) || !path.isAbsolute(resumePath || '')) throw fail('xhs_explicit_resume_proof_required');
  const proof = json(resumePath), control = bridge.resolveControlHandle(http);
  const bodyRecovery=proof.recovery_phase==='body_before_format';
  const formalRecovery=proof.recovery_phase==='formal_zero_final_expiry';
  if (proof.schema_version !== 1 || proof.platform !== 'xiaohongshu' || proof.source_article_id !== expected.sourceArticleId
    || proof.source_task_record_id !== expected.taskRecordId || proof.source_title !== expected.title || proof.body_sha256 !== hash(expected.content)
    || proof.created_for_task !== true || proof.submitted !== false || proof.browser_id !== control.browserId
    || proof.publish_account_id !== expected.accountId || !Number.isSafeInteger(proof.tab_id) || !Number.isSafeInteger(proof.group_id)
    || !(bodyRecovery&&proof.body?.body_matched===true&&proof.body.title_matched===true&&proof.body.cover_media_count===0
      &&Array.isArray(proof.image_hashes)&&proof.image_hashes.length===proof.body.images?.length&&proof.platform_user_id
      ||proof.recovery_phase==='formatted_body'&&Number.isSafeInteger(proof.source_job_id)&&proof.native_draft_id&&Array.isArray(proof.formatted_image_hashes)
      || Array.isArray(proof.cards)&&proof.cards.length) || !bodyRecovery&&(proof.formatted?.body_matched !== true || proof.formatted.title_matched !== true || proof.formatted.cover_media_count !== 0)
    || (bodyRecovery||proof.recovery_phase==='cards_before_cover')&&(!proof.native_draft_id||!Number.isSafeInteger(expected.jobId)||proof.source_job_id!==expected.jobId)
    || formalRecovery&&!verifyXhsFormalZeroFinalExpiryProof(proof,expected)) throw fail('xhs_resume_source_binding_changed');
  const target = (await getPages(http)).find(t => Number(t.id) === proof.tab_id && t.groupId === proof.group_id);
  if (!target || target.url !== proof.url || new URL(target.url).hostname !== 'creator.xiaohongshu.com') throw fail('xhs_retained_draft_unavailable');
  // This explicit source/task/account-bound proof is the ownership transfer;
  // no other existing tab or group is adopted.
  control.ownedTabIds.add(proof.tab_id);control.ownedGroupIds.add(proof.group_id);
  return {target,proof};
}

// An expired zero-final claim may resume only the original saved draft. The
// new claim, original uploaded File bytes/file IDs, and both visual reviews
// are bound before the existing native publisher receives the owned tab.
function verifyXhsFormalZeroFinalExpiryProof(proof, expected) {
  const recovery=proof?.formal_recovery;
  if(!recovery||!Number.isSafeInteger(expected.jobId)||expected.jobId<=recovery.previous_job_id
    ||recovery.job_id!==expected.jobId||recovery.previous_job_id!==proof.source_job_id
    ||recovery.input_sha256!==expected.zeroFinalInputSHA||!/^[a-f0-9]{64}$/.test(recovery.input_sha256||''))return false;
  const readBound=ref=>{
    if(!ref||!path.isAbsolute(ref.path||'')||!/^[a-f0-9]{64}$/.test(ref.sha256||''))return null;
    const bytes=fs.readFileSync(ref.path);
    return hash(bytes)===ref.sha256?JSON.parse(bytes):null;
  };
  try {
    const retained=readBound(recovery.original_proof),review=readBound(recovery.original_review),stage=readBound(recovery.original_stage),
      live=readBound(recovery.live_readback),previewReview=readBound(recovery.preview_review);
    if(!retained||!review||!stage||!live||!previewReview||review.stage_file_sha256!==recovery.original_stage.sha256
      ||stage.resume_proof_path!==recovery.original_proof.path
      ||stage.status!=='draft_ready'||stage.success!==true||stage.submit_count!==0
      ||stage.requires_native_visual_review!==true
      ||!Array.isArray(stage.ordered_images)||stage.ordered_images.length!==retained.cards.length
      ||stage.ordered_images.some((card,index)=>card.sha256!==retained.cards[index].sha256)
      ||retained.source_job_id!==recovery.previous_job_id
      ||retained.native_draft_id!==proof.native_draft_id||retained.source_article_id!==proof.source_article_id
      ||retained.source_task_record_id!==proof.source_task_record_id||retained.publish_account_id!==proof.publish_account_id
      ||retained.body_sha256!==proof.body_sha256||retained.source_title!==proof.source_title
      ||retained.browser_id!==proof.browser_id||retained.submitted!==false||retained.created_for_task!==true
      ||canonical(retained.formatted)!==canonical(proof.formatted)
      ||canonical(retained.source_images)!==canonical(proof.source_images)
      ||canonical(retained.cover_source)!==canonical(proof.cover_source)
      ||review.approved!==true||review.reviewer!=='/root'||review.job_id!==recovery.previous_job_id
      ||review.task_id!==proof.source_task_record_id||review.source_article_id!==proof.source_article_id
      ||review.body_and_all_seven_images_reviewed!==true||review.final_ready_reviewed!==true
      ||!Array.isArray(review.card_hashes)||review.card_hashes.length!==retained.cards.length
      ||review.card_hashes.some((value,index)=>value!==retained.cards[index].sha256)
      ||live.native_draft_id!==proof.native_draft_id||live.previous_job_id!==recovery.previous_job_id
      ||live.source_article_id!==proof.source_article_id||live.task_id!==proof.source_task_record_id
      ||live.browser_id!==proof.browser_id||live.tab_id!==proof.tab_id||live.group_id!==proof.group_id
      ||live.identity_source!=='creator_api'||live.creator_api_code!==0
      ||live.platform_user_id!==expected.platformUserId||live.publisher_draft_id!==proof.native_draft_id
      ||live.publisher_is_from_draft!==true||live.publisher_publish_type!==1||live.publisher_has_been_published!==false
      ||live.image_editor!==true||live.public_visible!==true||live.disabled!==false
      ||live.title!==expected.nativeTitle||live.caption!==expected.nativeSummary
      ||!Array.isArray(live.source_files)||!Array.isArray(live.preview_cards)
      ||live.source_files.length!==retained.cards.length||live.preview_cards.length!==proof.cards.length
      ||live.source_files.some((file,index)=>file.index!==index+1||file.sha256!==retained.cards[index].sha256
        ||file.bytes!==retained.cards[index].bytes||file.width!==retained.cards[index].width||file.height!==retained.cards[index].height
        ||!/^spectrum\//.test(file.file_id||''))
      ||live.preview_cards.some((card,index)=>card.index!==index+1||card.sha256!==proof.cards[index].sha256
        ||card.bytes!==proof.cards[index].bytes||card.width!==proof.cards[index].width||card.height!==proof.cards[index].height)
      ||new Set(live.source_files.map(file=>file.file_id)).size!==live.source_files.length
      ||previewReview.approved!==true||previewReview.reviewer!=='/root'
      ||previewReview.previous_job_id!==recovery.previous_job_id
      ||previewReview.source_article_id!==proof.source_article_id||previewReview.task_id!==proof.source_task_record_id
      ||previewReview.native_draft_id!==proof.native_draft_id||previewReview.original_review_preserved!==true
      ||!Number.isFinite(Date.parse(live.observed_at||''))||Math.abs(Date.now()-Date.parse(live.observed_at))>15*60*1000)return false;
    const covered=new Set(previewReview.first_five_pixels_unchanged_reuse_original_review===true&&proof.cards.length===7?[1,2,3,4,5]:[]);
    for(const card of previewReview.cards||[]){
      if(card.reviewed!==true||!Number.isSafeInteger(card.index)||card.index<1||card.index>proof.cards.length
        ||card.sha256!==proof.cards[card.index-1].sha256||card.width!==proof.cards[card.index-1].width
        ||card.height!==proof.cards[card.index-1].height)return false;
      covered.add(card.index);
    }
    return proof.cards.every((card,index)=>card.sha256===retained.cards[index].sha256||covered.has(index+1));
  }catch{return false;}
}

// Reopening a native draft can serialize every preview as a new PNG. A new
// byte-bound visual review is required; the original upload proof stays intact.
function verifyXhsReopenedFinalProof(proof) {
  const readBound = receipt => {
    if (!receipt || !path.isAbsolute(receipt.path || '') || hash(fs.readFileSync(receipt.path)) !== receipt.sha256) throw fail('xhs_reopened_receipt_changed');
    return json(receipt.path);
  };
  const old=readBound(proof.reopened_from), selected=readBound(proof.reopened_selection), review=readBound(proof.reopened_review);
  const keys=['source_article_id','source_task_record_id','publish_account_id','source_title','body_sha256','native_draft_id','browser_id'];
  if(proof.recovery_phase!=='reopened_final'||!proof.native_draft_id||!Number.isSafeInteger(proof.source_job_id)
    ||keys.some(key=>proof[key]!==old[key])||old.submitted!==false||old.created_for_task!==true
    ||old.formatted?.body_matched!==true||old.formatted?.title_matched!==true||old.formatted?.cover_media_count!==0
    ||canonical(proof.formatted)!==canonical(old.formatted)||canonical(proof.source_images)!==canonical(old.source_images)
    ||canonical(proof.cover_source)!==canonical(old.cover_source)||old.cards?.[0]?.sha256!==old.cover_source?.sha256
    ||proof.cards?.length!==old.cards?.length||proof.cards.some((card,i)=>!card.loaded||card.width!==old.cards[i].width||card.height!==old.cards[i].height)
    ||selected.read_only!==true||selected.native_draft_id!==proof.native_draft_id||selected.source_article_id!==proof.source_article_id
    ||selected.task_id!==proof.source_task_record_id||selected.job_id!==proof.source_job_id||selected.publish_account_id!==proof.publish_account_id
    ||selected.tab_id!==proof.tab_id||selected.group_id!==proof.group_id||canonical(selected.current.cards)!==canonical(proof.cards)
    ||selected.formal?.task?.id!==proof.source_task_record_id||selected.formal?.job?.id!==proof.source_job_id
    ||selected.formal.job.record_id!==proof.source_task_record_id||selected.formal.job.status!=='running'
    ||Object.keys(selected.formal.task.payload?.publication_executions||{}).length||selected.formal.task.payload?.submission_intent_at
    ||review.approved!==true||review.reviewer!=='codex-actual-card-inspection'||!Number.isFinite(Date.parse(review.reviewed_at))
    ||review.native_draft_id!==proof.native_draft_id||review.source_job_id!==proof.source_job_id
    ||keys.filter(key=>key!=='browser_id').some(key=>review[key]!==proof[key])
    ||canonical(review.cards)!==canonical(proof.cards)||canonical(review.cover_source)!==canonical(proof.cover_source)
    ||canonical(review.source_images)!==canonical(proof.source_images)||review.full_body_and_table_checked!==true||review.cover_checked!==true
    ||!Array.isArray(review.issues)||review.issues.length) throw fail('xhs_reopened_review_binding_changed');
  return true;
}

async function runXhsLongArticlePublishFlow(page, article, options) {
  const directory = options.evidenceDir;if (!path.isAbsolute(directory || '')) throw fail('xhs_private_evidence_directory_required');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  if(fs.existsSync(path.join(directory,'xhs-long-submit-intent.json')))throw fail('xhs_existing_submission_readback_only');
  const nativeText = verifyXhsNativeText(article, options.nativeText), files = sourceImageFiles(article.images);
  const imported=['imported_article','existing_article','standard_article'].includes(nativeText.mode);
  let cover;
  if (options.coverImage?.mode === 'standard_article' && path.isAbsolute(options.coverImage.path || '')) {
    cover = sourceImageFiles([options.coverImage.path])[0];
  } else {
    if(!options.coverImage||!path.isAbsolute(options.coverImage.path||'')||!/^[a-f0-9]{64}$/.test(options.coverImage.sha256||''))throw fail('xhs_approved_portrait_required');
    cover=sourceImageFiles([options.coverImage.path])[0];
    if(options.coverImage.sha256!==cover.sha256||options.coverImage.width!==cover.width||options.coverImage.height!==cover.height||cover.width*4!==cover.height*3)throw fail('xhs_approved_portrait_required');
  }
  const binding = {schema_version:1,platform:'xiaohongshu',source_article_id:article.sourceArticleId,source_title:article.title,
    body_sha256:hash(article.content),source_summary_sha256:hash(article.summary||''),native_text:nativeText,
    cover_source:{sha256:cover.sha256,width:cover.width,height:cover.height},images:files.map(({sha256,width,height})=>({sha256,width,height}))};
  const oldBindingPath = path.join(directory,'xhs-long-binding.json');
  if (fs.existsSync(oldBindingPath) && canonical(json(oldBindingPath)) !== canonical(binding)) throw fail('xhs_long_binding_changed');
  if (!fs.existsSync(oldBindingPath)) write(directory,'xhs-long-binding',binding,true);
  const sleep = options.sleep || (ms => new Promise(r=>setTimeout(r,ms)));
  const cardReadCache={};
  const readFinal=()=>readXhsFinalCards(page,{sleep,evidenceDir:directory,cache:cardReadCache});
  const poll = async (name, fn, accept, limit = 120) => {
    let value;for(let i=0;i<limit;i++){if(options.signal?.aborted)throw fail('xhs_long_cancelled');value=await fn();if(accept(value))return value;await sleep(250);}
    write(directory,`xhs-long-${name}-failed`,value);throw fail(`xhs_long_${name}_unconfirmed`);
  };
  const recheck = () => {
    if(options.signal?.aborted)throw fail('xhs_long_cancelled');
    if(canonical(verifyXhsNativeText(article,options.nativeText)) !== canonical(nativeText))throw fail('xhs_native_text_review_changed');
    if(canonical(sourceImageFiles([options.coverImage.path])[0])!==canonical(cover))throw fail('xhs_cover_image_changed');
    if(canonical(sourceImageFiles(article.images)) !== canonical(files))throw fail('xhs_source_images_changed');
  };
  let formatted, final,coverUploaded=false,coverFirst=false,savedCoverBinding;
  const formattedRecovery=options.resumeProof?.recovery_phase==='formatted_body';
  const bodyRecovery=options.resumeProof?.recovery_phase==='body_before_format';
  const cardsBeforeCover=options.resumeProof?.recovery_phase==='cards_before_cover';
  const retainedFinal=Boolean(options.resumeProof&&!formattedRecovery&&!bodyRecovery&&!cardsBeforeCover);
  const formallyRecovered=options.resumeProof?.recovery_phase==='formal_zero_final_expiry';
  const nativeReadySubmit=options.publish===true&&options.submitWhenNativeReady===true;
  if(cardsBeforeCover){
    const p=options.resumeProof;
    if(options.publish||!p.native_draft_id||!Number.isSafeInteger(p.source_job_id)||p.body_sha256!==binding.body_sha256
      ||p.source_title!==article.title||canonical(p.source_images)!==canonical(binding.images)||canonical(p.cover_source)!==canonical(binding.cover_source)
      ||!p.formatted?.body_matched||!p.formatted?.title_matched||p.formatted.cover_media_count!==0||p.formatted.cover_summary
      ||p.formatted.images?.length!==files.length||p.cards?.length!==p.formatted.body_pages+1)throw fail('xhs_native_cards_recovery_stage_binding_changed');
    final=await readFinal();
    const coverMatches=async card=>{if(card?.width!==cover.width||card?.height!==cover.height)return false;if(card.sha256===cover.sha256)return true;savedCoverBinding=await verifyXhsSavedCover(page,p.native_draft_id,cover,article,options.platformUserId,card.sha256);return !!savedCoverBinding;};
    const appended=final.cards.length===p.cards.length+1&&canonical(final.cards.slice(0,-1))===canonical(p.cards)
      &&await coverMatches(final.cards.at(-1));
    coverFirst=final.cards.length===p.cards.length+1&&canonical(final.cards.slice(1))===canonical(p.cards)
      &&await coverMatches(final.cards[0]);
    coverUploaded=appended||coverFirst;
    const originalMetadata=final.title===article.title&&!final.caption;
    const preparedMetadata=final.title===nativeText.title&&final.caption===nativeText.summary;
    if(!final.image_editor||final.disabled||!coverUploaded&&canonical(final.cards)!==canonical(p.cards)
      ||!originalMetadata&&!preparedMetadata)throw fail('xhs_retained_cards_changed');
    formatted=p.formatted;
    write(directory,'xhs-long-native-cards-resume',{proof:p,current:final,no_repeated_body_upload_format_or_next:true},true);
  }else if (retainedFinal) {
    const p=options.resumeProof;
    const reopened=p.recovery_phase==='reopened_final'&&verifyXhsReopenedFinalProof(p);
    const savedCover=!formallyRecovered&&p.cards?.[0]?.sha256!==cover.sha256&&await verifyXhsSavedCover(page,p.native_draft_id,cover,article,options.platformUserId,p.cards[0].sha256);savedCoverBinding=savedCover||undefined;
    if(p.formatted?.cover_media_count!==0 || p.formatted?.body_matched!==true || p.formatted?.title_matched!==true || p.body_sha256!==binding.body_sha256 || p.source_title!==article.title || canonical(p.source_images)!==canonical(binding.images) || canonical(p.cover_source)!==canonical(binding.cover_source) || !formallyRecovered&&!reopened&&!savedCover&&p.cards?.[0]?.sha256!==cover.sha256)throw fail('xhs_resume_assets_changed');
    final=await readFinal();
    if(canonical(final.cards)!==canonical(p.cards) || !final.image_editor || final.disabled)throw fail('xhs_retained_cards_changed');
    if(options.publish&&!imported&&!nativeReadySubmit)verifyXhsLongVisualReview(article,final.cards,options.visualReview);
    formatted=p.formatted;
    const resumeReadback={proof:p,current:final,no_repeated_body_or_upload:true},resumeReadbackPath=path.join(directory,'xhs-long-resume.json');
    if(fs.existsSync(resumeReadbackPath)){
      if(canonical(json(resumeReadbackPath))!==canonical(resumeReadback))throw fail('xhs_retained_resume_readback_changed');
    }else write(directory,'xhs-long-resume',resumeReadback,true);
  } else {
    if(formattedRecovery){
      const p=options.resumeProof;
      if(options.publish||p.body_sha256!==binding.body_sha256||p.source_title!==article.title||canonical(p.source_images)!==canonical(binding.images)||canonical(p.cover_source)!==canonical(binding.cover_source))throw fail('xhs_formatted_recovery_stage_binding_changed');
      formatted=await recoverXhsFormattedBody(page,article,files,p,directory);
    }else{
    if(bodyRecovery){
      const p=options.resumeProof;
      if(options.publish||p.body_sha256!==binding.body_sha256||p.source_title!==article.title||p.platform_user_id!==options.platformUserId
        ||canonical(p.source_images)!==canonical(binding.images)||canonical(p.cover_source)!==canonical(binding.cover_source))throw fail('xhs_body_recovery_stage_binding_changed');
      await recoverXhsLongBody(page,article,files,p,directory,{sleep,signal:options.signal});
    }else{
    if(typeof options.ensureLongEditor!=='function')throw fail('xhs_long_native_editor_required');
    const transition=await options.ensureLongEditor();
    if(!transition?.clicked){
      let loginURL=false;
      try{const u=new URL(transition?.capabilities?.url);loginURL=u.protocol==='https:'&&u.hostname==='creator.xiaohongshu.com'&&u.pathname==='/login';}catch{}
      if(loginURL){
        const login=await evaluateXhsReadOnly(page,()=>({url:location.href,
          login_form:!!document.querySelector('input[placeholder="验证码"],input[type=password]'),
          login_text:/短信登录|发送验证码|登录即同意/.test(document.body?.innerText||''),
          body_editors:document.querySelectorAll('.tiptap.ProseMirror[contenteditable=true]').length}));
        if(login.url===transition.capabilities.url&&login.login_form&&login.login_text&&login.body_editors===0){
          write(directory,'xhs-long-native-login',login,true);
          return {success:false,status:'needs_user_action',publication_status:'needs_user_action',requires_user_action:true,
            failure_code:'xhs_native_login_required',submit_count:0,submission_uncertain:false,no_resubmit:true,
            message:'小红书登录失效，原生页面要求验证码登录；正文、图片和最终提交均未执行',evidenceDir:directory};
        }
      }
      throw fail('xhs_long_native_editor_required');
    }
    const blank=await page.evaluateFunction(()=>({body:document.querySelector('.tiptap.ProseMirror')?.innerText?.trim(),title:document.querySelector('textarea[placeholder="输入标题"]')?.value,limit:Number(document.querySelector('textarea[placeholder="输入标题"]')?.getAttribute('maxlength'))}));
    if(blank.body || blank.title || blank.limit!==64 || [...article.title].length>blank.limit)throw fail('xhs_refusing_to_replace_existing_long_draft');
    await page.evaluateFunction(input=>{const t=document.querySelector('textarea[placeholder="输入标题"]');const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;setter.call(t,input.title);t.dispatchEvent(new Event('input',{bubbles:true}));const e=document.querySelector('.tiptap.ProseMirror');e.focus();const s=getSelection(),r=document.createRange();r.selectNodeContents(e);s.removeAllRanges();s.addRange(r);const d=new DataTransfer();d.setData('text/html',input.html);e.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));},{title:article.title,html:nativeLongHTML(article)});
    let body=await poll('body',()=>readXhsLongContent(page,article),x=>x.title_matched&&x.body_matched);
    write(directory,'xhs-long-body',body);
    for(const [index,file] of files.entries()) {
      recheck();write(directory,`xhs-long-image-${index}-intent`,file,true);
      await page.evaluateFunction(()=>{const e=document.querySelector('.tiptap.ProseMirror');e.focus();const s=getSelection(),r=document.createRange();r.selectNodeContents(e);r.collapse(false);s.removeAllRanges();s.addRange(r);const n=document.querySelectorAll('.menu-item:has(svg path[d^="M6.91635 8.25017"])');if(n.length!==1)throw Error('native_image_toolbar_changed');});
      await options.uploadImage(file.path,imageSelector);
      body=await poll(`image_${index}`,()=>readXhsLongContent(page,article),x=>x.title_matched&&x.body_matched&&[index+1,index+2].includes(x.images.length)&&x.images.slice(0,index+1).every((i,j)=>i.loaded&&i.width===files[j].width&&i.height===files[j].height&&/^https:\/\//.test(i.src)));
      body=await settleXhsLongImages(page,article,files.slice(0,index+1),{images:body.images.slice(0,index+1)},{sleep,signal:options.signal,evidenceDir:directory});
      write(directory,`xhs-long-image-${index}-received`,{source:file,images:body.images});
    }
    }
    await page.evaluateFunction(()=>{const b=[...document.querySelectorAll('button')].filter(n=>n.innerText.trim()==='一键排版');if(b.length!==1||b[0].disabled)throw Error('native_format_control_required');b[0].click();});
    formatted=await poll('format',()=>readXhsLongContent(page,article,true),x=>x.title_matched&&x.body_matched&&x.body_pages>0&&x.buttons.some(b=>b.text==='下一步'&&!b.disabled));
    await page.evaluateFunction(()=>{const tabs=[...document.querySelectorAll('.tab')].filter(n=>n.innerText==='封面设置');if(tabs.length!==1)throw Error('native_cover_controls_required');tabs[0].click();const plain=[...document.querySelectorAll('.cover-item')].filter(n=>n.querySelector('.cover-name')?.textContent==='无图封面');if(plain.length!==1)throw Error('native_plain_cover_required');plain[0].click();for(const label of ['摘要','字数和时长']){const rows=[...document.querySelectorAll('.input-item')].filter(n=>n.querySelector('.label')?.textContent===label);if(rows.length!==1)throw Error('native_cover_toggle_changed');if(rows[0].querySelector('input[type=checkbox]')?.checked)rows[0].querySelector('.d-switch').click();}});
    formatted=await poll('complete_formatted_body',()=>readXhsLongContent(page,article,true),x=>x.title_matched&&x.body_matched&&!x.cover_summary&&x.cover_media_count===0&&x.images.length===files.length&&x.images.every((i,j)=>i.loaded&&i.width===files[j].width&&i.height===files[j].height));
    }
    write(directory,'xhs-long-formatted',formatted);
    // This intermediate editor is not the final native-card review. Capturing
    // it can stall the background tab's command queue before cards exist. Keep
    // the complete DOM readback; capture and review the actual final page below.
    await page.evaluateFunction(()=>{const b=[...document.querySelectorAll('button')].filter(n=>n.innerText.trim()==='下一步');if(b.length!==1||b[0].disabled)throw Error('native_next_control_required');b[0].click();});
    final=await poll('native_cards',readFinal,x=>x.image_editor&&x.final_host&&!x.disabled&&x.cards.length===formatted.body_pages+1&&x.cards.every(c=>c.loaded));
  }
  // Every path that has not proved a completed final draft joins the normal
  // portrait preparation once. New pre-final stages cannot skip the cover.
  let uploadedCoverSha=cover.sha256;
  if(!retainedFinal){
    if(!Number.isSafeInteger(final.image_limit)||final.cards.length+(coverUploaded?0:1)>final.image_limit||!coverUploaded&&typeof options.uploadCover!=='function')throw fail('xhs_approved_cover_capacity_unconfirmed');
    recheck();const longCards=coverUploaded?options.resumeProof.cards:final.cards;
    const standardMode=nativeText?.mode==='standard_article';
    if(!coverUploaded){
    write(directory,'xhs-long-portrait-upload-intent',cover,true);
    await options.uploadCover(cover.path,'input[type=file][multiple][accept=".jpg,.jpeg,.png,.webp"]');
    final=await poll('portrait_upload',readFinal,x=>x.cards.length===longCards.length+1&&x.cards.every(c=>c.loaded));
    const addedCard=final.cards.at(-1);
    const exactCoverMatch=addedCard.sha256===cover.sha256&&addedCard.width===cover.width&&addedCard.height===cover.height;
    const standardCoverMatch=standardMode&&addedCard.loaded===true&&addedCard.width>=200&&addedCard.height>=200;
    if(canonical(final.cards.slice(0,-1))!==canonical(longCards)||!(exactCoverMatch||standardCoverMatch))throw fail('xhs_native_portrait_upload_changed');
    uploadedCoverSha=addedCard.sha256;
    }
    const ordered=[coverFirst?final.cards[0]:final.cards.at(-1),...longCards];
    if(!coverFirst)await prependXhsLastCard(page,ordered.length,sleep);
    final=await poll('approved_portrait_first',readFinal,x=>canonical(x.cards)===canonical(ordered));
    write(directory,'xhs-long-portrait-received',{source:cover,source_cover_sha256:cover.sha256,native_cover_sha256:uploadedCoverSha,cards:final.cards,native_saved_cover:savedCoverBinding});
  }
  if(!final.cards.length||!formallyRecovered&&final.cards[0].sha256!==uploadedCoverSha&&!savedCoverBinding)throw fail('xhs_final_approved_portrait_unconfirmed');
  await page.evaluateFunction(input=>{const e=document.querySelector('.tiptap.ProseMirror[contenteditable=true]');if(!e||e.innerText.trim()&&e.innerText.trim()!==input.summary)throw Error('refusing_to_replace_existing_caption');const t=document.querySelector('input[placeholder*="填写标题"]');if(!t)throw Error('native_caption_title_required');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(t,input.title);t.dispatchEvent(new Event('input',{bubbles:true}));t.dispatchEvent(new Event('change',{bubbles:true}));if(e.innerText.trim()===input.summary)return;if(e.innerText.trim())throw Error('refusing_to_replace_existing_caption');e.focus();const s=getSelection(),r=document.createRange();r.selectNodeContents(e);s.removeAllRanges();s.addRange(r);const d=new DataTransfer();d.setData('text/plain',input.summary);e.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}));},nativeText);
  const cards=final.cards;
  const checkFinal=async()=>{recheck();const data=await readFinal();if(options.publish&&options.resumeProof&&!imported&&!nativeReadySubmit)verifyXhsLongVisualReview(article,data.cards,options.visualReview);if(data.title!==nativeText.title||data.caption!==nativeText.summary||!data.public_visible||!data.image_editor||data.disabled||canonical(data.cards)!==canonical(cards))throw fail('xhs_final_native_readback_changed');return data;};
  final=await checkFinal();write(directory,'xhs-long-final-ready',{binding,formatted,final,native_saved_cover:savedCoverBinding});
  // The platform has generated the long article and the native final fields
  // are verified. Normal publication needs no whole-page capture, card export,
  // or second model approval. Explicit historical stage recovery stays separate.
  if(nativeReadySubmit)write(directory,'xhs-long-release-policy',{mode:'native_ready_submit',additional_screenshot:false,additional_visual_review:false,body_sha256:binding.body_sha256,card_count:final.cards.length},true);
  if(!nativeReadySubmit&&!formallyRecovered&&imported&&options.publish&&typeof options.nativeReview==='function'){
    const ordered=await exportXhsFinalCards(page,directory,final.cards,{verifiedExports:options.resumeProof?.ordered_images,cardCache:cardReadCache});
    const review=await options.nativeReview({sourceArticleId:article.sourceArticleId,bodySha256:binding.body_sha256,images:ordered,formatted,final});
    if(review?.approved!==true)throw fail('xhs_imported_native_visual_hold');
    await checkFinal();
  }
  if(!options.publish||!nativeReadySubmit&&!options.resumeProof&&!(imported&&typeof options.nativeReview==='function')){
    return persistXhsLongStage(page,article,{binding,formatted,final,evidenceDir:directory,stageContext:options.stageContext,publish:options.publish,
      nativeDraftId:options.resumeProof?.native_draft_id,sourceJobId:options.resumeProof?.source_job_id,nativeSavedCover:savedCoverBinding,verifiedExports:options.resumeProof?.ordered_images,cardCache:cardReadCache});
  }
  if(typeof options.beforeSubmit!=='function'||typeof options.publishOnce!=='function')throw fail('xhs_before_submit_gate_required');
  let called=false;
  const beforeSubmit=async()=>{if(called)throw fail('xhs_submit_gate_already_used');called=true;await checkFinal();await options.beforeSubmit();await checkFinal();write(directory,'xhs-long-submit-intent',{binding_sha256:hash(canonical(binding)),card_hashes:cards.map(c=>c.sha256),at:new Date().toISOString(),phase:'native_final_click_intent'},true);};
  if(fs.existsSync(path.join(directory,'xhs-long-submit-intent.json')))throw fail('xhs_existing_submission_readback_only');
  const result=await options.publishOnce({beforeSubmit,title:nativeText.title,publish:true,signal:options.signal});
  if((result.attempted||result.submitted)&&!called)throw fail('xhs_submit_gate_bypassed');
  write(directory,'xhs-long-submission',{result,source_title:article.title,native_title:nativeText.title,native_text:nativeText,body_sha256:binding.body_sha256});
  return {success:result.submitted===true,status:result.submitted?'submitted':(result.receipt_pending||result.submission_uncertain||result.attempted)?'submission_unknown':'failed',
    publication_status:result.submitted?'submitted':(result.receipt_pending||result.submission_uncertain||result.attempted)?'submission_unknown':'failed',
    submission_uncertain:!!result.submission_uncertain,no_resubmit:!!result.no_resubmit,submit_count:result.attempted?1:0,
    source_title:article.title,native_title:nativeText.title,native_text:nativeText,publish_result:result,evidenceDir:directory,
    message:result.message,body_matched:true,images_verified:true,native_mode:'long_article'};
}
module.exports={nativeLongHTML,verifyXhsNativeText,sourceImageFiles,readXhsLongContent,readXhsFinalCards,settleXhsLongImages,readXhsBodyRecovery,readXhsSavedLongBody,captureXhsBodyRecovery,recoverXhsLongBody,captureXhsFormattedRecovery,recoverXhsFormattedBody,verifyXhsLongVisualReview,verifyXhsReopenedFinalProof,exportXhsFinalCards,persistXhsLongStage,prependXhsLastCard,prepareXhsLongResumeTarget,runXhsLongArticlePublishFlow};
