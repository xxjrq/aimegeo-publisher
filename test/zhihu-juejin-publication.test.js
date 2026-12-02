'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {isZhihuPublishedURL,submitOnceAndRead,publishZhihuArticle,markdownHTML,replaceInlineURL,requireFormalSubmit} = require('../src/selfmedia/zhihu-publisher');
const {publishJuejinArticle} = require('../src/selfmedia/juejin-publisher');

test('both publishers reject a non-formal task before any browser write', async () => {
  const page = new Proxy({}, {get(){throw new Error('unexpected browser access');}});
  for (const publish of [publishZhihuArticle,publishJuejinArticle]) {
    await assert.rejects(publish(page,{title:'title',content:'body'},{job:{id:1},evidenceDir:'/unused'}),/正式发布任务/);
  }
});
test('the public runner string job ID is accepted only with its numeric lease and record',()=>{
 const job={id:'geo-publication-job-620',lease_job_id:620,record_id:2040,module_key:'publish.self_tasks',action:'publish',beforeSubmit:async()=>{}};
 assert.doesNotThrow(()=>requireFormalSubmit(job));
 assert.throws(()=>requireFormalSubmit({...job,lease_job_id:621}),/正式发布任务/);
 assert.throws(()=>requireFormalSubmit({...job,lease_job_id:undefined}),/正式发布任务/);
});
test('a lost submission acknowledgement never retries a publish click', async () => {
  let clicks = 0;
  const result = await submitOnceAndRead(async()=>{clicks++;return true;},async()=>{throw new Error('navigation destroyed context');},()=>false,1);
  assert.equal(clicks,1);
  assert.equal(result.uncertain,true);
});
test('a transient navigation read failure still captures the success redirect within the original deadline',async()=>{
 let clicks=0,reads=0;
 const result=await submitOnceAndRead(async()=>{clicks++;return true},async()=>{if(++reads===1)throw Error('navigation destroyed context');return {url:'https://zhuanlan.zhihu.com/p/123'}},r=>isZhihuPublishedURL(r?.url),1200);
 assert.equal(clicks,1);assert.equal(reads,2);assert.equal(result.receipt.url,'https://zhuanlan.zhihu.com/p/123');assert.equal(result.uncertain,undefined);
});
test('a transport failure during final click is uncertain and never clicked again', async () => {
  let clicks = 0,reads = 0;
  const result = await submitOnceAndRead(async()=>{clicks++;throw new Error('connection lost');},async()=>{reads++;},()=>true,1);
  assert.equal(clicks,1);
  assert.equal(reads,0);
  assert.equal(result.uncertain,true);
});
test('a platform rendering preserves a comparison table and replaces only the relative inline image', () => {
  const source='# GEO 和 SEO\n\n![功能示意](../assets/materials/overview.png)\n\n| 对比项 | SEO | GEO |\n| --- | --- | --- |\n| 目标 | 排名 | 引用 |\n';
  const url='https://pic.zhimg.com/example.png';
  const rendered=replaceInlineURL(source,{source_url:'../assets/materials/overview.png'},url);
  assert.equal(rendered.replace(url,'../assets/materials/overview.png'),source);
  const html=markdownHTML(rendered);
  assert.match(html,/<table><tbody>/);
  assert.match(html,/<th>SEO<\/th>/);
  assert.match(html,/<td>引用<\/td>/);
  assert.match(html,/<img src="https:\/\/pic.zhimg.com\/example.png" alt="功能示意">/);
  assert.doesNotMatch(html,/\.\.\/assets|<p>\|/);
});
test('ambiguous inline references fail before a platform rendering can drop an image', () => {
  assert.throws(()=>replaceInlineURL('![a](../a.png)\n![b](../a.png)',{source_url:'../a.png'},'https://example.com/a.png'),/不唯一/);
});
test('native summary limits preserve the saved summary and reuse only an allowed native default',()=>{
 const {selectJuejinSummary}=require('../src/selfmedia/juejin-publisher'),summary='摘'.repeat(101);
 assert.deepEqual(selectJuejinSummary(summary,{value:'原生自动摘要',maxLength:100,required:false}),{mode:'native_default',value:'原生自动摘要'});
 assert.equal(summary.length,101);
 assert.deepEqual(selectJuejinSummary(summary,{value:'旧默认',maxLength:200,required:false}),{mode:'source',value:summary});
 assert.throws(()=>selectJuejinSummary(summary,{value:'',maxLength:100,required:true}),/未截断或提交/);
 assert.throws(()=>selectJuejinSummary(summary,null),/限制未确认/);
 assert.throws(()=>selectJuejinSummary(summary,{value:'',maxLength:-1}),/限制未确认/);
});

