const fs=require('node:fs'),path=require('node:path');
// Observe the current native attempt only. Never issue or repeat a platform write.
function summarizeZhihuSubmitRequests(requests,draftId){
 if(!/^\d+$/.test(String(draftId||'')))throw Error('zhihu_submit_draft_required');
 return(requests||[]).flatMap(r=>{let u;try{u=new URL(r.url)}catch{return[]}
  if(!['www.zhihu.com','zhuanlan.zhihu.com'].includes(u.hostname)||!['POST','PUT','PATCH','DELETE'].includes(r.method)||!(u.pathname.split('/').includes(String(draftId))||u.pathname==='/api/v4/content/publish'&&r.method==='POST')||!/^\/api\//.test(u.pathname))return[];
  return[{request_id:r.requestId,path:u.pathname,method:r.method,status:r.status,failed:r.failed,received_at:r.startedAt,finished_at:r.finishedAt,...(u.pathname==='/api/v4/content/publish'?{requires_body_binding:true}:{})}];
 }).slice(0,12);
}
function bindZhihuGenericPublish(detail,draftId){let p;try{p=JSON.parse(detail?.postData||'')}catch{return false}return p?.action==='article'&&String(p.data?.draft?.id||'')===String(draftId);}
function summarizeZhihuSubmitResponse(detail){
 let d;try{d=JSON.parse(detail?.responseBody||'')}catch{return{json:false}}
 if(!d||typeof d!=='object')return{json:false};const message=typeof d.error?.message==='string'?d.error.message:typeof d.message==='string'?d.message:null;
 return{json:true,code:d.error?.code??d.code??null,message:message?.slice(0,500)||null,success:typeof d.success==='boolean'?d.success:null,article_id:typeof(d.id??d.data?.id)==='number'||typeof(d.id??d.data?.id)==='string'?String(d.id??d.data?.id):null,status:typeof(d.status??d.data?.status)==='string'?(d.status??d.data?.status):null};
}
function confirmedZhihuSubmitObservation(observation,draftId){
 if(!observation||String(observation.draft_id||'')!==String(draftId||'')||!Array.isArray(observation.requests))return null;
 const hit=observation.requests.find(r=>r&&r.method==='POST'&&r.path==='/api/v4/content/publish'&&r.status===200&&r.failed!==true&&r.binding_verified===true&&r.response?.json===true&&(r.response.code===0||r.response.success===true));
 if(!hit)return null;
 const articleId=String(hit.response?.article_id||draftId);
 return{confirmed:true,url:`https://zhuanlan.zhihu.com/p/${articleId}`,request_id:hit.request_id};
}
async function startZhihuSubmitNetwork(page,evidenceDir,draftId){
 let started=false,captured=false,lastPoll=0,lastObservation=null;const save=(name,value)=>fs.writeFileSync(path.join(evidenceDir,name+'.json'),JSON.stringify(value,null,2),{mode:0o600});
 try{const r=await page.bridgeCommand('network',{cmd:'start'},5000);started=r?.success!==false;save('zhihu-submit-network-start',{started,draft_id:draftId});}catch{save('zhihu-submit-network-start',{started:false,draft_id:draftId,error:'native_network_observer_unavailable'});}
 return{getObservation:()=>lastObservation,async capture(){if(captured||!started||Date.now()-lastPoll<700)return;lastPoll=Date.now();try{const list=await page.bridgeCommand('network',{cmd:'list',limit:200},5000),requests=summarizeZhihuSubmitRequests(list?.requests,draftId);if(!requests.some(r=>r.finished_at&&(r.path==='/api/v4/content/publish'||/\/(publish|submit)$/.test(r.path))))return;captured=true;for(const r of requests.filter(r=>r.finished_at&&(r.path==='/api/v4/content/publish'||/\/(publish|submit)$/.test(r.path))).slice(0,4)){try{const detail=await page.bridgeCommand('network',{cmd:'detail',requestId:r.request_id,includeBody:true},3000);r.native_timestamp=detail?.timestamp;r.binding_verified=!r.requires_body_binding||bindZhihuGenericPublish(detail,draftId);if(r.binding_verified)r.response=summarizeZhihuSubmitResponse(detail);}catch{r.response_error='native_response_unavailable'}}lastObservation={recording_started:true,draft_id:draftId,requests,diagnostic_only:true};save('zhihu-submit-business-observation',lastObservation);}catch{lastObservation={recording_started:true,draft_id:draftId,requests:[],diagnostic_only:true,error:'native_network_observation_unavailable'};save('zhihu-submit-business-observation',lastObservation);}},async stop(){if(started)try{await page.bridgeCommand('network',{cmd:'stop'},3000)}catch{}}};
}
module.exports={bindZhihuGenericPublish,summarizeZhihuSubmitRequests,summarizeZhihuSubmitResponse,confirmedZhihuSubmitObservation,startZhihuSubmitNetwork};
