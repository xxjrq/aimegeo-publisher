'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('crypto');
const {JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api');
const {BAIJIAHAO_ACCOUNT_URL,assertBaijiahaoNativeIdentity,requireBaijiahaoNativeJob,baijiahaoMarkdownHTML,assertBaijiahaoNativeContent,publishBaijiahaoNativeArticle,readBaijiahaoInlineUpload,isBaijiahaoNativeImageURL,readBaijiahaoNativeState,prepareBaijiahaoCoverInput}=require('../src/selfmedia/baijiahao-native');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');

test('navigation recovery keeps the original error when the Bridge minimum request budget is exhausted',async()=>{
 const originalNow=Date.now;
 try{
  for(const ready of [false,true]){
   let clock=0,lists=0,evaluations=0;
   Date.now=()=>clock;
   const original=new Error('Browser connection closed: original navigation');
   const page={tabId:900,bridgeCommand:async(action,_args,timeout)=>{
    assert.ok(timeout>=500&&timeout<=120000);
    if(action==='evaluate'){evaluations++;clock=ready?14000:14550;throw original;}
    lists++;clock=14700;return[{id:900,status:'complete'}];
   }};
   await assert.rejects(readBaijiahaoNativeState(page),error=>error===original);
   assert.equal(evaluations,1);assert.equal(lists,ready?1:0);
  }
 }finally{Date.now=originalNow;}
});

test('formal promotion of a zero-job saved rehearsal never uploads or rewrites and retains the normal final gate',async()=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{publishBaijiahaoPreparedRehearsal}=require('../src/selfmedia/baijiahao-native');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-zero-ready-')),original=path.join(dir,'original'),checkpoint=path.join(dir,'checkpoint'),evidenceDir=path.join(dir,'current');for(const d of [original,checkpoint,evidenceDir])fs.mkdirSync(d);
 const inlinePath=path.join(dir,'inline.png'),coverPath=path.join(dir,'cover.png');fs.writeFileSync(inlinePath,'inline');fs.writeFileSync(coverPath,'cover');
 const url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=12345',nativeURL='https://pic.rmb.bdstatic.com/bjh/inline.png',coverURL='https://pic.rmb.bdstatic.com/bjh/cover.png',article={title:'原题',content:'原文\n\n![图](https://source.example/inline.png)'};
 const binding={task_id:7,source_article_id:6,account_id:9001,uid:'123',title:article.title,body_sha256:sha(article.content),inline_sha256:sha('inline'),cover_sha256:sha('cover')};fs.writeFileSync(path.join(original,'baijiahao-source-binding.json'),JSON.stringify(binding));fs.writeFileSync(path.join(original,'baijiahao-inline-map.json'),JSON.stringify({source_sha256:binding.inline_sha256,source_url:'https://source.example/inline.png',native_url:nativeURL,verified:true}));
 const w=new JSDOM('<input placeholder="标题" value="原题"><iframe id="ueditor_0"></iframe><div id="bjhNewsCover"><img src="'+coverURL+'"></div><label><input type="checkbox" checked><span class="aigc_bjh_status"></span></label><label><input type="checkbox"><span class="ai_tts"></span></label><input name="cover" value="one" type="radio" checked><button data-testid="publish-btn">发布</button>',{url,runScripts:'outside-only'}).window,body=w.document.querySelector('iframe').contentDocument.body;
 body.innerHTML=baijiahaoMarkdownHTML(article.content.replace('https://source.example/inline.png',nativeURL));w.HTMLElement.prototype.getBoundingClientRect=()=>({width:100,height:40});for(const i of [...body.querySelectorAll('img'),...w.document.querySelectorAll('img')])Object.defineProperties(i,{complete:{value:true},naturalWidth:{value:1000},naturalHeight:{value:700}});
 let reviews=0,finals=0;const page={tabId:80,evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(arg),uploadFiles:async()=>{throw Error('no uploads')},screenshot:async()=>{throw Error('no screenshot gate')}},job={id:'geo-publication-job-9',lease_job_id:9,record_id:7,module_key:'publish.self_tasks',action:'publish',beforeSubmit:async()=>{finals++},payload:{platform:'baijiahao',publish_account_id:9001,platform_user_id:'123',source_article_id:6,article_title:article.title,source_content_sha256:binding.body_sha256,source_assets_sha256:'assets',baijiahao_submit_after_review:true}};
 const proof={schema_version:1,user_id:2,platform:'baijiahao',source_job_id:null,task_id:7,source_article_id:6,account_id:9001,uid:'123',body_sha256:binding.body_sha256,assets_sha256:'assets',tab_id:80,draft_id:'12345',url,original_directory:original,checkpoint_directory:checkpoint,inline:{path:inlinePath,sha256:binding.inline_sha256},cover:{path:coverPath,sha256:binding.cover_sha256},ready:{cover:[{url:coverURL}]}};
 const options={job,evidenceDir,identity:{user_id:'123'},assertIdentity:async()=>({user_id:'123'}),review:async()=>{reviews++;return{approved:false}}};
 try{const before=body.innerHTML;const result=await publishBaijiahaoPreparedRehearsal(page,article,options,proof);assert.equal(result.status,'draft_saved');assert.equal(finals,0);assert.equal(reviews,1);assert.equal(body.innerHTML,before);assert.equal(fs.existsSync(path.join(evidenceDir,'baijiahao-submit-intent.json')),false);
  job.payload.delivery_goal='save_draft';let leaseChecks=0;job.assertDeliveryLease=async()=>{leaseChecks++};
  const delivered=await publishBaijiahaoPreparedRehearsal(page,article,{...options,review:async()=>({approved:true})},proof);
  assert.equal(delivered.native_save_confirmed,true);assert.equal(delivered.status,'draft_saved');assert.equal(delivered.submit_count,0);assert.equal(finals,0);assert.equal(leaseChecks,1);assert.equal(body.innerHTML,before);
  await assert.rejects(publishBaijiahaoPreparedRehearsal(page,article,options,{...proof,source_job_id:8}),/承接绑定/);fs.writeFileSync(path.join(original,'baijiahao-submit-intent.json'),'prior');await assert.rejects(publishBaijiahaoPreparedRehearsal(page,article,options,proof),/已有最终意图/);assert.equal(finals,0);
 }finally{w.close();fs.rmSync(dir,{recursive:true,force:true})}
});

test('complete retained Baijiahao body resumes with exactly one first cover upload and no body or inline write',async()=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{resumeBaijiahaoCompleteBody}=require('../src/selfmedia/baijiahao-native');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-missing-cover-')),old=path.join(root,'baijiahao-geo-publication-job-8'),current=path.join(root,'baijiahao-geo-publication-job-9');fs.mkdirSync(old);fs.mkdirSync(current);
 const inlinePath=path.join(root,'inline.png'),coverPath=path.join(root,'cover.png');fs.writeFileSync(inlinePath,'inline');fs.writeFileSync(coverPath,'cover');
 const inline={path:inlinePath,sha256:sha('inline'),source_url:'https://source.example/image.png'},nativeURL='https://pic.rmb.bdstatic.com/bjh/inline.png',article={title:'原题',content:'原文\n\n![图](https://source.example/image.png)'},bodySHA=sha(article.content),coverSHA=sha('cover');
 const binding={job_id:8,task_id:7,source_article_id:6,account_id:9001,uid:'123',title:article.title,body_sha256:bodySHA,inline_sha256:inline.sha256,cover_sha256:coverSHA,tab_id:80};
 fs.writeFileSync(path.join(old,'baijiahao-source-binding.json'),JSON.stringify(binding));fs.writeFileSync(path.join(old,'baijiahao-inline-map.json'),JSON.stringify({verified:true,source_sha256:inline.sha256,native_url:nativeURL}));
 const w=new JSDOM('<input placeholder="标题" value="原题"><iframe id="ueditor_0"></iframe><div id="bjhNewsCover"><span>选择封面</span></div><label><input type="checkbox" checked><span class="aigc_bjh_status"></span></label><label><input type="checkbox"><span class="ai_tts"></span></label><input name="cover" value="one" type="radio" checked><button id="save">存草稿</button><button data-testid="publish-btn">发布</button>',{runScripts:'outside-only',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news'}).window,body=w.document.querySelector('iframe').contentDocument.body;
 w.HTMLElement.prototype.getBoundingClientRect=()=>({width:100,height:40});for(const key of ['complete','naturalWidth','naturalHeight'])Object.defineProperty(w.HTMLImageElement.prototype,key,{get:()=>key==='complete'?true:1000});
 Object.defineProperty(w.crypto,'subtle',{value:require('crypto').webcrypto.subtle});w.fetch=async()=>({ok:true,arrayBuffer:async()=>new Uint8Array(Buffer.from('cover')).buffer});
 body.innerHTML=baijiahaoMarkdownHTML(article.content.replace(inline.source_url,nativeURL));for(const im of body.querySelectorAll('img'))Object.defineProperties(im,{complete:{value:true},naturalWidth:{value:1000},naturalHeight:{value:700}});
 w.document.querySelector('#bjhNewsCover span').onclick=()=>{const d=w.document.createElement('div');d.className='tabsModal';d.setAttribute('role','dialog');d.innerHTML='<label>本地上传<input name="media" type="file" accept="image/png"></label><div class="imgWrapper selectedItem"><img src="https://pic.rmb.bdstatic.com/old-body.png"></div><div class="coverItem"><img src="https://pic.rmb.bdstatic.com/old-body.png"></div><button>确定 (1)</button>';w.document.body.append(d);d.querySelector('.imgWrapper').onclick=e=>e.currentTarget.classList.toggle('selectedItem');d.querySelector('button').onclick=()=>{const selected=d.querySelectorAll('.imgWrapper.selectedItem img');assert.equal(selected.length,1);assert.equal(selected[0].src,'blob:https://baijiahao.baidu.com/new-cover');w.document.querySelector('#bjhNewsCover').innerHTML='<img src="https://pic.rmb.bdstatic.com/bjh/cover.png">';d.remove()}};
 w.document.querySelector('#save').onclick=()=>w.history.replaceState(null,'','?type=news&article_id=12345');let uploads=0,reviews=0,finals=0;
 const job={id:'geo-publication-job-9',lease_job_id:9,record_id:7,module_key:'publish.self_tasks',action:'publish',beforeSubmit:async()=>{finals++;throw Error('unexpected final')},payload:{platform:'baijiahao',baijiahao_submit_after_review:true,article_title:article.title,source_article_id:6,publish_account_id:9001,source_content_sha256:bodySHA}},prepared={previous_job_id:8,original_evidence_dir:old,job_id:9,task_id:7,tab_id:81,phase:'complete_body_before_first_cover',final_submit_count:0};
 const chooseCover=w.document.querySelector('#bjhNewsCover span').onclick;
 const page={tabId:81,control:{browserId:'test-bound-background-page'},evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(arg),uploadFiles:async files=>{assert.deepEqual(files,[coverPath]);uploads++;const tile=w.document.createElement('div');tile.className='imgWrapper';tile.innerHTML='<img src="blob:https://baijiahao.baidu.com/new-cover">';const d=w.document.querySelector('[role=dialog]');tile.onclick=()=>{tile.classList.add('selectedItem');d.querySelector('.coverItem img').src=tile.querySelector('img').src};d.append(tile)},send:async(method,args)=>{assert.equal(method,'Page.navigate');w.history.replaceState(null,'',args.url)}};
 const options={job,evidenceDir:current,identity:{user_id:'123'},assertIdentity:async()=>({user_id:'123'}),review:async()=>{reviews++;return{approved:false}}};
 try{
  const before=body.innerHTML;body.querySelector('p').textContent='变稿';await assert.rejects(resumeBaijiahaoCompleteBody(page,article,options,inline,coverPath,coverSHA,prepared),/完整正文/);assert.equal(uploads,0);body.innerHTML=before;for(const im of body.querySelectorAll('img'))Object.defineProperties(im,{complete:{value:true},naturalWidth:{value:1000},naturalHeight:{value:700}});
  const result=await resumeBaijiahaoCompleteBody(page,article,options,inline,coverPath,coverSHA,prepared);assert.equal(result.status,'draft_saved');assert.equal(result.manual_publish,false);assert.equal(result.requires_user_action,false);assert.equal(uploads,1);assert.equal(reviews,1);assert.equal(finals,0);assert.equal(body.innerHTML,before);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(old,'baijiahao-source-binding.json'))),binding);
  await assert.rejects(resumeBaijiahaoCompleteBody(page,article,options,inline,coverPath,coverSHA,prepared),/禁止重传/);assert.equal(uploads,1);
  const next=path.join(root,'baijiahao-geo-publication-job-10');fs.mkdirSync(next);
  w.document.querySelector('#bjhNewsCover').innerHTML='<span>选择封面</span>';w.document.querySelector('#bjhNewsCover span').onclick=chooseCover;
  const detailPath=path.join(root,'response.json'),proofPath=path.join(root,'rejection.json'),detail={status:413,method:'POST',requestId:'observed-rejection',url:'https://baijiahao.baidu.com/builder/rc/edit'};fs.writeFileSync(detailPath,JSON.stringify(detail));
  const proof={job_id:9,task_id:7,source_article_id:6,account_id:9001,cover_sha256:coverSHA,draft_id:'12345',final_submit_count:0,submission_uncertain:false,request_id:detail.requestId,response_detail_path:detailPath,response_detail_sha256:sha(fs.readFileSync(detailPath))};fs.writeFileSync(proofPath,JSON.stringify(proof));
  const rejected={...prepared,previous_job_id:9,original_evidence_dir:current,job_id:10,phase:'saved_body_after_cover_rejection',draft_id:'12345',rejection_proof_path:proofPath,rejection_proof_sha256:sha(fs.readFileSync(proofPath))},nextOptions={...options,evidenceDir:next,job:{...job,id:'geo-publication-job-10',lease_job_id:10}};
  fs.writeFileSync(detailPath,JSON.stringify({...detail,status:200}));await assert.rejects(resumeBaijiahaoCompleteBody(page,article,nextOptions,inline,coverPath,coverSHA,rejected),/拒绝证明变化/);assert.equal(uploads,1);fs.writeFileSync(detailPath,JSON.stringify(detail));
  const retry=await resumeBaijiahaoCompleteBody(page,article,nextOptions,inline,coverPath,coverSHA,rejected);assert.equal(retry.status,'draft_saved');assert.equal(uploads,2);assert.equal(reviews,2);assert.equal(finals,0);assert.equal(body.innerHTML,before);
 }finally{w.close();fs.rmSync(root,{recursive:true,force:true})}
});

