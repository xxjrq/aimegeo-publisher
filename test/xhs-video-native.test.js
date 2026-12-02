const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {prepareXhsVideoNativeFields, verifyXhsVideoNativeFields} = require('../src/xhs-video-native');
const {JSDOM} = require('../../../app/frontend/node_modules/jsdom/lib/api.js');

const tags = [{name: 'AI日报', id: '6428e113000000000d03ca75'}];
const state = () => ({url: 'https://creator.xiaohongshu.com/publish/publish?target=video', editor: true,
  description: '原始描述\n#AI日报[话题]#', sourceDescription: '原始描述', tags,
  declaration: '笔记含AI合成内容', cover_key: 'url("https://native/cover-new")', cover_editor: false, blocked: false});
const fields = () => ({title: '已保存标题', description: '原始描述', tags: ['AI日报'], aiGenerated: true, category: ''});
const pageFor = current => ({evaluateFunction: async fn => {
  assert.equal(fn.name, 'inspectXhsVideoNativeFields');
  return current;
}, bridgeCommand: async () => assert.fail('read-only verification must not mutate the native page')});

test('a topic suggestion mentioning identity verification is separate from a real security prompt', () => {
  const {inspectXhsVideoNativeFields} = require('../src/xhs-video-native');
  const {__test: {inspectVideoEditor}} = require('../src/video-publisher');
  const dom = new JSDOM('<div id="creator-editor-topic-container">#claude身份验证</div><div id="security"></div>', {
    url: 'https://creator.xiaohongshu.com/publish/publish?target=video',
    runScripts: 'outside-only',
  });
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
    get() { return this.textContent; },
  });
  try {
    for (const inspect of [inspectXhsVideoNativeFields, inspectVideoEditor]) {
      const read = dom.window.eval(`(${inspect.toString()})`);
      const prompt = dom.window.document.querySelector('#security');
      prompt.textContent = '';
      assert.equal(read().blocked, false);
      prompt.textContent = '请完成验证码';
      assert.equal(read().blocked, true);
    }
  } finally {
    dom.window.close();
  }
});

test('topic selection prefers the exact native spelling over a different topic ending with a nonbreaking space', async () => {
  for (const names of [['#MiniMax', '#MiniMax\u00a0'], ['#MiniMax', '#MiniMax']]) {
    const dom = new JSDOM('<div id="creator-editor-topic-container"></div>', {runScripts: 'outside-only'});
    dom.window.HTMLElement.prototype.getClientRects = () => [{}];
    const container = dom.window.document.querySelector('#creator-editor-topic-container');
    for (const name of names) {
      const item = dom.window.document.createElement('div');item.className = 'item';
      const label = dom.window.document.createElement('span');label.className = 'name';label.textContent = name;
      item.appendChild(label);container.appendChild(item);
    }
    let clicks = 0;
    const current = {...state(), tags: []}, input = {...fields(), tags: ['MiniMax']};
    const page = {
      evaluateFunction: async (fn, ...args) => {
        if (fn.name === 'inspectXhsVideoNativeFields') return current;
        if (fn.name === 'markXhsVideoTopicCandidate') return dom.window.eval(`(${fn.toString()})`)(...args);
        if (['resetXhsVideoTopicDescription', 'focusXhsVideoTopicEnd', 'typeXhsVideoTopic'].includes(fn.name)) return true;
        assert.fail('unexpected native action ' + fn.name);
      },
      bridgeCommand: async (action, {selector}) => {
        assert.equal(action, 'click');
        if (selector === '#topicBtn') return;
        const selected = container.querySelector(selector);assert.ok(selected);
        clicks++;current.tags = [{name: selected.querySelector('.name').textContent.slice(1), id: '63990d880000000001002651'}];
      }
    };
    try {
      const result = await prepareXhsVideoNativeFields(page, input, {pause: async () => {}});
      assert.equal(result.ok, names[1] !== names[0]);
      assert.equal(clicks, names[1] !== names[0] ? 1 : 0);
    } finally {dom.window.close();}
  }
});

