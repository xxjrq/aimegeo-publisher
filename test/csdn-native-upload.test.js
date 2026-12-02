const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {createRequire} = require('node:module');
const {JSDOM} = createRequire(require('node:path').resolve(__dirname, '../../../app/frontend/package.json'))('jsdom');
const {__test} = require('../src/publish-service');
const markdown = '开始核验原稿。\n\n### 一、保存原稿\n\n保留准确正文。\n\n### 二、公开核验\n\n不能重复投稿。';
const resetMessage = 'File selection changed: expected 1 files, selected 0';
function nativeDocument(html) {
  const dom = new JSDOM(html, {runScripts: 'outside-only'});
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({x: 0, y: 0, width: 200, height: 150});
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  return {dom, page: {evaluateFunction: async (fn, ...args) => vm.runInContext(
    `(${fn.toString()})(...${JSON.stringify(args)})`, dom.getInternalVMContext())}};
}
const logoSource = 'https://raw.githubusercontent.com/xxjrq/selfmedia-interview-question-pack-cn/691cbb5e424c2cd2075728f2ce7e88e161bd4bde/icon-512.png';
const logoBody = `${markdown}\n\n![项目官方Logo](${logoSource})`;
const sourceSHA = 'bf6ebc4e02385910149c0e086502cd2b21a6064c8ec39e0dd6eef863155fa50c';
function imagePayload(content = logoBody) {
  return {source_article_id: 1673, production_contract: {version: 'geo100-v1', project_slug: 'selfmedia-interview-question-pack-cn',
    source_article_id: 1673, source_head: '691cbb5e424c2cd2075728f2ce7e88e161bd4bde', logo_sha256: sourceSHA,
    body_sha256: crypto.createHash('sha256').update(content).digest('hex')},
    image_assets: [{role: 'cover'}, {role: 'official_project_logo', sha256: sourceSHA, source: logoSource}]};
}
function bodyImageFixture({inside = '', outside = ''} = {}) {
  const {dom, page} = nativeDocument(`<input class="article-bar__title--input" value="原稿标题"><pre class="editor__inner"></pre>
    ${outside}<div class="layout__panel--preview"><div class="preview"><div class="preview__inner-1">
    <div class="preview__inner-2 markdown_views prism-atom-one-dark">${inside}</div></div></div></div>`);
  dom.window.document.querySelector('pre').textContent = logoBody;
  const expectation = __test.buildCsdnBodyImageExpectation(imagePayload(), logoBody);
  return {dom, page, expectation, read: () => __test.captureCsdnMarkdownState(page, logoBody, '原稿标题', expectation),
    load: (selector = 'img', {complete = true, width = 512, height = 512, currentSrc} = {}) => {
      const img = dom.window.document.querySelector(selector);
      Object.defineProperties(img, {complete: {configurable: true, value: complete}, naturalWidth: {configurable: true, value: width},
        naturalHeight: {configurable: true, value: height}, ...(currentSrc !== undefined ? {currentSrc: {configurable: true, value: currentSrc}} : {})});
    }};
}
test('series body image expectation binds the saved body, official asset hash and fixed project commit', () => {
  assert.equal(__test.buildCsdnBodyImageExpectation({}, logoBody), null);
  const expected = __test.buildCsdnBodyImageExpectation(imagePayload(), logoBody);
  assert.equal(expected.source_url, logoSource);assert.equal(expected.sha256, sourceSHA);
  for (const mutate of [p => {p.source_article_id = 1674;}, p => {p.image_assets[1].sha256 = '0'.repeat(64);},
    p => {p.image_assets[1].source = logoSource.replace('691cbb5e424c2cd2075728f2ce7e88e161bd4bde', 'main');},
    p => {p.production_logo_source = 'https://other.example/logo.png';}]) {
    const p = imagePayload();mutate(p);assert.throws(() => __test.buildCsdnBodyImageExpectation(p, logoBody), /生产合同/);
  }
  assert.throws(() => __test.buildCsdnBodyImageExpectation(imagePayload(), `${logoBody}\n更改原文`), /生产合同/);
  const codeOnly = `${markdown}\n\n\`\`\`markdown\n![仅为代码](${logoSource})\n\`\`\``;
  assert.throws(() => __test.buildCsdnBodyImageExpectation(imagePayload(codeOnly), codeOnly), /Markdown 正文未引用/);
});
test('native series preview accepts the loaded original and only an explicitly mapped native transfer', async () => {
  for (const {src, attrs, match} of [
    {src: logoSource, attrs: '', match: 'original_url'},
    {src: 'https://i-blog.csdnimg.cn/direct/project.png', attrs: `data-original-src="${logoSource}"`, match: 'explicit_original_source'}
  ]) {
    const f = bodyImageFixture({inside: `<img src="${src}" ${attrs}>`});
    try {
      f.load();const result = await f.read();assert.equal(result.ok, true);
      const proof = result.body_image_evidence;assert.equal(proof.verified, true);assert.equal(proof.images[0].match, match);
      assert.equal(proof.expected[0].sha256, sourceSHA);assert.equal(proof.images[0].natural_width, 512);
      assert.equal(proof.images[0].sha256, undefined); // No remote byte-hash claim.
    } finally {f.dom.window.close();}
  }
});
test('native image gate rejects missing, unloaded, mismatched, placeholder and non-body avatar images', async () => {
  const cases = [
    {inside: '', reason: 'image_missing'},
    {inside: `<img src="${logoSource}">`, load: {complete: false, width: 0, height: 0}, reason: 'image_not_loaded'},
    {inside: `<img src="${logoSource}">`, load: {width: 0}, reason: 'image_not_loaded'},
    {inside: `<img src="${logoSource}">`, load: {width: 1, height: 1}, reason: 'image_dimensions_mismatch'},
    {inside: `<img src="${logoSource}">`, load: {width: 512, height: 100}, reason: 'image_dimensions_mismatch'},
    {inside: `<img src="https://i-blog.csdnimg.cn/direct/project.png" data-original-src="${logoSource}">`,
      load: {width: 320, height: 320}, reason: 'image_dimensions_mismatch'},
    {inside: '<img src="https://i-blog.csdnimg.cn/unrelated.png">', reason: 'image_source_mismatch'},
    {inside: `<img src="https://i-blog.csdnimg.cn/placeholder.png" data-original-src="${logoSource}">`, reason: 'image_source_mismatch'},
    {inside: `<img src="https://other.example/project.png" data-original-src="${logoSource}">`, reason: 'image_source_mismatch'},
    {inside: `<img src="${logoSource}">`, load: {currentSrc: 'https://i-blog.csdnimg.cn/another-selected-source.png'}, reason: 'image_source_mismatch'},
    {inside: `<img src="${logoSource}">`, load: {currentSrc: 'data:image/png;base64,placeholder'}, reason: 'image_source_mismatch'},
    {outside: `<div class="avatar-box"><img src="${logoSource}"></div>`, reason: 'image_missing'}
  ];
  for (const spec of cases) {
    const f = bodyImageFixture(spec);
    try {
      if (f.dom.window.document.querySelector('img')) f.load('img', spec.load);
      const result = await f.read();assert.equal(result.bodyMatched, true);assert.equal(result.ok, false);
      assert.equal(result.body_image_evidence.reason, spec.reason);assert.equal(result.body_image_evidence.verified, false);
    } finally {f.dom.window.close();}
  }
  const f = bodyImageFixture({inside: `<img src="${logoSource}">`});
  try {
    f.load();f.dom.window.document.querySelector('.layout__panel--preview').remove();
    assert.equal((await f.read()).body_image_evidence.reason, 'preview_missing');
  } finally {f.dom.window.close();}
});
test('native Markdown readback verifies complete text and restored title, allowing only display blank lines', async () => {
  const {dom, page} = nativeDocument('<input class="article-bar__title--input" value="原稿标题"><pre class="editor__inner"></pre>');
  dom.window.document.querySelector('pre').textContent = markdown.replace(/\n\n/g, '\n\n\n') + '\n';
  let result = await __test.captureCsdnMarkdownState(page, markdown, '原稿标题');
  assert.equal(result.ok, true);assert.equal(result.bodyMatched, true);assert.equal(result.titleMatched, true);
  dom.window.document.querySelector('pre').textContent = markdown.replace('不能重复投稿', '可以重复投稿');
  result = await __test.captureCsdnMarkdownState(page, markdown, '原稿标题');
  assert.equal(result.ok, false);assert.equal(result.bodyMatched, false);
  dom.window.document.querySelector('pre').textContent = markdown;
  dom.window.document.querySelector('input').value = '导入文件名';
  result = await __test.captureCsdnMarkdownState(page, markdown, '原稿标题');
  assert.equal(result.ok, false);assert.equal(result.titleMatched, false);dom.window.close();
});
function importFixture(state, error = new Error(resetMessage)) {
  let uploads = 0;let reads = 0;
  const page = {uploadFiles: async () => {uploads++;if (error) throw error;}};
  const context = vm.createContext({sleep: async () => {}, captureCsdnMarkdownState: async () => {reads++;return state;}});
  const run = vm.runInContext(`(${__test.importCsdnMarkdownOnce.toString()})`, context);
  return {run: () => run(page, '/private/original.md', markdown), counts: () => ({uploads, reads})};
}
test('consumed Markdown input requires full native body proof and never uploads twice', async () => {
  const fixture = importFixture({ok: true, bodyMatched: true});
  assert.equal((await fixture.run()).fileInputReset, true);assert.deepEqual(fixture.counts(), {uploads: 1, reads: 1});
  for (const state of [{ok: true}, {ok: true, bodyMatched: false}, {ok: false, bodyMatched: true}]) {
    const failure = importFixture(state);await assert.rejects(failure.run(), {message: resetMessage});assert.equal(failure.counts().uploads, 1);
  }
});
test('generic upload or transport failures are never swallowed or replayed', async () => {
  for (const message of ['Browser connection closed', 'File selection changed: expected 1 files, selected 2']) {
    const fixture = importFixture({ok: true, bodyMatched: true}, new Error(message));
    await assert.rejects(fixture.run(), {message});assert.deepEqual(fixture.counts(), {uploads: 1, reads: 0});
  }
});
function coverFixture({reset = false, loaded = true, unchanged = false, ambiguous = false} = {}) {
  const {dom, page} = nativeDocument(`<input id="feedback" type="file" accept="image/*"><div class="modal">发布文章
    <div class="el-upload"><input id="native-cover" type="file" accept=".png,.jpg,.jpeg,.gif"></div>
    ${ambiguous ? '<input type="file" accept="image/*">' : ''}<img class="preview" src="https://i-blog.csdnimg.cn/old.png"></div>`);
  const img = dom.window.document.querySelector('img');
  Object.defineProperties(img, {complete: {get: () => loaded}, naturalWidth: {get: () => loaded ? 356 : 0}, naturalHeight: {get: () => loaded ? 200 : 0}});
  const uploads = [];
  page.uploadFiles = async (files, selector) => {
    uploads.push(selector);assert.equal(dom.window.document.querySelector(selector).id, 'native-cover');
    if (!unchanged) img.src = 'https://i-blog.csdnimg.cn/new-native-cover.png';
    if (reset) throw new Error(resetMessage);
  };
  const context = vm.createContext({fs: {existsSync: () => true}, sleep: async () => {},
    confirmCsdnCoverCrop: async () => false, closeCsdnCoverCropIfOpen: async () => false, selectCsdnUploadedCoverThumbnail: async () => false});
  const run = vm.runInContext(`(${__test.ensureCsdnPublishModalCover.toString()})`, context);
  return {run: () => run(page, '/private/cover.png', true), uploads, dom, page};
}
test('cover selection is scoped to native modal and excludes hidden feedback attachment input', async () => {
  const fixture = coverFixture({reset: true});
  try {
    const result = await fixture.run();assert.equal(result.ok, true);assert.equal(result.fileInputReset, true);
    assert.equal(result.width, 356);assert.equal(fixture.uploads.length, 1);
    assert.equal(fixture.dom.window.document.querySelector('#feedback').hasAttribute('data-aigeo-cover-token'), false);
  } finally {fixture.dom.window.close();}
});
test('reset cover input rejects stale, broken or ambiguous native images', async () => {
  for (const options of [{reset: true, unchanged: true}, {reset: true, loaded: false}]) {
    const fixture = coverFixture(options);
    try {await assert.rejects(fixture.run(), {message: resetMessage});assert.equal(fixture.uploads.length, 1);}
    finally {fixture.dom.window.close();}
  }
  const fixture = coverFixture({ambiguous: true});
  try {assert.equal((await fixture.run()).ok, false);assert.equal(fixture.uploads.length, 0);}
  finally {fixture.dom.window.close();}
});