test('Baijiahao saved CodeMirror readback excludes chrome but preserves actual code and detects changes',async()=>{
 const w=new JSDOM('<input placeholder="标题" value="原题"><iframe id="ueditor_0"></iframe>',{runScripts:'outside-only',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=123'}).window;
 const body=w.document.querySelector('iframe').contentDocument.body;
 body.innerHTML='<p>正文99</p><div data-bjh-box="codeBlock"><div class="codeBlock_langSelector">Plain Text</div><div class="cm-editor"><div class="cm-gutters">991234›</div><div class="cm-content"><div class="cm-line">Plain Text 原文123</div><div class="cm-line">Q：收费吗？</div></div><div class="cm-announced">辅助提示</div></div></div><p>末尾</p>';
 const before=body.innerHTML,page={evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(arg)},html='<p>正文99</p><pre><code>Plain Text 原文123\nQ：收费吗？</code></pre><p>末尾</p>';
 try{
  const state=await readBaijiahaoNativeState(page,html);assert.equal(state.body_match,true);assert.match(state.body,/Plain Text 原文123/);assert.equal(body.innerHTML,before);
  body.querySelector('.cm-line').textContent='Plain Text 原文124';assert.equal((await readBaijiahaoNativeState(page,html)).body_match,false);
  body.querySelector('.cm-content').remove();assert.equal((await readBaijiahaoNativeState(page,html)).body_match,false);
 }finally{w.close()}
});

test('Baijiahao prepared continuation refuses mismatched job and final boundary before touching browser',async()=>{
 const {PublishService}=require('../src/publish-service');
 const article={title:'原题',content:'原文'},job={id:'geo-publication-job-9',lease_job_id:9,record_id:7,module_key:'publish.self_tasks',action:'publish',beforeSubmit:async()=>{},payload:{platform:'baijiahao',baijiahao_submit_after_review:true,article_title:article.title,content_markdown:article.content,source_content_sha256:sha(article.content)}};
 const service=new PublishService({baijiahaoNativeReview:async()=>({approved:true})}),prepared={job_id:9,task_id:7,tab_id:80,group_id:90,draft_id:'12345',final_submit_count:0};
 for(const change of [{job_id:8},{task_id:8},{final_submit_count:1},{draft_id:'unknown'},{tab_id:null}])await assert.rejects(service.resumeBaijiahaoPreparedArticle(job,{...prepared,...change}),/尾段证明/);
 for(const change of [{original_job_id:9},{original_job_id:10},{original_job_id:8,cover_selection_sha256:'bad'},{original_job_id:8,final_submit_count:1}])await assert.rejects(service.resumeBaijiahaoPreparedArticle(job,{...prepared,draft_id:null,phase:'cover_selected_before_save',cover_selection_sha256:'a'.repeat(64),...change}),/尾段证明/);
 for(const change of [{checkpoint_only:false},{original_job_id:9},{final_submit_count:1},{draft_id:'12345'},{phase:undefined}])await assert.rejects(service.resumeBaijiahaoPreparedArticle(job,{...prepared,draft_id:null,phase:'complete_body_before_save',checkpoint_only:true,original_job_id:8,...change}),/尾段证明/);
 for(const suffix of ['../outside','other'])await assert.rejects(service.resumeBaijiahaoPreparedArticle(job,{...prepared,resume_evidence_suffix:suffix}),/证据目录/);
});

test('Baijiahao interrupted same-job review preserves original evidence and writes only the continuation directory',async()=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{resumeBaijiahaoPreparedArticle}=require('../src/selfmedia/baijiahao-native');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-live-review-')),base=path.join(root,'baijiahao-geo-publication-job-9'),current=path.join(base,'interrupted-ready');fs.mkdirSync(current,{recursive:true});
 const inlinePath=path.join(root,'inline.png'),coverPath=path.join(root,'cover.png');fs.writeFileSync(inlinePath,'inline');fs.writeFileSync(coverPath,'cover');
 const nativeURL='https://pic.rmb.bdstatic.com/bjh/news/real.png',coverURL='https://pic.rmb.bdstatic.com/bjh/cover.png',inline={path:inlinePath,sha256:sha('inline'),source_url:'https://source.example/inline.png'},article={title:'原题',content:'完整正文\n\n![图](https://source.example/inline.png)'},bodySHA=sha(article.content),coverSHA=sha('cover');
 const binding={job_id:9,task_id:7,source_article_id:6,account_id:9001,uid:'123',title:article.title,body_sha256:bodySHA,inline_sha256:inline.sha256,cover_sha256:coverSHA,tab_id:80};
 fs.writeFileSync(path.join(base,'baijiahao-source-binding.json'),JSON.stringify(binding));fs.writeFileSync(path.join(base,'baijiahao-inline-map.json'),JSON.stringify({verified:true,source_sha256:inline.sha256,native_url:nativeURL}));fs.writeFileSync(path.join(base,'baijiahao-cover-upload-intent.json'),JSON.stringify({source_sha256:coverSHA}));
 for(const name of ['baijiahao-ready.png','baijiahao-table.png','baijiahao-native-ready.json','baijiahao-draft-saved.json'])fs.writeFileSync(path.join(base,name),'original-'+name);
 const w=new JSDOM('<input placeholder="标题" value="原题"><iframe id="ueditor_0"></iframe><div id="bjhNewsCover"><img src="'+coverURL+'"></div><label><input type="checkbox" checked><span class="aigc_bjh_status"></span></label><label><input type="checkbox"><span class="ai_tts"></span></label><input name="cover" value="one" type="radio" checked><button data-testid="publish-btn">发布</button>',{runScripts:'outside-only',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=12345'}).window,body=w.document.querySelector('iframe').contentDocument.body;
 body.innerHTML=baijiahaoMarkdownHTML(article.content.replace(inline.source_url,nativeURL));for(const image of [...body.querySelectorAll('img'),...w.document.querySelectorAll('#bjhNewsCover img')])Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:1000},naturalHeight:{value:700}});
 const forbidden=async()=>{throw Error('unexpected upload or final')};let reviews=0;const page={tabId:80,evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(arg),uploadFiles:forbidden,screenshot:async file=>{assert.equal(path.dirname(file),current);fs.writeFileSync(file,'new-image');}},job={id:'geo-publication-job-9',lease_job_id:9,record_id:7,module_key:'publish.self_tasks',action:'publish',beforeSubmit:forbidden,payload:{platform:'baijiahao',publish_account_id:9001,source_article_id:6,baijiahao_submit_after_review:true,article_title:article.title,source_content_sha256:bodySHA}},prepared={job_id:9,task_id:7,tab_id:80,draft_id:'12345',final_submit_count:0,resume_evidence_suffix:'interrupted-ready',source_evidence_dir:base};
 try{const before=body.innerHTML,result=await resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir:current,identity:{user_id:'123'},review:async ready=>{reviews++;assert.equal(ready.job_id,9);assert.equal(ready.source_body_sha256,bodySHA);return{approved:false}}},inline,coverPath,coverSHA,prepared);assert.equal(result.status,'draft_saved');assert.equal(reviews,1);assert.equal(body.innerHTML,before);for(const name of ['baijiahao-ready.png','baijiahao-table.png','baijiahao-native-ready.json','baijiahao-draft-saved.json'])assert.equal(fs.readFileSync(path.join(base,name),'utf8'),'original-'+name);assert.equal(fs.existsSync(path.join(current,'baijiahao-submit-intent.json')),false);
 fs.writeFileSync(path.join(base,'baijiahao-submit-intent.json'),'prior final');await assert.rejects(resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir:current,identity:{user_id:'123'},review:forbidden},inline,coverPath,coverSHA,prepared),/已有最终意图/);
 }finally{w.close();fs.rmSync(root,{recursive:true,force:true})}
});