test('native verification binds topic identity, factual AI declaration and exact applied cover', async () => {
  const current = state();
  const input = {...fields(), cover: {sha256: 'a'.repeat(64)}};
  const proof = {tags, cover: {sha256: input.cover.sha256, stage: 'complete', loaded_key: current.cover_key}};
  assert.equal((await verifyXhsVideoNativeFields(pageFor(current), input, proof)).ok, true);
  for (const changed of [
    {...current, sourceDescription: '其他描述'},
    {...current, tags: [{name: 'AI日报', id: 'b'.repeat(24)}]},
    {...current, declaration: '添加内容类型声明'},
    {...current, cover_key: 'url("https://native/cover-other")'},
    {...current, cover_editor: true}
  ]) assert.equal((await verifyXhsVideoNativeFields(pageFor(changed), input, proof)).ok, false);
});

test('a selected cover file never satisfies the final native gate', async () => {
  const current = state();
  const input = {...fields(), cover: {sha256: 'a'.repeat(64)}};
  const proof = {tags, cover: {sha256: input.cover.sha256, stage: 'file_selected', loaded_key: current.cover_key}};
  const result = await verifyXhsVideoNativeFields(pageFor(current), input, proof);
  assert.equal(result.ok, false);
  assert.match(result.message, /自定义封面/);
});