function confirmFixture() {
  const {dom, page} = nativeDocument(`<input class="article-bar__title--input" value="原稿标题"><div class="modal">
    <div class="publish-article-modal__header"><h3>发布文章</h3></div>
    <div class="mark_selection" typename="tags"><div class="mark_selection_title_el_tag">
    <span class="mark_selection_box_el_tag">文章发布</span><span class="mark_selection_box_el_tag">公开核验</span></div>
    <div class="mark_selection_box" style="display:none"><input placeholder="请输入文字搜索"><button class="modal__close-button" aria-label="关闭"></button></div></div>
    <img class="preview" src="https://i-blog.csdnimg.cn/verified.png">
    <div class="modal__button-bar publish-article-modal__footer"><button>取消</button><button>保存为草稿</button><button>定时发布</button>
    <button id="final" class="button btn-b-red ml16"><span>发布文章</span></button></div></div>`);
  const doc = dom.window.document, img = doc.querySelector('img'), button = doc.querySelector('#final');
  Object.defineProperties(img, {complete: {value: true}, naturalWidth: {value: 356}, naturalHeight: {value: 200}});
  doc.elementFromPoint = () => button.querySelector('span');
  return {dom, page, doc, button, run: () => __test.locateCsdnPublishConfirm(page, '原稿标题', ['文章发布', '公开核验'], 'https://i-blog.csdnimg.cn/verified.png')};
}