test('Juejin empty-draft resume binds its own task, source, account, author and draft with a greater lease',()=>{
 const {assertJuejinEmptyDraftResume}=require('../src/selfmedia/juejin-publisher'),sha=s=>require('crypto').createHash('sha256').update(s).digest('hex');
 const article={title:'原题',content:'原文'},inline={sha256:sha('inline')},resume={previous_job_id:739,task_id:2213,source_article_id:1998,account_id:1972,platform_user_id:'1000000001',draft_id:'9000000000000000001',source_content_sha256:sha(article.content),source_assets_sha256:sha('assets'),inline_sha256:inline.sha256};
 const job={record_id:2213,lease_job_id:740,payload:{source_article_id:1998,publish_account_id:1972,platform_user_id:'1000000001',source_content_sha256:resume.source_content_sha256,source_assets_sha256:resume.source_assets_sha256,juejin_empty_draft_resume:resume}};
 const state={url:'https://juejin.cn/editor/drafts/9000000000000000001',title:article.title,editors:1,titles:1,body:'',images:0,covers:0};
 assert.equal(assertJuejinEmptyDraftResume(job,article,inline,state),true);
 for(const changed of [{body:'已有图'}, {images:1}, {covers:1}, {title:'其它标题'}, {url:'https://juejin.cn/editor/drafts/1'}, {editors:0}])assert.throws(()=>assertJuejinEmptyDraftResume(job,article,inline,{...state,...changed}),/原空稿/);
 for(const changed of [{source_article_id:1999},{publish_account_id:1},{platform_user_id:'other'},{source_content_sha256:sha('changed')},{juejin_resume_draft:{draft_id:'1'}}])assert.throws(()=>assertJuejinEmptyDraftResume({...job,payload:{...job.payload,...changed}},article,inline,state),/原空稿/);
 for(const mutate of [r=>{delete r.task_id},r=>r.task_id=2214,r=>r.source_article_id=1999,r=>r.account_id=1973,r=>r.platform_user_id='other',r=>{delete r.previous_job_id},r=>{delete r.draft_id}]){const changed={...resume};mutate(changed);assert.throws(()=>assertJuejinEmptyDraftResume({...job,payload:{...job.payload,juejin_empty_draft_resume:changed}},article,inline,state),/原空稿/);}
 assert.throws(()=>assertJuejinEmptyDraftResume({...job,lease_job_id:739},article,inline,state),/原空稿/);
 assert.throws(()=>assertJuejinEmptyDraftResume(job,{...article,content:'正文变化'},inline,state),/原空稿/);
});

test('Juejin reads the exact native1012 rejection after one click without another platform request',async()=>{
 const {readJuejinNativePublishRejection}=require('../src/selfmedia/juejin-publisher');let clicks=0,reads=0;
 const response={err_no:1012,err_msg:'抱歉，您的账户目前受到限制，暂时无法发布文章。',data:null};
 const page={events:[{method:'Network.responseReceived',params:{requestId:'native-publish',response:{status:200,url:'https://api.juejin.cn/content_api/v1/article/publish?aid=2608'}}}],send:async(method,params)=>{reads++;assert.equal(method,'Network.getResponseBody');assert.equal(params.requestId,'native-publish');return{body:JSON.stringify(response)}}};
 const result=await submitOnceAndRead(async()=>{clicks++;return true},async()=>({native_rejection:await readJuejinNativePublishRejection(page)}),r=>Boolean(r.native_rejection),1000);
 assert.equal(clicks,1);assert.equal(reads,1);assert.deepEqual(result.receipt.native_rejection.response,response);
 assert.equal(result.receipt.native_rejection.request_endpoint,'https://api.juejin.cn/content_api/v1/article/publish');
 assert.equal(await readJuejinNativePublishRejection(page,new Set(['native-publish'])),null);assert.equal(reads,1);
});

