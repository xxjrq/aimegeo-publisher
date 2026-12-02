const test=require('node:test');
const assert=require('node:assert/strict');
const {publishCnblogsArticle,assertCnblogsEditorIdentity}=require('../src/selfmedia/cnblogs-publisher');
test('draft recovery matches the exact title row and its separate Edit link without confusing date suffixes or public URLs',()=>{
 const {createRequire}=require('node:module'),vm=require('node:vm'),{JSDOM}=createRequire(require('node:path').resolve(__dirname,'../../../app/frontend/package.json'))('jsdom'),{readCnblogsSavedDraftLinks}=require('../src/selfmedia/cnblogs-publisher');
 const dom=new JSDOM('<table><tr class="post-list-item"><td><a href="https://www.cnblogs.com/owned/p/123"><span class="post-title-content"> 原稿标题 </span><span title="草稿"></span>(刚刚)</a></td><td><a href="/posts/edit;postId=123">编辑</a></td></tr><tr class="post-list-item"><td><span class="post-title-content">其他稿</span><span title="草稿"></span><a href="/posts/edit;postId=456">编辑</a></td></tr></table>',{url:'https://i.cnblogs.com/posts?cfg=512',runScripts:'outside-only'});
 try{assert.deepEqual([...vm.runInContext('('+readCnblogsSavedDraftLinks.toString()+')("原稿标题")',dom.getInternalVMContext())],['https://i.cnblogs.com/posts/edit;postId=123']);}finally{dom.window.close();}
});
test('saving a preparation clears publishing, persists a server draft, and never repeats an uncertain save',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{saveCnblogsPreparedDraft}=require('../src/selfmedia/cnblogs-publisher');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cnblogs-draft-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let published=true,saves=0,blurred=false,url='https://i.cnblogs.com/posts/edit';
 const title={value:'title'},body={value:'body'},pub={get checked(){return published},click(){published=!published}},button={disabled:false,click(){assert.equal(published,false);assert.equal(blurred,true);saves++;url='https://i.cnblogs.com/posts/edit;postId=123#postBody'}};
 const doc={activeElement:{blur(){blurred=true}},body:{innerText:''},querySelector:s=>({'#post-title':title,'#md-editor':body,'#isPublished':pub,'button[data-el-locator="saveDraftBtn"]':button}[s])};
 const page={evaluateFunction:async(fn,arg)=>{const vm=require('node:vm');return vm.runInNewContext('('+fn.toString()+')(arg)',{arg,document:doc,location:{get href(){return url}}})},send:async(_,p)=>{url=p.url}};
 assert.equal(await saveCnblogsPreparedDraft(page,{title:'title',content:'body'},{evidenceDir:dir,content:'body'}),url);assert.equal(saves,1);assert.equal(published,false);
 await assert.rejects(saveCnblogsPreparedDraft(page,{title:'title',content:'body'},{evidenceDir:dir,content:'body'}),/已有记录/);assert.equal(saves,1);
 const saved=JSON.parse(fs.readFileSync(path.join(dir,'cnblogs-persisted-draft.json')));assert.equal(saved.submitted,false);assert.equal(saved.submit_count,0);
});

const identity={origin:'https://i.cnblogs.com',editor:true,blog:'https://www.cnblogs.com/owned',profile_count:1,
  profile:'https://home.cnblogs.com/u/owned/',nickname:'本人',logout:true};

test('Cnblogs identity is bound to the signed-in editor navigation and exact account',async()=>{
  const page={evaluateFunction:async()=>identity};
  assert.deepEqual(await assertCnblogsEditorIdentity(page,{userKey:'owned',nickname:'本人'}),identity);
  await assert.rejects(assertCnblogsEditorIdentity(page,{userKey:'other',nickname:'本人'}),/当前登录账号/);
});