test('final CSDN locator selects unique native footer button and rejects header, overlays or duplicates', async () => {
  const fixture = confirmFixture();
  try {
    let clicks = 0;fixture.doc.addEventListener('click', () => clicks++);
    const result = await fixture.run();assert.equal(result.nativeButton, true);assert.equal(result.button, true);assert.equal(clicks, 0);
    fixture.doc.elementFromPoint = () => fixture.doc.querySelector('.publish-article-modal__header');
    assert.equal((await fixture.run()).button, false);
    fixture.doc.elementFromPoint = () => fixture.button;
    fixture.button.parentElement.append(fixture.button.cloneNode(true));
    assert.equal((await fixture.run()).button, false);
  } finally {fixture.dom.window.close();}
});

test('tag picker closes only its scoped native close control and verifies closure before submission', async () => {
  const {closeCsdnTagPicker} = require('../src/selfmedia/csdn-tags');
  const fixture = confirmFixture();
  try {
    const popup = fixture.doc.querySelector('.mark_selection_box');popup.style.display = '';
    popup.getBoundingClientRect = () => ({width: popup.style.display === 'none' ? 0 : 200, height: 100});
    assert.equal((await fixture.run()).button, false);
    let closes = 0, submissions = 0;
    fixture.button.addEventListener('click', () => submissions++);
    popup.querySelector('button').addEventListener('click', () => {closes++;popup.style.display = 'none';});
    await closeCsdnTagPicker(fixture.page);
    assert.equal(closes, 1);assert.equal(submissions, 0);assert.equal((await fixture.run()).button, true);
    popup.style.display = '';popup.querySelector('button').remove();
    await assert.rejects(closeCsdnTagPicker(fixture.page), /标签浮层无法关闭/);
    assert.equal(submissions, 0);
  } finally {fixture.dom.window.close();}
});