test('Baijiahao complete body checkpoint saves once without uploads, review, or final submit and rejects changed body',async()=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{resumeBaijiahaoPreparedArticle}=require('../src/selfmedia/baijiahao-native');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-preserve-')),old=path.join(root,'baijiahao-geo-publication-job-8'),current=path.join(root,'baijiahao-geo-publication-job-9');fs.mkdirSync(old);fs.mkdirSync(current);
 const inlinePath=path.join(root,'inline.png'),coverPath=path.join(root,'cover.png');fs.writeFileSync(inlinePath,'inline');fs.writeFileSync(coverPath,'cover');
 const inline={path:inlinePath,sha256:sha('inline'),source_url:'https://source.example/inline.png'},nativeURL='https://pic.rmb.bdstatic.com/bjh/news/real.png',article={title:'原题',content:'正文\n\n![图](https://source.example/inline.png)'},bodySHA=sha(article.content),coverSHA=sha('cover');
 fs.writeFileSync(path.join(old,'baijiahao-source-binding.json'),JSON.stringify({job_id:8,task_id:7,source_article_id:6,account_id:9001,uid:'123',title:article.title,body_sha256:bodySHA,inline_sha256:inline.sha256,cover_sha256:coverSHA,tab_id:80}));
 fs.writeFileSync(path.join(old,'baijiahao-inline-map.json'),JSON.stringify({verified:true,source_sha256:inline.sha256,native_url:nativeURL}));fs.writeFileSync(path.join(old,'baijiahao-cover-upload-intent.json'),JSON.stringify({source_sha256:coverSHA}));
 const w=new JSDOM('<input placeholder="标题" value="原题"><iframe id="ueditor_0"></iframe><button>存草稿</button>',{runScripts:'outside-only',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news'}).window,body=w.document.querySelector('iframe').contentDocument.body;
 body.innerHTML=baijiahaoMarkdownHTML(article.content.replace(inline.source_url,nativeURL));for(const image of body.querySelectorAll('img'))Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:1000},naturalHeight:{value:700}});
 let saves=0;const button=w.document.querySelector('button');button.getBoundingClientRect=()=>({width:80,height:30});button.addEventListener('click',()=>{saves++;w.history.replaceState(null,'','?type=news&article_id=12345')});
 const forbidden=async()=>{throw Error('unexpected upload/review/final')},page={tabId:80,evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(arg),uploadFiles:forbidden},job={id:'geo-publication-job-9',lease_job_id:9,record_id:7,module_key:'publish.self_tasks',action:'publish',beforeSubmit:forbidden,payload:{platform:'baijiahao',publish_account_id:9001,source_article_id:6,baijiahao_submit_after_review:true,article_title:article.title,source_content_sha256:bodySHA}},prepared={phase:'complete_body_before_save',checkpoint_only:true,original_job_id:8,job_id:9,task_id:7,tab_id:80,draft_id:null,final_submit_count:0};
 try{const before=body.innerHTML,result=await resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir:current,identity:{user_id:'123'},review:forbidden},inline,coverPath,coverSHA,prepared);assert.equal(result.status,'draft_saved');assert.equal(result.native_draft_id,'12345');assert.equal(result.submit_count,0);assert.equal(saves,1);assert.equal(body.innerHTML,before);assert.equal(fs.existsSync(path.join(current,'baijiahao-submit-intent.json')),false);
 await assert.rejects(resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir:current,identity:{user_id:'123'},review:forbidden},inline,coverPath,coverSHA,{...prepared,draft_id:'12345'}),/保存检查点证明不符/);assert.equal(saves,1);
 w.history.replaceState(null,'','?type=news');const paragraph=body.querySelector('p'),originalText=paragraph.textContent;paragraph.textContent='变稿';await assert.rejects(resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir:current,identity:{user_id:'123'},review:forbidden},inline,coverPath,coverSHA,prepared),/完整正文/);assert.equal(saves,1);paragraph.textContent=originalText;
 const dialog=w.document.createElement('div');dialog.setAttribute('role','dialog');dialog.getBoundingClientRect=()=>({width:200,height:100});w.document.body.appendChild(dialog);await assert.rejects(resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir:current,identity:{user_id:'123'},review:forbidden},inline,coverPath,coverSHA,prepared),/弹窗尚未离场/);assert.equal(saves,1);dialog.remove();
 const cover=w.document.createElement('div');cover.id='bjhNewsCover';cover.innerHTML='<img src="https://pic.rmb.bdstatic.com/cover.png">';Object.defineProperties(cover.querySelector('img'),{complete:{value:true},naturalWidth:{value:1000}});w.document.body.appendChild(cover);await assert.rejects(resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir:current,identity:{user_id:'123'},review:forbidden},inline,coverPath,coverSHA,prepared),/保存检查点变化/);assert.equal(saves,1);
 }finally{w.close();fs.rmSync(root,{recursive:true,force:true});}
});

test('Baijiahao selected cover reads the real File in compact polls without awaiting its background promise',async()=>{
 const {readBaijiahaoSelectedCover}=require('../src/selfmedia/baijiahao-native'),{webcrypto}=require('crypto');
 const w=new JSDOM('<div class="tabsModal" role="dialog"><input data-aigeo-native-cover-input="true" type="file"><img><button>确定 (1)</button></div>',{runScripts:'outside-only',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news'}).window;
 const bytes=Buffer.from('original-cover-file'),input=w.document.querySelector('input'),image=w.document.querySelector('img'),button=w.document.querySelector('button');
 Object.defineProperty(w.crypto,'subtle',{value:webcrypto.subtle});
 let reads=0;Object.defineProperty(input,'files',{configurable:true,value:[{size:bytes.length,arrayBuffer:async()=>{reads++;return bytes;}}]});
 Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:1448}});button.getBoundingClientRect=()=>({width:80});
 const commands=[],page={bridgeCommand:async(action,args)=>{commands.push(action);return w.eval(args.code);}};
 try{const selected=await readBaijiahaoSelectedCover(page);assert.equal(selected.ready,true);assert.equal(selected.source_sha256,sha(bytes));assert.equal(selected.confirm_count,1);assert.equal(reads,1);assert.ok(commands.every(a=>a==='evaluate'));assert.equal(Object.keys(w).some(k=>k.startsWith('__aigeoSelectedCover_')),false);
  Object.defineProperty(input,'files',{value:[]});assert.equal((await readBaijiahaoSelectedCover(page)).ready,false);assert.equal(reads,1);
 }finally{w.close();}
});

test('Baijiahao selected cover reuses the exact selected blob after the native input clears',async()=>{
 const {readBaijiahaoSelectedCover}=require('../src/selfmedia/baijiahao-native'),{webcrypto}=require('crypto');
 const w=new JSDOM('<div class="tabsModal" role="dialog"><div class="selectedItem"><img src="blob:https://baijiahao.baidu.com/selected"></div><div class="coverItem"><img src="blob:https://baijiahao.baidu.com/selected"></div><button>确定 (1)</button></div>',{runScripts:'outside-only',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news'}).window;
 const bytes=Buffer.from('original-cleared-file'),images=[...w.document.images];for(const image of images)Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:1448}});
 Object.defineProperty(w.crypto,'subtle',{value:webcrypto.subtle});w.document.querySelector('button').getBoundingClientRect=()=>({width:80});let reads=0;
 w.fetch=async url=>{assert.equal(url,'blob:https://baijiahao.baidu.com/selected');reads++;return{ok:true,arrayBuffer:async()=>bytes}};
 const page={bridgeCommand:async(action,args)=>w.eval(args.code)};
 try{const selected=await readBaijiahaoSelectedCover(page);assert.equal(selected.ready,true);assert.equal(selected.source_kind,'selected_blob');assert.equal(selected.source_sha256,sha(bytes));assert.equal(reads,1);
 images[1].src='blob:https://baijiahao.baidu.com/different';assert.equal((await readBaijiahaoSelectedCover(page)).ready,false);assert.equal(reads,1);
 }finally{w.close()}
});

test('Baijiahao post-save options use the existing MAIN bridge and remain idempotent',async()=>{
 const {setBaijiahaoPublicationOptions}=require('../src/selfmedia/baijiahao-native');
 const w=new JSDOM('<label><input type="checkbox"><span class="aigc_bjh_status"></span></label><label><input type="checkbox" checked><span class="ai_tts"></span></label>',{runScripts:'outside-only'}).window;
 let clicks=0;for(const input of w.document.querySelectorAll('input'))input.addEventListener('click',()=>clicks++);
 const page={evaluateFunction:async()=>{throw Error('stale CDP Runtime must not be used')},bridgeCommand:async(action,args)=>{assert.equal(action,'evaluate');assert.equal(args.world,'MAIN');return w.eval(args.code)}};
 try{assert.equal(await setBaijiahaoPublicationOptions(page),true);assert.equal(await setBaijiahaoPublicationOptions(page),true);assert.equal(clicks,2);assert.equal(w.document.querySelector('.aigc_bjh_status').closest('label').querySelector('input').checked,true);assert.equal(w.document.querySelector('.ai_tts').closest('label').querySelector('input').checked,false);}finally{w.close()}
});

test('Baijiahao native submission requires the formal lease, explicit authorization and the unchanged source',()=>{
  const article={title:'原题',content:'完整原文'},job={id:'geo-publication-job-1',lease_job_id:1,record_id:2,module_key:'publish.self_tasks',action:'publish',beforeSubmit:async()=>{},payload:{platform:'baijiahao',baijiahao_submit_after_review:true,article_title:article.title,source_content_sha256:sha(article.content)}};
  assert.doesNotThrow(()=>requireBaijiahaoNativeJob(job,article,async()=>{}));
  assert.throws(()=>requireBaijiahaoNativeJob({...job,payload:{...job.payload,baijiahao_submit_after_review:false}},article,async()=>{}),/明确授权/);
  assert.throws(()=>requireBaijiahaoNativeJob(job,article),/审图回调/);
  assert.throws(()=>requireBaijiahaoNativeJob(job,{...article,content:'少了一段'},async()=>{}),/SHA变化/);
  assert.throws(()=>requireBaijiahaoNativeJob({...job,lease_job_id:undefined},article,async()=>{}),/正式发布任务/);
});

test('draft delivery checks its lease before opening native media or writing content',async()=>{
 const article={title:'原题',content:'完整原文'},job={id:'geo-publication-job-1',lease_job_id:1,record_id:2,module_key:'publish.self_tasks',action:'publish',beforeSubmit:async()=>{},payload:{platform:'baijiahao',delivery_goal:'save_draft',baijiahao_submit_after_review:true,article_title:article.title,source_content_sha256:sha(article.content)}};
 const options={job,evidenceDir:'/unused-draft-test',review:async()=>({approved:true})};
 await assert.rejects(publishBaijiahaoNativeArticle({},article,options),/缺少有效执行资格/);
 job.assertDeliveryLease=async()=>{throw Error('expired lease')};
 await assert.rejects(publishBaijiahaoNativeArticle({},article,options),/expired lease/);
});

test('Baijiahao detached navigation only reads the same landed editor and never repeats its command',async()=>{
  const {navigateBaijiahaoEditor}=require('../src/selfmedia/baijiahao-native');
  const url='https://baijiahao.baidu.com/builder/rc/edit?type=news';let sends=0,reads=0;
  const page={tabId:8,send:async method=>{assert.equal(method,'Page.navigate');sends++;throw Error('Browser connection closed: <target>')},evaluateFunction:async()=>{reads++;return{url,roots:1,challenge:false}}};
  assert.deepEqual(await navigateBaijiahaoEditor(page,url),{readback_only:true});assert.equal(sends,1);assert.equal(reads,1);
  page.evaluateFunction=async()=>({url:url+'&article_id=other',roots:1});
  await assert.rejects(navigateBaijiahaoEditor(page,url,{timeoutMs:1}),/Browser connection closed/);assert.equal(sends,2);
  page.send=async()=>{throw Error('permission denied')};reads=0;page.evaluateFunction=async()=>{reads++;return{url,roots:1}};
  await assert.rejects(navigateBaijiahaoEditor(page,url),/permission denied/);assert.equal(reads,0);
});

