const {randomUUID}=require('node:crypto');

// A hidden page can finish the creator request while a Bridge evaluate that
// awaits its Promise never responds. Start the same extractor synchronously
// and read its result through synchronous MAIN-world snapshots on this page.
async function readXhsPublisherIdentity(page,extractor,options={}){
  if(typeof page?.bridgeCommand!=='function'||typeof extractor!=='function')throw Error('xhs_identity_bridge_required');
  const key='__aigeoXhsIdentity_'+randomUUID().replaceAll('-',''),now=options.now||Date.now;
  const sleep=options.sleep||((ms)=>new Promise(resolve=>setTimeout(resolve,ms))),deadline=now()+15000;
  const timed=async operation=>{
    const remaining=deadline-now();
    if(remaining<=0)throw Object.assign(Error('xhs_identity_read_timeout'),{code:'xhs_identity_read_timeout',phase:'xhs_current_identity_read'});
    let timer;
    try{return await Promise.race([operation(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('xhs_identity_read_timeout'),{code:'xhs_identity_read_timeout',phase:'xhs_current_identity_read'})),remaining)})]);}
    finally{clearTimeout(timer)}
  };
  const evaluate=code=>timed(()=>page.bridgeCommand('evaluate',{world:'MAIN',code}));
  try{
    await evaluate(`(()=>{const key=${JSON.stringify(key)},extractProfileFromPage=${extractor.toString()};window[key]={phase:'pending'};Promise.resolve(extractProfileFromPage('xiaohongshu')).then(profile=>{if(window[key])window[key]={phase:'done',profile};},()=>{if(window[key])window[key]={phase:'failed'};});return{started:true};})()`);
    while(now()<deadline){
      const state=await evaluate(`(()=>window[${JSON.stringify(key)}]||{phase:'missing'})()`);
      if(state.phase==='done')return state.profile;
      if(state.phase!=='pending')throw Object.assign(Error('xhs_identity_extract_failed'),{code:'xhs_identity_extract_failed',phase:'xhs_current_identity_read'});
      await sleep(Math.min(200,Math.max(1,deadline-now())));
    }
    throw Object.assign(Error('xhs_identity_read_timeout'),{code:'xhs_identity_read_timeout',phase:'xhs_current_identity_read'});
  }finally{
    const cleanup=`(()=>{delete window[${JSON.stringify(key)}];return{cleared:true};})()`;
    if(now()<deadline)await evaluate(cleanup).catch(()=>{});
    else void page.bridgeCommand('evaluate',{world:'MAIN',code:cleanup}).catch(()=>{});
  }
}

module.exports={readXhsPublisherIdentity};