test('final native gate blocks changed title, tags, cover or disabled submit button', async () => {
  for (const mutate of [
    f => {f.doc.querySelector('input').value = '另一篇文章';},
    f => {f.doc.querySelector('.mark_selection_box_el_tag').textContent = '无关标签';},
    f => {f.doc.querySelector('img').src = 'https://i-blog.csdnimg.cn/other.png';},
    f => {f.button.disabled = true;}
  ]) {
    const fixture = confirmFixture();
    try {mutate(fixture);assert.equal((await fixture.run()).button, false);}
    finally {fixture.dom.window.close();}
  }
});

test('final native gate requires the requested creation declaration to remain selected', async () => {
  const f = confirmFixture(), label = '部分内容由AI辅助生成';
  try {
    const row = f.doc.createElement('div');row.className = 'form-entry';
    row.innerHTML = '<label class="form-entry__label">创作声明</label><div class="el-select"><input readonly value="无声明"></div>';
    f.doc.querySelector('.modal').append(row);
    const run = () => __test.locateCsdnPublishConfirm(f.page, '原稿标题', ['文章发布', '公开核验'], 'https://i-blog.csdnimg.cn/verified.png', label);
    assert.equal((await run()).button, false);
    row.querySelector('input').value = label;assert.equal((await run()).button, true);
    row.querySelector('input').value = '无声明';assert.equal((await run()).button, false);
  } finally {f.dom.window.close();}
});