test('Juejin does not infer an account restriction from another response or an unavailable body',async()=>{
 const {readJuejinNativePublishRejection}=require('../src/selfmedia/juejin-publisher');
 for(const response of [{err_no:0,data:null},{err_no:1012,err_msg:'other',data:null},{err_no:1012,err_msg:'抱歉，您的账户目前受到限制，暂时无法发布文章。',data:{article_id:'1'}}]){
  const page={events:[{method:'Network.responseReceived',params:{requestId:'p',response:{status:200,url:'https://api.juejin.cn/content_api/v1/article/publish'}}}],send:async()=>({body:JSON.stringify(response)})};
  assert.equal(await readJuejinNativePublishRejection(page),null);
  page.send=async()=>{throw Error('response body pending')};assert.equal(await readJuejinNativePublishRejection(page),null);
 }
});

test('a saved Zhihu edit URL never proves a published article',()=>{
 assert.equal(isZhihuPublishedURL('https://zhuanlan.zhihu.com/p/2095214603433145170/edit'),false);
 assert.equal(isZhihuPublishedURL('https://zhuanlan.zhihu.com/p/2095214603433145170'),true);
 assert.equal(isZhihuPublishedURL('https://example.com/p/2095214603433145170'),false);
});

test('Zhihu clears an uploaded atomic image only after the native selection has committed',async()=>{
  const {clearZhihuEditorForPaste}=require('../src/selfmedia/zhihu-publisher');
  const savedDocument=global.document,savedKeyboardEvent=global.KeyboardEvent,savedEvent=global.Event;let selectionCommitted=false,hasImage=true,deleted=false;
  const root={focus(){},cloneNode(){return {textContent:'上传图片',querySelectorAll:()=>[]};},querySelectorAll(){return [];},dispatchEvent(event){assert.equal(selectionCommitted,true);assert.equal(event.key,'Backspace');if(event.type==='keydown'){deleted=true;hasImage=false;}return true;},get textContent(){return hasImage?'上传图片':''},querySelector(selector){return selector==='[data-contents]'?{}:hasImage?{}:null}};
  global.Event=class{constructor(type){this.type=type;}};global.KeyboardEvent=class extends global.Event{constructor(type,init){super(type);Object.assign(this,init);}};
  global.document={querySelector:()=>root,dispatchEvent(event){assert.equal(event.type,'selectionchange');return true;},execCommand(action){
    if(action==='selectAll'){queueMicrotask(()=>{selectionCommitted=true});return true;}
    throw Error('DOM-only deletion must not bypass the Draft editor');
  }};
  const page={evaluateFunction:async(fn,arg)=>fn(arg),send:async()=>{throw Error('Background clear must not rely on CDP key input');}};
  try{assert.equal(await clearZhihuEditorForPaste(page),true);assert.equal(deleted,true);assert.equal(hasImage,false);}
  finally{global.document=savedDocument;global.KeyboardEvent=savedKeyboardEvent;global.Event=savedEvent;}
});

test('Zhihu preview requires zero tables for an illustrated article without a comparison table',()=>{
  const {zhihuLayoutExpectation,markdownHTML}=require('../src/selfmedia/zhihu-publisher');
  assert.deepEqual(zhihuLayoutExpectation(markdownHTML('# 免费工具\n\n![功能示意](https://images.example.test/creation.png)\n\n正文。')),{tables:0,cells:0,images:1});
});

test('Zhihu waits for delayed crop controls and confirms each at most once before accepting the loaded cover',async()=>{
  const {waitZhihuCover}=require('../src/selfmedia/zhihu-publisher');
  let reads=0;const clicks=[];
  const page={evaluateFunction:async(fn,arg)=>{
    if(arg?.text){clicks.push(arg.text);return true;}
    reads++;
    if(reads<3)return {images:[],complete:0,confirm:0,file_counts:[0]};
    if(reads<5)return {images:[],complete:1,confirm:0,file_counts:[0]};
    if(reads<7)return {images:[],complete:0,confirm:1,file_counts:[0]};
    return {images:['https://pic.zhimg.com/cover.png'],complete:0,confirm:0,file_counts:[0]};
  }};
  const result=await waitZhihuCover(page,{timeout:1000,interval:1});
  assert.deepEqual(clicks,['完成','确定']);
  assert.equal(result.images.length,1);
  assert.ok(reads>=7);
});

test('Zhihu never accepts file selection or crop completion as proof of a loaded cover',async()=>{
  const {waitZhihuCover}=require('../src/selfmedia/zhihu-publisher');
  let clicks=0;
  const page={evaluateFunction:async(fn,arg)=>{
    if(arg?.text){clicks++;return true;}
    return {images:[],complete:1,confirm:0,file_counts:[1]};
  }};
  const result=await waitZhihuCover(page,{timeout:10,interval:1});
  assert.deepEqual(result.images,[]);
  assert.equal(clicks,1);
});

