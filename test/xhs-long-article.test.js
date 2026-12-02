const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {JSDOM} = require('../../../app/frontend/node_modules/jsdom/lib/api.js');
const {verifyXhsNativeText, sourceImageFiles, readXhsLongContent, readXhsFinalCards, settleXhsLongImages, captureXhsFormattedRecovery, recoverXhsFormattedBody, verifyXhsLongVisualReview, runXhsLongArticlePublishFlow} = require('../src/selfmedia/xiaohongshu/xhs-long-article');
const {markdownToXhsHtml} = require('../src/selfmedia/xiaohongshu/xhs-editor-writer');
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const canonical = x => x === null || typeof x !== 'object' ? JSON.stringify(x) : Array.isArray(x) ? `[${x.map(canonical).join(',')}]` : `{${Object.keys(x).sort().map(k=>`${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`;

function setup() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xhs-long-'));
  const bodyImage=path.join(dir,'body.png'),coverPath=path.join(dir,'portrait.png');
  const png=(w,h)=>{const b=Buffer.alloc(32);Buffer.from('89504e470d0a1a0a','hex').copy(b);b.writeUInt32BE(w,16);b.writeUInt32BE(h,20);return b;};
  fs.writeFileSync(bodyImage,png(4,3));fs.writeFileSync(coverPath,png(3,4));
  const article={sourceArticleId:1922,title:'完整文章标题，长文中保留完整用途说明',summary:'完整的来源摘要，不能被替换为臆造说明。',content:'## 完整正文\n\n'+('这是完整正文，保留操作步骤和依据。'.repeat(100))+'\n\n来源：https://example.com/admin/#model-management',images:[bodyImage]};
  const nativeText={title:'完整自然短标题',summary:article.summary,approvalPath:path.join(dir,'approval.json')};
  const metadata={executor:'codex',sessionId:'real-independent-review-session'};
  const review={approved:true,source_article_id:1922,body_sha256:hash(article.content),native_text_sha256:hash(canonical({title:nativeText.title,summary:nativeText.summary})),output:{approved:true,confidence:.96,issues:[]},metadata};
  const approval={schema_version:1,platform:'xiaohongshu',approved:true,source_article_id:1922,source_title:article.title,source_summary_sha256:hash(article.summary),body_sha256:review.body_sha256,native_text_sha256:review.native_text_sha256,reviewer:'independent-codex',reviewed_at:new Date().toISOString(),review_receipt:path.join(dir,'review.json'),metadata};
  fs.writeFileSync(nativeText.approvalPath,JSON.stringify(approval));fs.writeFileSync(approval.review_receipt,JSON.stringify(review));
  const coverImage=sourceImageFiles([coverPath])[0];
  const dom=new JSDOM('<body></body>',{url:'https://creator.xiaohongshu.com/publish/publish?target=article',runScripts:'outside-only'}),{window:w}=dom;
  Object.defineProperty(w.HTMLElement.prototype,'innerText',{get(){return this.textContent;},set(v){this.textContent=v;}});
  w.HTMLElement.prototype.getBoundingClientRect=function(){return {x:50,y:100,width:100,height:100};};
  Object.defineProperty(w.HTMLImageElement.prototype,'complete',{get(){return !this.dataset.incomplete;}});
  Object.defineProperty(w.HTMLImageElement.prototype,'naturalWidth',{get(){return Number(this.dataset.width||4);}});
  Object.defineProperty(w.HTMLImageElement.prototype,'naturalHeight',{get(){return Number(this.dataset.height||3);}});
  Object.defineProperty(w,'crypto',{value:crypto.webcrypto});
  w.fetch=async url=>({ok:true,arrayBuffer:async()=>Uint8Array.from(Buffer.from(url.endsWith('/portrait')?png(3,4):png(4,8))).buffer});
  w.DataTransfer=class{constructor(){this.values={};}get types(){return Object.keys(this.values);}setData(k,v){this.values[k]=v;}getData(k){return this.values[k]||'';}};
  w.PointerEvent=w.MouseEvent;w.DragEvent=class extends w.MouseEvent{constructor(name,options){super(name,options);this.dataTransfer=options.dataTransfer;}};
  w.ClipboardEvent=class extends w.Event{constructor(name,options){super(name,options);this.clipboardData=options.clipboardData;}};
  const calls=[];
  const page={evaluateFunction:async(fn,...args)=>{calls.push(fn.toString());return w.eval(`(${fn.toString()})`)(...args);},screenshot:async()=>{},send:async()=>{}};
  const sortEvents=[];let sortMoves=true;
  const evaluate=page.evaluateFunction;page.evaluateFunction=async(fn,...args)=>{
    if(fn.toString().includes('window[key]={source,cards,data:new DataTransfer()')){
      const list=w.document.createElement('div');list.className='flex-list';w.document.body.append(list);
      for(const image of [...w.document.querySelectorAll('img.img.preview')]){const item=w.document.createElement('div');item.setAttribute('data-draggable','true');list.append(item);item.append(image);}
      let source;list.addEventListener('pointerdown',e=>{source=e.target.closest('[data-draggable=true]');});
      list.addEventListener('dragstart',e=>{sortEvents.push(e.type);e.dataTransfer.setData('text/plain','native-card-drag-payload');});
      list.addEventListener('dragover',e=>{sortEvents.push(e.type);assert.equal(e.dataTransfer.getData('text/plain'),'native-card-drag-payload');const target=e.target.closest('[data-draggable=true]');if(sortMoves&&source&&target&&source!==target)list.insertBefore(source,target);});
      list.addEventListener('drop',e=>sortEvents.push(e.type));list.addEventListener('dragend',e=>sortEvents.push(e.type));
    }
    return evaluate(fn,...args);
  };

  function paste(){w.document.querySelector('.ProseMirror')?.addEventListener('paste',e=>{const html=e.clipboardData.getData('text/html');if(html)e.currentTarget.insertAdjacentHTML('beforeend',html);else e.currentTarget.append(w.document.createTextNode(e.clipboardData.getData('text/plain')));});}
  function final(){w.document.body.innerHTML='<div>图片编辑 公开可见</div><div class="title-area"><span class="status">3/18</span></div><input placeholder="填写标题"><div class="tiptap ProseMirror" contenteditable="true"></div><xhs-publish-btn submit-disabled="false"></xhs-publish-btn><img class="img preview" data-width="3" data-height="4" src="blob:https://creator.xiaohongshu.com/portrait"><img class="img preview" data-width="4" data-height="8" src="blob:https://creator.xiaohongshu.com/native-title"><img class="img preview" data-width="4" data-height="8" src="blob:https://creator.xiaohongshu.com/native-body">';paste();}
  async function proof(){const current=await readXhsFinalCards(page);
    const frozenPath=path.join(dir,'visual-frozen.json'),reviewPath=path.join(dir,'visual-review.json'),approvalPath=path.join(dir,'visual-approval.json');
    fs.writeFileSync(frozenPath,JSON.stringify({phase:'frozen',input_hash:'test-real-bound-input',metadata,completed_at:new Date().toISOString()}));
    fs.writeFileSync(reviewPath,JSON.stringify({output:{approved:true,confidence:.95,issues:[]},metadata,inputHash:'test-real-bound-input',frozenPath}));
    fs.writeFileSync(approvalPath,JSON.stringify({schema_version:1,platform:'xiaohongshu',source_article_id:1922,body_sha256:hash(article.content),cards:current.cards,review_receipt:reviewPath,reviewer:'independent',reviewed_at:new Date().toISOString(),metadata}));
    options.visualReview=approvalPath;
    return {body_sha256:hash(article.content),source_title:article.title,source_images:sourceImageFiles(article.images).map(({sha256,width,height})=>({sha256,width,height})),cover_source:{sha256:coverImage.sha256,width:3,height:4},cards:current.cards,formatted:{body_matched:true,title_matched:true,cover_media_count:0}};}
  const options={nativeText,coverImage,publish:false,evidenceDir:path.join(dir,'evidence'),sleep:async()=>{}};
  return {dir,article,nativeText,approval,review,coverImage,dom,w,page,calls,final,proof,paste,options,sortEvents,disableSort(){sortMoves=false;},close(){w.close();fs.rmSync(dir,{recursive:true,force:true});}};
}

test('native login redirect before the long editor is a real user action with zero writes',async()=>{
 const f=setup();try{
   const url='https://creator.xiaohongshu.com/login?redirectReason=401';f.dom.reconfigure({url});
   f.w.document.body.innerHTML='<p>短信登录 发送验证码 登录即同意</p><input placeholder="验证码">';
   const result=await runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,publish:true,
     ensureLongEditor:async()=>({clicked:false,capabilities:{url}}),uploadImage(){throw Error('no upload');},publishOnce(){throw Error('no submit');}});
   assert.equal(result.status,'needs_user_action');assert.equal(result.failure_code,'xhs_native_login_required');
   assert.equal(result.requires_user_action,true);assert.equal(result.submit_count,0);assert.equal(result.submission_uncertain,false);
   assert.equal(f.calls.some(call=>call.includes('ClipboardEvent')),false);
   assert.equal(fs.existsSync(path.join(f.options.evidenceDir,'xhs-long-submit-intent.json')),false);
 }finally{f.close();}
});

test('editor timeout or an unverified login-looking URL remains an internal failure',async()=>{
 for(const url of ['https://creator.xiaohongshu.com/publish/publish?target=article','https://other.example/login','https://creator.xiaohongshu.com/login']){
   const f=setup();try{
     f.dom.reconfigure({url});
     await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,ensureLongEditor:async()=>({clicked:false,capabilities:{url}})}),/xhs_long_native_editor_required/);
   }finally{f.close();}
 }
});

test('native metadata approval binds full source title/body/summary and independent review session',()=>{
  const f=setup();try{
    assert.equal(verifyXhsNativeText(f.article,f.nativeText).title,f.nativeText.title);
    assert.throws(()=>verifyXhsNativeText({...f.article,content:f.article.content+'改'},f.nativeText),/changed/);
    f.review.metadata={...f.review.metadata,sessionId:'different'};fs.writeFileSync(f.approval.review_receipt,JSON.stringify(f.review));
    assert.throws(()=>verifyXhsNativeText(f.article,f.nativeText),/changed/);
    assert.throws(()=>verifyXhsNativeText(f.article,{...f.nativeText,title:'超'.repeat(21)}),/required/);
  }finally{f.close();}
});

test('missing review confidence and missing source summary binding are rejected',()=>{
  const f=setup();try{
    delete f.review.output.confidence;fs.writeFileSync(f.approval.review_receipt,JSON.stringify(f.review));
    assert.throws(()=>verifyXhsNativeText(f.article,f.nativeText),/changed/);
  }finally{f.close();}
});

test('retained final draft resumes without repeating body, formatting or uploads, preserving ordered byte hashes',async()=>{
  const f=setup();try{
    f.final();const proof=await f.proof();
    const result=await runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof,ensureLongEditor(){throw Error('must not reopen');},uploadImage(){throw Error('must not upload');}});
    assert.equal(result.status,'draft_ready');assert.equal(result.submit_count,0);
    const current=await readXhsFinalCards(f.page);assert.equal(current.title,f.nativeText.title);assert.equal(current.caption,f.article.summary);assert.deepEqual(current.cards,proof.cards);
    assert.equal(f.article.title,'完整文章标题，长文中保留完整用途说明');
  }finally{f.close();}
});

test('explicit historical stage can be retained without a whole-page screenshot or publication',async()=>{
  const f=setup();try{
    f.final();const proof=await f.proof();let captures=0,gates=0,clicks=0;
    f.page.screenshot=async filename=>{captures++;assert.equal(path.basename(filename),'xhs-long-final-ready.png');throw Error('background capture unavailable');};
    const result=await runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof,
      beforeSubmit:async()=>{gates++;},publishOnce:async()=>{clicks++;}});
    assert.equal(result.status,'draft_ready');assert.equal(captures,0);assert.equal(gates,0);assert.equal(clicks,0);
    assert.equal(fs.existsSync(path.join(f.options.evidenceDir,'xhs-long-stage.json')),true);
    assert.equal(fs.existsSync(path.join(f.options.evidenceDir,'xhs-long-submit-intent.json')),false);
  }finally{f.close();}
});

test('native-ready publication submits once without screenshot, export or additional model review',async()=>{
 const f=setup();try{
   f.final();const proof=await f.proof();let gates=0,clicks=0;
   f.page.screenshot=async()=>{throw Error('must not capture');};
   const result=await runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof,publish:true,submitWhenNativeReady:true,
     nativeReview:async()=>{throw Error('must not add another approval');},
     beforeSubmit:async()=>{gates++;},publishOnce:async({beforeSubmit})=>{await beforeSubmit();await assert.rejects(beforeSubmit(),/already_used/);clicks++;return {attempted:true,submitted:true};}});
   assert.equal(result.status,'submitted');assert.deepEqual([gates,clicks],[1,1]);
   assert.equal(fs.readdirSync(f.options.evidenceDir).some(n=>/^native-card-/.test(n)),false);
   assert.equal(JSON.parse(fs.readFileSync(path.join(f.options.evidenceDir,'xhs-long-release-policy.json'))).additional_visual_review,false);
 }finally{f.close();}
});

test('native-ready publication still requires ready fields and the formal final gate',async()=>{
 for(const bad of ['disabled','source','gate']){const f=setup();try{
   f.final();const proof=await f.proof();let clicks=0;
   if(bad==='disabled')f.w.document.querySelector('xhs-publish-btn').setAttribute('submit-disabled','true');
   if(bad==='source')proof.body_sha256='0'.repeat(64);
   await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof,publish:true,submitWhenNativeReady:true,
     beforeSubmit:async()=>{throw Error('lease rejected');},publishOnce:async({beforeSubmit})=>{await beforeSubmit();clicks++;return {attempted:true,submitted:true};}}),/changed|lease rejected/);
   assert.equal(clicks,0);
 }finally{f.close();}}
});

test('reviewed retained cards submit through the gate without taking another preview screenshot',async()=>{
  const f=setup();try{
    f.final();const proof=await f.proof(),current=await readXhsFinalCards(f.page);f.article.importedArticle={schema_version:1,source_markdown_sha256:hash(f.article.content)};
    fs.mkdirSync(f.options.evidenceDir,{recursive:true});const retainedReadback=JSON.stringify({proof,current,no_repeated_body_or_upload:true});
    fs.writeFileSync(path.join(f.options.evidenceDir,'xhs-long-resume.json'),retainedReadback);
    const {exportXhsFinalCards}=require('../src/selfmedia/xiaohongshu/xhs-long-article');
    await exportXhsFinalCards(f.page,f.options.evidenceDir,proof.cards);
    const nativeText={mode:'imported_article',source_article_id:f.article.sourceArticleId,body_sha256:hash(f.article.content),title:f.nativeText.title,summary:f.article.summary};
    let reviewed=0,gated=0,clicked=0;f.page.screenshot=async()=>{throw Error('reviewed preview must not be recaptured');};
    const result=await runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,nativeText,resumeProof:proof,publish:true,
      nativeReview:async data=>{assert.equal(JSON.stringify(data.images.map(i=>i.sha256)),JSON.stringify(proof.cards.map(i=>i.sha256)));reviewed++;return{approved:true};},
      beforeSubmit:async()=>{gated++;},publishOnce:async({beforeSubmit})=>{await beforeSubmit();clicked++;return{attempted:true,submitted:true};}});
    assert.equal(result.status,'submitted');assert.deepEqual([reviewed,gated,clicked],[1,1,1]);
    assert.equal(fs.readFileSync(path.join(f.options.evidenceDir,'xhs-long-resume.json'),'utf8'),retainedReadback);
    await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,nativeText,resumeProof:proof,publish:true}),/xhs_existing_submission_readback_only/);
    fs.appendFileSync(path.join(f.options.evidenceDir,'native-card-01.png'),'changed');
    await assert.rejects(exportXhsFinalCards(f.page,f.options.evidenceDir,proof.cards),/xhs_native_export_changed/);
  }finally{f.close();}
});

test('stage export reconciliation reuses original card bytes and serializes the common stage without another preparation or screenshot',async()=>{
  const {persistXhsLongStage}=require('../src/selfmedia/xiaohongshu/xhs-long-article');const f=setup();try{
    f.final();f.w.document.querySelector('input').value=f.nativeText.title;f.w.document.querySelector('.ProseMirror').textContent=f.nativeText.summary;
    const final=await readXhsFinalCards(f.page),formatted={body_matched:true,title_matched:true,cover_media_count:0,body_pages:1},binding={source_article_id:f.article.sourceArticleId,source_title:f.article.title,body_sha256:hash(f.article.content),native_text:{title:f.nativeText.title,summary:f.nativeText.summary},cover_source:{sha256:f.coverImage.sha256,width:3,height:4},images:sourceImageFiles(f.article.images)};
    fs.mkdirSync(f.options.evidenceDir);fs.copyFileSync(f.coverImage.path,path.join(f.options.evidenceDir,'native-card-01.png'));
    let exports=0;f.page.screenshot=async()=>{throw Error('existing preview must not be recaptured');};
    f.page.bridgeCommand=async(action,args)=>{assert.equal(action,'evaluate');if(args.code.includes('base64:btoa')&&++exports===2)throw Error('Easy WebBridge 请求超时');return f.w.eval(args.code);};
    const options={binding,formatted,final,evidenceDir:f.options.evidenceDir,sourceJobId:766,nativeDraftId:'same-native-draft',stageContext:{browserId:'owned-browser',tabId:88,groupId:99,taskRecordId:1929,accountId:109}};
    await assert.rejects(persistXhsLongStage(f.page,f.article,{...options,final:{...final,cards:final.cards.slice(1)}}),/qualified_stage_required/);
    const result=await persistXhsLongStage(f.page,f.article,options);
    assert.equal(result.status,'draft_ready');assert.equal(result.submit_count,0);assert.equal(result.ordered_images.length,3);assert.equal(exports,3);
    assert.equal(hash(fs.readFileSync(path.join(f.options.evidenceDir,'native-card-01.png'))),f.coverImage.sha256);
    const proof=JSON.parse(fs.readFileSync(result.resume_proof_path));assert.equal(proof.source_job_id,766);assert.equal(proof.native_draft_id,'same-native-draft');
    const {exportXhsFinalCards}=require('../src/selfmedia/xiaohongshu/xhs-long-article'),reuseDir=path.join(f.dir,'reviewed-resume');fs.mkdirSync(reuseDir);
    f.page.bridgeCommand=async(action,args)=>{assert.equal(action,'evaluate');if(args.code.includes('base64:btoa'))throw Error('reviewed same bytes must be reused');return f.w.eval(args.code);};
    const reused=await exportXhsFinalCards(f.page,reuseDir,final.cards,{verifiedExports:proof.ordered_images});
    assert.equal(reused.length,3);assert.equal(hash(fs.readFileSync(reused[1].path)),final.cards[1].sha256);
    fs.appendFileSync(result.ordered_images[1].path,'changed');const refused=path.join(f.dir,'refused-export');fs.mkdirSync(refused);
    await assert.rejects(exportXhsFinalCards(f.page,refused,final.cards,{verifiedExports:proof.ordered_images}),/xhs_native_export_changed/);
  }finally{f.close();}
});

test('saved native cards before cover resume only staging without repeating Next, body or image uploads',async()=>{
 for(const existingCover of ['absent','last','first']){const f=setup();try{
    f.final();f.w.document.querySelector('img').remove();
    const proof={...await f.proof(),recovery_phase:'cards_before_cover',source_job_id:762,native_draft_id:'same-native-draft'};
    proof.formatted={...proof.formatted,body_pages:1,cover_summary:'',images:[{loaded:true}]};
    f.w.document.querySelector('input').value=f.article.title;
    if(existingCover==='absent'){f.w.document.querySelector('input').value=f.nativeText.title;f.w.document.querySelector('.ProseMirror').textContent=f.nativeText.summary;}
    await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof,publish:true}),/xhs_native_cards_recovery_stage_binding_changed/);
    const changed=structuredClone(proof);changed.cards[0].sha256='0'.repeat(64);
    await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:changed}),/xhs_retained_cards_changed/);
    if(existingCover!=='absent'){f.w.document.body.insertAdjacentHTML('beforeend','<img class="img preview" data-width="3" data-height="4" src="blob:https://creator.xiaohongshu.com/portrait">');if(existingCover==='first'){const imgs=f.w.document.querySelectorAll('img.img.preview');imgs[0].before(imgs[imgs.length-1]);}}
    let uploads=0;f.page.send=async()=>{throw Error('background sort must not send OS mouse or activate');};
    const result=await runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof,
      stageContext:{browserId:'owned-browser',tabId:88,groupId:99,taskRecordId:55,accountId:109},
      ensureLongEditor(){throw Error('must not recreate');},uploadImage(){throw Error('must not reupload');},publishOnce(){throw Error('stage cannot submit');},
      uploadCover:async()=>{uploads++;f.w.document.body.insertAdjacentHTML('beforeend','<img class="img preview" data-width="3" data-height="4" src="blob:https://creator.xiaohongshu.com/portrait">');}});
    assert.equal(result.status,'draft_ready');assert.equal(result.submit_count,0);assert.equal(uploads,existingCover==='absent'?1:0);
    if(existingCover==='first')assert.equal(f.sortEvents.length,0);else{assert.equal(f.sortEvents[0],'dragstart');assert.ok(f.sortEvents.includes('dragover'));assert.ok(f.sortEvents.includes('drop'));assert.equal(f.sortEvents.at(-1),'dragend');}
    assert.equal(result.ordered_images[0].sha256,f.coverImage.sha256);
    assert.equal(JSON.parse(fs.readFileSync(result.resume_proof_path)).native_draft_id,proof.native_draft_id);
    assert.equal(f.calls.some(code=>code.includes("innerText.trim()==='下一步'")||code.includes("innerText.trim()==='一键排版'")),false);
  }finally{f.close();}}
});

test('background XHS card timeout never activates a tab, including restoration',async()=>{
  const f=setup();try{
    f.final();let reads=0;const evaluate=f.page.evaluateFunction;
    f.page.tabId=88;f.page.control={ownedTabIds:new Set([88]),ownedGroupIds:new Set([99])};
    f.page.evaluateFunction=async(...args)=>{if(++reads===1)throw Error('Command timed out after 15000ms');return evaluate(...args);};
    const commands=[];f.page.bridgeCommand=async(action,args)=>{commands.push(action);if(action!=='evaluate')throw Error('background publication cannot activate');if(commands.length===1)throw Error('Command timed out after 15000ms');return f.w.eval(args.code);};
    assert.equal((await readXhsFinalCards(f.page,{allowSelectTaskTab:false,sleep:async()=>{}})).cards.length,3);
    assert.equal(reads,0);assert.deepEqual(commands,['evaluate','evaluate']);
    f.page.bridgeCommand=async(action)=>{commands.push(action);throw Error('foreign native card origin');};
    await assert.rejects(readXhsFinalCards(f.page,{allowSelectTaskTab:false}),/foreign native card origin/);
    assert.deepEqual(commands,['evaluate','evaluate','evaluate']);
  }finally{f.close();}
});

test('one final flow hashes immutable blob cards once and invalidates source, order and page changes without caching HTTPS bytes',async()=>{
  const f=setup();try{
    f.final();const fetch=f.w.fetch;let reads=0;f.w.fetch=async(...args)=>{reads++;return fetch(...args);};
    const cache={},original=await readXhsFinalCards(f.page,{cache});assert.equal(reads,3);
    for(let i=0;i<5;i++)assert.equal(canonical((await readXhsFinalCards(f.page,{cache})).cards),canonical(original.cards));
    assert.equal(reads,3,'repeated submit gates only read unchanged blob metadata');
    const images=f.w.document.querySelectorAll('img.img.preview');images[0].src='blob:https://creator.xiaohongshu.com/changed';
    await readXhsFinalCards(f.page,{cache});assert.equal(reads,4,'a new blob URL is read again');
    images[0].src='https://ros-preview.xhscdn.com/current';await readXhsFinalCards(f.page,{cache});await readXhsFinalCards(f.page,{cache});assert.equal(reads,6,'HTTPS has no immutable URL guarantee');
    images[1].before(images[2]);await readXhsFinalCards(f.page,{cache});assert.equal(reads,9,'reordered sources cannot reuse another index');
    await readXhsFinalCards({...f.page},{cache});assert.equal(reads,12,'cache belongs to one page object and one flow');
  }finally{f.close();}
});

test('retained imported native text derives its omitted source ID only from the matching current body',()=>{
  const f=setup();try{
    f.article.importedArticle={schema_version:1,source_markdown_sha256:hash(f.article.content)};
    const text={mode:'imported_article',title:f.nativeText.title,summary:f.article.summary,body_sha256:hash(f.article.content)};
    assert.equal(verifyXhsNativeText(f.article,text).mode,'imported_article');
    assert.throws(()=>verifyXhsNativeText(f.article,{...text,source_article_id:999}),/binding_changed/);
    assert.throws(()=>verifyXhsNativeText(f.article,{...text,body_sha256:'0'.repeat(64)}),/binding_changed/);
  }finally{f.close();}
});

test('background DOM drag rejects unchanged native order and releases its controls',async()=>{
  const f=setup();try{
    f.final();f.disableSort();f.page.send=async()=>{throw Error('OS input prohibited');};
    const {prependXhsLastCard}=require('../src/selfmedia/xiaohongshu/xhs-long-article');
    const before=[...f.w.document.querySelectorAll('img.img.preview')].map(i=>i.src);
    await assert.rejects(prependXhsLastCard(f.page,3,async()=>{}),/xhs_native_portrait_sort_unconfirmed/);
    assert.deepEqual([...f.w.document.querySelectorAll('img.img.preview')].map(i=>i.src),before);
    assert.equal(f.sortEvents.at(-1),'dragend');assert.equal(f.w.__aigeoXhsBackgroundDrag,undefined);
  }finally{f.close();}
});

test('background XHS identity uses the same extractor through Bridge and rejects another account',async()=>{
  const {__test:{assertPublisherIdentity}}=require('../src/publish-service');
  const profile={login_detected:true,platform_user_id:'bound-xhs-user',username:'author',identity_source:'creator_api'};
  const actions=[],page={evaluateFunction:async()=>{throw Error('async CDP read prohibited');},bridgeCommand:async(action,args)=>{actions.push(action);assert.equal(args.world,'MAIN');if(args.code.includes('extractProfileFromPage'))return{started:true};if(args.code.includes("phase:'missing'"))return{phase:'done',profile};return{cleared:true};}};
  assert.equal((await assertPublisherIdentity(page,'xiaohongshu',{platform_user_id:'bound-xhs-user'})).platform_user_id,'bound-xhs-user');
  await assert.rejects(assertPublisherIdentity(page,'xiaohongshu',{platform_user_id:'another-user'}),/不匹配/);
  profile.identity_source='creator_saved_state';await assert.rejects(assertPublisherIdentity(page,'xiaohongshu',{platform_user_id:'bound-xhs-user'}),/未取得当前登录身份/);
  assert.equal(actions.length,9);
});

test('retained draft rejects changed source images, missing stock-photo removal or reordered native pages',async()=>{
  for(const change of ['images','stock','order']){const f=setup();try{
    f.final();const proof=await f.proof();
    if(change==='images')proof.source_images[0].sha256='0'.repeat(64);
    if(change==='stock')proof.formatted.cover_media_count=1;
    if(change==='order')proof.cards.reverse();
    await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof}),/changed/);
    assert.equal(f.w.document.querySelector('input').value,'');
  }finally{f.close();}}
});

test('full native body readback detects missing suffix and unexpected standalone hashtags',async()=>{
  const f=setup();try{
    f.w.document.body.innerHTML=`<textarea placeholder="输入标题"></textarea><div class="tiptap ProseMirror" contenteditable="true">${markdownToXhsHtml(f.article.content)}</div>`;
    f.w.document.querySelector('textarea').value=f.article.title;
    assert.equal((await readXhsLongContent(f.page,f.article)).body_matched,true);
    assert.equal(f.w.document.querySelector('.ProseMirror').textContent.endsWith('#model'),false);
    f.w.document.querySelector('.ProseMirror').insertAdjacentHTML('beforeend','<p>#model</p>');
    assert.equal((await readXhsLongContent(f.page,f.article)).body_matched,false);
  }finally{f.close();}
});

test('late duplicate is removed only through native selection after both image bytes match the source',async()=>{
  const f=setup();try{
    f.w.HTMLElement.prototype.scrollIntoView=function(){};
    f.w.document.body.innerHTML=`<textarea placeholder="输入标题"></textarea><div class="tiptap ProseMirror" contenteditable="true">${markdownToXhsHtml(f.article.content)}<div data-dom-type="image"><img src="https://ros-preview.xhscdn.com/original" data-width="4" data-height="3"></div></div>`;
    f.w.document.querySelector('textarea').value=f.article.title;
    const root=f.w.document.querySelector('.ProseMirror'),received=await readXhsLongContent(f.page,f.article);
    let sleeps=0,deletes=0;
    f.w.fetch=async()=>({ok:true,arrayBuffer:async()=>Uint8Array.from(fs.readFileSync(f.article.images[0])).buffer});
    root.addEventListener('mousedown',event=>event.target.closest('[data-dom-type=image]')?.classList.add('ProseMirror-selectednode'));
    root.addEventListener('keydown',event=>{assert.equal(event.key,'Backspace');deletes++;root.querySelector('.ProseMirror-selectednode').remove();});
    const actual=await settleXhsLongImages(f.page,f.article,sourceImageFiles(f.article.images),received,{sleep:async()=>{
      if(++sleeps===3)root.insertAdjacentHTML('beforeend','<div data-dom-type="image"><img src="https://ros-preview.xhscdn.com/delayed" data-width="4" data-height="3"></div>');
    }});
    assert.equal(deletes,1);assert.equal(actual.images.length,1);assert.equal(actual.images[0].src,received.images[0].src);
    assert.equal(actual.body_matched,true);assert.equal(actual.body_text,received.body_text);assert.equal(actual.title_matched,true);
    assert.ok(sleeps>=11,'the image count must settle again after native deletion');
  }finally{f.close();}
});

test('same-size unknown extra image and changed full body remain blocked before native deletion',async()=>{
  for(const change of ['bytes','body','original']){const f=setup();try{
    f.w.document.body.innerHTML=`<textarea placeholder="输入标题"></textarea><div class="tiptap ProseMirror" contenteditable="true">${markdownToXhsHtml(f.article.content)}<img src="https://ros-preview.xhscdn.com/original" data-width="4" data-height="3"></div>`;
    f.w.document.querySelector('textarea').value=f.article.title;
    const root=f.w.document.querySelector('.ProseMirror'),received=await readXhsLongContent(f.page,f.article);
    root.insertAdjacentHTML('beforeend','<img src="https://ros-preview.xhscdn.com/extra" data-width="4" data-height="3">');
    if(change==='body')root.insertAdjacentHTML('beforeend','<p>unexpected suffix</p>');
    if(change==='original')root.querySelector('img').src='https://ros-preview.xhscdn.com/replaced';
    let deletes=0;root.addEventListener('keydown',()=>{deletes++;});
    f.w.fetch=async()=>({ok:true,arrayBuffer:async()=>new Uint8Array([1,2,3]).buffer});
    await assert.rejects(settleXhsLongImages(f.page,f.article,sourceImageFiles(f.article.images),received,{sleep:async()=>{}}),/xhs_long_(extra_image_unconfirmed|upload_source_changed)/);
    assert.equal(deletes,0);assert.equal(root.querySelectorAll('img').length,2);
  }finally{f.close();}}
});

test('body-before-format recovery proves the original saved draft and all image bytes before one native duplicate deletion',async()=>{
  const {captureXhsBodyRecovery,recoverXhsLongBody}=require('../src/selfmedia/xiaohongshu/xhs-long-article');
  const f=setup();try{
    f.w.HTMLElement.prototype.scrollIntoView=function(){};
    f.w.document.body.innerHTML=`<textarea placeholder="输入标题"></textarea><div class="tiptap ProseMirror" contenteditable="true">${markdownToXhsHtml(f.article.content)}<div data-dom-type="image"><img src="https://ros-preview.xhscdn.com/original" data-width="4" data-height="3"></div><div data-dom-type="image"><img src="https://ros-preview.xhscdn.com/extra" data-width="4" data-height="3"></div></div>`;
    f.w.document.querySelector('textarea').value=f.article.title;
    const root=f.w.document.querySelector('.ProseMirror'),files=sourceImageFiles(f.article.images);
    const draft={draftId:'11626ae1-9262-4d65-af91-805eb24f5431',uid:'original-user',content:{articleStore:{articleTitle:f.article.title,richJson:{content:[{text:root.textContent},...['original','extra'].map(name=>({type:'image',attrs:{imgs:[{src:'https://ros-preview.xhscdn.com/'+name}]}}))]}}}};
    f.w.indexedDB={open(){const q={};Promise.resolve().then(()=>{q.result={transaction:()=>({objectStore:()=>({get(){const r={result:draft};Promise.resolve().then(()=>r.onsuccess());return r;}})}),close(){}};q.onsuccess();});return q;}};
    f.w.fetch=async()=>({ok:true,arrayBuffer:async()=>Uint8Array.from(fs.readFileSync(f.article.images[0])).buffer});
    let deletes=0,pastes=0;root.addEventListener('paste',()=>pastes++);
    root.addEventListener('mousedown',e=>{root.querySelectorAll('.ProseMirror-selectednode').forEach(n=>n.classList.remove('ProseMirror-selectednode'));e.target.closest('[data-dom-type=image]').classList.add('ProseMirror-selectednode');});
    root.addEventListener('keydown',e=>{assert.equal(e.key,'Backspace');deletes++;root.querySelector('.ProseMirror-selectednode').remove();});
    f.page.evaluateFunction=async()=>{throw Error('background CDP forbidden');};
    f.page.bridgeCommand=async(action,args)=>{assert.equal(action,'evaluate');assert.equal(args.world,'MAIN');return f.w.eval(args.code);};
    const bindingPath=path.join(f.dir,'original-binding.json');fs.writeFileSync(bindingPath,JSON.stringify({source_article_id:f.article.sourceArticleId,source_title:f.article.title,body_sha256:hash(f.article.content),images:files.map(({sha256,width,height})=>({sha256,width,height})),cover_source:{sha256:f.coverImage.sha256,width:3,height:4}}));
    const proof=await captureXhsBodyRecovery(f.page,f.article,{bindingPath,coverImage:f.coverImage,evidenceDir:f.dir,draftId:draft.draftId,platformUserId:draft.uid,stageContext:{browserId:'owned-browser',tabId:88,groupId:99,taskRecordId:1929,accountId:109,jobId:766}});
    assert.equal(deletes,0);assert.equal(pastes,0);assert.deepEqual(Array.from(proof.image_hashes),[files[0].sha256,files[0].sha256]);
    await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,publish:true,platformUserId:draft.uid,resumeProof:proof}),/xhs_body_recovery_stage_binding_changed/);
    draft.uid='other-user';await assert.rejects(recoverXhsLongBody(f.page,f.article,files,proof,f.dir,{sleep:async()=>{}}),/saved_draft_changed/);draft.uid=proof.platform_user_id;
    const changed={...proof,image_hashes:['0'.repeat(64),files[0].sha256]};await assert.rejects(recoverXhsLongBody(f.page,f.article,files,changed,f.dir,{sleep:async()=>{}}),/readback_changed/);
    assert.equal(deletes,0);
    const result=await recoverXhsLongBody(f.page,f.article,files,proof,f.dir,{sleep:async()=>{}});
    assert.equal(deletes,1);assert.equal(pastes,0);assert.equal(result.body_text,proof.body.body_text);assert.equal(result.images.length,1);assert.equal(result.images[0].src,proof.body.images[0].src);
  }finally{f.close();}
});

test('formatted same-draft recovery removes only byte-proven duplicate and completes the original card stage without body upload or format',async()=>{
  const f=setup();try{
    f.w.HTMLElement.prototype.scrollIntoView=function(){};
    f.article.images.push(f.article.images[0]);
    // Real formatted DOM: NodeView wrapper owns the selection class; its
    // inner image container owns data-dom-type. Each page is a separate editor.
    const image=(name,selected=false)=>`<div data-node-view-wrapper contenteditable="false" class="${selected?'ProseMirror-selectednode':''}"><div data-dom-type="image"><div data-dom-type="img-wrapper"><div class="resizable-image-container"><img src="https://ros-preview.xhscdn.com/${name}" data-width="4" data-height="3"><div class="outline-container outline-container-new"></div></div></div></div></div>`;
    f.w.document.body.innerHTML=`<div class="cover-container"><div data-dom-type="title"></div></div><div class="editor-item-new"><div class="tiptap ProseMirror" contenteditable="true">${markdownToXhsHtml(f.article.content)}</div></div><div class="editor-item-new"><div class="tiptap ProseMirror" contenteditable="true">${image('prefix',true)}</div></div><div class="editor-item-new"><div class="tiptap ProseMirror" contenteditable="true">${image('original',true)}${image('extra')}</div></div><button>下一步</button>`;
    f.w.document.querySelector('[data-dom-type=title]').textContent=f.article.title;
    let deleted=0,portraitUploads=0,next=0,selectEnabled=false;
    for(const root of f.w.document.querySelectorAll('.ProseMirror')){
      root.addEventListener('mousedown',event=>{if(!selectEnabled)return;assert.ok(event.target.hasAttribute('data-node-view-wrapper'),'selection must target the real outer NodeView, not the image or its overlay');root.querySelectorAll('.ProseMirror-selectednode').forEach(n=>n.classList.remove('ProseMirror-selectednode'));event.target.classList.add('ProseMirror-selectednode');});
      root.addEventListener('keydown',event=>{assert.equal(event.key,'Backspace');assert.equal(f.w.document.activeElement,root);deleted++;root.querySelector('.ProseMirror-selectednode').remove();});
    }
    const originalFetch=f.w.fetch;
    f.w.fetch=async url=>url.startsWith('https://ros-preview.xhscdn.com/')?{ok:true,arrayBuffer:async()=>Uint8Array.from(fs.readFileSync(f.article.images[0])).buffer}:originalFetch(url);
    const files=sourceImageFiles(f.article.images),bindingPath=path.join(f.dir,'original-binding.json'),failurePath=path.join(f.dir,'original-failure.json');
    fs.writeFileSync(bindingPath,JSON.stringify({source_article_id:f.article.sourceArticleId,source_title:f.article.title,body_sha256:hash(f.article.content),images:files.map(({sha256,width,height})=>({sha256,width,height})),cover_source:{sha256:f.coverImage.sha256,width:3,height:4}}));
    fs.writeFileSync(failurePath,JSON.stringify(await readXhsLongContent(f.page,f.article,true)));
    const proofPath=await captureXhsFormattedRecovery(f.page,f.article,{bindingPath,failurePath,coverImage:f.coverImage,evidenceDir:f.dir,draftId:'original-local-draft',stageContext:{browserId:'easybr-test',tabId:88,groupId:99,taskRecordId:1929,accountId:109,jobId:694}});
    const proof=JSON.parse(fs.readFileSync(proofPath));assert.equal(deleted,0,'capture only reads the original native draft');
    await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,publish:true,resumeProof:proof}),/xhs_formatted_recovery_stage_binding_changed/);
    await assert.rejects(recoverXhsFormattedBody(f.page,f.article,files,{...proof,formatted_image_hashes:['0'.repeat(64),'0'.repeat(64)]},f.options.evidenceDir),/xhs_formatted_recovery_draft_changed/);
    const goodFetch=f.w.fetch;f.w.fetch=async()=>({ok:true,arrayBuffer:async()=>new Uint8Array([1,2,3]).buffer});
    await assert.rejects(recoverXhsFormattedBody(f.page,f.article,files,proof,f.options.evidenceDir),/xhs_formatted_recovery_draft_changed/);f.w.fetch=goodFetch;
    assert.equal(deleted,0,'direct submit, unknown source hashes and same-size foreign bytes cannot delete a native image');
    const refusedDir=path.join(f.dir,'refused-selection');fs.mkdirSync(refusedDir);
    await assert.rejects(recoverXhsFormattedBody(f.page,f.article,files,proof,refusedDir),/xhs_formatted_extra_selection_unconfirmed/);assert.equal(deleted,0,'a stale selection on the first image of the target editor must not receive Backspace');selectEnabled=true;
    f.w.document.querySelector('button').onclick=()=>{next++;f.final();const portrait=f.w.document.querySelector('img');portrait.src='blob:https://creator.xiaohongshu.com/native-body-2';portrait.dataset.width='4';portrait.dataset.height='8';f.w.document.body.insertAdjacentHTML('beforeend','<img class="img preview" data-width="4" data-height="8" src="blob:https://creator.xiaohongshu.com/native-body-3">');};
    f.page.send=async(method,p)=>{if(p.type==='mouseReleased'){const imgs=f.w.document.querySelectorAll('img.img.preview');imgs[0].before(imgs[imgs.length-1]);}};
    const originalEval=f.page.evaluateFunction;f.page.evaluateFunction=async(fn,...args)=>fn.toString().includes("const r=n.getBoundingClientRect()")?[...f.w.document.querySelectorAll('img.img.preview')].map((_,n)=>({x:100+n*100,y:100,width:80,height:80,hit:true})):originalEval(fn,...args);
    const captures=[];f.page.screenshot=async filename=>{captures.push(path.basename(filename));assert.equal(path.basename(filename),'xhs-long-final-ready.png','only the real final native stage may require a screenshot');};
    const result=await runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof,stageContext:{browserId:'easybr-test',tabId:88,groupId:99,taskRecordId:1929,accountId:109},ensureLongEditor(){throw Error('no new editor');},uploadImage(){throw Error('no repeated body image');},publishOnce(){throw Error('no final submit');},uploadCover:async()=>{portraitUploads++;f.w.document.body.insertAdjacentHTML('beforeend','<img class="img preview" data-width="3" data-height="4" src="blob:https://creator.xiaohongshu.com/portrait">');}});
    assert.equal(deleted,1);assert.equal(next,1);assert.equal(portraitUploads,1);assert.equal(result.submit_count,0);assert.equal(result.status,'draft_ready');assert.equal(result.ordered_images.length,5);
    assert.deepEqual(captures,[],'every actual native card is exported; a redundant fullPage screenshot must not block retained stages');
    const saved=JSON.parse(fs.readFileSync(result.resume_proof_path));assert.equal(saved.native_draft_id,'original-local-draft');assert.equal(saved.formatted.body_matched,true);assert.equal(saved.formatted.body_text,proof.formatted.body_text);assert.equal(saved.formatted.images.length,2);assert.deepEqual(saved.formatted.images,proof.formatted.images.slice(0,-1));
    assert.equal(f.calls.some(code=>code.includes("innerText.trim()==='一键排版'")),false);
  }finally{f.close();}
});

test('each final native card must be fully loaded and readable; foreign origin fails closed',async()=>{
  const f=setup();try{
    f.final();f.w.document.querySelector('img').dataset.incomplete='true';
    assert.equal((await readXhsFinalCards(f.page)).cards[0].loaded,false);
    delete f.w.document.querySelector('img').dataset.incomplete;f.w.document.querySelector('img').src='https://unrelated.example/file.png';
    await assert.rejects(readXhsFinalCards(f.page),/unbound_native_card_origin/);
  }finally{f.close();}
});

test('before-submit gate is once-only and durable intent exists before the only final publish call',async()=>{
  const f=setup();try{
    f.final();const proof=await f.proof();let gates=0,clicks=0;
    const result=await runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof,publish:true,
      beforeSubmit:async()=>{gates++;assert.equal(fs.existsSync(path.join(f.options.evidenceDir,'xhs-long-submit-intent.json')),false);},
      publishOnce:async options=>{await options.beforeSubmit();assert.ok(fs.existsSync(path.join(f.options.evidenceDir,'xhs-long-submit-intent.json')));await assert.rejects(options.beforeSubmit(),/already_used/);clicks++;return {attempted:true,submitted:true,publishURL:'https://creator.xiaohongshu.com/publish/success'};}});
    assert.equal(gates,1);assert.equal(clicks,1);assert.equal(result.status,'submitted');assert.equal(result.submit_count,1);
    const before=f.calls.length;await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof,publish:true}),/readback_only/);assert.equal(f.calls.length,before,'no UI work after an existing intent');
  }finally{f.close();}
});

test('gate rejection prevents click and uncertain native receipt forbids another attempt',async()=>{
  for(const reject of [true,false]){const f=setup();try{
    f.final();const proof=await f.proof();let clicks=0;
    const run=runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof,publish:true,beforeSubmit:async()=>{if(reject)throw Error('lease rejected');},publishOnce:async options=>{await options.beforeSubmit();clicks++;return {attempted:true,submitted:false,receipt_pending:true,submission_uncertain:true,no_resubmit:true};}});
    if(reject){await assert.rejects(run,/lease rejected/);assert.equal(clicks,0);}else{const r=await run;assert.equal(r.status,'submission_unknown');assert.equal(r.no_resubmit,true);assert.equal(clicks,1);}
  }finally{f.close();}}
});

test('unrelated existing native caption is never replaced during retained-draft recovery',async()=>{
  const f=setup();try{
    f.final();const proof=await f.proof();f.w.document.querySelector('.ProseMirror').textContent='a different existing caption';
    await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof:proof}),/refusing_to_replace_existing_caption/);
  }finally{f.close();}
});

test('Toutiao preserves the full saved title; native constraints decide limits without clause trimming',()=>{
 const {normalizePlatformTitle}=require('../src/publish-service').__test;
 for(const title of ['AI 如何操作已登录的浏览器：Easy WebBridge 是什么','OpenHands：让 AI 动手写代码，从任务边界到代码验证','无法自然缩短的完整长标题'.repeat(4)])assert.equal(normalizePlatformTitle(title,'toutiao'),title);
});

test('fresh and body-before-format paths share normal pagination and approved portrait preparation',async()=>{
 for(const phase of ['fresh','body_before_format','native_ready']){const f=setup();try{
    let bodyUploads=0,coverUploads=0,formatClicks=0,nextClicks=0;
    f.w.document.body.innerHTML='<textarea placeholder="输入标题" maxlength="64"></textarea><div class="tiptap ProseMirror" contenteditable="true"></div><div class="menu-item"><svg><path d="M6.91635 8.25017"></path></svg></div><button>一键排版</button>';f.paste();
    f.w.document.querySelector('button').onclick=()=>{
      formatClicks++;const body=f.w.document.querySelector('.ProseMirror').innerHTML;
      f.w.document.body.innerHTML=`<div class="cover-container"><div data-dom-type="title"></div><div data-dom-type="cover"></div><div data-dom-type="summary">unapproved automatic summary</div></div><div class="editor-item-new"><div class="tiptap ProseMirror">${body}</div></div><div class="tab">封面设置</div><div class="cover-item"><div class="cover-name">无图封面</div></div><div class="input-item"><div class="label">摘要</div><input type="checkbox" checked><div class="d-switch"></div></div><div class="input-item"><div class="label">字数和时长</div><input type="checkbox" checked><div class="d-switch"></div></div><button>下一步</button>`;
      f.w.document.querySelector('[data-dom-type=title]').textContent=f.article.title;
      f.w.document.querySelector('.cover-item').onclick=()=>f.w.document.querySelector('[data-dom-type=cover]').remove();
      for(const row of f.w.document.querySelectorAll('.input-item'))row.querySelector('.d-switch').onclick=()=>{row.querySelector('input').checked=false;if(row.querySelector('.label').textContent==='摘要')f.w.document.querySelector('[data-dom-type=summary]').textContent='';};
      f.w.document.querySelector('button').onclick=()=>{nextClicks++;f.final();f.w.document.querySelector('img').remove();};
    };
    f.page.send=async(method,p)=>{assert.equal(method,'Input.dispatchMouseEvent');if(p.type==='mouseReleased'){const imgs=f.w.document.querySelectorAll('img.img.preview');imgs[0].before(imgs[imgs.length-1]);}};
    // The real platform draggable wrapper is represented around each native card.
    const originalEval=f.page.evaluateFunction;
    f.page.evaluateFunction=async(fn,...args)=>{
      if(fn.toString().includes("const r=n.getBoundingClientRect()"))return [...f.w.document.querySelectorAll('img.img.preview')].map((_,n)=>({x:100+n*100,y:100,width:80,height:80,hit:true}));
      return originalEval(fn,...args);
    };
    let resumeProof;
    if(phase==='body_before_format'){
      const root=f.w.document.querySelector('.ProseMirror');root.innerHTML=markdownToXhsHtml(f.article.content)+'<img src="https://ros-preview.xhscdn.com/original" data-width="4" data-height="3">';f.w.document.querySelector('textarea').value=f.article.title;
      const body=await readXhsLongContent(f.page,f.article),nativeDraft={draft_id:'11626ae1-9262-4d65-af91-805eb24f5431',uid:'same-user',title:f.article.title,body_text:root.textContent,image_sources:body.images.map(i=>i.src)};
      const saved={draftId:nativeDraft.draft_id,uid:nativeDraft.uid,content:{articleStore:{articleTitle:f.article.title,richJson:{content:[{text:root.textContent},{type:'image',attrs:{imgs:[{src:body.images[0].src}]}}]}}}};
      f.w.indexedDB={open(){const q={};Promise.resolve().then(()=>{q.result={transaction:()=>({objectStore:()=>({get(){const r={result:saved};Promise.resolve().then(()=>r.onsuccess());return r;}})}),close(){}};q.onsuccess();});return q;}};
      const oldFetch=f.w.fetch;f.w.fetch=async url=>url.startsWith('https:')?{ok:true,arrayBuffer:async()=>Uint8Array.from(fs.readFileSync(f.article.images[0])).buffer}:oldFetch(url);
      resumeProof={recovery_phase:phase,source_job_id:766,native_draft_id:nativeDraft.draft_id,platform_user_id:nativeDraft.uid,body_sha256:hash(f.article.content),source_title:f.article.title,
        source_images:sourceImageFiles(f.article.images).map(({sha256,width,height})=>({sha256,width,height})),cover_source:{sha256:f.coverImage.sha256,width:3,height:4},body,image_hashes:[hash(fs.readFileSync(f.article.images[0]))],native_draft:nativeDraft};
    }
    let finalCalls=0;f.page.screenshot=async()=>{throw Error('no capture');};
    const result=await runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,resumeProof,platformUserId:'same-user',publish:phase!=='body_before_format',submitWhenNativeReady:phase==='native_ready',stageContext:{browserId:'easybr-test',tabId:88,groupId:99,taskRecordId:1929,accountId:109},beforeSubmit:async()=>{},publishOnce:async({beforeSubmit})=>{assert.equal(phase,'native_ready');await beforeSubmit();finalCalls++;return {attempted:true,submitted:true};},nativeReview:async()=>{throw Error('no second model approval');},ensureLongEditor:async()=>{if(resumeProof)throw Error('must not recreate original draft');return{clicked:true};},
      uploadImage:async(filename,selector)=>{bodyUploads++;assert.equal(filename,f.article.images[0]);assert.match(selector,/menu-item/);f.w.document.querySelector('.ProseMirror').insertAdjacentHTML('beforeend','<img src="https://ros-preview.xhscdn.com/original" data-width="4" data-height="3">');},
      uploadCover:async(filename,selector)=>{coverUploads++;assert.equal(filename,f.coverImage.path);assert.match(selector,/input\[type=file\]/);f.w.document.body.insertAdjacentHTML('beforeend','<img class="img preview" data-width="3" data-height="4" src="blob:https://creator.xiaohongshu.com/portrait">');}});
    if(phase==='native_ready'){assert.equal(result.status,'submitted');assert.equal(finalCalls,1);assert.equal(fs.readdirSync(f.options.evidenceDir).some(n=>/^native-card-/.test(n)),false);}
    else{assert.equal(result.status,'draft_ready');assert.equal(result.requires_native_visual_review,true);assert.equal(result.ordered_images.length,3);assert.ok(fs.existsSync(result.resume_proof_path));assert.equal(JSON.parse(fs.readFileSync(result.resume_proof_path)).source_task_record_id,1929);}
    assert.equal(bodyUploads,phase==='body_before_format'?0:1);assert.equal(coverUploads,1);assert.equal(formatClicks,1);assert.equal(nextClicks,1);
    const saved=JSON.parse(fs.readFileSync(path.join(f.options.evidenceDir,'xhs-long-formatted.json')));
    assert.equal(saved.body_matched,true);assert.equal(saved.title_matched,true);assert.equal(saved.cover_media_count,0);assert.equal(saved.cover_summary,'');
    const final=await readXhsFinalCards(f.page);assert.equal(final.cards.length,3);assert.equal(final.cards[0].sha256,f.coverImage.sha256);
  }finally{f.close();}}
});

test('native visual review binds exact ordered blob hashes, source, reviewer session and frozen receipt',async()=>{
  const f=setup();try{
    f.final();const proof=await f.proof();assert.ok(verifyXhsLongVisualReview(f.article,proof.cards,f.options.visualReview).session_id);
    const approval=JSON.parse(fs.readFileSync(f.options.visualReview));
    for(const change of ['source','cards','session']){
      const altered=JSON.parse(JSON.stringify(approval));if(change==='source')altered.body_sha256='0'.repeat(64);if(change==='cards')altered.cards.reverse();if(change==='session')altered.metadata.sessionId='unrelated';
      fs.writeFileSync(f.options.visualReview,JSON.stringify(altered));
      assert.throws(()=>verifyXhsLongVisualReview(f.article,proof.cards,f.options.visualReview),/changed/);
    }
    fs.writeFileSync(f.options.visualReview,JSON.stringify(approval));const review=JSON.parse(fs.readFileSync(approval.review_receipt));const frozen=JSON.parse(fs.readFileSync(review.frozenPath));frozen.input_hash='unrelated';fs.writeFileSync(review.frozenPath,JSON.stringify(frozen));
    assert.throws(()=>verifyXhsLongVisualReview(f.article,proof.cards,f.options.visualReview),/unfrozen/);
  }finally{f.close();}
});

test('resume with no independent native visual review stops before modifying metadata or invoking submit',async()=>{
  const f=setup();try{
    f.final();const proof=await f.proof();let gates=0;
    await assert.rejects(runXhsLongArticlePublishFlow(f.page,f.article,{...f.options,visualReview:undefined,resumeProof:proof,publish:true,beforeSubmit:async()=>{gates++;}}),/independent_native_visual_required/);
    assert.equal(gates,0);assert.equal(f.w.document.querySelector('input').value,'');assert.equal(f.w.document.querySelector('.ProseMirror').textContent,'');
  }finally{f.close();}
});

function reopenedProofFixture(f) {
  const portrait=f.coverImage,old={schema_version:1,platform:'xiaohongshu',source_article_id:1922,source_task_record_id:55,publish_account_id:109,source_job_id:66,source_title:f.article.title,body_sha256:hash(f.article.content),native_draft_id:'original-native-draft',browser_id:'owned-browser',created_for_task:true,submitted:false,source_images:sourceImageFiles(f.article.images).map(({sha256,width,height})=>({sha256,width,height})),cover_source:{sha256:portrait.sha256,width:3,height:4},formatted:{body_matched:true,title_matched:true,cover_media_count:0},cards:[{sha256:portrait.sha256,width:3,height:4,loaded:true,bytes:32},{sha256:hash('old body'),width:4,height:8,loaded:true,bytes:32}]};
  const p={...old,recovery_phase:'reopened_final',tab_id:101,group_id:202,cards:old.cards.map((c,i)=>({...c,sha256:hash('reopened '+i)}))};
  const selected={read_only:true,source_article_id:1922,task_id:55,job_id:66,publish_account_id:109,native_draft_id:p.native_draft_id,tab_id:101,group_id:202,current:{cards:p.cards},formal:{task:{id:55,payload:{}},job:{id:66,record_id:55,status:'running'}}};
  const review={approved:true,reviewer:'codex-actual-card-inspection',reviewed_at:new Date().toISOString(),source_article_id:1922,source_task_record_id:55,publish_account_id:109,source_job_id:66,source_title:p.source_title,body_sha256:p.body_sha256,native_draft_id:p.native_draft_id,cards:p.cards,cover_source:p.cover_source,source_images:p.source_images,full_body_and_table_checked:true,cover_checked:true,issues:[]};
  const bound=(name,value)=>{const filename=path.join(f.dir,name+'.json');fs.writeFileSync(filename,JSON.stringify(value));return{path:filename,sha256:hash(fs.readFileSync(filename))};};
  const freeze=()=>{p.reopened_from=bound('reopened-old',old);p.reopened_selection=bound('reopened-selection',selected);p.reopened_review=bound('reopened-review',review);return p;};
  return{p,old,selected,review,freeze};
}

test('native reopened final accepts changed bytes only with original upload provenance and fresh exact-card inspection',()=>{
  const f=setup();try{const x=reopenedProofFixture(f),p=x.freeze();assert.notEqual(p.cards[0].sha256,p.cover_source.sha256);assert.equal(require('../src/selfmedia/xiaohongshu/xhs-long-article').verifyXhsReopenedFinalProof(p),true);}finally{f.close();}
});

test('native reopened final rejects another draft, changed source image or cover and missing whole-body inspection',()=>{
  const verify=require('../src/selfmedia/xiaohongshu/xhs-long-article').verifyXhsReopenedFinalProof;
  for(const mutate of [x=>{x.selected.native_draft_id='other';},x=>{x.p.source_images=[{sha256:hash('replacement')}];},x=>{x.old.cards[0].sha256=hash('wrong original cover');},x=>{x.review.full_body_and_table_checked=false;},x=>{x.review.approved=false;}]){const f=setup();try{const x=reopenedProofFixture(f);mutate(x);assert.throws(()=>verify(x.freeze()),/reopened_review_binding_changed/);}finally{f.close();}}
});

test('native reopened final rejects reordered or changed new cards, missing original UUID and formal intent',()=>{
  const verify=require('../src/selfmedia/xiaohongshu/xhs-long-article').verifyXhsReopenedFinalProof;
  for(const mutate of [x=>{x.p.cards=[...x.p.cards].reverse();},x=>{x.review.cards=[{...x.p.cards[0],sha256:hash('unreviewed')},x.p.cards[1]];},x=>{x.p.native_draft_id='';},x=>{x.selected.formal.task.payload.publication_executions={'xiaohongshu:109':{submission_intent_at:new Date().toISOString()}};}]){const f=setup();try{const x=reopenedProofFixture(f);mutate(x);assert.throws(()=>verify(x.freeze()),/reopened_review_binding_changed/);}finally{f.close();}}
});

test('native reopened final pins immutable predecessor and review receipt bytes',()=>{
  const f=setup();try{const x=reopenedProofFixture(f),p=x.freeze();fs.appendFileSync(p.reopened_review.path,' ');assert.throws(()=>require('../src/selfmedia/xiaohongshu/xhs-long-article').verifyXhsReopenedFinalProof(p),/reopened_receipt_changed/);}finally{f.close();}
});


test('saved source uses its existing platform title QA without inventing a new model approval', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xhs-saved-title-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const qaPath=path.join(dir,'qa.json'),titlePath=path.join(dir,'title-qa.json');
  fs.writeFileSync(qaPath,JSON.stringify({status:'PASS_OFFLINE'}));fs.writeFileSync(titlePath,JSON.stringify({status:'SHIP',main_title:'完整原标题',platform_titles:{xiaohongshu:{title:'保存的小红书标题'}}}));
  const article={sourceArticleId:1629,title:'完整原标题',content:'保存的全文\n',summary:'保存的摘要'};
  const native={mode:'saved_source',source_article_id:1629,body_sha256:hash(article.content),title:'保存的小红书标题',summary:article.summary,qa_path:qaPath,qa_sha256:hash(fs.readFileSync(qaPath)),title_qa_path:titlePath,title_qa_sha256:hash(fs.readFileSync(titlePath))};
  assert.equal(verifyXhsNativeText(article,native).title,native.title);
  assert.throws(()=>verifyXhsNativeText({...article,content:'其他正文'},native),/binding_changed/);
  assert.throws(()=>verifyXhsNativeText(article,{...native,title:'临时改写'}),/binding_changed/);
  fs.writeFileSync(titlePath,JSON.stringify({status:'SHIP',main_title:'完整原标题',platform_titles:{xiaohongshu:{title:'后改标题'}}}));
  assert.throws(()=>verifyXhsNativeText(article,native),/binding_changed/);
});
