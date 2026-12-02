const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api.js');
const {uploadXhsNativeImageOnce,readXhsNativeImageHashes,normalizeXhsPreSubmitFailure}=require('../src/selfmedia/xiaohongshu/xhs-native-image-upload');

function fixture(t,{added=2,resourceCount=added,initialImages=added,lateImagePolls=0,lateAfterHash=false,bodyChange=false,prefixChange=false,badDimensions=false,ambiguous=false,neverLoaded=false,badDelete=false,byteLength=24,corruptTransfer=false,failChunk=false,wrongDuplicate=false,networkDelayPolls=0,imageAfterNetworkPolls=0,overlappingFinalize=false,singlePut=false,prefixImage=true}={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'xhs-native-image-')),filename=path.join(directory,'body.png'),bytes=Buffer.alloc(byteLength);
  Buffer.from('89504e470d0a1a0a','hex').copy(bytes);bytes.writeUInt32BE(1440,16);bytes.writeUInt32BE(1080,20);fs.writeFileSync(filename,bytes);
  const dom=new JSDOM('<div class="tiptap ProseMirror" contenteditable="true"><p>原稿第一段。</p><p>保留结论。</p></div>',{url:'https://creator.xiaohongshu.com/publish/publish?target=article',runScripts:'outside-only'});
  const {window}=dom,root=window.document.querySelector('.tiptap'),counts={paste:0,mouse:0,click:0,backspace:0};let now=0;
  window.HTMLElement.prototype.scrollIntoView=()=>{};window.HTMLElement.prototype.getBoundingClientRect=()=>({x:10,y:20,width:200,height:150});
  class DataTransfer{constructor(){this.files=[];this.items={add:file=>this.files.push(file)};}}
  Object.defineProperty(window.crypto,'subtle',{value:require('node:crypto').webcrypto.subtle});
  let lateAdded=false,nextUploadBytes=bytes,nextImageIndex=1,uploadCallId=0;const uploadBytesByName=new Map([['body.png',bytes]]),imageBytes=new Map();
  window.fetch=async src=>({ok:true,arrayBuffer:async()=>{if(lateAfterHash&&!lateAdded&&src.endsWith('image-1.png')){lateAdded=true;add(2);}return wrongDuplicate&&src.endsWith('image-2.png')?Buffer.from('different image'):imageBytes.get(src)||bytes;}});
  window.DataTransfer=DataTransfer;window.ClipboardEvent=class extends window.Event{constructor(type,options){super(type,options);this.clipboardData=options.clipboardData;}};
  const add=(index,existing=false)=>{
    const wrapper=window.document.createElement('div');wrapper.setAttribute('data-dom-type','image');wrapper.contentEditable='false';
    const image=window.document.createElement('img');image.src='https://ros-preview.xhscdn.com/image-'+index+'.png';
    Object.defineProperties(image,{complete:{get:()=>existing||!neverLoaded},naturalWidth:{get:()=>badDimensions&&!existing?320:1440},naturalHeight:{get:()=>1080}});
    wrapper.append(image);root.append(wrapper);imageBytes.set(image.src,existing?bytes:nextUploadBytes);
    image.addEventListener('mousedown',()=>{counts.mouse++;root.querySelectorAll('.ProseMirror-selectednode').forEach(node=>node.classList.remove('ProseMirror-selectednode'));wrapper.classList.add('ProseMirror-selectednode');if(ambiguous)root.querySelector('[data-dom-type=image]').classList.add('ProseMirror-selectednode');});
    image.addEventListener('mouseup',()=>{counts.mouse++;});image.addEventListener('click',()=>{counts.click++;});
  };
  if(prefixImage)add(0,true);
  const networkRows=[];let networkPolls=0,pendingImages=0,pendingImagesAt=0;
  const addUploadNetwork=()=>{const call=uploadCallId++;for(let i=0;i<resourceCount;i++){const url='https://ros-upload.xhscdn.com/spectrum/file-'+call+'-'+i,start=new Date(0).toISOString();
    if(singlePut){networkRows.push({requestId:'upload-'+call+'-'+i,url,method:'PUT',status:200,startedAt:start,finishedAt:start,encodedDataLength:200,failed:false});
    }else if(overlappingFinalize){networkRows.push({requestId:'init-'+call+'-'+i,url,method:'POST',status:200,startedAt:start,finishedAt:start,encodedDataLength:200,failed:false},
      {requestId:'upload-a-'+call+'-'+i,url,method:'PUT',status:200,startedAt:start,finishedAt:new Date(400).toISOString(),encodedDataLength:200,failed:false},
      {requestId:'upload-b-'+call+'-'+i,url,method:'PUT',status:200,startedAt:start,finishedAt:new Date(500).toISOString(),encodedDataLength:200,failed:false},
      {requestId:'finalize-'+call+'-'+i,url,method:'POST',status:200,startedAt:new Date(499).toISOString(),finishedAt:new Date(700).toISOString(),encodedDataLength:200,failed:false});
    }else networkRows.push({requestId:'init-'+call+'-'+i,url,method:'POST',status:200,startedAt:start,finishedAt:start,encodedDataLength:200,failed:false},{requestId:'upload-'+call+'-'+i,url,method:'PUT',status:networkDelayPolls?null:200,startedAt:start,finishedAt:networkDelayPolls?'':start,encodedDataLength:networkDelayPolls?null:200,failed:false},{requestId:'finalize-'+call+'-'+i,url,method:'POST',status:networkDelayPolls?null:200,startedAt:networkDelayPolls?'':start,finishedAt:networkDelayPolls?'':start,encodedDataLength:networkDelayPolls?null:200,failed:false});}};
  root.addEventListener('paste',event=>{
    counts.paste++;assert.equal(event.clipboardData.files.length,1);
    nextUploadBytes=uploadBytesByName.get(event.clipboardData.files[0].name)||bytes;
    addUploadNetwork();
    const firstCount=networkDelayPolls?0:lateImagePolls?initialImages:added;
    for(let index=0;index<firstCount;index++)add(nextImageIndex++);
    if(networkDelayPolls||lateImagePolls){pendingImages=added-firstCount;pendingImagesAt=networkPolls+(networkDelayPolls?networkDelayPolls+imageAfterNetworkPolls:lateImagePolls);}
    if(bodyChange)root.querySelector('p').textContent+='被修改';
    if(prefixChange)root.querySelector('img').src='https://ros-preview.xhscdn.com/replaced.png';
  });
  root.addEventListener('keydown',event=>{if(event.key!=='Backspace')return;counts.backspace++;assert.equal(event.code,'Backspace');
    const selected=root.querySelector('.ProseMirror-selectednode');if(badDelete)root.querySelector('[data-dom-type=image]').remove();else selected.remove();});
  const transfers=[];
  const page={evaluateFunction:async(fn,...args)=>{
    transfers.push({name:fn.name,size:JSON.stringify(args).length});
    if(fn.name==='appendXhsImageTransfer'){
      if(failChunk)throw Error('transport_failed');
      if(corruptTransfer)args[0].chunk='AAAA'+args[0].chunk.slice(4);
    }
    return window.eval(`(${fn.toString()})`)(...args);
  },bridgeCommand:async(action,args)=>{
    if(action==='evaluate'){
      const name=args.code.match(/(?:async\s+)?function\s+(\w+)/)?.[1]||'';transfers.push({name,size:args.code.length});
      if(name==='appendXhsImageTransfer'&&failChunk)throw Error('transport_failed');
      if(name==='pasteXhsNativeImage'&&corruptTransfer){const slot=args.code.match(/"slot":"([^"]+)"/)?.[1];if(slot&&window[slot]?.length)window[slot][0]='AAAA'+window[slot][0].slice(4);}
      return window.eval(args.code);
    }
    if(action==='network'&&args.cmd==='start')return{recording:true};
    if(action==='network'&&args.cmd==='list'){
      networkPolls++;
      if(networkRows.length&&networkDelayPolls&&networkPolls>=networkDelayPolls)for(const row of networkRows){row.status=200;row.finishedAt=new Date(networkPolls*300).toISOString();if(row.requestId.startsWith('finalize-'))row.startedAt=row.finishedAt;row.encodedDataLength=200;}
      if(pendingImages&&networkRows.length&&networkPolls>=pendingImagesAt){for(let index=0;index<pendingImages;index++)add(nextImageIndex++);pendingImages=0;}
      return{requests:networkRows};
    }
    throw Error('unexpected bridge command '+action);
  }};
  t.after(()=>{window.close();fs.rmSync(directory,{recursive:true,force:true});});
  return {page,window,root,counts,filename,directory,transfers,setUploadBytes:(name,value)=>uploadBytesByName.set(name,value),slots:()=>Object.keys(window).filter(key=>key.startsWith('__aigeo_image_transfer_')),options:{evidenceDir:directory,timeoutMs:1500,now:()=>now,wait:async ms=>{now+=ms;}},
    evidence:()=>JSON.parse(fs.readFileSync(path.join(directory,fs.readdirSync(directory).find(name=>name.startsWith('xhs-native-image-')))))};
}