test('Zhihu pending-body continuation binds its own task, source, failed job and numeric draft',()=>{
 const {assertZhihuPendingBodyResume}=require('../src/selfmedia/zhihu-publisher');
 const job={record_id:2150,lease_job_id:800,payload:{source_article_id:1993}},resume={stage:'body_image_pending',previous_job_id:706,task_id:2150,source_article_id:1993,draft_id:'2095801943050528564'};
 assert.equal(assertZhihuPendingBodyResume(job,resume),true);
 assert.equal(assertZhihuPendingBodyResume(job,{draft_id:'123'}),false);
 for(const changed of [{job:{...job,record_id:2151}},{job:{...job,lease_job_id:706}},{job:{...job,payload:{source_article_id:1994}}},
  {resume:{...resume,previous_job_id:0}},{resume:{...resume,task_id:2151}},{resume:{...resume,source_article_id:1994}},{resume:{...resume,draft_id:'not-a-draft'}},{resume:{stage:'body_image_pending',draft_id:'123'}}])assert.throws(()=>assertZhihuPendingBodyResume(changed.job||job,changed.resume||resume),/续接绑定变化/);
});

test('Zhihu body image upload commits a body selection after title focus before attaching any file',async()=>{
 const {prepareZhihuBodyImageInsertion}=require('../src/selfmedia/zhihu-publisher');
 const {JSDOM}=require('node:module').createRequire(require('node:path').resolve(__dirname,'../../../app/frontend/package.json'))('jsdom');
 const dom=new JSDOM('<textarea id="title">saved title</textarea><div class="public-DraftEditor-content" contenteditable="true" tabindex="0"><div data-contents="true"><br></div></div><input type="file" accept="image/webp,image/png">',{pretendToBeVisual:true});
 const saved={document:global.document,getSelection:global.getSelection};global.document=dom.window.document;global.getSelection=dom.window.getSelection.bind(dom.window);
 let reads=0;dom.window.document.querySelector('textarea').focus();
 try{assert.equal(await prepareZhihuBodyImageInsertion({evaluateFunction:async(fn)=>{reads++;return fn();}}),true);
  assert.equal(reads,2);assert.equal(document.activeElement,document.querySelector('.public-DraftEditor-content'));assert.equal(document.querySelector('textarea').value,'saved title');}
 finally{global.document=saved.document;global.getSelection=saved.getSelection;dom.window.close();}
});

test('Zhihu body image preparation rejects nonempty, duplicated or already illustrated editors before an upload',async()=>{
 const {prepareZhihuBodyImageInsertion}=require('../src/selfmedia/zhihu-publisher');
 const {JSDOM}=require('node:module').createRequire(require('node:path').resolve(__dirname,'../../../app/frontend/package.json'))('jsdom');
 for(const content of ['<p>saved article</p>','<figure><img src="https://pic.zhimg.com/old.png"></figure>','<table><tr><td>cell</td></tr></table>']){
  const dom=new JSDOM('<div class="public-DraftEditor-content" contenteditable="true">'+content+'</div><input type="file" accept="image/webp">');const saved=global.document;global.document=dom.window.document;
  try{await assert.rejects(prepareZhihuBodyImageInsertion({evaluateFunction:async(fn)=>fn()}),/未上传/);}
  finally{global.document=saved;dom.window.close();}
 }
});

test('prepared Zhihu resume requires a distinct valid lease and rejection receipt while retaining its source account and native image binding',()=>{
 const {assertZhihuPreparedResume}=require('../src/selfmedia/zhihu-publisher'),job={record_id:2150,lease_job_id:760,payload:{source_article_id:1993,publish_account_id:1971,source_content_sha256:'a'.repeat(64),source_assets_sha256:'b'.repeat(64)}},resume={stage:'prepared_body',previous_job_id:716,source_article_id:1993,publish_account_id:1971,rejection_receipt_id:2241,source_content_sha256:'a'.repeat(64),source_assets_sha256:'b'.repeat(64),native_image_path_sha256:'c'.repeat(64)};assert.equal(assertZhihuPreparedResume(job,resume),true);assert.equal(assertZhihuPreparedResume(job,{stage:'other'}),false);for(const mutate of [x=>{x.j.lease_job_id=716},x=>{x.r.rejection_receipt_id=0},x=>{x.r.publish_account_id=349},x=>{x.r.source_content_sha256='changed'},x=>{x.r.source_assets_sha256='changed'},x=>{x.r.native_image_path_sha256='changed'}]){const x={j:structuredClone(job),r:structuredClone(resume)};mutate(x);assert.throws(()=>assertZhihuPreparedResume(x.j,x.r),/恢复绑定变化/);}
});


