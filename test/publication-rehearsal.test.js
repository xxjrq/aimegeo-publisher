const test=require('node:test');const assert=require('node:assert/strict');
const {armPublicationRehearsal,isPublicationRehearsal}=require('../src/selfmedia/publication-rehearsal');
const {requireFormalSubmit}=require('../src/selfmedia/zhihu-publisher');
test('unleased rehearsal gate stops before final actions and cannot be supplied in a JSON payload',async()=>{
 let reached=0,clicks=0;const armed=armPublicationRehearsal({record_id:12,action:'rehearse',module_key:'publish.self_tasks'},()=>{reached++});
 const clone={...armed.job};assert.equal(isPublicationRehearsal(clone),true);requireFormalSubmit(clone);
 await assert.rejects(async()=>{await clone.beforeSubmit();clicks++},/stopped_before_final/);assert.equal(reached,1);assert.equal(clicks,0);
 const forged=JSON.parse(JSON.stringify(clone));forged.beforeSubmit=async()=>{};assert.equal(isPublicationRehearsal(forged),false);assert.throws(()=>requireFormalSubmit(forged),/门禁缺失/);
 assert.throws(()=>armPublicationRehearsal({...clone,lease_job_id:55}),/unleased/);
});

test('preparation cleanup disconnects control but preserves the original native draft',async()=>{
 const {__test:{cleanupPublishingControl}}=require('../src/publish-service');
 const {recordPublicationRehearsalRuntime}=require('../src/selfmedia/publication-rehearsal');
 const gate=armPublicationRehearsal({record_id:12,action:'rehearse'});let disconnected=0,closed=0;
 const runtime={tab_id:123,draft_id:'original',final_calls:0};recordPublicationRehearsalRuntime(gate.job,runtime);
 assert.deepEqual(gate.state.runtime,runtime);
 assert.throws(()=>recordPublicationRehearsalRuntime(JSON.parse(JSON.stringify(gate.job)),runtime),/private_gate/);
 await cleanupPublishingControl({close:async()=>disconnected++},{http:'easy-webbridge://control/test'},gate.job,async()=>closed++);
 assert.equal(disconnected,1);assert.equal(closed,0);
});
test('Baijiahao rehearsal resume rejects serialized or normal jobs before reading a page or files',async()=>{
 const {resumeBaijiahaoRehearsalPrepared}=require('../src/selfmedia/baijiahao-native');
 const page=new Proxy({},{get(){throw Error('unexpected native write')}});
 for(const job of [{record_id:12,action:'rehearse'}, {record_id:12,lease_job_id:1,action:'publish'}])
  await assert.rejects(resumeBaijiahaoRehearsalPrepared(page,{}, {job}, {},'', '', '/unused'),/private_gate/);
});
test('a preparation stage can open native confirmation but cannot authorize its final click',async()=>{
 const {continuePublicationRehearsalStage}=require('../src/selfmedia/publication-rehearsal');
 const gate=armPublicationRehearsal({record_id:12,action:'rehearse',payload:{source_article_id:7,source_content_sha256:'body'}});
 const stage={task_id:12,source_article_id:7,source_body_sha256:'body',full_body_matched:true};
 assert.deepEqual(continuePublicationRehearsalStage(gate.job,stage),{approved:true,prepare_only:true});assert.equal(gate.state.ready,false);
 for(const changed of [{task_id:13},{full_body_matched:false},{source_body_sha256:'changed'}])assert.throws(()=>continuePublicationRehearsalStage(gate.job,{...stage,...changed}),/binding_changed/);
 await assert.rejects(gate.job.beforeSubmit(),/stopped_before_final/);assert.equal(gate.state.ready,true);
});
test('Weibo rehearsal recovery rejects another draft, an edited body or an old final intent before reusing an upload',()=>{
 const fs=require('fs'),path=require('path'),os=require('os'),{readWeiboRehearsalInlineResume}=require('../src/selfmedia/weibo-publisher');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rehearsal-inline-'));
 const bound={source_article_id:7,task_id:12,body_source_sha256:'body',title:'原稿',cover_source_sha256:'cover',inline_source_sha256:'inline'};
 const old={...bound,job_id:null,draft_id:'123'},proof={source:'weibo_native_upload_readback',verified:true,no_reupload:true,source_sha256:'inline',source_blob_sha256:'inline',source_blob:{sha256:'inline'},pid:'originalpid',native_upload:{http_status:200,code:'A00006',ret:1},native_registration:{http_status:200,code:100000}};
 const write=()=>{fs.writeFileSync(path.join(dir,'weibo-source-binding.json'),JSON.stringify(old));fs.writeFileSync(path.join(dir,'weibo-inline-selection-reconciled.json'),JSON.stringify(proof));};write();
 const gate=armPublicationRehearsal({record_id:12,action:'rehearse',payload:{weibo_native_draft_id:'123'}}),state={url:'https://card.weibo.com/article/v5/editor#/draft/123',security:false,roots:1,title_inputs:1,title:'',body:'',tables:0,cells:0,images:[],covers:[],dialogs:[]};
 try{
  assert.equal(readWeiboRehearsalInlineResume(gate.job,bound,state,dir).pid,'originalpid');
  for(const d of [{body:'其它正文'},{url:'https://card.weibo.com/article/v5/editor#/draft/124'},{security:true},{title:'其它标题'}])assert.throws(()=>readWeiboRehearsalInlineResume(gate.job,bound,{...state,...d},dir),/binding_changed/);
  assert.throws(()=>readWeiboRehearsalInlineResume(JSON.parse(JSON.stringify(gate.job)),bound,state,dir),/private_gate/);
  old.job_id=5;write();assert.throws(()=>readWeiboRehearsalInlineResume(gate.job,bound,state,dir),/binding_changed/);old.job_id=null;write();
  fs.writeFileSync(path.join(dir,'weibo-submit-intent.json'),'{}');assert.throws(()=>readWeiboRehearsalInlineResume(gate.job,bound,state,dir),/existing_submission/);
 }finally{fs.rmSync(dir,{recursive:true});}
});