test('CSDN final gate reads selected visible tag chips, excluding hidden recommendations and another field',async()=>{
 const f=confirmFixture();try{
  const hidden=f.doc.createElement('span');hidden.className='mark_selection_box_el_tag';hidden.textContent='旧推荐';hidden.style.display='none';f.doc.querySelector('.modal').append(hidden);
  const other=f.doc.createElement('span');other.className='mark_selection_box_el_tag';other.textContent='其他字段';f.doc.querySelector('.modal').append(other);
  assert.equal((await f.run()).button,true);
 }finally{f.dom.window.close()}
});
test('an open CSDN crop with a loaded source and generated preview can confirm during its pending entry animation',async()=>{
 const {dom,page}=nativeDocument('<div class="vue-image-crop-upload"><div class="vicp-wrap" style="transform:scale(0)"><img class="vicp-img"><canvas width="356" height="200"></canvas><div class="vicp-operate-btn">确认上传</div></div></div>');
 try{const doc=dom.window.document,img=doc.querySelector('img'),button=doc.querySelector('.vicp-operate-btn');Object.defineProperties(img,{complete:{value:true},naturalWidth:{value:2730}});button.getBoundingClientRect=()=>({width:0,height:0});let confirms=0;button.onclick=()=>confirms++;
  assert.equal(await __test.confirmCsdnCoverCrop(page),true);assert.equal(confirms,1);
  doc.querySelector('canvas').width=0;assert.equal(await __test.confirmCsdnCoverCrop(page),false);assert.equal(confirms,1);
 }finally{dom.window.close()}
});

test('a file selection ACK alone cannot accept CSDN retaining the old cover',async()=>{
 const f=coverFixture({unchanged:true,reset:false});try{await assert.rejects(f.run(),/新选封面未完成原生确认/);assert.equal(f.uploads.length,1)}finally{f.dom.window.close()}
});

test('a loaded body-image candidate is never accepted as the selected CSDN cover',async()=>{
 const f=coverFixture();try{const doc=f.dom.window.document;doc.querySelector('img.preview').src='';const candidate=doc.createElement('img');candidate.className='select-cover';candidate.src='https://i-blog.csdnimg.cn/body.png';Object.defineProperties(candidate,{complete:{value:true},naturalWidth:{value:2730},naturalHeight:{value:1536}});doc.querySelector('.modal').append(candidate);const result=await f.run();assert.equal(f.uploads.length,1);assert.equal(result.src,'https://i-blog.csdnimg.cn/new-native-cover.png');}finally{f.dom.window.close()}
});
test('only an explicit no-chooser response with untouched cover input allows its first file assignment',async()=>{
 for(const message of ['Upload button did not open a file chooser','Command timed out after 10000ms']){
  const f=coverFixture();try{
   const doc=f.dom.window.document;doc.querySelector('img.preview').src='';const button=doc.createElement('button');button.className='upload-img-box';doc.querySelector('.modal').append(button);let chooserCalls=0;
   f.page.bridgeCommand=async()=>{chooserCalls++;throw Error(message)};
   if(message.startsWith('Upload button'))assert.equal((await f.run()).ok,true);else await assert.rejects(f.run(),{message});
   assert.equal(chooserCalls,1);assert.equal(f.uploads.length,message.startsWith('Upload button')?1:0);
  }finally{f.dom.window.close()}
 }
 const f=coverFixture();try{const doc=f.dom.window.document,button=doc.createElement('button');button.className='upload-img-box';doc.querySelector('.modal').append(button);f.page.bridgeCommand=async()=>{throw Error('Upload button did not open a file chooser')};await assert.rejects(f.run(),/did not open/);assert.equal(f.uploads.length,0)}finally{f.dom.window.close()}
 const reset=coverFixture({reset:true});try{const doc=reset.dom.window.document;doc.querySelector('img.preview').src='';const button=doc.createElement('button');button.className='upload-img-box';doc.querySelector('.modal').append(button);reset.page.bridgeCommand=async()=>{throw Error('Upload button did not open a file chooser')};assert.equal((await reset.run()).fileInputReset,true);assert.equal(reset.uploads.length,1)}finally{reset.dom.window.close()}
});