test('uploaded Zhihu image resume binds source account, prior zero proof and a new lease',()=>{
 const {assertZhihuBodyImageResume}=require('../src/selfmedia/zhihu-publisher'),job={record_id:2250,lease_job_id:767,payload:{source_article_id:1997,publish_account_id:1971,source_content_sha256:'a'.repeat(64),source_assets_sha256:'b'.repeat(64)}},resume={stage:'body_image_ready',previous_job_id:764,source_article_id:1997,publish_account_id:1971,failure_receipt_id:2252,draft_id:'12345',confirmed_no_platform_submission:true,source_content_sha256:'a'.repeat(64),source_assets_sha256:'b'.repeat(64),native_image_path_sha256:'c'.repeat(64),zero_submit_proof_sha256:'d'.repeat(64)};
 assert.equal(assertZhihuBodyImageResume(job,resume),true);
 for(const mutate of [x=>{x.j.lease_job_id=764},x=>{x.r.failure_receipt_id=0},x=>{x.r.publish_account_id=349},x=>{x.r.confirmed_no_platform_submission=false},x=>{x.r.zero_submit_proof_sha256=''},x=>{x.r.source_content_sha256='changed'},x=>{x.r.source_assets_sha256='changed'},x=>{x.r.native_image_path_sha256='changed'}]){const x={j:structuredClone(job),r:structuredClone(resume)};mutate(x);assert.throws(()=>assertZhihuBodyImageResume(x.j,x.r),/恢复绑定变化/);}
});