test('Baijiahao 15s navigation timeout only reads its exact landed editor without increasing timeout or replay',async()=>{
 const {navigateBaijiahaoEditor}=require('../src/selfmedia/baijiahao-native');const url='https://baijiahao.baidu.com/builder/rc/edit?type=news';let navigations=0,reads=0;
 const page={send:async(method,params,timeout)=>{assert.equal(method,'Page.navigate');assert.equal(params.url,url);assert.equal(timeout,undefined);navigations++;throw Error('Command timed out after 15000ms')},evaluateFunction:async()=>{reads++;return{url,roots:1,challenge:false}}};
 assert.deepEqual(await navigateBaijiahaoEditor(page,url),{readback_only:true});assert.equal(navigations,1);assert.equal(reads,1);
 page.evaluateFunction=async()=>({url:'https://baijiahao.baidu.com/builder/rc/settings/accountSet',roots:0});
 await assert.rejects(navigateBaijiahaoEditor(page,url,{timeoutMs:1}),/Command timed out/);assert.equal(navigations,2);
});

test('Baijiahao zero-submit empty navigation resume binds the recorded task, source, hashes and exact tab',t=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{requireBaijiahaoEmptyNavigationResume}=require('../src/selfmedia/baijiahao-native');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-empty-nav-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const body=sha('body'),assets=sha('assets');
 const r={previous_job_id:80,authorization:'zero_submit_80_same_empty_page',tab_id:900,group_id:11,url:'https://baijiahao.baidu.com/builder/rc/edit?type=news',session:'aigeo-baijiahao-zero80',original_evidence_dir:dir,task_id:90,source_article_id:70,account_id:60,platform_user_id:'uid',body_sha256:body,assets_sha256:assets};
 const p={source_article_id:70,publish_account_id:60,platform_user_id:'uid',source_content_sha256:body,source_assets_sha256:assets,baijiahao_empty_navigation_resume:r};
 const job={lease_job_id:81,record_id:90,payload:p},target={id:'900',groupId:11,url:r.url};assert.equal(requireBaijiahaoEmptyNavigationResume(job,target),r);
 for(const diff of [{lease_job_id:80},{record_id:91},{payload:{...p,source_article_id:71}},{payload:{...p,source_content_sha256:sha('other')}},{payload:{...p,source_assets_sha256:'changed'}},{payload:{...p,baijiahao_empty_navigation_resume:{...r,tab_id:901}}},{payload:{...p,baijiahao_saved_draft_resume:{previous_job_id:80}}}])assert.throws(()=>requireBaijiahaoEmptyNavigationResume({...job,...diff},target),/同任务原空稿恢复绑定不符/);
 for(const diff of [{id:901},{groupId:12},{url:r.url+'&article_id=123456'}])assert.throws(()=>requireBaijiahaoEmptyNavigationResume(job,{...target,...diff}),/同任务原空稿恢复绑定不符/);
 fs.writeFileSync(path.join(dir,'baijiahao-submit-intent.json'),'{}');assert.throws(()=>requireBaijiahaoEmptyNavigationResume(job,target),/已有平台写入/);
});

test('Baijiahao declarations are reapplied after native draft reopening resets AI and podcast',async()=>{
 const {setBaijiahaoPublicationOptions}=require('../src/selfmedia/baijiahao-native');
 const w=new JSDOM('<label><input type="checkbox"><span class="aigc_bjh_status"></span></label><label><input type="checkbox" checked><span class="ai_tts"></span></label>',{runScripts:'outside-only'}).window;
 const page={evaluateFunction:async fn=>w.eval('('+fn.toString()+')')()},inputs=w.document.querySelectorAll('input');
 try{assert.equal(await setBaijiahaoPublicationOptions(page),true);assert.equal(inputs[0].checked,true);assert.equal(inputs[1].checked,false);inputs[0].checked=false;inputs[1].checked=true;assert.equal(await setBaijiahaoPublicationOptions(page),true);assert.equal(inputs[0].checked,true);assert.equal(inputs[1].checked,false);}finally{w.close()}
});

test('Baijiahao saved draft resume binds the recorded draft, original upload and a fresh lease',t=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{requireBaijiahaoSavedDraftResume}=require('../src/selfmedia/baijiahao-native');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-saved-draft-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const body=sha('body'),inline=sha('inline'),cover=sha('cover');
 const r={previous_job_id:80,authorization:'zero_submit_80_same_saved_draft',tab_id:900,group_id:11,draft_id:'123456',task_id:90,source_article_id:70,account_id:60,body_sha256:body,management_url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=123456',original_evidence_dir:dir};
 const p={source_article_id:70,publish_account_id:60,platform_user_id:'uid',source_content_sha256:body,baijiahao_saved_draft_resume:r};
 const job={lease_job_id:81,record_id:90,payload:p},identity={user_id:'uid'};
 const handoff={status:'draft_saved',submit_count:0,draft_reopened:true,platform_article_id:r.draft_id,management_url:r.management_url,state:{body_match:true,tables:0,cells:0},original_binding:{job_id:80,task_id:90,source_article_id:70,account_id:60,uid:'uid',tab_id:r.tab_id,body_sha256:body,inline_sha256:inline,cover_sha256:cover}};
 assert.equal(requireBaijiahaoSavedDraftResume(job,r.tab_id,identity,handoff),r);
 for(const diff of [{lease_job_id:80},{record_id:91},{payload:{...p,source_article_id:71}},{payload:{...p,publish_account_id:61}},{payload:{...p,source_content_sha256:sha('other')}},{payload:{...p,baijiahao_saved_draft_resume:{...r,draft_id:'654321'}}}])assert.throws(()=>requireBaijiahaoSavedDraftResume({...job,...diff},r.tab_id,identity,handoff),/已保存同稿恢复绑定不符/);
 for(const diff of [{submit_count:1},{status:'submitted'},{draft_reopened:false},{management_url:r.management_url+'0'},{state:{body_match:false,tables:0,cells:0}},{original_binding:{...handoff.original_binding,job_id:79}},{original_binding:{...handoff.original_binding,account_id:61}},{original_binding:{...handoff.original_binding,tab_id:901}}])assert.throws(()=>requireBaijiahaoSavedDraftResume(job,r.tab_id,identity,{...handoff,...diff}),/已保存同稿恢复绑定不符/);
 assert.throws(()=>requireBaijiahaoSavedDraftResume(job,r.tab_id,{user_id:'other'},handoff),/已保存同稿恢复绑定不符/);
 assert.throws(()=>requireBaijiahaoSavedDraftResume(job,901,identity,handoff),/已保存同稿恢复绑定不符/);
});

test('Baijiahao rich text retains the entire table and native inline image',()=>{
  const html=baijiahaoMarkdownHTML('# 原题\n\n正文完整。\n\n| 项目 | SEO | GEO |\n| --- | --- | --- |\n| 目标 | 排名 | 引用 |\n\n![原图](https://pic.rmb.bdstatic.com/owned.png)\n');
  const w=new JSDOM(html).window;
  try{assert.equal(w.document.querySelectorAll('table').length,1);assert.equal(w.document.querySelectorAll('th,td').length,6);assert.equal(w.document.querySelectorAll('img').length,1);assert.equal(w.document.querySelector('img').src,'https://pic.rmb.bdstatic.com/owned.png');assert.match(w.document.body.textContent,/正文完整/);}finally{w.close();}
});

test('Baijiahao complete native content refuses lost tables, unloaded images and a foreign title',()=>{
  assert.equal(typeof publishBaijiahaoNativeArticle,'function');
  const state={roots:1,title:'原题',body_match:true,tables:1,expected_tables:1,cells:15,expected_cells:15,expected_images:1,images:[{loaded:true}]};
  assert.equal(assertBaijiahaoNativeContent(state,'原题'),state);
  for(const diff of [{tables:0},{cells:12},{images:[{loaded:false}]},{title:'其他稿'},{body_match:false},{roots:0}])assert.throws(()=>assertBaijiahaoNativeContent({...state,...diff},'原题'),/完整正文/);
});

test('Baijiahao native upload recognizes its actual CSS thumbnail without another upload',async()=>{
 const w=new JSDOM('<div class="cheetah-ui-pro-image-modal"><div>1张上传成功</div><div role="image" style="background-image:url(blob:https://baijiahao.baidu.com/owned)"></div></div>',{runScripts:'outside-only'}).window;
 const page={evaluateFunction:async fn=>w.eval('('+fn.toString()+')')()};
 try{assert.equal((await readBaijiahaoInlineUpload(page)).ready,true);w.document.querySelector('[role=image]').remove();assert.equal((await readBaijiahaoInlineUpload(page)).ready,false);}finally{w.close();}
});

test('Baijiahao accepts the exact native same-origin picture proxy without guessing an image URL',()=>{
 assert.equal(isBaijiahaoNativeImageURL('https://baijiahao.baidu.com/bjh/picproxy?param=abcdefghijklmnopqrstuvw'),true);
 for(const url of ['https://attacker.test/bjh/picproxy?param=abcdefghijklmnopqrstuvw','https://baijiahao.baidu.com/other?param=abcdefghijklmnopqrstuvw','https://baijiahao.baidu.com/bjh/picproxy','http://baijiahao.baidu.com/bjh/picproxy?param=abcdefghijklmnopqrstuvw'])assert.equal(isBaijiahaoNativeImageURL(url),false);
});

test('Baijiahao readback excludes native image controls and only the empty caption placeholder',async()=>{
 const w=new JSDOM('<iframe id="ueditor_0"></iframe>',{runScripts:'outside-only'}).window;
 const b=w.document.querySelector('iframe').contentDocument.body;
 b.innerHTML='<p>完整正文</p><span class="bjh-clear-at-out-put">编辑 搜图</span><p class="bjh-image-caption">请点击输入图片描述（最多18字）</p>';
 const p={evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(arg)};
 try{assert.equal((await readBaijiahaoNativeState(p,'<p>完整正文</p>')).body_match,true);b.querySelector('.bjh-image-caption').textContent='用户真实图注';assert.equal((await readBaijiahaoNativeState(p,'<p>完整正文</p>')).body_match,false);}finally{w.close();}
});

test('Baijiahao pure state read uses the existing Bridge MAIN reader on the same page when CDP is detached',async()=>{
 const w=new JSDOM('<iframe id="ueditor_0"></iframe>',{runScripts:'outside-only'}).window;
 w.document.querySelector('iframe').contentDocument.body.innerHTML='<p>保留的原稿</p>';let reads=0;
 const page={evaluateFunction:async()=>{throw Error('Browser connection closed: <target>')},bridgeCommand:async(action,args)=>{assert.equal(action,'evaluate');assert.equal(args.world,'MAIN');if(++reads===1)throw Error('Browser connection closed: <target>');return w.eval(args.code)}};
 try{const state=await readBaijiahaoNativeState(page,'<p>保留的原稿</p>');assert.equal(state.body_match,true);assert.equal(state.body,'保留的原稿');assert.equal(reads,2);reads=0;page.bridgeCommand=async()=>{reads++;throw Error('permission denied')};await assert.rejects(readBaijiahaoNativeState(page),/permission denied/);assert.equal(reads,1);}finally{w.close()}
});