test('one native file paste producing two identical images removes only the last duplicate',async t=>{
  const f=fixture(t),result=await uploadXhsNativeImageOnce(f.page,f.filename,f.options);
  assert.equal(result.ok,true);assert.equal(result.deduplicated,true);
  assert.deepEqual(f.counts,{paste:1,mouse:2,click:0,backspace:1});assert.equal(f.root.querySelectorAll('img').length,2);
  assert.ok(f.root.querySelector('img').src.endsWith('image-0.png'));assert.equal(f.evidence().success,true);
  assert.equal(f.evidence().paste_calls,1);assert.equal(f.evidence().delete_calls,1);
});
test('completed single PUT resources and matching loaded images need no nonexistent finalize POST', async t => {
  const f=fixture(t,{singlePut:true});
  const result=await uploadXhsNativeImageOnce(f.page,f.filename,f.options);
  assert.equal(result.ok,true);
  assert.equal(f.counts.paste,1);
  assert.equal(f.counts.backspace,1);
  assert.equal(f.evidence().network_complete,true);
});

test('a single native image from one paste succeeds without any selection or deletion',async t=>{
  const f=fixture(t,{added:1}),result=await uploadXhsNativeImageOnce(f.page,f.filename,f.options);
  assert.equal(result.deduplicated,false);assert.deepEqual(f.counts,{paste:1,mouse:0,click:0,backspace:0});
});