test('Zhihu clears its uploaded image through the native delete control without background keys',async()=>{
 const {JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api.js'),{clearZhihuEditorForPaste}=require('../src/selfmedia/zhihu-publisher');
 const dom=new JSDOM('<div class="public-DraftEditor-content" contenteditable="true"><div data-contents><figure><img src="https://pic1.zhimg.com/native.png"><div class="ImageDelete-button"></div><figcaption>添加图片注释</figcaption></figure></div></div>'),saved=global.document;global.document=dom.window.document;let deleted=0;
 dom.window.document.execCommand=action=>action==='selectAll';dom.window.document.querySelector('.ImageDelete-button').addEventListener('click',()=>{deleted++;dom.window.document.querySelector('[data-contents]').innerHTML='<p><br></p>';});
 try{await clearZhihuEditorForPaste({evaluateFunction:async fn=>fn(),send:async()=>{throw Error('CDP keys prohibited');}});assert.equal(deleted,1);assert.equal(dom.window.document.querySelector('figure'),null);}finally{global.document=saved;dom.window.close();}
});

test('Zhihu background preview uses the existing CDP screenshot without activating or waiting on Bridge screenshot',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{captureZhihuPreview}=require('../src/selfmedia/zhihu-publisher'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'zhihu-preview-')),png=Buffer.from('89504e470d0a1a0a','hex'),calls=[];
 try{await captureZhihuPreview({bridgeCommand(){throw Error('must not activate or use screenshot action');},screenshot(){throw Error('must not wait on screenshot action');},send:async(method,params)=>{calls.push(method);if(method==='Page.getLayoutMetrics')return{cssContentSize:{width:1905,height:3312}};assert.equal(params.format,'png');assert.equal(params.captureBeyondViewport,true);assert.equal(params.clip.height,3312);return{data:png.toString('base64')};}},path.join(dir,'ready.png'));assert.deepEqual(calls,['Page.getLayoutMetrics','Page.captureScreenshot']);assert.ok(fs.readFileSync(path.join(dir,'ready.png')).equals(png));}finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('Zhihu body comparison removes only its observed decorative link icon from a clone',async()=>{
 const{JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api'),{readZhihuBodyState}=require('../src/selfmedia/zhihu-publisher');
 const native='<p>资料来源 <a class="Link ztext-link" data-editable="true" data-draft-title="gitee.com/xxjrq/easybr" href="https://gitee.com/xxjrq/easybr"><span>\u200b<svg class="ZDI ZDI--Link24"><path></path></svg></span><span data-text="true">gitee.com/xxjrq/easybr</span></a></p>';
 const dom=new JSDOM('<textarea placeholder="请输入标题">原题</textarea><div class="public-DraftEditor-content">'+native+'</div>',{runScripts:'outside-only'}),before=dom.window.document.body.innerHTML;
 try{const page={evaluateFunction:async(fn,...args)=>dom.window.eval('('+fn.toString()+')')(...args)},expected='<p>资料来源 <a href="https://gitee.com/xxjrq/easybr">gitee.com/xxjrq/easybr</a></p>';
  const state=await readZhihuBodyState(page,expected);assert.equal(state.actual,state.expected);assert.equal(state.title,'原题');assert.equal(dom.window.document.body.innerHTML,before);
  dom.window.document.querySelector('[data-text]').textContent='changed label';const wrong=await readZhihuBodyState(page,expected);assert.notEqual(wrong.actual,wrong.expected);
 }finally{dom.window.close();}
});
test('Zhihu body comparison preserves authored zero-width text and non-icon wrapper content',async()=>{
 const{JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api'),{readZhihuBodyState}=require('../src/selfmedia/zhihu-publisher');
 for(const markup of ['<p>原\u200b文</p>','<p><a class="Link ztext-link" data-editable="true" data-draft-title="url"><span>真实文字\u200b<svg class="ZDI--Link24"></svg></span>链接</a></p>']){
  const dom=new JSDOM('<div class="public-DraftEditor-content">'+markup+'</div>',{runScripts:'outside-only'});try{const page={evaluateFunction:async(fn,...args)=>dom.window.eval('('+fn.toString()+')')(...args)},state=await readZhihuBodyState(page,markup);assert.equal(state.actual,state.expected);assert.ok(state.actual.includes('\u200b'));}finally{dom.window.close();}
 }
});

test('a verified complete Zhihu body cannot be repasted if it changes before continuation',async()=>{
 const{JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api'),crypto=require('node:crypto'),sha=x=>crypto.createHash('sha256').update(x).digest('hex');
 const article={title:'原题',content:'原文'},sourceHash=sha(article.content),assetsHash=sha('assets');
 const resume={stage:'body_image_ready',previous_job_id:852,source_article_id:2300,source_content_sha256:sourceHash,source_assets_sha256:assetsHash,publish_account_id:1971,failure_receipt_id:2403,draft_id:'2097522087934047359',native_image_path_sha256:sha('native-path'),zero_submit_proof_sha256:sha('proof'),confirmed_no_platform_submission:true,preserve_complete_body:true};
 const job={id:'geo-publication-job-856',lease_job_id:856,record_id:2397,module_key:'publish.self_tasks',action:'publish',payload:{source_article_id:2300,publish_account_id:1971,source_content_sha256:sourceHash,source_assets_sha256:assetsHash,zhihu_resume_draft:resume},beforeSubmit:async()=>{throw Error('unexpected final gate');}};
 const dom=new JSDOM('<textarea placeholder="请输入标题">原题</textarea><div class="public-DraftEditor-content">真实变更后的正文</div>',{url:'https://zhuanlan.zhihu.com/p/2097522087934047359/edit',runScripts:'outside-only'});
 let mutations=0;try{const page={evaluateFunction:async(fn,...args)=>dom.window.eval('('+fn.toString()+')')(...args),send:async()=>{mutations++;throw Error('unexpected navigation or key');},uploadFiles:async()=>{mutations++;throw Error('unexpected upload');},bridgeCommand:async()=>{mutations++;throw Error('unexpected browser action');}};await assert.rejects(publishZhihuArticle(page,article,{job,evidenceDir:'/unused',assertIdentity:async()=>{}}),/完整原稿正文变化，未重新粘贴或提交/);assert.equal(mutations,0);}finally{dom.window.close();}
});

test('zero-job Zhihu prepared draft refuses changed body without paste, navigation, upload or a final call',async()=>{
 const{JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api'),crypto=require('node:crypto'),sha=x=>crypto.createHash('sha256').update(x).digest('hex'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const{publishZhihuPreparedArticle,assertZhihuPreparedResume}=require('../src/selfmedia/zhihu-publisher');const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zhihu-zero-job-')),file=path.join(dir,'inline.png'),png=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(13,8);png.write('IHDR',12);png.writeUInt32BE(100,16);png.writeUInt32BE(100,20);fs.writeFileSync(file,png);const imageURL='https://pic-private.zhihu.com/v2-'+('a'.repeat(32))+'.png?draft_token=12345',article={title:'原题',content:'原文\n\n![](../inline.png)',imagePaths:[file]},assets=[{role:'inline',path:'inline.png',width:100,height:100,sha256:sha(png)}],proof={source_job_id:null,platform:'zhihu',task_id:2498,source_article_id:2307,account_id:1971,uid:'owned',body_sha256:sha(article.content),assets_sha256:sha(JSON.stringify(assets)),url:'https://zhuanlan.zhihu.com/p/12345/edit',native_draft_id:'12345',inline:{sha256:sha(png)},native_inline_path_sha256:sha(new URL(imageURL).pathname),native_cover_path_sha256:sha('cover-path')},job={id:'geo-publication-job-10000',lease_job_id:10000,record_id:2498,module_key:'publish.self_tasks',action:'publish',payload:{platform:'zhihu',source_article_id:2307,publish_account_id:1971,platform_user_id:'owned',source_content_sha256:proof.body_sha256,source_assets_sha256:proof.assets_sha256,content_sha256:proof.body_sha256,image_assets:assets,article_image_references:[{index:0,source:'../inline.png'}]},beforeSubmit:async()=>{throw Error('unexpected final gate')}};
 assert.throws(()=>assertZhihuPreparedResume(job,{stage:'prepared_body',previous_job_id:null}),/恢复绑定变化/);
 const dom=new JSDOM('<textarea placeholder="请输入标题">原题</textarea><div class="public-DraftEditor-content">不同正文<figure><img src="'+imageURL+'"></figure></div>',{url:proof.url,runScripts:'outside-only'});let writes=0;try{dom.window.Element.prototype.scrollIntoView=()=>{};const img=dom.window.document.querySelector('img');Object.defineProperty(img,'naturalWidth',{value:200});Object.defineProperty(img,'naturalHeight',{value:100});Object.defineProperty(img,'complete',{value:true});const page={evaluateFunction:async(fn,...args)=>dom.window.eval('('+fn.toString()+')')(...args),send:async()=>{writes++;throw Error('navigation')},uploadFiles:async()=>{writes++;throw Error('upload')},bridgeCommand:async()=>{writes++;throw Error('action')}};await assert.rejects(publishZhihuPreparedArticle(page,article,{job,evidenceDir:dir,assertIdentity:async()=>{}},proof),/完整原稿正文变化，未重新粘贴或提交/);const failedProof={...proof,source_job_id:9000,original_failed_job_verified:true,native_ready_before_identity_failure_verified:true};await assert.rejects(publishZhihuPreparedArticle(page,article,{job,evidenceDir:dir,assertIdentity:async()=>{}},failedProof),/完整原稿正文变化，未重新粘贴或提交/);assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'zhihu-prepared-original-job-binding.json'))).source_job_id,9000);for(const patch of [{original_failed_job_verified:false},{native_ready_before_identity_failure_verified:false},{source_job_id:10001}])await assert.rejects(publishZhihuPreparedArticle(page,article,{job,evidenceDir:dir,assertIdentity:async()=>{}},{...failedProof,...patch}),/正式绑定不符/);assert.equal(writes,0);assert.equal(job.payload.zhihu_resume_draft,undefined);}finally{dom.window.close();fs.rmSync(dir,{recursive:true,force:true})}
});