test('Baijiahao detached pure read waits for the exact original tab before its one retry',async()=>{
 const calls=[];let evaluations=0,lists=0;
 const page={tabId:900,bridgeCommand:async(action,args,timeout)=>{
  calls.push(action);assert.ok(timeout>0&&timeout<=15000);
  if(action==='evaluate'){if(++evaluations===1)throw Error('Browser connection closed: <target>');return{body:'原稿',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news'};}
  assert.equal(action,'list_tabs');return[{id:901,status:'complete'},{id:900,status:++lists===1?'loading':'complete'}];
 }};
 const state=await readBaijiahaoNativeState(page);
 assert.equal(state.body,'原稿');assert.equal(evaluations,2);assert.deepEqual(calls,['evaluate','list_tabs','list_tabs','evaluate']);
});

test('Baijiahao generic prewrite recovery binds the original zero-write failure and exact empty tab',t=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{requireBaijiahaoEmptyNavigationResume}=require('../src/selfmedia/baijiahao-native');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-prewrite-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const failure={job_id:80,task_id:90,source_article_id:70,account_id:60,tab_id:900,phase:'native_editor',source_binding_reached:false,prewrite_failure_verified:true,final_intent_exists:false};
 const file=path.join(dir,'failure.json');fs.writeFileSync(file,JSON.stringify(failure));
 const proof={user_id:2,task_id:90,source_article_id:70,account_id:60,platform_user_id:'uid',body_sha256:'body',assets_sha256:'assets',previous_job_id:80,tab_id:900,group_id:11,final_submit_count:0,observed_at:new Date().toISOString(),failure_evidence:{path:file,sha256:sha(fs.readFileSync(file))},current_state:{editor_ready:true,title:'',body:'',images:[],covers:[],challenge:false,url:'https://baijiahao.baidu.com/builder/rc/edit?type=news'}};
 const proofPath=path.join(dir,'proof.json');fs.writeFileSync(proofPath,JSON.stringify(proof));
 const r={authorization:'verified_prewrite_failure_same_empty_page_v1',previous_job_id:80,proof_path:proofPath,proof_sha256:sha(fs.readFileSync(proofPath)),tab_id:900,group_id:11,url:proof.current_state.url,original_evidence_dir:dir};
 const job={lease_job_id:81,record_id:90,payload:{source_article_id:70,publish_account_id:60,platform_user_id:'uid',source_content_sha256:'body',source_assets_sha256:'assets',baijiahao_empty_navigation_resume:r}},target={id:900,groupId:11,url:r.url};
 assert.equal(requireBaijiahaoEmptyNavigationResume(job,target),r);
 assert.throws(()=>requireBaijiahaoEmptyNavigationResume(job,{...target,id:901}),/证明变化/);
 assert.throws(()=>requireBaijiahaoEmptyNavigationResume({...job,lease_job_id:80},target),/证明变化/);
 fs.writeFileSync(path.join(dir,'baijiahao-source-binding.json'),'{}');assert.throws(()=>requireBaijiahaoEmptyNavigationResume(job,target),/已有平台写入/);
});

test('Baijiahao chooses the genuine local-upload file input beside a separate cropper input',async()=>{
 const w=new JSDOM('<div class="native-tabsModal" role="dialog"><span><input type="file" name="media" accept="image/*"><canvas></canvas></span><span><input type="file" name="media" accept="image/*"><div>本地上传</div></span></div>',{runScripts:'outside-only'}).window;
 const page={evaluateFunction:async fn=>w.eval('('+fn.toString()+')')()};
 try{assert.deepEqual(JSON.parse(JSON.stringify(await prepareBaijiahaoCoverInput(page))),{ready:true,count:2,labelled:1});const inputs=w.document.querySelectorAll('input');assert.equal(inputs[0].hasAttribute('data-aigeo-native-cover-input'),false);assert.equal(inputs[1].getAttribute('data-aigeo-native-cover-input'),'true');}finally{w.close();}
});

test('Baijiahao cover-open response loss only observes the opened native dialog without a second click',async()=>{
 const {openBaijiahaoCover}=require('../src/selfmedia/baijiahao-native');let calls=0,clicks=0;
 const page={evaluateFunction:async fn=>{calls++;if(fn.toString().includes('选择封面')){clicks++;throw Error('Browser connection closed: <target>')}return calls>1;}};
 assert.equal(await openBaijiahaoCover(page),true);assert.equal(clicks,1);assert.equal(calls,3);
 const already={evaluateFunction:async()=>true};assert.equal(await openBaijiahaoCover(already),true);
});

test('Baijiahao identity uses the visible native account page without any account API',async()=>{
  const w=new JSDOM('<div>测试账号</div><div>百家号ID：1234567890123456</div><img alt="头像" src="https://pic.rmb.bdstatic.com/bjh/portrait/owned.jpeg?format=auto">',{url:BAIJIAHAO_ACCOUNT_URL,runScripts:'outside-only'}).window;
  Object.defineProperty(w.document.body,'innerText',{get(){return this.textContent.replace('测试账号','测试账号\n')}});
  const page={evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(...(arg===undefined?[]:[arg]))};
  try{const expected={userId:'1234567890123456',nickname:'测试账号',avatar:'https://pic.rmb.bdstatic.com/bjh/portrait/owned.jpeg'};assert.equal((await assertBaijiahaoNativeIdentity(page,expected)).user_id,expected.userId);await assert.rejects(assertBaijiahaoNativeIdentity(page,{...expected,userId:'9999999999999999'}),/UID或昵称不匹配/);}finally{w.close();}
});

test('Baijiahao user-authorized saved draft recovery binds the original draft and never revives the old lease',t=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{requireBaijiahaoSavedDraftResume}=require('../src/selfmedia/baijiahao-native');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-user-draft-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const body=sha('body');
 const resume={previous_job_id:80,draft_id:'123456',tab_id:900,group_id:11,authorization:'user_requested_formal_publish',task_id:90,source_article_id:70,account_id:60,body_sha256:body,management_url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=123456',original_evidence_dir:dir};
 const job={lease_job_id:83,record_id:90,payload:{source_article_id:70,publish_account_id:60,platform_user_id:'uid',source_content_sha256:body,baijiahao_saved_draft_resume:resume}},identity={user_id:'uid'},handoff={mode:'user_authorized_draft_only',source_job_id:80,task_id:90,source_article_id:70,account_id:60,uid:'uid',platform_article_id:resume.draft_id,submit_count:0,source_body_sha256:body};
 assert.equal(requireBaijiahaoSavedDraftResume(job,900,identity,handoff),resume);
 for(const change of [{lease_job_id:80},{record_id:91},{payload:{...job.payload,source_article_id:71}},{payload:{...job.payload,publish_account_id:61}},{payload:{...job.payload,source_content_sha256:sha('other')}},{payload:{...job.payload,baijiahao_saved_draft_resume:{...resume,authorization:''}}}])assert.throws(()=>requireBaijiahaoSavedDraftResume({...job,...change},900,identity,handoff),/恢复绑定/);
 assert.throws(()=>requireBaijiahaoSavedDraftResume(job,901,identity,handoff),/恢复绑定/);
 assert.throws(()=>requireBaijiahaoSavedDraftResume(job,900,identity,{...handoff,submit_count:1}),/恢复绑定/);
 assert.throws(()=>requireBaijiahaoSavedDraftResume(job,900,identity,{...handoff,mode:'other'}),/恢复绑定/);
 assert.throws(()=>requireBaijiahaoSavedDraftResume(job,900,{user_id:'other'},handoff),/恢复绑定/);
 const rebound={...resume,tab_id:905,group_id:12,browser_restart_rebind:true,previous_tab_id:900,previous_group_id:11};
 assert.equal(requireBaijiahaoSavedDraftResume({...job,payload:{...job.payload,baijiahao_saved_draft_resume:rebound}},905,identity,handoff),rebound);
 for(const bad of [{previous_tab_id:0},{group_id:-1},{management_url:rebound.management_url+'0'},{browser_restart_rebind:false}])assert.throws(()=>requireBaijiahaoSavedDraftResume({...job,payload:{...job.payload,baijiahao_saved_draft_resume:{...rebound,...bad}}},905,identity,handoff),/恢复绑定/);
});

test('Baijiahao saved draft handoff resolves the explicit file or probes both standard evidence shapes',t=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{resolveBaijiahaoSavedDraftHandoff}=require('../src/selfmedia/baijiahao-native');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-handoff-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'baijiahao-draft-saved.json'),JSON.stringify({status:'draft_saved'}));
 assert.equal(resolveBaijiahaoSavedDraftHandoff({original_evidence_dir:dir}).status,'draft_saved');
 fs.writeFileSync(path.join(dir,'baijiahao-user-draft-only-handoff.json'),JSON.stringify({mode:'user_authorized_draft_only'}));
 assert.equal(resolveBaijiahaoSavedDraftHandoff({original_evidence_dir:dir,handoff_file:'baijiahao-user-draft-only-handoff.json'}).mode,'user_authorized_draft_only');
 fs.rmSync(path.join(dir,'baijiahao-draft-saved.json'));
 assert.equal(resolveBaijiahaoSavedDraftHandoff({original_evidence_dir:dir}).mode,'user_authorized_draft_only');
 assert.throws(()=>resolveBaijiahaoSavedDraftHandoff({original_evidence_dir:dir,handoff_file:'../escape.json'}),/交接文件名无效/);
 assert.throws(()=>resolveBaijiahaoSavedDraftHandoff({original_evidence_dir:dir,handoff_file:'missing.json'}),/交接证据缺失/);
});

test('borrowed Baijiahao saved draft stays open while the task session is cleaned',async()=>{
 const {__test}=require('../src/publish-service');let closed=false,session=false;
 await __test.cleanupPublishingControl({close:async()=>{closed=true}},{http:'easy-webbridge://control/test'},{borrowedNativeTaskPage:true},async()=>{session=true});
 assert.equal(closed,false);assert.equal(session,true);
});

test('Baijiahao crop confirmation invokes the unique native DOM button without a coordinate click',async()=>{
 const {confirmBaijiahaoCover}=require('../src/selfmedia/baijiahao-native'),bridge=require('../src/easy-webbridge-client'),original=bridge.command;
 const w=new JSDOM('<div class="tabsModal" role="dialog"><button>确定 (1)</button></div>',{runScripts:'outside-only'}).window;
 w.document.querySelector('button').getBoundingClientRect=()=>({width:80,height:32});let clicked=0;
 w.document.querySelector('button').addEventListener('click',()=>{clicked++});bridge.command=async()=>{throw Error('unexpected coordinate command')};
 const page={tabId:2249,control:{browserId:'test-browser',base:'http://127.0.0.1:17777'},evaluateFunction:async fn=>w.eval('('+fn.toString()+')')()};
 try{assert.equal(await confirmBaijiahaoCover(page),true);assert.equal(clicked,1);assert.equal(w.document.querySelector('button').getAttribute('data-aigeo-cover-confirm'),'true');const duplicate=w.document.createElement('button');duplicate.textContent='确定 (1)';duplicate.getBoundingClientRect=()=>({width:80,height:32});w.document.querySelector('[role=dialog]').append(duplicate);assert.equal(await confirmBaijiahaoCover(page),false);assert.equal(clicked,1);}finally{bridge.command=original;w.close()}
});

