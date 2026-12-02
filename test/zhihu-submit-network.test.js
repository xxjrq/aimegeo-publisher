const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{summarizeZhihuSubmitRequests,summarizeZhihuSubmitResponse,startZhihuSubmitNetwork}=require('../src/selfmedia/zhihu-submit-network');
test('network diagnostics bind writes to the native draft and omit credentials, queries and unrelated requests',()=>{
 const r={requestId:'a',url:'https://zhuanlan.zhihu.com/api/articles/123/publish?secret=hidden',method:'POST',status:403,headers:{authorization:'private'},postData:'private'};assert.deepEqual(summarizeZhihuSubmitRequests([r,{...r,url:r.url.replace('/123/','/12/')},{...r,url:r.url.replace('/123/','/1234/')},{...r,method:'GET'},{...r,url:r.url.replace('zhuanlan.zhihu.com','evil.test')}],'123'),[{request_id:'a',path:'/api/articles/123/publish',method:'POST',status:403,failed:undefined,received_at:undefined,finished_at:undefined}]);assert.deepEqual(summarizeZhihuSubmitResponse({responseBody:JSON.stringify({error:{code:1,message:'平台原话'},headers:{secret:'private'},content:'private'})}),{json:true,code:1,message:'平台原话',success:null,article_id:null,status:null});
});
test('one native observer captures diagnostics once and stops without invoking a platform write',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zhihu-observer-')),events=[],page={bridgeCommand:async(action,args)=>{events.push([action,args.cmd]);return args.cmd==='list'?{requests:[{requestId:'a',url:'https://zhuanlan.zhihu.com/api/articles/123/publish',method:'POST',status:403,finishedAt:'2026-10-30T01:00:00Z'}]}:args.cmd==='detail'?{responseBody:'{"error":{"code":1,"message":"拒绝"}}'}:{success:true}}};try{const o=await startZhihuSubmitNetwork(page,dir,'123');await o.capture();await o.capture();await o.stop();assert.deepEqual(events,[['network','start'],['network','list'],['network','detail'],['network','stop']]);const d=JSON.parse(await fs.readFile(path.join(dir,'zhihu-submit-business-observation.json'),'utf8'));assert.equal(d.diagnostic_only,true);assert.equal(d.requests[0].response.message,'拒绝');}finally{await fs.rm(dir,{recursive:true,force:true})}
});
test('polling before the publish response arrives does not consume the observation',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zhihu-observer-pending-'));let ready=false,details=0;
 const page={bridgeCommand:async(_action,args)=>args.cmd==='list'?{requests:ready?[{requestId:'publish',url:'https://www.zhihu.com/api/v4/content/publish',method:'POST',status:200,finishedAt:'2026-10-30T01:00:00Z'}]:[]} :args.cmd==='detail'?(details++,{postData:'{"action":"article","data":{"draft":{"id":"123"}}}',responseBody:'{"success":true,"id":"123"}'}):{success:true}};
 try{const observer=await startZhihuSubmitNetwork(page,dir,'123');await observer.capture();assert.equal(details,0);ready=true;await new Promise(resolve=>setTimeout(resolve,710));await observer.capture();await observer.stop();const saved=JSON.parse(await fs.readFile(path.join(dir,'zhihu-submit-business-observation.json'),'utf8'));assert.equal(details,1);assert.equal(saved.requests[0].binding_verified,true);assert.equal(saved.requests[0].response.success,true);}finally{await fs.rm(dir,{recursive:true,force:true})}
});
test('actual generic content/publish endpoint requires exact native article draft payload binding',()=>{
 const{bindZhihuGenericPublish}=require('../src/selfmedia/zhihu-submit-network'),request={requestId:'native',url:'https://www.zhihu.com/api/v4/content/publish',method:'POST',startedAt:'received-time'};const rows=summarizeZhihuSubmitRequests([request],'2097498584191181179');assert.equal(rows.length,1);assert.equal(rows[0].requires_body_binding,true);assert.equal(bindZhihuGenericPublish({postData:'{"action":"article","data":{"draft":{"id":"2097498584191181179"}}}'},'2097498584191181179'),true);for(const postData of['{"action":"article","data":{"draft":{"id":"wrong"}}}','{"action":"video","data":{"draft":{"id":"2097498584191181179"}}}','not json'])assert.equal(bindZhihuGenericPublish({postData},'2097498584191181179'),false);
});
test('confirmedZhihuSubmitObservation confirms bound 200 code:0/success:true and rejects unverified or failed responses',async()=>{
 const{confirmedZhihuSubmitObservation}=require('../src/selfmedia/zhihu-submit-network');
 assert.deepEqual(confirmedZhihuSubmitObservation({draft_id:'2111545245410268520',requests:[{request_id:'r1',method:'POST',path:'/api/v4/content/publish',status:200,failed:false,binding_verified:true,response:{json:true,code:0,message:'success'}}]},'2111545245410268520'),{confirmed:true,url:'https://zhuanlan.zhihu.com/p/2111545245410268520',request_id:'r1'});
 assert.deepEqual(confirmedZhihuSubmitObservation({draft_id:'123',requests:[{request_id:'r2',method:'POST',path:'/api/v4/content/publish',status:200,failed:false,binding_verified:true,response:{json:true,success:true,article_id:'999'}}]},'123'),{confirmed:true,url:'https://zhuanlan.zhihu.com/p/999',request_id:'r2'});
 for(const bad of[
  {draft_id:'other',requests:[{request_id:'r1',method:'POST',path:'/api/v4/content/publish',status:200,failed:false,binding_verified:true,response:{json:true,code:0}}]},
  {draft_id:'123',requests:[{request_id:'r1',method:'POST',path:'/api/v4/content/publish',status:200,failed:false,binding_verified:false,response:{json:true,code:0}}]},
  {draft_id:'123',requests:[{request_id:'r1',method:'POST',path:'/api/v4/content/publish',status:403,failed:false,binding_verified:true,response:{json:true,code:0}}]},
  {draft_id:'123',requests:[{request_id:'r1',method:'POST',path:'/api/v4/content/publish',status:200,failed:true,binding_verified:true,response:{json:true,code:0}}]},
  {draft_id:'123',requests:[{request_id:'r1',method:'POST',path:'/api/v4/content/publish',status:200,failed:false,binding_verified:true,response:{json:true,code:1}}]}
 ])assert.equal(confirmedZhihuSubmitObservation(bad,'123'),null);
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zhihu-observer-get-'));
 try{
  const page={bridgeCommand:async(_action,args)=>args.cmd==='list'?{requests:[{requestId:'pub',url:'https://www.zhihu.com/api/v4/content/publish',method:'POST',status:200,failed:false,finishedAt:'2026-12-02T11:45:00Z'}]}:args.cmd==='detail'?{postData:'{"action":"article","data":{"draft":{"id":"123"}}}',responseBody:'{"code":0,"message":"success"}'}:{success:true}};
  const observer=await startZhihuSubmitNetwork(page,dir,'123');
  assert.equal(observer.getObservation(),null);
  await observer.capture();
  assert.equal(confirmedZhihuSubmitObservation(observer.getObservation(),'123')?.confirmed,true);
  await observer.stop();
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