test('the background MAIN bridge reconciles network upload and native dedup without CDP or activation',async t=>{
  const f=fixture(t),commands=[];
  f.page.evaluateFunction=async()=>{throw Error('hidden CDP must not run');};
  const bridge=f.page.bridgeCommand;f.page.bridgeCommand=async(action,args)=>{commands.push(action);if(action==='evaluate'){assert.equal(args.world,'MAIN');return f.window.eval(args.code);}return bridge(action,args);};
  const result=await uploadXhsNativeImageOnce(f.page,f.filename,f.options);
  assert.equal(result.ok,true);assert.equal(result.deduplicated,true);assert.equal(f.counts.paste,1);assert.equal(f.counts.backspace,1);
  assert.ok(commands.includes('network'));assert.ok(commands.filter(command=>command==='evaluate').length>5);assert.deepEqual(f.slots(),[]);
});

test('a delayed large upload waits for network completion and late DOM insertion without another paste',async t=>{
  const f=fixture(t,{byteLength:4_500_000,networkDelayPolls:30,imageAfterNetworkPolls:8});
  const result=await uploadXhsNativeImageOnce(f.page,f.filename,{...f.options,totalBudgetMs:60000,idleBudgetMs:20000});
  assert.equal(result.ok,true);assert.equal(f.counts.paste,1);assert.equal(f.evidence().paste_calls,1);
  assert.equal(f.evidence().network_complete,true);assert.equal(f.evidence().last_state.images.length,3);
});

test('overlapping finalize POST is complete when it finishes after every duplicate PUT',async t=>{
  const f=fixture(t,{overlappingFinalize:true}),result=await uploadXhsNativeImageOnce(f.page,f.filename,f.options);
  assert.equal(result.ok,true);assert.equal(result.deduplicated,true);assert.equal(f.counts.paste,1);
  assert.equal(f.evidence().network_complete,true);assert.equal(f.evidence().success,true);
});