test('Baijiahao normal cover stays on its background owned tab and never selects or restores a user tab',async()=>{
 const {confirmBaijiahaoCover}=require('../src/selfmedia/baijiahao-native'),bridge=require('../src/easy-webbridge-client'),cdp=require('../src/cdp-client');
 const originalCommand=bridge.command,originalSelect=cdp.selectTaskTabForNativeUpload;
 const w=new JSDOM('<div class="tabsModal" role="dialog"><button>确定 (1)</button></div>',{runScripts:'outside-only'}).window;
 w.document.querySelector('button').getBoundingClientRect=()=>({width:80,height:32});
 let active=7,clicked=false;
 w.document.querySelector('button').addEventListener('click',()=>{assert.equal(active,7);clicked=true});
 bridge.command=async(_browser,action,args)=>{
  if(action==='list_tabs')return[{id:7,windowId:1,active:active===7},{id:9,windowId:1,active:active===9}];
  throw Error('unexpected native command: '+action);
 };
 cdp.selectTaskTabForNativeUpload=async()=>{throw Error('background cover must never request selection')};
 const page={tabId:9,controlUri:'easy-webbridge://control/test',control:{browserId:'test-browser',ownedTabIds:new Set([9])},evaluateFunction:async fn=>{
  assert.equal(fn.toString().includes('requestAnimationFrame'),false);return w.eval('('+fn.toString()+')')();
 }};
 try{assert.equal(await confirmBaijiahaoCover(page),true);assert.equal(clicked,true);assert.equal(active,7);}finally{bridge.command=originalCommand;cdp.selectTaskTabForNativeUpload=originalSelect;w.close()}
});

test('Baijiahao readiness waits for the actual native editor setup and keeps unready or nonempty pages intact',async()=>{
 const {waitBaijiahaoEditorReady}=require('../src/selfmedia/baijiahao-native');
 const w=new JSDOM('<div data-testid="news-title-input"><div contenteditable="true"></div></div><iframe id="ueditor_0"></iframe>',{runScripts:'outside-only'}).window;
 const body=w.document.querySelector('iframe').contentDocument.body;
 const page={evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(arg)};
 try{
  assert.equal((await readBaijiahaoNativeState(page)).editor_ready,false);
  body.setAttribute('contenteditable','true');w.UE_V2={instants:{one:{body,isReady:0}}};
  assert.equal((await readBaijiahaoNativeState(page)).editor_ready,false);
  w.UE_V2.instants.one.isReady=1;body.innerHTML='<p>用户旧稿</p>';
  assert.equal((await waitBaijiahaoEditorReady(page)).body,'用户旧稿');
  assert.equal(body.textContent,'用户旧稿');
  let reads=0;const delayed={evaluateFunction:async()=>({roots:1,editor_ready:++reads>1,body:'',challenge:false})};
  assert.equal((await waitBaijiahaoEditorReady(delayed)).editor_ready,true);assert.equal(reads,2);
  await assert.rejects(waitBaijiahaoEditorReady({evaluateFunction:async()=>({roots:0,editor_ready:false,challenge:false})},{timeoutMs:1}),/尚未就绪/);
 }finally{w.close()}
});

