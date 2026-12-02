// Inactive tabs can stop compositor frames. Keep native editors rendering for
// a bounded operation without selecting a tab or raising its window. No frame
// is saved or used as publication evidence. Nested operations share one lease.
const leases=new WeakMap();
async function beginBackgroundVideoRendering(page) {
  if(!String(page?.controlUri||'').startsWith('easy-webbridge://control/'))return async()=>{};
  let lease=leases.get(page);
  if(lease)lease.references++;
  else {
    lease={references:1,emulated:false,casting:false};leases.set(page,lease);
    const cleanupPage=Object.create(page);cleanupPage.abortSignal=undefined;
    lease.cleanup=async()=>{
      const errors=[];
      if(lease.casting)try{await cleanupPage.send('Page.stopScreencast',{},3000);}catch(e){errors.push(e);}
      if(lease.emulated)try{await cleanupPage.send('Emulation.setFocusEmulationEnabled',{enabled:false},3000);}catch(e){errors.push(e);}
      if(errors.length)throw new AggregateError(errors,'background_video_rendering_cleanup_failed');
    };
    lease.ready=(async()=>{
      try{
        lease.emulated=true;await page.send('Emulation.setFocusEmulationEnabled',{enabled:true},3000);
        lease.casting=true;await page.send('Page.startScreencast',{format:'jpeg',quality:10,maxWidth:64,maxHeight:64,everyNthFrame:1},3000);
      }catch(error){leases.delete(page);await lease.cleanup().catch(()=>{});throw error;}
    })();
  }
  await lease.ready;
  let released=false;
  return async()=>{
    if(released)return;released=true;
    if(--lease.references>0)return;
    if(leases.get(page)===lease)leases.delete(page);
    await lease.cleanup();
  };
}
module.exports={beginBackgroundVideoRendering};