test('two different original images remain ordered after one upload each while the article body stays unchanged',async t=>{
  const f=fixture(t,{added:2,prefixImage:false}),second=Buffer.from(fs.readFileSync(f.filename));second[8]=1;
  const secondPath=path.join(f.directory,'second.png');fs.writeFileSync(secondPath,second);f.setUploadBytes('second.png',second);
  const bodyBefore=f.root.textContent;
  const firstResult=await uploadXhsNativeImageOnce(f.page,f.filename,f.options);
  const secondResult=await uploadXhsNativeImageOnce(f.page,secondPath,f.options);
  const images=[...f.root.querySelectorAll('img')],hashes=Array.from(await readXhsNativeImageHashes(f.page,images.map(image=>image.currentSrc||image.src)));
  const sha=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
  assert.equal(firstResult.ok,true);assert.equal(secondResult.ok,true);assert.equal(f.counts.paste,2);
  assert.equal(f.root.textContent,bodyBefore);assert.deepEqual(hashes,[sha(fs.readFileSync(f.filename)),sha(second)]);
  assert.deepEqual(images.map(image=>image.src),['https://ros-preview.xhscdn.com/image-1.png','https://ros-preview.xhscdn.com/image-3.png']);
});

test('a late duplicate from the first paste settles and is removed before the next source image is pasted',async t=>{
  const f=fixture(t,{added:2,resourceCount:2,initialImages:1,lateImagePolls:10,prefixImage:false});
  const second=Buffer.from(fs.readFileSync(f.filename));second[8]=1;
  const secondPath=path.join(f.directory,'second.png');fs.writeFileSync(secondPath,second);f.setUploadBytes('second.png',second);
  const bodyBefore=f.root.textContent;
  const firstResult=await uploadXhsNativeImageOnce(f.page,f.filename,f.options);
  assert.equal(firstResult.deduplicated,true);
  assert.equal(f.root.querySelectorAll('img').length,1);
  const secondResult=await uploadXhsNativeImageOnce(f.page,secondPath,f.options);
  const images=[...f.root.querySelectorAll('img')],hashes=Array.from(await readXhsNativeImageHashes(f.page,images.map(image=>image.currentSrc||image.src)));
  const sha=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
  assert.equal(secondResult.deduplicated,true);assert.equal(f.counts.paste,2);
  assert.equal(f.root.textContent,bodyBefore);assert.deepEqual(hashes,[sha(fs.readFileSync(f.filename)),sha(second)]);
  assert.deepEqual(images.map(image=>image.src),['https://ros-preview.xhscdn.com/image-1.png','https://ros-preview.xhscdn.com/image-3.png']);
});

test('equal-sized native images with different bytes never authorize duplicate deletion',async t=>{
  const f=fixture(t,{wrongDuplicate:true});await assert.rejects(uploadXhsNativeImageOnce(f.page,f.filename,f.options),/uploaded_bytes_unconfirmed/);
  assert.equal(f.counts.paste,1);assert.equal(f.counts.backspace,0);assert.equal(f.counts.mouse,0);
});

for(const applied of [true,false])test('lost paste response only reads and reconciles the same single attempt '+applied,async t=>{
  const f=fixture(t);f.page.evaluateFunction=async()=>{throw Error('CDP forbidden');};
  const bridge=f.page.bridgeCommand;f.page.bridgeCommand=async(action,args)=>{if(action==='network')return bridge(action,args);assert.equal(action,'evaluate');if(args.code.includes('async function pasteXhsNativeImage')){if(applied)await f.window.eval(args.code);throw Error('Easy WebBridge 请求超时');}return f.window.eval(args.code);};
  if(applied){const result=await uploadXhsNativeImageOnce(f.page,f.filename,f.options);assert.equal(result.ok,true);assert.equal(f.counts.paste,1);assert.equal(f.counts.backspace,1);}
  else{await assert.rejects(uploadXhsNativeImageOnce(f.page,f.filename,f.options),/upload_stalled/);assert.equal(f.counts.paste,0);assert.equal(f.counts.backspace,0);}
  assert.equal(f.evidence().paste_calls,1);assert.equal(f.evidence().steps[0].readback_only,true);assert.deepEqual(f.slots(),[]);
});