test('Baijiahao saved draft wrapper checks its exact background page without activating or restoring tabs',async()=>{
 const {withBaijiahaoSavedDraftSelection}=require('../src/selfmedia/baijiahao-native'),bridge=require('../src/easy-webbridge-client'),fs=require('fs'),os=require('os'),path=require('path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'baijiahao-background-')),original=bridge.command;
 const r={previous_job_id:80,tab_id:902,group_id:11,draft_id:'123456',task_id:90,source_article_id:70,account_id:60,body_sha256:sha('body'),authorization:'zero_submit_80_same_saved_draft',original_evidence_dir:dir,management_url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=123456'};
 let calls=0;bridge.command=async(_browser,action)=>{assert.equal(action,'list_tabs');calls++;return[{id:r.tab_id,groupId:r.group_id,url:r.management_url,active:false},{id:7,active:true}]};
 try{const page={tabId:r.tab_id,control:{browserId:'original-browser'}};
  assert.equal(await withBaijiahaoSavedDraftSelection(page,{record_id:90,payload:{baijiahao_saved_draft_resume:r}},dir,async()=>true),true);assert.equal(calls,1);
  await assert.rejects(withBaijiahaoSavedDraftSelection(page,{record_id:91,payload:{baijiahao_saved_draft_resume:r}},dir,async()=>true),/借用原稿后台绑定不符/);
  await assert.rejects(withBaijiahaoSavedDraftSelection({tabId:903,control:{browserId:'original-browser'}},{record_id:90,payload:{baijiahao_saved_draft_resume:r}},dir,async()=>true),/借用原稿后台绑定不符/);
 }finally{bridge.command=original;fs.rmSync(dir,{recursive:true,force:true})}
});

test('Baijiahao after-cover continuation requires a fresh lease over the recorded resume binding',async()=>{
 const {PublishService}=require('../src/publish-service'),service=new PublishService();let called=0;
 service.publishToPlatform=async job=>{called++;assert.equal(job.baijiahaoAfterCoverResume,true);return{status:'prepared'}};
 const job={lease_job_id:81,record_id:90,payload:{source_article_id:70,publish_account_id:60,platform:'baijiahao',baijiahao_saved_draft_resume:{previous_job_id:80,task_id:90,source_article_id:70,account_id:60}}};
 assert.equal((await service.resumeBaijiahaoAfterCover(job)).status,'prepared');
 for(const diff of [{lease_job_id:80},{record_id:91},{payload:{...job.payload,source_article_id:71}},{payload:{...job.payload,publish_account_id:61}},{payload:{...job.payload,baijiahao_saved_draft_resume:{previous_job_id:81,task_id:90,source_article_id:70,account_id:60}}},{payload:{...job.payload,baijiahao_saved_draft_resume:undefined}}])await assert.rejects(service.resumeBaijiahaoAfterCover({...job,...diff}),/续接绑定/);
 assert.equal(called,1);
});


test('Baijiahao account identity reads Bridge MAIN in its exact tab when CDP is detached',async()=>{
 const identity={url:BAIJIAHAO_ACCOUNT_URL,user_id:'1234567890123456',text:'测试账号\n百家号ID：1234567890123456',avatar:'',challenge:false};let reads=0;
 const page={evaluateFunction:async()=>{throw Error('CDP must not read identity')},bridgeCommand:async(action,args)=>{assert.equal(action,'evaluate');assert.equal(args.world,'MAIN');if(++reads===1)throw Error('Browser connection closed: <target>');return identity;}};
 assert.equal((await assertBaijiahaoNativeIdentity(page,{userId:identity.user_id,nickname:'测试账号'})).user_id,identity.user_id);assert.equal(reads,2);
 reads=0;page.bridgeCommand=async()=>{reads++;throw Error('permission denied')};await assert.rejects(assertBaijiahaoNativeIdentity(page,{userId:identity.user_id,nickname:'测试账号'}),/permission denied/);assert.equal(reads,1);
 reads=0;page.abortSignal={aborted:true};page.bridgeCommand=async()=>{reads++;throw Error('Browser connection closed: <target>')};await assert.rejects(assertBaijiahaoNativeIdentity(page,{userId:identity.user_id,nickname:'测试账号'}),/Browser connection closed/);assert.equal(reads,1);
});

test('Baijiahao identity waits for the nickname after UID instead of rejecting a partly rendered account page',async()=>{
 const state={url:BAIJIAHAO_ACCOUNT_URL,user_id:'123',text:'百家号ID：123',challenge:false};let reads=0;
 const page={evaluateFunction:async()=>++reads===1?state:{...state,text:'原账号\n百家号ID：123'}};
 assert.equal((await assertBaijiahaoNativeIdentity(page,{userId:'123',nickname:'原账号'})).nickname,'原账号');assert.equal(reads,2);
 reads=0;page.evaluateFunction=async()=>{reads++;return{...state,user_id:'999'}};
 await assert.rejects(assertBaijiahaoNativeIdentity(page,{userId:'123',nickname:'原账号'}),/UID或昵称不匹配/);assert.equal(reads,1);
 page.evaluateFunction=async()=>({...state,challenge:true});
 await assert.rejects(assertBaijiahaoNativeIdentity(page,{userId:'123',nickname:'原账号'}),/安全验证需要本人处理/);
});

test('Baijiahao empty identity read is an internal readiness failure, without weakening identity checks',async()=>{
 const now=Date.now;let ticks=0;Date.now=()=>ticks++*16000;
 try{await assert.rejects(assertBaijiahaoNativeIdentity({evaluateFunction:async()=>({url:BAIJIAHAO_ACCOUNT_URL,user_id:'',text:'',challenge:false})},{userId:'123',nickname:'原账号'}),error=>error.code==='baijiahao_identity_read_incomplete'&&error.requires_user_action===false&&!error.message.includes('不匹配'));}finally{Date.now=now}
});

test('Baijiahao live prewrite resume rejects foreign source and any already reached write boundary',t=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{requireBaijiahaoLivePrewriteResume}=require('../src/selfmedia/baijiahao-native');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-live-prewrite-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const body=sha('body'),assets=sha('assets');
 const r={lease_job_id:81,original_failed_job_id:80,tab_id:900,group_id:11,session:'aigeo-baijiahao-live81',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news',original_evidence_dir:dir,task_id:90,source_article_id:70,account_id:60,platform_user_id:'uid',body_sha256:body,assets_sha256:assets};
 const p={source_article_id:70,publish_account_id:60,platform_user_id:'uid',source_content_sha256:body,source_assets_sha256:assets,baijiahao_live_prewrite_resume:r};
 const job={lease_job_id:81,record_id:90,payload:p},target={id:r.tab_id,groupId:r.group_id,url:r.url};
 fs.writeFileSync(path.join(dir,'baijiahao-execution-failure.json'),JSON.stringify({job_id:81,task_id:90,source_article_id:70,tab_id:900,phase:'native_editor',source_binding_reached:false,prewrite_failure_verified:true,final_intent_exists:false}));
 assert.equal(requireBaijiahaoLivePrewriteResume(job,target),r);
 for(const other of [{...job,lease_job_id:82},{...job,payload:{...p,source_article_id:71}},{...job,payload:{...p,source_content_sha256:sha('other')}},{...job,payload:{...p,baijiahao_saved_draft_resume:{previous_job_id:80}}}])assert.throws(()=>requireBaijiahaoLivePrewriteResume(other,target),/绑定不符/);
 fs.writeFileSync(path.join(dir,'baijiahao-submit-intent.json'),'{}');
 assert.throws(()=>requireBaijiahaoLivePrewriteResume(job,target),/已经写入/);
});

test('Baijiahao identity child close lost ACK keeps only a verified identity after exact owned child absence',async()=>{
 const {closeBaijiahaoIdentityPage}=require('../src/selfmedia/baijiahao-native');let closes=0,reads=0;const identity={user_id:'1234567890123456',nickname:'测试账号'},args={close:async()=>{closes++;throw Error('Browser connection closed: <target>')},readTabs:async()=>{reads++;return[{id:8}]},identity,owned:true,targetId:9};
 assert.deepEqual(await closeBaijiahaoIdentityPage(args),{closed_confirmed:true,readback_only:true});assert.equal(closes,1);assert.equal(reads,1);
 await assert.rejects(closeBaijiahaoIdentityPage({...args,readTabs:async()=>[{id:9}]}),/Browser connection closed/);
 reads=0;await assert.rejects(closeBaijiahaoIdentityPage({...args,identity:undefined}),/Browser connection closed/);assert.equal(reads,0);
 closes=0;await assert.rejects(closeBaijiahaoIdentityPage({...args,owned:false}),/不属于本任务/);assert.equal(closes,0);
 await assert.rejects(closeBaijiahaoIdentityPage({...args,close:async()=>{throw Error('permission denied')}}),/permission denied/);
});

test('Baijiahao identity close timeout only reads absence once and never repeats close',async()=>{
 const {closeBaijiahaoIdentityPage}=require('../src/selfmedia/baijiahao-native');let closes=0,reads=0;const error=()=>Object.assign(Error('Easy WebBridge 请求超时'),{bridgeAction:'close_tab',bridgeFailureKind:'timeout'}),args={close:async()=>{closes++;throw error()},readTabs:async()=>{reads++;return[{id:8}]},identity:{user_id:'1234567890123456',nickname:'测试账号'},owned:true,targetId:9};
 assert.equal((await closeBaijiahaoIdentityPage(args)).closed_confirmed,true);assert.equal(closes,1);assert.equal(reads,1);
 await assert.rejects(closeBaijiahaoIdentityPage({...args,readTabs:async()=>[{id:9}]}),/请求超时/);
 for(const change of [{identity:null},{close:async()=>{throw Error('Easy WebBridge 请求超时')}},{close:async()=>{throw Object.assign(error(),{bridgeAction:'evaluate'})}}]){reads=0;await assert.rejects(closeBaijiahaoIdentityPage({...args,...change}),/请求超时/);assert.equal(reads,0)}
});

test('Baijiahao verified identity checkpoint reads the same editor and rejects a live child or changed profile',async()=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{readBaijiahaoVerifiedIdentityCheckpoint}=require('../src/selfmedia/baijiahao-native');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-checkpoint-'));
 const identity={user_id:'1234567890123456',nickname:'测试账号',url:BAIJIAHAO_ACCOUNT_URL,avatar:'https://pic.rmb.bdstatic.com/bjh/portrait/owned.jpeg'};
 const at=new Date(Date.parse('2026-01-01T00:00:00.000Z')).toISOString(),raw=Buffer.from(JSON.stringify({at,tab_id:903,identity}));
 fs.writeFileSync(path.join(dir,'baijiahao-identity-verified.json'),raw);
 const r={lease_job_id:81,tab_id:900,group_id:11,identity_tab_id:903,identity_sha256:sha(raw),identity_evidence_dir:dir,task_id:90,source_article_id:70,account_id:60};
 const job={lease_job_id:81,record_id:90,payload:{platform_user_id:identity.user_id,source_article_id:70,publish_account_id:60,baijiahao_live_prewrite_resume:r}},expected={userId:identity.user_id,nickname:identity.nickname,avatar:identity.avatar};
 const w=new JSDOM('<img alt="头像" src="'+identity.avatar+'">',{url:'https://baijiahao.baidu.com/builder/rc/edit?type=news',runScripts:'outside-only'}).window;
 const now=Date.now;let child=false;Date.now=()=>Date.parse(at)+60000;
 const page={tabId:900,bridgeCommand:async(action,args)=>action==='list_tabs'?[{id:900,groupId:11,url:w.location.href},...(child?[{id:903}]:[])]:w.eval(args.code)};
 try{assert.deepEqual(await readBaijiahaoVerifiedIdentityCheckpoint(page,job,expected,{evidenceDir:dir}),identity);
  child=true;await assert.rejects(readBaijiahaoVerifiedIdentityCheckpoint(page,job,expected,{evidenceDir:dir}),/未退出/);child=false;
  w.document.querySelector('img').src='https://pic.rmb.bdstatic.com/bjh/portrait/foreign.jpeg';await assert.rejects(readBaijiahaoVerifiedIdentityCheckpoint(page,job,expected,{evidenceDir:dir}),/连续性不符/);
  w.document.querySelector('img').src=identity.avatar;
  await assert.rejects(readBaijiahaoVerifiedIdentityCheckpoint(page,{...job,lease_job_id:82},expected,{evidenceDir:dir}),/检查点绑定不符/);
  await assert.rejects(readBaijiahaoVerifiedIdentityCheckpoint(page,{...job,payload:{...job.payload,baijiahao_live_prewrite_resume:{...r,identity_sha256:sha('tampered')}}},expected,{evidenceDir:dir}),/成功值变化/);
  Date.now=()=>Date.parse(at)+16*60000;await assert.rejects(readBaijiahaoVerifiedIdentityCheckpoint(page,job,expected,{evidenceDir:dir}),/成功值不符/);
 }finally{Date.now=now;w.close();fs.rmSync(dir,{recursive:true,force:true})}
});

test('an explicitly rejected cropped cover is replaced once while the saved original and inline stay unchanged',async()=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{publishBaijiahaoCoverOnlyRepair}=require('../src/selfmedia/baijiahao-native');const root=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-cover-only-')),original=path.join(root,'baijiahao-geo-publication-job-823'),evidenceDir=path.join(root,'baijiahao-geo-publication-job-1085');fs.mkdirSync(original);fs.mkdirSync(evidenceDir);
 const media=(name,bytes)=>{const p=path.join(root,name);fs.writeFileSync(p,bytes);return{path:p,sha256:sha(bytes)}},inline=media('inline.png','inline'),oldCover=media('original.png','original'),cover=media('contained.png','cover'),sourceURL='https://source.example/inline.png',nativeURL='https://pic.rmb.bdstatic.com/bjh/inline.png',oldURL='https://pic.rmb.bdstatic.com/bjh/cropped.png',newURL='https://pic.rmb.bdstatic.com/bjh/contained.png',draft='1879926731992519435',url='https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id='+draft,article={title:'原题',content:'正文\n\n![图]('+sourceURL+')'};
 const binding={job_id:823,task_id:2317,source_article_id:2297,account_id:9001,uid:'123',title:article.title,body_sha256:sha(article.content),inline_sha256:inline.sha256,cover_sha256:oldCover.sha256};fs.writeFileSync(path.join(original,'baijiahao-source-binding.json'),JSON.stringify(binding));fs.writeFileSync(path.join(original,'baijiahao-inline-map.json'),JSON.stringify({verified:true,source_sha256:inline.sha256,source_url:sourceURL,native_url:nativeURL}));const reviewPath=path.join(root,'old-review.json');fs.writeFileSync(reviewPath,JSON.stringify({approved:false,job_id:823,task_id:2317,source_article_id:2297,stage_sha256:'old-stage'}));
 const w=new JSDOM('<input placeholder="标题" value="原题"><iframe id="ueditor_0"></iframe><div id="bjhNewsCover"><img src="'+oldURL+'"><span>更换</span></div><label><input type="checkbox" checked><span class="aigc_bjh_status"></span></label><label><input type="checkbox"><span class="ai_tts"></span></label><input name="cover" value="one" type="radio" checked><button id="save">存草稿</button><button data-testid="publish-btn">发布</button>',{runScripts:'outside-only',url}).window,body=w.document.querySelector('iframe').contentDocument.body;body.innerHTML=baijiahaoMarkdownHTML(article.content.replace(sourceURL,nativeURL));w.HTMLElement.prototype.getBoundingClientRect=()=>({width:100,height:40});for(const key of ['complete','naturalWidth','naturalHeight'])Object.defineProperty(w.HTMLImageElement.prototype,key,{get:()=>key==='complete'?true:1000});Object.defineProperty(w.crypto,'subtle',{value:require('crypto').webcrypto.subtle});w.fetch=async()=>({ok:true,arrayBuffer:async()=>new Uint8Array(Buffer.from('cover')).buffer});
 w.document.querySelector('#bjhNewsCover span').onclick=()=>{const d=w.document.createElement('div');d.className='tabsModal';d.setAttribute('role','dialog');d.innerHTML='<label>本地上传<input name="media" type="file" accept="image/png"></label><div class="imgWrapper selectedItem"><img src="'+oldURL+'"></div><div class="coverItem"><img src="'+oldURL+'"></div><button>确定 (1)</button>';w.document.body.append(d);d.querySelector('.imgWrapper').onclick=e=>e.currentTarget.classList.toggle('selectedItem');d.querySelector('button').onclick=()=>{assert.equal(d.querySelectorAll('.imgWrapper.selectedItem img').length,1);assert.equal(d.querySelector('.imgWrapper.selectedItem img').src,'blob:https://baijiahao.baidu.com/new-cover');w.document.querySelector('#bjhNewsCover img').src=newURL;d.remove()}};
 for(const im of body.querySelectorAll('img'))Object.defineProperties(im,{complete:{value:true},naturalWidth:{value:1000},naturalHeight:{value:700}});
 let uploads=0,saves=0,reviews=0,finals=0;w.document.querySelector('#save').onclick=()=>saves++;const page={tabId:80,control:{browserId:'test-bound-background-page'},evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(arg),screenshot:async()=>{throw Error('no screenshot gate')},uploadFiles:async files=>{assert.deepEqual(files,[cover.path]);uploads++;const d=w.document.querySelector('[role=dialog]'),tile=w.document.createElement('div');tile.className='imgWrapper';tile.innerHTML='<img src="blob:https://baijiahao.baidu.com/new-cover">';tile.onclick=()=>{tile.classList.add('selectedItem');d.querySelector('.coverItem img').src=tile.querySelector('img').src};d.append(tile)},send:async(method,args)=>{assert.equal(method,'Page.navigate');assert.equal(args.url,url)}};
 const job={id:'geo-publication-job-1085',lease_job_id:1085,record_id:2317,module_key:'publish.self_tasks',action:'publish',beforeSubmit:async()=>{finals++},payload:{platform:'baijiahao',source_article_id:2297,publish_account_id:9001,source_content_sha256:binding.body_sha256,source_assets_sha256:'assets',article_title:article.title,baijiahao_submit_after_review:true}},proof={cover_only_repair_verified:true,source_job_id:823,task_id:2317,source_article_id:2297,account_id:9001,uid:'123',body_sha256:binding.body_sha256,assets_sha256:'assets',tab_id:80,draft_id:draft,url,original_directory:original,original_cover:oldCover,inline,cover,rejected_review_path:reviewPath,rejected_review_sha256:sha(fs.readFileSync(reviewPath)),rejected_stage_sha256:'old-stage',native_inline_path_sha256:sha(new URL(nativeURL).pathname),rejected_cover_path_sha256:sha(new URL(oldURL).pathname),cover_derivation:{method:'contain_complete_original_cover_no_crop',source_sha256:oldCover.sha256,sha256:cover.sha256,path:cover.path,width:2048,height:1536,source_article_id:2297,body_sha256:binding.body_sha256}},options={job,evidenceDir,identity:{user_id:'123'},assertIdentity:async()=>({user_id:'123'}),review:async()=>{reviews++;return{approved:false}}};
 try{const before=body.innerHTML;await assert.rejects(publishBaijiahaoCoverOnlyRepair(page,article,options,{...proof,source_job_id:824}),/绑定变化/);assert.equal(uploads,0);const result=await publishBaijiahaoCoverOnlyRepair(page,article,options,proof);assert.equal(result.status,'draft_saved');assert.equal(uploads,1);assert.equal(saves,1);assert.equal(reviews,1);assert.equal(finals,0);assert.equal(body.innerHTML,before);assert.equal(w.document.querySelector('#bjhNewsCover img').src,newURL);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(original,'baijiahao-source-binding.json'))),binding);await assert.rejects(publishBaijiahaoCoverOnlyRepair(page,article,options,proof),/已有上传意图/);assert.equal(uploads,1)}finally{w.close();fs.rmSync(root,{recursive:true,force:true})}
});

