const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
test('XHS final gate permits native-ready execute and reviewed legacy tail, never stage-only',()=>{
  const {assertXhsFinalSubmissionMode}=require('../src/selfmedia/xhs-publication-contract.js');
  assert.doesNotThrow(()=>assertXhsFinalSubmissionMode('--execute'));
  assert.doesNotThrow(()=>assertXhsFinalSubmissionMode('--submit-reviewed'));
  for(const mode of ['--stage','--preflight','--stage-native-recovery','',undefined])
    assert.throws(()=>assertXhsFinalSubmissionMode(mode),{code:'xhs_stage_cannot_submit'});
});
test('XHS pure contract loads from isolated packaged client without repository tools',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'xhs-packaged-contract-'));t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const filename=path.join(folder,'xhs-publication-contract.js');fs.copyFileSync(path.join(__dirname,'../src/selfmedia/xhs-publication-contract.js'),filename);
  const {validateXhsPublicationRequest}=require(filename);
  const body={payload:{xhs_native_text:{title:'审定短题',summary:'原摘要',approvalPath:'/owned/approval.json'},
    xhs_cover_image:{path:'/owned/cover.png',sha256:'a'.repeat(64),width:1080,height:1440},xhs_stage_only:true}};
  assert.equal(validateXhsPublicationRequest(body),true);
  for(const mutate of [p=>p.arbitrary=true,p=>p.xhs_stage_only=false,p=>p.xhs_cover_image.width=1440]) {
    const bad=structuredClone(body);mutate(bad.payload);assert.throws(()=>validateXhsPublicationRequest(bad));
  }
  assert.equal(fs.readFileSync(path.join(__dirname,'../../../app/aigeo-client/src/resolve-publish-task.js'),'utf8').includes('tools/geo-operations/session'),false);
});