for(const scenario of [{added:3},{bodyChange:true},{prefixChange:true},{badDimensions:true},{neverLoaded:true}])test('unexpected image/body state fails without another paste or deleting user content '+JSON.stringify(scenario),async t=>{
  const f=fixture(t,scenario);
  await assert.rejects(uploadXhsNativeImageOnce(f.page,f.filename,f.options));
  assert.equal(f.counts.paste,1);assert.equal(f.counts.backspace,0);assert.equal(f.evidence().success,false);
});

test('ambiguous native image selection prevents Backspace',async t=>{
  const f=fixture(t,{ambiguous:true});await assert.rejects(uploadXhsNativeImageOnce(f.page,f.filename,f.options),/selection_unconfirmed/);
  assert.equal(f.counts.backspace,0);assert.equal(f.counts.paste,1);
});

test('a native deletion that changes the old image prefix fails without a second deletion',async t=>{
  const f=fixture(t,{badDelete:true});await assert.rejects(uploadXhsNativeImageOnce(f.page,f.filename,f.options),/changed_source/);
  assert.equal(f.counts.backspace,1);assert.equal(f.counts.paste,1);
});

test('a cancelled native image operation never pastes or deletes',async t=>{
  const f=fixture(t),controller=new AbortController();controller.abort(new Error('cancelled'));
  await assert.rejects(uploadXhsNativeImageOnce(f.page,f.filename,{...f.options,signal:controller.signal}),/cancelled/);
  assert.equal(f.counts.paste,0);assert.equal(f.counts.backspace,0);
});


test('large original PNG is chunked under 256 KiB and hash verified before one paste; temporary data is cleared',async t=>{
  const f=fixture(t,{byteLength:800000}),result=await uploadXhsNativeImageOnce(f.page,f.filename,f.options);
  assert.equal(result.ok,true);assert.equal(f.counts.paste,1);
  const chunks=f.transfers.filter(item=>item.name==='appendXhsImageTransfer');
  assert.equal(chunks.length,5);assert.ok(chunks.every(item=>item.size<257*1024));
  assert.ok(f.transfers.every(item=>item.size<1024*1024));assert.deepEqual(f.slots(),[]);
  assert.equal(f.evidence().transfer_cleared,true);
});
for(const scenario of [{corruptTransfer:true},{failChunk:true}])test('invalid or failed image transfer never pastes and clears temporary data '+JSON.stringify(scenario),async t=>{
  const f=fixture(t,scenario);await assert.rejects(uploadXhsNativeImageOnce(f.page,f.filename,f.options));
  assert.equal(f.counts.paste,0);assert.equal(f.counts.backspace,0);assert.deepEqual(f.slots(),[]);
  assert.equal(f.evidence().transfer_cleared,true);
});

test('a duplicate arriving during CDN hash reads is reconciled without another paste or upload',async t=>{
 const f=fixture(t,{added:1,lateAfterHash:true});const result=await uploadXhsNativeImageOnce(f.page,f.filename,f.options);
 assert.equal(result.ok,true);assert.equal(result.deduplicated,true);assert.equal(f.counts.paste,1);assert.equal(f.counts.backspace,1);
});

test('pre-submit native failure has explicit zero-submit facts while a used gate stays unknown',()=>{
 const early=normalizeXhsPreSubmitFailure(Object.assign(Error('native upload failed'),{code:'xhs_native_image_upload_timeout'}),false);
 assert.equal(early.status,'failed');assert.equal(early.failure_kind,'native_preparation');assert.equal(early.failure_code,'xhs_native_image_upload_timeout');
 assert.equal(early.submit_count,0);assert.equal(early.submission_uncertain,false);assert.equal(early.no_resubmit,false);
 assert.equal(normalizeXhsPreSubmitFailure(Object.assign(Error('after gate'),{code:'xhs_native_image_upload_timeout'}),true),null);
});