test('saved content waits for the title and table hydration together, without writing or capturing',async()=>{
 const {waitBaijiahaoSavedContent}=require('../src/selfmedia/baijiahao-native');let reads=0;
 const full={roots:1,title:'原题',body_match:true,tables:2,expected_tables:2,cells:43,expected_cells:43,images:[{loaded:true}],expected_images:1,covers:[{loaded:true}],challenge:false};
 const page={bridgeCommand:async action=>{assert.equal(action,'evaluate');reads++;return reads===1?{...full,title:''}:reads===2?{...full,cells:0}:full}};
 assert.deepEqual(await waitBaijiahaoSavedContent(page,'<p>原文</p>','原题'),full);assert.equal(reads,3);
 await assert.rejects(waitBaijiahaoSavedContent({bridgeCommand:async()=>({...full,title:''})},'x','原题',{timeoutMs:1}),e=>e.code==='baijiahao_native_content_not_ready'&&e.native_pre_submit_verified===true&&e.readiness_snapshot.title_matched===false&&e.readiness_snapshot.expected_cells===43);
 await assert.rejects(waitBaijiahaoSavedContent({bridgeCommand:async()=>({...full,challenge:true})},'x','原题'),/安全验证/);
});

test('Baijiahao saved hydration tail reuses original uploads and performs no additional save or body writes',async()=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{resumeBaijiahaoPreparedArticle}=require('../src/selfmedia/baijiahao-native');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-live-review-')),base=path.join(root,'baijiahao-geo-publication-job-1086'),current=path.join(root,'baijiahao-geo-publication-job-1087');fs.mkdirSync(current,{recursive:true});fs.mkdirSync(base);
 const inlinePath=path.join(root,'inline.png'),coverPath=path.join(root,'cover.png');fs.writeFileSync(inlinePath,'inline');fs.writeFileSync(coverPath,'cover');
 const nativeURL='https://pic.rmb.bdstatic.com/bjh/news/real.png',coverURL='https://pic.rmb.bdstatic.com/bjh/cover.png',inline={path:inlinePath,sha256:sha('inline'),source_url:'https://source.example/inline.png'},article={title:'原题',content:'完整正文\n\n![图](https://source.example/inline.png)'},bodySHA=sha(article.content),coverSHA=sha('cover');
 const binding={job_id:1086,task_id:2384,source_article_id:2299,account_id:9001,uid:'123',title:article.title,body_sha256:bodySHA,inline_sha256:inline.sha256,cover_sha256:coverSHA,tab_id:80};
 fs.writeFileSync(path.join(base,'baijiahao-source-binding.json'),JSON.stringify(binding));fs.writeFileSync(path.join(base,'baijiahao-inline-map.json'),JSON.stringify({verified:true,source_sha256:inline.sha256,native_url:nativeURL}));fs.writeFileSync(path.join(base,'baijiahao-cover-upload-intent.json'),JSON.stringify({source_sha256:coverSHA}));
 for(const name of ['baijiahao-ready.png','baijiahao-table.png','baijiahao-native-ready.json','baijiahao-draft-saved.json'])fs.writeFileSync(path.join(base,name),'original-'+name);
 const w=new JSDOM('<input placeholder="标题" value="原题"><iframe id="ueditor_0"></iframe><div id="bjhNewsCover"><img src="'+coverURL+'"></div><label><input type="checkbox" checked><span class="aigc_bjh_status"></span></label><label><input type="checkbox"><span class="ai_tts"></span></label><input name="cover" value="one" type="radio" checked><button data-testid="publish-btn">发布</button>',{runScripts:'outside-only',url:'https://baijiahao.baidu.com/builder/rc/edit?type=news&article_id=1880307349484637334'}).window,body=w.document.querySelector('iframe').contentDocument.body;
 body.innerHTML=baijiahaoMarkdownHTML(article.content.replace(inline.source_url,nativeURL));for(const image of [...body.querySelectorAll('img'),...w.document.querySelectorAll('#bjhNewsCover img')])Object.defineProperties(image,{complete:{value:true},naturalWidth:{value:1000},naturalHeight:{value:700}});
 const forbidden=async()=>{throw Error('unexpected upload or final')};let reviews=0;const page={tabId:80,evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(arg),uploadFiles:forbidden,screenshot:async file=>{assert.equal(path.dirname(file),current);fs.writeFileSync(file,'new-image');}},job={id:'geo-publication-job-1087',lease_job_id:1087,record_id:2384,module_key:'publish.self_tasks',action:'publish',beforeSubmit:forbidden,payload:{platform:'baijiahao',publish_account_id:9001,source_article_id:2299,baijiahao_submit_after_review:true,article_title:article.title,source_content_sha256:bodySHA}},prepared={original_job_id:1086,job_id:1087,task_id:2384,tab_id:80,draft_id:'1880307349484637334',final_submit_count:0,saved_ready_after_wait_verified:true};
 try{const before=body.innerHTML,result=await resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir:current,identity:{user_id:'123'},review:async ready=>{reviews++;assert.equal(ready.job_id,1087);assert.equal(ready.source_body_sha256,bodySHA);return{approved:false}}},inline,coverPath,coverSHA,prepared);assert.equal(result.status,'draft_saved');assert.equal(reviews,1);assert.equal(body.innerHTML,before);for(const name of ['baijiahao-ready.png','baijiahao-table.png','baijiahao-native-ready.json','baijiahao-draft-saved.json'])assert.equal(fs.readFileSync(path.join(base,name),'utf8'),'original-'+name);assert.equal(fs.existsSync(path.join(current,'baijiahao-submit-intent.json')),false);
 fs.writeFileSync(path.join(base,'baijiahao-submit-intent.json'),'prior final');await assert.rejects(resumeBaijiahaoPreparedArticle(page,article,{job,evidenceDir:current,identity:{user_id:'123'},review:forbidden},inline,coverPath,coverSHA,prepared),/已有最终意图/);
 }finally{w.close();fs.rmSync(root,{recursive:true,force:true})}
});


test('reviewed restored source keeps frozen media and refuses different owner, body, job or a prior final intent',t=>{
 const fs=require('fs'),os=require('os'),path=require('path'),{requireBaijiahaoRestoredSource}=require('../src/selfmedia/baijiahao-native');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'bjh-reviewed-source-')),dir=path.join(root,'baijiahao-geo-publication-job-12');fs.mkdirSync(dir);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const coverPath=path.join(root,'cover.png'),inlinePath=path.join(root,'inline.png');fs.writeFileSync(coverPath,'cover');fs.writeFileSync(inlinePath,'inline');
 const binding={job_id:12,task_id:7,source_article_id:6,account_id:9001,uid:'123',title:'原题',body_sha256:sha('原文'),inline_sha256:sha('inline'),cover_sha256:sha('cover')};
 for(const [name,data] of Object.entries({'baijiahao-source-binding.json':binding,'baijiahao-inline-map.json':{verified:true,source_sha256:sha('inline'),native_url:'https://pic.rmb.bdstatic.com/bjh/inline.png'},'baijiahao-execution-failure.json':{job_id:12,task_id:7,source_article_id:6,account_id:9001,final_intent_exists:false},'baijiahao-cover-upload-intent.json':{source_sha256:sha('cover')}}))fs.writeFileSync(path.join(dir,name),JSON.stringify(data));
 const job={lease_job_id:13,record_id:7,payload:{source_article_id:6,publish_account_id:9001,source_content_sha256:sha('原文'),manual_retry_authorization_id:'approved',submission_retry_review:{last_failed_job_id:12},baijiahao_restored_source:{original_job_id:12,original_directory:dir,cover_url:'https://pic.rmb.bdstatic.com/bjh/cover.png'}}},article={title:'原题',content:'原文'},inline={path:inlinePath,sha256:sha('inline')};
 const run=()=>requireBaijiahaoRestoredSource(job,article,{user_id:'123'},inline,coverPath,sha('cover'));
 assert.equal(run().binding.job_id,12);
 for(const [field,value]of Object.entries({publish_account_id:350,source_article_id:8,source_content_sha256:'changed',manual_retry_authorization_id:''})){const old=job.payload[field];job.payload[field]=value;assert.throws(run);job.payload[field]=old;}
 fs.writeFileSync(path.join(dir,'baijiahao-submit-intent.json'),'{}');assert.throws(run,/最终意图/);
});

test('readback ignores only the native image caret and preserves ZWJ in prose and emoji',async()=>{
 const w=new JSDOM('<iframe id="ueditor_0"></iframe>',{runScripts:'outside-only'}).window,b=w.document.querySelector('iframe').contentDocument.body;
 const expected='<p>正文👩‍💻</p><p><img src="https://pic.rmb.bdstatic.com/bjh/image.png"></p>';
 b.innerHTML=expected.replace('</p>', '</p>').replace('<img src="https://pic.rmb.bdstatic.com/bjh/image.png">','<img src="https://pic.rmb.bdstatic.com/bjh/image.png">\u200d');
 const before=b.innerHTML,page={evaluateFunction:async(fn,arg)=>w.eval('('+fn.toString()+')')(arg)};
 try{assert.equal((await readBaijiahaoNativeState(page,expected)).body_match,true);assert.equal(b.innerHTML,before);b.querySelector('p').textContent='正‍文👩‍💻';assert.equal((await readBaijiahaoNativeState(page,expected)).body_match,false);}finally{w.close()}
});

test('a saved image URL may change after review only when its original bytes and stage SHA still match',async()=>{
 const {verifyBaijiahaoReviewedInline}=require('../src/selfmedia/baijiahao-native'),input={page:{},approvedURL:'https://pic.rmb.bdstatic.com/bjh/original.png',currentURL:'https://pic.rmb.bdstatic.com/bjh/saved.png',sourceSHA:sha('original-image'),stageSHA:sha('approved-stage')};let calls=0;
 const result=await verifyBaijiahaoReviewedInline({...input,readDigest:async()=>{calls++;return{status:200,sha256:input.sourceSHA}}});assert.equal(result.no_reupload,true);assert.equal(result.stage_sha256,input.stageSHA);assert.equal(calls,1);
 assert.equal(await verifyBaijiahaoReviewedInline({...input,currentURL:input.approvedURL,readDigest:async()=>{throw Error('unchanged URL needs no repeat fetch')}}),null);
 await assert.rejects(verifyBaijiahaoReviewedInline({...input,readDigest:async()=>({status:200,sha256:sha('different')})}),/字节变化/);
 await assert.rejects(verifyBaijiahaoReviewedInline({...input,stageSHA:undefined}),/同stage/);
});