test('uncertain previous cover selection resumes without selecting or uploading another file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigeo-xhs-cover-'));
  try {
    const file = path.join(dir, 'cover.png');
    const bytes = Buffer.from('local bound cover fixture');
    fs.writeFileSync(file, bytes);
    const input = {...fields(), cover: {path: file, size: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex')}};
    const previous = {version: 1, tags, cover: {sha256: input.cover.sha256, stage: 'selection_intent',
      before_key: 'url("https://native/cover-old")'}};
    const saved = [];
    const page = pageFor(state());
    const evaluate = page.evaluateFunction;
    page.evaluateFunction = async fn => ['readXhsSelectedCoverHash', 'readXhsNativeUploadedCover'].includes(fn.name) ? null : evaluate(fn);
    const result = await prepareXhsVideoNativeFields(page, input, {previous, save: proof => saved.push(proof)});
    assert.equal(result.ok, false);
    assert.equal(result.proof.cover.stage, 'selection_intent');
    assert.ok(saved.length > 0);
    assert.equal(previous.ai_declaration, undefined, 'caller checkpoint must remain unmodified');
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('verification stops on a different native editor rather than trusting a persisted proof', async () => {
  await assert.rejects(verifyXhsVideoNativeFields(pageFor({...state(), url: 'https://creator.xiaohongshu.com/new/note-manager'}), fields()), /原稿页面/);
});

test('uncertain native cover completion only polls the applied result and never clicks again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigeo-xhs-complete-'));
  try {
    const file = path.join(dir, 'cover.png');
    const bytes = Buffer.from('bound cover completion fixture');
    fs.writeFileSync(file, bytes);
    const input = {...fields(), cover: {path: file, size: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex')}};
    const current = {...state(), cover_key: 'url("https://native/cover-old")'};
    const previous = {version: 1, tags, cover: {sha256: input.cover.sha256, stage: 'complete_intent',
      before_key: current.cover_key, selection: {pixels: Array(1024).fill(0), width: 1080, height: 1440}}};
    const result = await prepareXhsVideoNativeFields(pageFor(current), input, {previous, pause: async () => {}});
    assert.equal(result.ok, false);
    assert.equal(result.proof.cover.stage, 'complete_intent');
    assert.match(result.message, /不会再次应用或上传/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('AI declaration opens with the native keyboard entry and selects the exact factual option', async () => {
  const current={...state(),declaration:'添加内容类型声明'};let open=false,keys=0,clicks=0;
  const page={evaluateFunction:async(fn,part)=>{
    if(fn.name==='inspectXhsVideoNativeFields')return current;
    if(fn.name==='markXhsVideoDeclaration')return part==='select'||open;
    assert.equal(fn.name,'focusXhsVideoDeclaration');return true;
  },pressKey:async key=>{assert.equal(key,'Enter');keys++;open=true;},bridgeCommand:async(action,{selector})=>{
    assert.equal(action,'click');assert.equal(selector,'[data-aigeo-xhs-ai-option="true"]');clicks++;current.declaration='笔记含AI合成内容';
  }};
  const result=await prepareXhsVideoNativeFields(page,fields(),{pause:async()=>{}});
  assert.equal(result.ok,true);assert.equal(keys,1);assert.equal(clicks,1);
});

test('closing transparent native cover shell is not an active editor; visible or nonclosing shells remain active', () => {
  const {inspectXhsVideoNativeFields}=require('../src/xhs-video-native');
  const dom=new JSDOM('<div class="tiptap ProseMirror" contenteditable="true"><p>原始描述</p></div><div class="d-modal-mask portal-fade-leave-active" style="opacity:0"><div class="main-cover-editor-modal"></div></div>',{runScripts:'outside-only'});
  dom.window.HTMLElement.prototype.getClientRects=()=>[{}];
  try {
    const inspect=dom.window.eval(`(${inspectXhsVideoNativeFields.toString()})`);
    assert.equal(inspect().cover_editor,false);
    dom.window.document.querySelector('.d-modal-mask').style.opacity='1';assert.equal(inspect().cover_editor,true);
    dom.window.document.querySelector('.d-modal-mask').style.opacity='0';dom.window.document.querySelector('.d-modal-mask').classList.remove('portal-fade-leave-active');assert.equal(inspect().cover_editor,true);
  }finally{dom.window.close();}
});

test('native cover upload waits for the asynchronously loaded original image without uploading twice', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aigeo-xhs-settle-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'cover.png'),bytes=Buffer.from('original cover fixture');fs.writeFileSync(file,bytes);
  const input={...fields(),cover:{path:file,size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}};
  let uploads=0,reads=0;
  const current={...state(),cover_editor:true,cover_editor_ready:true};
  const page={evaluateFunction:async fn=>{
    if(fn.name==='inspectXhsVideoNativeFields')return current;
    if(fn.name==='dismissXhsVideoCoverGuide')return true;
    if(fn.name==='markXhsVideoCoverControl')return 'open';
    if(fn.name==='readXhsSelectedCoverHash')return null;
    if(fn.name==='readXhsNativeUploadedCover')return ++reads<3?null:{source:'native_uploaded_image',sha256:input.cover.sha256,size:bytes.length,width:1080,height:1440,pixels:Array(1024).fill(0),pixel_version:2};
    if(fn.name==='selectXhsUploadedCover'||fn.name==='ensureXhsVideoCoverEditMode')return true;
    if(fn.name==='configureXhsVideoCoverAspect')return false;
    assert.fail('unexpected action '+fn.name);
  },bridgeCommand:async action=>{assert.equal(action,'upload');uploads++;}};
  const result=await prepareXhsVideoNativeFields(page,input,{pause:async()=>{}});
  assert.equal(uploads,1);assert.equal(reads,3);assert.equal(result.proof.cover.stage,'file_selected');
});

test('applied native cover field ends normal preparation without another CDN pixel fetch or completion click', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aigeo-xhs-applied-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'cover.png'),bytes=Buffer.from('original accepted image');fs.writeFileSync(file,bytes);
  const input={...fields(),cover:{path:file,size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}};
  const current={...state(),cover_key:'url("https://ros-preview.xhscdn.com/spectrum/current")'};
  const previous={tags,cover:{stage:'complete_intent',sha256:input.cover.sha256,before_key:'url("https://ros-preview.xhscdn.com/spectrum/previous")',selection:{source:'native_uploaded_image',sha256:input.cover.sha256,size:bytes.length}}};
  const result=await prepareXhsVideoNativeFields(pageFor(current),input,{previous,pause:async()=>{}});
  assert.equal(result.ok,true);assert.equal(result.proof.cover.stage,'complete');
  assert.equal(result.proof.cover.applied.verification,'native_applied_cover_field_after_exact_source_upload');
});

test('saved-cover upload is ready while native completion is disabled waiting for the first image', () => {
  const {inspectXhsVideoNativeFields}=require('../src/xhs-video-native');
  const dom=new JSDOM('<div class="tiptap ProseMirror" contenteditable="true"></div><div class="main-cover-editor-modal"><input type="file" aria-label="上传封面图片"><canvas id="zeusGL" width="1431" height="1011"></canvas><button class="mojito-button" disabled>完成</button><span>视频加载中，可上传图片或加载完成后选取视频帧</span></div>',{runScripts:'outside-only'});
  dom.window.HTMLElement.prototype.getClientRects=()=>[{}];
  Object.defineProperty(dom.window.HTMLElement.prototype,'innerText',{get(){return this.textContent}});
  try {const inspect=dom.window.eval(`(${inspectXhsVideoNativeFields.toString()})`);assert.equal(inspect().cover_editor_ready,true);
    dom.window.document.querySelector('canvas').width=0;assert.equal(inspect().cover_editor_ready,false);
  }finally{dom.window.close();}
});
