const test=require('node:test');const assert=require('node:assert/strict');
const {beginBackgroundVideoRendering}=require('../src/background-video-rendering');
test('background rendering never selects a tab and always releases both native settings once',async()=>{
 const calls=[];const page={controlUri:'easy-webbridge://control/fixture',send:async(method,args)=>calls.push([method,args])};
 const release=await beginBackgroundVideoRendering(page);await release();await release();
 assert.deepEqual(calls.map(c=>c[0]),['Emulation.setFocusEmulationEnabled','Page.startScreencast','Page.stopScreencast','Emulation.setFocusEmulationEnabled']);
 assert.deepEqual(calls[0][1],{enabled:true});assert.deepEqual(calls.at(-1)[1],{enabled:false});
 assert.equal(calls.some(c=>/activate|bringToFront|WindowBounds/.test(c[0])),false);
});
test('lost start acknowledgement still restores native rendering settings; stop failure still disables emulation',async()=>{
 const calls=[];const page={controlUri:'easy-webbridge://control/fixture',send:async(method,args)=>{
  calls.push([method,args]);if(method==='Page.startScreencast'||method==='Page.stopScreencast')throw Error('lost acknowledgement');
 }};
 await assert.rejects(beginBackgroundVideoRendering(page),/lost acknowledgement/);
 assert.equal(calls.at(-1)[0],'Emulation.setFocusEmulationEnabled');assert.equal(calls.at(-1)[1].enabled,false);
});
test('cancelling the job does not prevent rendering cleanup or mutate the original abort signal',async()=>{
 const controller=new AbortController(),calls=[];
 const page={controlUri:'easy-webbridge://control/fixture',abortSignal:controller.signal,
  async send(method){if(this.abortSignal?.aborted)throw Error('cancelled');calls.push(method)}};
 const release=await beginBackgroundVideoRendering(page);controller.abort();await release();
 assert.equal(page.abortSignal,controller.signal);assert.equal(calls.at(-1),'Emulation.setFocusEmulationEnabled');
});
test('nested native operations do not stop another operation rendering lease',async()=>{
 const calls=[],page={controlUri:'easy-webbridge://control/nested',send:async(method,args)=>calls.push([method,args])};
 const [outer,inner]=await Promise.all([beginBackgroundVideoRendering(page),beginBackgroundVideoRendering(page)]);
 assert.equal(calls.filter(c=>c[0]==='Page.startScreencast').length,1);
 await inner();assert.equal(calls.some(c=>c[0]==='Page.stopScreencast'),false);
 await outer();assert.equal(calls.filter(c=>c[0]==='Page.stopScreencast').length,1);
 assert.deepEqual(calls.at(-1),['Emulation.setFocusEmulationEnabled',{enabled:false}]);
});
