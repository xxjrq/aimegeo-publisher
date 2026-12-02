const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),crypto=require('node:crypto');
const {pasteJuejinInlineOnce,isJuejinSingleInlineDraft}=require('../src/selfmedia/juejin-publisher'),{armPublicationRehearsal}=require('../src/selfmedia/publication-rehearsal');
test('Bytemd leading blank lines do not hide its single native uploaded image',()=>{
 assert.equal(isJuejinSingleInlineDraft('\n![inline.png](https://images.example/file.png?policy=abc)\n'),true);
 for(const body of ['', '其它正文\n![image](https://images.example/a.png)', '![a](https://images.example/a.png)\n![b](https://images.example/b.png)'])assert.equal(isJuejinSingleInlineDraft(body),false);
});
test('one native image paste preserves source bytes and cannot replay or target an edited body',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'juejin-inline-')),filename=path.join(dir,'inline.png'),bytes=Buffer.from('original-png-test-bytes'),sha=crypto.createHash('sha256').update(bytes).digest('hex');fs.writeFileSync(filename,bytes);
 let pastes=0,body='';const editor={getValue:()=>body,focus:()=>{},getInputField:()=>({dispatchEvent:e=>{assert.equal(e.type,'paste');assert.equal(e.clipboardData.files.length,1);pastes++;}})};
 class DataTransfer{constructor(){this.files=[];this.items={add:file=>this.files.push(file)};}}
 class ClipboardEvent{constructor(type,options){this.type=type;Object.assign(this,options)}}
 const context=vm.createContext({crypto:crypto.webcrypto,atob,Uint8Array,File,DataTransfer,ClipboardEvent,document:{querySelector:()=>({CodeMirror:editor}),querySelectorAll:()=>[]}});context.window=context;
 const page={evaluateFunction:async(fn,arg)=>vm.runInContext(`(${fn.toString()})(${JSON.stringify(arg)})`,context)},gate=armPublicationRehearsal({record_id:12,action:'rehearse',payload:{source_article_id:7}});
 try{
  await pasteJuejinInlineOnce(page,{path:filename,sha256:sha},{job:gate.job,evidenceDir:dir});assert.equal(pastes,1);assert.deepEqual(fs.readFileSync(filename),bytes);
  await assert.rejects(pasteJuejinInlineOnce(page,{path:filename,sha256:sha},{job:gate.job,evidenceDir:dir}),{code:'EEXIST'});assert.equal(pastes,1);
  const changed=path.join(dir,'changed');fs.mkdirSync(changed);body='用户已有正文';await assert.rejects(pasteJuejinInlineOnce(page,{path:filename,sha256:sha},{job:gate.job,evidenceDir:changed}),/empty_body_changed/);assert.equal(pastes,1);assert.equal(body,'用户已有正文');
  await assert.rejects(pasteJuejinInlineOnce(page,{path:filename,sha256:'changed'},{job:gate.job,evidenceDir:dir}),/inline_changed/);assert.equal(pastes,1);
 }finally{fs.rmSync(dir,{recursive:true})}
});
