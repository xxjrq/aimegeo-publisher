const test=require('node:test');
const assert=require('node:assert/strict');
const {PublishService}=require('../src/publish-service');

test('a new attempt distinguishes proven old zero-final intent from an actual current final intent',async()=>{
  for(const mode of ['proven-old','unproven-old','current-final']){
    const payload={platform:'bilibili',publish_account_id:112,publication_status:'draft_saved',submit_count:0,submission_uncertain:false,submission_intent_at:'old-intent',confirmed_no_platform_submission:mode==='proven-old'||mode==='current-final'};
    const job={id:'new-attempt',record_id:1506,module_key:'publish.self_tasks',action:'publish',payload};
    const service=new PublishService({bilibiliNativePublisher:async nativeJob=>{
      if(mode==='current-final')nativeJob.submit_intent_started=true;
      return{success:false,status:'failed',publication_status:'failed',submit_count:0,submission_uncertain:false,message:'native preparation failed'};
    }});
    const result=await service.publishToPlatform(job);
    assert.equal(result.status,mode==='proven-old'?'failed':'submission_unknown');
    assert.equal(result.submission_uncertain,mode!=='proven-old');
  }
});