test('Zhihu final click dispatches the unique observed native button once without coordinates, focus or screenshots',async()=>{
 const{JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{clickZhihuObservedPublishButton}=require('../src/selfmedia/zhihu-publisher');
 for(const mode of ['one','duplicate','changed','covered']){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zhihu-native-final-')),url='https://zhuanlan.zhihu.com/p/12345/edit',dom=new JSDOM('<textarea placeholder="请输入标题">原题</textarea><button>发布</button>'+(mode==='duplicate'?'<button>发布</button>':''),{url:mode==='changed'?url.replace('12345','99999'):url,runScripts:'outside-only'});let clicks=0;try{for(const b of dom.window.document.querySelectorAll('button')){b.getBoundingClientRect=()=>({left:0,top:0,width:100,height:40});b.addEventListener('click',()=>clicks++);}dom.window.document.elementFromPoint=()=>mode==='covered'?dom.window.document.body:dom.window.document.querySelector('button');const page={evaluateFunction:async(fn,...a)=>dom.window.eval('('+fn.toString()+')')(...a),bridgeCommand:async()=>{throw Error('coordinates not permitted')},screenshot:async()=>{throw Error('capture not permitted')}};const options={url,title:'原题',job:{id:'geo-publication-job-10000'},evidenceDir:dir};assert.equal(await clickZhihuObservedPublishButton(page,options),mode==='one');assert.equal(clicks,mode==='one'?1:0);await assert.rejects(clickZhihuObservedPublishButton(page,options),/只能回读/);assert.equal(clicks,mode==='one'?1:0);}finally{dom.window.close();fs.rmSync(dir,{recursive:true,force:true})}}
});

test('a borrowed bound Zhihu prepared page reaches one DOM final without upload ownership or tab selection',async()=>{
 const{JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api'),crypto=require('node:crypto'),sha=x=>crypto.createHash('sha256').update(x).digest('hex'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{publishZhihuPreparedArticle}=require('../src/selfmedia/zhihu-publisher');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zhihu-borrowed-final-')),file=path.join(dir,'inline.png'),png=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(13,8);png.write('IHDR',12);png.writeUInt32BE(100,16);png.writeUInt32BE(100,20);fs.writeFileSync(file,png);
 const imageURL='https://pic-private.zhihu.com/v2-'+('a'.repeat(32))+'.png?draft_token=12345',article={title:'原题',content:'原文\n\n![](../inline.png)',imagePaths:[file]},assets=[{role:'inline',path:'inline.png',width:100,height:100,sha256:sha(png)}],proof={source_job_id:9,original_failed_job_verified:true,native_ready_before_identity_failure_verified:true,platform:'zhihu',task_id:7,source_article_id:6,account_id:1971,uid:'owned',body_sha256:sha(article.content),assets_sha256:sha(JSON.stringify(assets)),url:'https://zhuanlan.zhihu.com/p/12345/edit',native_draft_id:'12345',inline:{sha256:sha(png)},native_inline_path_sha256:sha(new URL(imageURL).pathname),native_cover_path_sha256:sha(new URL(imageURL).pathname)};
 let finals=0,clicks=0;const job={id:'geo-publication-job-10',lease_job_id:10,record_id:7,module_key:'publish.self_tasks',action:'publish',payload:{platform:'zhihu',source_article_id:6,publish_account_id:1971,platform_user_id:'owned',source_content_sha256:proof.body_sha256,source_assets_sha256:proof.assets_sha256,content_sha256:proof.body_sha256,image_assets:assets,article_image_references:[{index:0,source:'../inline.png'}]},beforeSubmit:async()=>{finals++}};
 const dom=new JSDOM('<textarea placeholder="请输入标题">原题</textarea><div class="public-DraftEditor-content">原文<figure><img src="'+imageURL+'"></figure></div><img alt="封面图" src="'+imageURL+'"><button>包含 AI 辅助创作</button><button id="final">发布</button>',{url:proof.url,runScripts:'outside-only'});
 try{Object.defineProperty(dom.window.document.body,'innerText',{get(){return this.textContent}});dom.window.Element.prototype.scrollIntoView=()=>{};dom.window.HTMLElement.prototype.getBoundingClientRect=()=>({left:0,top:0,width:100,height:40});for(const i of dom.window.document.querySelectorAll('img'))Object.defineProperties(i,{complete:{value:true},naturalWidth:{value:200},naturalHeight:{value:100}});for(const b of dom.window.document.querySelectorAll('button'))Object.defineProperty(b,'innerText',{get(){return this.textContent}});dom.window.document.elementFromPoint=()=>dom.window.document.querySelector('#final');dom.window.document.querySelector('#final').addEventListener('click',()=>{clicks++;dom.window.history.replaceState(null,'','https://zhuanlan.zhihu.com/p/12345');});
 const forbidden=async()=>{throw Error('no upload, navigation, screenshot or selection')},page={tabId:80,evaluateFunction:async(fn,...a)=>dom.window.eval('('+fn.toString()+')')(...a),send:forbidden,uploadFiles:forbidden,screenshot:forbidden,bridgeCommand:forbidden};
 const result=await publishZhihuPreparedArticle(page,article,{job,evidenceDir:dir,assertIdentity:async()=>{}},proof);assert.equal(result.status,'submitted');assert.equal(finals,1);assert.equal(clicks,1);assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'zhihu-prepared-original-job-binding.json'))).source_job_id,9);
 }finally{dom.window.close();fs.rmSync(dir,{recursive:true,force:true})}
});