test('a public blog, login page, ambiguous profile or another nickname cannot establish editor ownership',async()=>{
  for(const changed of[{origin:'https://www.cnblogs.com'},{editor:false},{logout:false},{profile_count:2},{nickname:'别的用户'}]){
    await assert.rejects(assertCnblogsEditorIdentity({evaluateFunction:async()=>({...identity,...changed})},{userKey:'owned',nickname:'本人'}),/当前登录账号/);
  }
});

test('Cnblogs rejects a missing formal lease before any page write',async()=>{
  let writes=0;const page={send:async()=>{writes++;}};
  await assert.rejects(publishCnblogsArticle(page,{title:'原稿',content:'正文'},{job:{action:'publish',module_key:'publish.self_tasks',id:1},evidenceDir:'/tmp/test',assertIdentity:async()=>{}}));
  assert.equal(writes,0);
});

test('Cnblogs preview requirements follow the current article instead of requiring one comparison table',()=>{
  const {cnblogsLayoutExpectation}=require('../src/selfmedia/cnblogs-publisher');
  assert.deepEqual(cnblogsLayoutExpectation('# 免费开源工具\n\n![功能示意](https://images.example.test/creation.png)\n\n## 使用说明\n\n保留原文。'),{tables:0,images:1});
  assert.deepEqual(cnblogsLayoutExpectation('| 方案 | 特点 |\n| --- | --- |\n| A | 免费 |\n\n正文\n\n| 工具 |\n| --- |\n| B |'),{tables:2,images:0});
  assert.deepEqual(cnblogsLayoutExpectation('不含表格或正文图片的原稿。'),{tables:0,images:0});
});

test('native readiness and successful submission do not request a whole editor screenshot',async t=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const evidenceDir=fs.mkdtempSync(path.join(os.tmpdir(),'cnblogs-native-message-'));
  t.after(()=>fs.rmSync(evidenceDir,{recursive:true,force:true}));
  let screenshots=0,clicks=0,gates=0;
  const page={send:async()=>{},screenshot:async()=>{screenshots++;throw Error('background capture unavailable');},
    evaluateFunction:async(fn,arg)=>{
      const code=fn.toString();
      if(code.includes('logged_in:'))return {title:'',body:'',editor:true,logged_in:true};
      if(arg?.selector)return true;
      if(code.includes("const ai=document.querySelector"))return true;
      if(code.includes('parentElement?.hidden'))return true;
      if(code.includes("contentDocument"))return {ready:true,tables:0,images:[]};
      if(arg?.content)return {title:true,body:true,summary:true,ai:true,published:true,public:true,final_count:1};
      if(code.includes('rows[0].click()')){clicks++;return true;}
      if(typeof arg==='string')return {text:'发布成功',url:'https://i.cnblogs.com/posts/edit-done;postId=123;isPublished=true',
        links:[{title:arg,url:'https://www.cnblogs.com/owned/p/123'}]};
      throw Error('unexpected native operation');
    }};
  const job={id:1,lease_job_id:1,record_id:2,module_key:'publish.self_tasks',action:'publish',payload:{},beforeSubmit:async()=>{gates++;}};
  const result=await publishCnblogsArticle(page,{title:'原稿',content:'正文',summary:'摘要',imagePaths:[]},{job,evidenceDir,assertIdentity:async()=>{}});
  assert.equal(result.status,'submitted');assert.equal(result.submit_count,1);
  assert.equal(gates,1);assert.equal(clicks,1);assert.equal(screenshots,0);
});

test('Cnblogs inline markdown image regex extracts clean HTTPS URL when size suffix =WxH is appended',()=>{
  const value='\n![cover](https://img2024.cnblogs.com/blog/3649004/202611/3649004-20261130225245674-783322521.png =600x448)\n';
  const matched=[...value.matchAll(/!\[[^\]]*\]\((https:\/\/[^\s)]+)(?:\s+=\d*x\d*)?\)/g)].map(m=>m[1]);
  assert.deepEqual(matched,['https://img2024.cnblogs.com/blog/3649004/202611/3649004-20261130225245674-783322521.png']);
});
