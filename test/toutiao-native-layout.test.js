const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');
const { JSDOM } = createRequire(require('node:path').resolve(__dirname, '../../../app/frontend/package.json'))('jsdom');
const { buildToutiaoLayoutExpression, evaluateToutiaoLayout, captureToutiaoLayout, requireToutiaoLayoutBeforeSubmit } = require('../src/selfmedia/toutiao-layout');
const { __test } = require('../src/publish-service');
test('public prepared Toutiao continuation refuses absent submit guard before any native action',async()=>{
  const {PublishService}=require('../src/publish-service');let actions=0;
  const page={evaluateFunction:async()=>{actions++;throw Error('must not run')}};
  await assert.rejects(new PublishService().resumePreparedToutiaoArticle({page}),/续接绑定/);assert.equal(actions,0);
});
test('prepared Toutiao image completion cannot write without a valid original-draft guard',async()=>{
 const {PublishService}=require('../src/publish-service');let actions=0
 await assert.rejects(new PublishService().completePreparedToutiaoImage({page:{evaluateFunction:async()=>actions++}}),/缺图续接绑定/)
 assert.equal(actions,0)
})

test('Toutiao native code maps one exact program and rejects a stale hidden copy', () => {
  const {snapshotNativeBlocks}=require('../src/selfmedia/native-layout-blocks');
  const dom=new JSDOM('<article><div code_block="true" contenteditable="false"><templ><pre><code>curl example\n  -X POST</code></pre></templ><mask><div class="CodeMirror-measure"><pre>xxxxxxxxxx</pre></div><div class="CodeMirror-code"><pre class="CodeMirror-line">curl example</pre><pre class="CodeMirror-line">  -X POST</pre></div></mask></div></article>');
  const root=dom.window.document.querySelector('article');
  assert.deepEqual(snapshotNativeBlocks(root).blocks,[{type:'code',text:'curl example\n  -X POST'}]);
  assert.deepEqual(snapshotNativeBlocks(root).unsupported,[]);
  root.querySelector('.CodeMirror-line').textContent='wrong program';
  assert.deepEqual(snapshotNativeBlocks(root).unsupported,['native_code_render_mismatch']);
  dom.window.close();
});

test('Toutiao image upload confirmation waits for a slow native upload but stops at its deadline', async () => {
  let now = 0;
  let checks = 0;
  const waited = [];
  const confirm = async () => ++checks === 3;
  const wait = async ms => { waited.push(ms); now += ms; };
  assert.equal(await __test.waitForImageUploadDialog({}, 'toutiao', { timeoutMs: 3000, intervalMs: 1000,
    confirm, wait, now: () => now }), true);
  assert.deepEqual(waited, [1000, 1000]);
  now = 0;
  checks = 0;
  assert.equal(await __test.waitForImageUploadDialog({}, 'toutiao', { timeoutMs: 2000, intervalMs: 1000,
    confirm: async () => { checks++; return false; }, wait, now: () => now }), false);
  assert.equal(checks, 3);
});

test('Toutiao skips a repeat upload confirmation only when the native adapter observed insertion and dialog closure', () => {
  assert.equal(__test.shouldSkipToutiaoUploadConfirmation('toutiao', { already_inserted: true }), true);
  assert.equal(__test.shouldSkipToutiaoUploadConfirmation('toutiao', { already_inserted: false }), false);
  assert.equal(__test.shouldSkipToutiaoUploadConfirmation('toutiao', { completed: true, state: { body_image_count: 1 } }), false);
  assert.equal(__test.shouldSkipToutiaoUploadConfirmation('bilibili', { already_inserted: true }), false);
});

function pendingUploadFixture({readyAt = 1500, failWith, confirmError, owned = true} = {}) {
  const evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'toutiao-upload-evidence-'));
  const file = path.join(evidenceDir, 'private-original-logo.png');
  fs.writeFileSync(file, 'fixed test image bytes');
  let time = 0, inserted = false;
  const counts = {attach: 0, confirm: 0, select: 0, restore: 0};
  const error = failWith || Object.assign(new Error('File selection changed: expected 1 files, selected 0'), {bridgeAction: 'upload'});
  const page = {tabId: 7, control: {ownedTabIds: new Set(owned ? [7] : [])},
    bridgeCommand: async (action, args) => {
      assert.equal(action, 'upload');assert.deepEqual(args.files, [file]);counts.attach++;throw error;
    }};
  const options = {allowSelectTaskTab: true, evidenceDir, timeoutMs: 4000, selectAfterMs: 500,
    now: () => time, wait: async ms => {time += ms;},
    readState: async () => ({dialog_visible: !inserted, uploaded_count: inserted ? null : time >= readyAt ? 1 : 0,
      progress_visible: !inserted && time < readyAt, native_failure: false,
      body_image_count: inserted ? 1 : 0, loaded_body_images: inserted ? 1 : 0}),
    selectTaskTab: async (target, args) => {
      assert.equal(target, page);assert.deepEqual(args, {focus: false});counts.select++;
      return {restore: async () => {counts.restore++;return {restored: true};}};
    },
    confirm: async target => {
      counts.confirm++;target.__toutiaoNativeConfirmationAttempted = true;
      if (confirmError) throw confirmError;
      inserted = true;return true;
    }};
  return {page, options, counts, file, error, evidence: () => JSON.parse(fs.readFileSync(path.join(evidenceDir, 'toutiao-body-upload.json'), 'utf8')),
    cleanup: () => fs.rmSync(evidenceDir, {recursive: true, force: true})};
}

test('consumed Toutiao input waits for the same native upload and inserts once, with focus restored and real error evidence', async () => {
  const f = pendingUploadFixture();
  try {
    const result = await __test.uploadToutiaoBodyImagesOnce(f.page, [f.file], 'input[type="file"][data-aigeo-upload-token="private-runtime-token"]', f.options);
    assert.equal(result.ok, true);assert.equal(result.native_upload_verified, true);
    assert.deepEqual(f.counts, {attach: 1, confirm: 1, select: 1, restore: 1});
    const evidence = f.evidence();
    assert.equal(evidence.attachment_error.message, f.error.message);
    assert.equal(evidence.phase, 'complete');assert.equal(evidence.attach_calls, 1);
    assert.equal(evidence.focus_requested, false);assert.equal(evidence.focus_restored, true);
    assert.equal(evidence.targets[0].sha256, crypto.createHash('sha256').update(fs.readFileSync(f.file)).digest('hex'));
    assert.equal(evidence.last_state.body_image_count, 1);
    assert.equal(JSON.stringify(evidence).includes('private-runtime-token'), false);
    assert.equal(JSON.stringify(evidence).includes(f.file), false);
  } finally {f.cleanup();}
});

test('pending Toutiao upload times out before confirmation without a second attachment, preserving the original error', async () => {
  const f = pendingUploadFixture({readyAt: Infinity});
  try {
    await assert.rejects(__test.uploadToutiaoBodyImagesOnce(f.page, [f.file], 'input[type=file]', {...f.options, timeoutMs: 1500}),
      error => error.code === 'toutiao_native_upload_timeout' && error.toutiaoUploadEvidenceSaved === true);
    assert.deepEqual(f.counts, {attach: 1, confirm: 0, select: 1, restore: 1});
    const evidence = f.evidence();
    assert.equal(evidence.success, false);assert.equal(evidence.phase, 'await_upload');
    assert.equal(evidence.failure.code, 'toutiao_native_upload_timeout');
    assert.equal(evidence.attachment_error.message, f.error.message);
    assert.equal(evidence.last_state.progress_visible, true);
  } finally {f.cleanup();}
});

test('a fast-ready native upload selects only its task tab before native confirmation and restores it', async () => {
  const f = pendingUploadFixture({readyAt: 0});
  try {
    assert.equal((await __test.uploadToutiaoBodyImagesOnce(f.page, [f.file], 'input[type=file]', f.options)).ok, true);
    assert.deepEqual(f.counts, {attach: 1, confirm: 1, select: 1, restore: 1});
    assert.equal(f.evidence().task_tab_selection_reason, 'native_image_confirmation');
  } finally {f.cleanup();}
});

test('a body image already inserted by native upload needs no task-tab selection or confirmation', async () => {
  const f = pendingUploadFixture({readyAt: 0});
  try {
    const result = await __test.uploadToutiaoBodyImagesOnce(f.page, [f.file], 'input[type=file]', {...f.options,
      readState: async () => ({dialog_visible: false, uploaded_count: null, progress_visible: false,
        native_failure: false, body_image_count: 1, loaded_body_images: 1})});
    assert.equal(result.ok, true);assert.equal(result.already_inserted, true);
    assert.deepEqual(f.counts, {attach: 1, confirm: 0, select: 0, restore: 0});
  } finally {f.cleanup();}
});

test('unrelated attachment errors and native confirmation errors never trigger another attach and restore selected task tabs', async () => {
  for (const testCase of [{failWith: Object.assign(new Error('connection reset'), {code: 'ECONNRESET'})},
    {confirmError: Object.assign(new Error('confirmation channel closed'), {code: 'confirmation_closed'})}]) {
    const f = pendingUploadFixture(testCase);
    try {
      await assert.rejects(__test.uploadToutiaoBodyImagesOnce(f.page, [f.file], 'input[type=file]', f.options), testCase.failWith || testCase.confirmError);
      assert.equal(f.counts.attach, 1);assert.equal(f.counts.restore, f.counts.select);
      const evidence = f.evidence();
      assert.equal(evidence.failure.code, (testCase.failWith || testCase.confirmError).code);
      assert.equal(evidence.success, false);
    } finally {f.cleanup();}
  }
});

test('consumed-file compensation is denied without native upload progress or an owned task page', async () => {
  for (const owned of [false, true]) {
    const f = pendingUploadFixture({owned});
    try {
      const options = {...f.options, readState: async () => ({dialog_visible: true, uploaded_count: 0,
        progress_visible: false, native_failure: false, body_image_count: 0, loaded_body_images: 0})};
      await assert.rejects(__test.uploadToutiaoBodyImagesOnce(f.page, [f.file], 'input[type=file]', options));
      assert.equal(f.counts.attach, owned ? 1 : 0);assert.equal(f.counts.confirm, 0);assert.equal(f.counts.select, 0);
    } finally {f.cleanup();}
  }
});

test('upload error projection preserves useful codes while excluding credentials, URL queries and image bytes', () => {
  const safe = __test.safeToutiaoUploadError(Object.assign(new Error('network Bearer private-secret cookie=private-cookie https://upload.example/path?access_token=private-key data:image/png;base64,YWJjZA=='), {code: 'ECONNRESET'}));
  assert.equal(safe.code, 'ECONNRESET');assert.ok(safe.message.includes('https://upload.example/path'));
  for (const secret of ['private-secret', 'private-cookie', 'private-key', 'YWJjZA==', 'access_token=']) assert.equal(safe.message.includes(secret), false);
  assert.equal(__test.safeToutiaoUploadError(new Error('Cookie: session=first-secret; second=another-secret\nECONNRESET')).message,
    'Cookie: [redacted]\nECONNRESET');
});

test('native upload reader retains only panel counters and real loaded body images, excluding article copy', () => {
  const dom = new JSDOM('<div class="drawer"><h2>上传图片</h2><p>已上传 0 张图片</p><div class="upload-progress"></div></div>'
    + '<div class="ProseMirror" contenteditable="true"><p>private original article text</p></div>', {runScripts: 'outside-only'});
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({width: 100, height: 100});
  const read = () => vm.runInContext(`(${__test.readToutiaoNativeUploadState.toString()})()`, dom.getInternalVMContext());
  const pending = read();
  assert.equal(pending.dialog_visible, true);assert.equal(pending.uploaded_count, 0);assert.equal(pending.progress_visible, true);
  assert.equal(JSON.stringify(pending).includes('private original'), false);
  dom.window.document.querySelector('.drawer').remove();
  const editor = dom.window.document.querySelector('.ProseMirror');
  editor.insertAdjacentHTML('beforeend', '<div class="pgc-img"><img></div>');
  const image = editor.querySelector('img');Object.defineProperty(image, 'complete', {value: true});Object.defineProperty(image, 'naturalWidth', {value: 256});
  const inserted = read();
  assert.equal(inserted.dialog_visible, false);assert.equal(inserted.body_image_count, 1);assert.equal(inserted.loaded_body_images, 1);
});

test('one native image confirmation may finish after its first click response without a second click', async () => {
  let time = 0, clicks = 0;
  const page = {bridgeCommand: async () => {throw new Error('unexpected command');}, evaluateFunction: async () => ({dialog_visible: time < 500, body_image_count: time < 500 ? 0 : 1})};
  const result = await __test.waitForImageUploadDialog(page, 'toutiao', {timeoutMs: 1000, intervalMs: 250,
    now: () => time, wait: async ms => {time += ms;}, confirm: async target => {
      clicks++;target.__toutiaoNativeConfirmationAttempted = true;return false;
    }});
  assert.equal(result, true);assert.equal(clicks, 1);
});

test('background image confirmation requires one enabled unobstructed button and delivers one DOM click', async () => {
  for (const mode of ['ready', 'disabled', 'aria_disabled', 'obstructed', 'ambiguous']) {
    const dom = new JSDOM('<div class="modal">上传图片 已上传 1 张图片<button><span>确定</span></button></div>'
      + '<div class="ProseMirror" contenteditable="true"></div><aside></aside>', {runScripts: 'outside-only'});
    const {document} = dom.window, button = document.querySelector('button');
    dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({x: 10, y: 10, width: 100, height: 30, right: 110, bottom: 40});
    document.elementFromPoint = () => mode === 'obstructed' ? document.querySelector('aside') : button.querySelector('span');
    if (mode === 'disabled') button.disabled = true;
    if (mode === 'aria_disabled') button.setAttribute('aria-disabled', 'true');
    if (mode === 'ambiguous') document.body.append(button.cloneNode(true));
    const actions = [];
    const page = {evaluateFunction: async fn => vm.runInContext(`(${fn.toString()})()`, dom.getInternalVMContext()),
      bridgeCommand: async (action, args) => {
        actions.push(action);
        if (action === 'snapshot') return {interactive: [{tag: 'button', text: '确定', ref: '@confirm', disabled: false}]};
        assert.equal(action, 'click');assert.deepEqual(args, {selector: '@confirm', mode: 'dom'});
        document.querySelector('.modal').remove();document.querySelector('.ProseMirror').innerHTML = '<div class="pgc-img"></div>';
      }};
    assert.equal(await __test.confirmImageUploadDialog(page, 'toutiao'), mode === 'ready');
    assert.equal(page.__toutiaoNativeConfirmControl.allowed, mode === 'ready');
    assert.deepEqual(actions, mode === 'ready' ? ['snapshot', 'click'] : []);
    dom.window.close();
  }
});

function nativePreviewFixture({readyAt = 500, wrongTitle = false, disabled = false, foreignFrame = false, noModeControl = false, extraTitle = false, loading = false} = {}) {
  const title = '冻结的原文章标题';
  const dom = new JSDOM('<textarea placeholder="请输入文章标题"></textarea><div class="title-mode">'
    + '<label class="byte-radio"><input type="radio" value="0" checked><span><div class="byte-radio-inner"></div><span>单标题</span></span></label>'
    + '<label class="byte-radio"><input type="radio" value="1"><span><div class="byte-radio-inner checked"></div><span>多标题</span></span></label></div>'
    + '<input placeholder="请输入标题"><button>预览并发布</button>', {url: 'https://mp.toutiao.com/profile_v4/graphic/publish', runScripts: 'outside-only'});
  const {document} = dom.window;let time = 0, previewClicked = false;
  Object.defineProperty(document, 'readyState', {get: () => loading ? 'loading' : 'complete'});
  document.querySelector('textarea').value = wrongTitle ? '其他文章标题' : title;
  if (noModeControl) {
    document.querySelector('.title-mode').remove();
    if (!extraTitle) document.querySelector('input[placeholder="请输入标题"]').remove();
  }
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {get() {return this.textContent;}});
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({x: 10, y: 10, width: 100, height: 30, right: 110, bottom: 40});
  document.elementFromPoint = () => document.querySelector('button');document.querySelector('button').disabled = disabled;
  const actions = [];
  const page = {evaluateFunction: async (fn, ...args) => {
    if (previewClicked && time >= readyAt && !document.querySelector('iframe')) {
      const frame = document.createElement('iframe');frame.src = foreignFrame ? 'https://elsewhere.example/preview' : 'https://mp.toutiao.com/feoffline/mp-article-preview/graphic';
      const preview = new JSDOM(`<h1>${title}</h1><div class="article-content"><p>完整原文</p></div>`).window.document;
      Object.defineProperty(frame, 'contentDocument', {value: preview});document.body.append(frame);
    }
    return vm.runInContext(`(${fn.toString()})(...${JSON.stringify(args)})`, dom.getInternalVMContext());
  }, bridgeCommand: async (action, args) => {
    actions.push({action, ...args});
    if (action === 'snapshot') return {interactive: [{tag: 'button', text: '预览并发布', ref: '@preview', disabled}]};
    assert.equal(action, 'click');assert.equal(args.mode, 'dom');
    if (args.selector === '@preview') {previewClicked = true;return;}
    assert.equal(args.selector, 'label.byte-radio:has(input[value="0"]) .byte-radio-inner');
    document.querySelector('label:has(input[value="0"]) .byte-radio-inner').classList.add('checked');
    document.querySelector('label:has(input[value="1"]) .byte-radio-inner').classList.remove('checked');
    document.querySelector('input[placeholder="请输入标题"]').remove();
  }};
  return {page, title, actions, options: {timeoutMs: 1000, now: () => time, wait: async ms => {time += ms;}},
    cleanup: () => dom.window.close()};
}

test('native preview selects the actual single-title state despite input.checked and waits for the real first-party body before proceeding', async () => {
  const f = nativePreviewFixture();
  try {
    const result = await __test.enterToutiaoNativePreview(f.page, f.title, f.options);
    assert.equal(result.ok, true);assert.equal(result.phase, 'preview_ready');
    assert.equal(result.title_before.selected, false);assert.equal(result.title_after.selected, true);
    assert.equal(result.title_after.extra_title_fields, 0);assert.equal(result.preview.body_count, 1);
    assert.equal(f.actions.filter(a => a.action === 'click' && a.selector === '@preview').length, 1);
    assert.equal(f.actions.filter(a => a.action === 'click').length, 2);
    const repeated = await __test.enterToutiaoNativePreview(f.page, f.title, f.options);
    assert.equal(repeated.ok, false);assert.equal(f.actions.filter(a => a.selector === '@preview').length, 1);
  } finally {f.cleanup();}
});

test('native preview refuses another title or a disabled preview control without any final click', async () => {
  for (const mode of [{wrongTitle: true}, {disabled: true}]) {
    const f = nativePreviewFixture(mode);
    try {
      const result = await __test.enterToutiaoNativePreview(f.page, f.title, f.options);
      assert.equal(result.ok, false);assert.equal(f.actions.filter(a => a.selector === '@preview').length, 0);
      if (mode.wrongTitle) assert.deepEqual(f.actions, []);
    } finally {f.cleanup();}
  }
});

test('native preview never reclicks while the editor remains or a foreign frame appears and stops at the bounded deadline', async () => {
  for (const mode of [{readyAt: Infinity}, {foreignFrame: true}]) {
    const f = nativePreviewFixture(mode);
    try {
      const result = await __test.enterToutiaoNativePreview(f.page, f.title, f.options);
      assert.equal(result.ok, false);assert.equal(result.phase, 'await_preview');
      assert.equal(result.preview_clicks, 1);assert.equal(f.actions.filter(a => a.selector === '@preview').length, 1);
      assert.equal(f.page.__toutiaoNativePreviewAttempted, true);
    } finally {f.cleanup();}
  }
});

test('a ready native page without optional title-mode controls accepts only its exact single title and still requires the real preview', async () => {
  const f = nativePreviewFixture({noModeControl: true});
  try {
    const result = await __test.enterToutiaoNativePreview(f.page, f.title, f.options);
    assert.equal(result.ok, true);assert.equal(result.title_before.mode_control_count, 0);
    assert.equal(result.title_after.extra_title_fields, 0);assert.equal(result.preview.body_count, 1);
    assert.deepEqual(f.actions.filter(a => a.action === 'click').map(a => a.selector), ['@preview']);
  } finally {f.cleanup();}
  for (const mode of [{wrongTitle: true}, {extraTitle: true}, {loading: true}]) {
    const blocked = nativePreviewFixture({noModeControl: true, ...mode});
    try {
      const result = await __test.enterToutiaoNativePreview(blocked.page, blocked.title, blocked.options);
      assert.equal(result.ok, false);assert.deepEqual(blocked.actions, []);
    } finally {blocked.cleanup();}
  }
});

const input = { title: '我的开源项目：资料核对', bodyHTML: '<p>先准备真实资料。</p><h2>核对输入</h2><p>缺项先追问。</p><ol><li>整理规格。</li><li>核对输出。</li></ol>' };
function fixture(body = input.bodyHTML, phase = 'editor', title = input.title) {
  const dom = new JSDOM('', { url: 'https://mp.toutiao.com/profile_v4/graphic/publish', runScripts: 'outside-only' });
  const doc = dom.window.document;
  if (phase === 'editor') {
    doc.body.innerHTML = '<textarea placeholder="请输入文章标题"></textarea><div class="ProseMirror" contenteditable="true"></div>';
    doc.querySelector('textarea').value = title;
    doc.querySelector('.ProseMirror').innerHTML = body;
  } else {
    const frame = doc.createElement('iframe');
    frame.src = 'https://mp.toutiao.com/feoffline/mp-article-preview/graphic?pgc_id=test';
    doc.body.append(frame);
    const preview = new JSDOM(`<h1></h1><div class="article-content">${body}</div>`).window.document;
    preview.querySelector('h1').textContent = title;
    Object.defineProperty(frame, 'contentDocument', { value: preview });
  }
  const page = { evaluate: async expression => vm.runInContext(expression, dom.getInternalVMContext()) };
  return { dom, doc, page };
}
function check(body, phase = 'editor', title = input.title) {
  const { dom } = fixture(body, phase, title);
  const request = { ...input, phase };
  const observation = vm.runInContext(buildToutiaoLayoutExpression(request), dom.getInternalVMContext());
  return evaluateToutiaoLayout(request, observation);
}

test('complete native paragraphs/headings/list order pass in editor and first-party preview', () => {
  for (const phase of ['editor', 'mobile_preview']) {
    const result = check(input.bodyHTML, phase);
    assert.equal(result.ok, true);
    assert.equal(result.publicationAllowed, false);
    assert.equal(result.counts.bodyBlocks, 5);
  }
});

test('flat text, literal markdown and missing middle blocks cannot pass by length', () => {
  for (const body of ['<p>先准备真实资料。核对输入 缺项先追问。整理规格。核对输出。</p>',
    '<p>先准备真实资料。</p><p>## 核对输入</p><p>缺项先追问。</p><p>1. 整理规格。 2. 核对输出。</p>',
    input.bodyHTML.replace('<p>缺项先追问。</p>', '')]) assert.equal(check(body).ok, false);
});

test('same block counts do not conceal changed, reordered or duplicated text', () => {
  for (const body of [input.bodyHTML.replace('缺项先追问', '自动补齐'), input.bodyHTML.replace('整理规格。', '核对输出。').replace('核对输出。</li></ol>', '整理规格。</li></ol>'),
    input.bodyHTML.replace('缺项先追问。', '先准备真实资料。')]) assert.equal(check(body).ok, false);
});

test('whitespace and heading level mapping are accepted only within actual blocks', () => {
  assert.equal(check(input.bodyHTML.replace('h2', 'h3').replace('/h2', '/h3').replace('真实资料', '真实\u00a0资料')).ok, true);
  assert.equal(check(input.bodyHTML.replace('<h2>核对输入</h2>', '<p>核对输入</p>')).ok, false);
});

test('plain source and title-only heading are blocked even if native exactly matches', async () => {
  for (const html of ['<p>第一段。</p><p>第二段。</p>', `<h1>${input.title}</h1><p>第一段。</p><p>第二段。</p>`]) {
    const f = fixture(html);
    const result = await captureToutiaoLayout(f.page, { ...input, bodyHTML: html }, 'editor');
    assert.equal(result.ok, false);
    assert.ok(result.failures.includes('source_subheadings_missing'));
  }
});

test('duplicate native body/title, wrong title, missing preview and unsupported body stop', async () => {
  assert.equal(check(input.bodyHTML, 'editor', '其他文章').ok, false);
  for (const extra of ['<div class="ProseMirror" contenteditable="true"></div>', '<textarea placeholder="请输入文章标题"></textarea>']) {
    const f = fixture(); f.doc.body.insertAdjacentHTML('beforeend', extra);
    assert.equal((await captureToutiaoLayout(f.page, input, 'editor')).ok, false);
  }
  const f = fixture();
  assert.equal((await captureToutiaoLayout(f.page, input, 'mobile_preview')).ok, false);
  assert.equal(check(`${input.bodyHTML}<table><tr><td>数据</td></tr></table>`).ok, false);
});

test('nested lists and unmapped text fail; page title and image do not satisfy body requirements', () => {
  assert.equal(check(input.bodyHTML.replace('整理规格。</li>', '整理规格。<ul><li>嵌套</li></ul></li>')).ok, false);
  assert.equal(check(input.bodyHTML + '<div>未映射正文</div>').ok, false);
  assert.equal(check('<p>先准备真实资料。</p><p>缺项先追问。</p><img src="avatar.png">', 'mobile_preview').ok, false);
});

test('Toutiao image node-view labels are excluded from article copy without excluding images from image evidence', () => {
  const body = input.bodyHTML.replace('</p><h2>', '</p><div class="pgc-img" contenteditable="false"><template></template><mask>编辑 搜图 图片清晰度已优化</mask><img src="logo.png"></div><h2>');
  const result = check(body);
  assert.equal(result.ok, true);
  assert.equal(result.counts.bodyBlocks, 5);
});

test('Toutiao non-editable image node-view and its caption placeholder do not become article blocks', async () => {
  const dom = new JSDOM('', {url: 'https://mp.toutiao.com/profile_v4/graphic/publish', runScripts: 'outside-only'});
  const doc = dom.window.document;
  doc.body.innerHTML = `<textarea placeholder="请输入文章标题"></textarea><div class="ProseMirror" contenteditable="true">
    <p>先准备真实资料。</p>
    <div __syl_tag="true" contenteditable="false"><templ style="display:none"><div class="pgc-img"><img src="/logo.png"></div></templ>
      <div class="pgc-img-wrapper"><div class="img-wrapper"><span>编辑</span><span>搜图</span><div class="MASK">图片清晰度已优化</div></div></div>
      <pre class="caption-textarea-pre"></pre>
    </div>
    <p><br></p><h2>核对输入</h2><p>缺项先追问。</p><ol><li>整理规格。</li><li>核对输出。</li></ol>
  </div>`;
  doc.querySelector('textarea').value = input.title;
  const page = {evaluate: async expression => vm.runInContext(expression, dom.getInternalVMContext())};
  const result = await captureToutiaoLayout(page, input, 'editor');
  assert.equal(result.ok, true);
  assert.equal(result.counts.bodyBlocks, 5);
  assert.equal(result.failures.length, 0);
});

test('code indentation is preserved instead of compared with collapsed whitespace', async () => {
  const codeInput = { ...input, bodyHTML: input.bodyHTML + '<pre><code>  a\n    b</code></pre>' };
  for (const [code, expected] of [['  a\n    b', true], ['a\nb', false]]) {
    const f = fixture(input.bodyHTML + `<pre><code>${code}</code></pre>`);
    assert.equal((await captureToutiaoLayout(f.page, codeInput, 'editor')).ok, expected);
  }
});

test('missing, oversized and invalid phase plans reject before browser evaluation', async () => {
  let reads = 0; const page = { evaluate: () => { reads++; } };
  for (const data of [undefined, { title: 'a', bodyHTML: '' }, { title: 'a', bodyHTML: 'x'.repeat(210 * 1024) }]) {
    await assert.rejects(captureToutiaoLayout(page, data, 'editor'));
  }
  await assert.rejects(captureToutiaoLayout(page, input, 'unknown'));
  assert.equal(reads, 0);
});

test('layout capture retries transient node-view mounting with the identical read-only expression', async () => {
  const good = fixture();
  let now = 0;
  const expressions = [];
  const page = { evaluate: async expression => {
    expressions.push(expression);
    if (expressions.length < 3) return { phase: 'editor', expected: { blocks: [], unsupported: ['transient'] }, native: null, rootCount: 1, titleCount: 1, title: input.title };
    return good.page.evaluate(expression);
  } };
  const waits = [];
  const result = await captureToutiaoLayout(page, input, 'editor', {
    timeoutMs: 1000, intervalMs: 250, now: () => now,
    wait: async ms => { waits.push(ms); now += ms; },
  });
  assert.equal(result.ok, true);
  assert.equal(expressions.length, 3);
  assert.ok(expressions.every(expression => expression === expressions[0]));
  assert.deepEqual(waits, [250, 250]);
});

test('permanent native body differences remain rejected at the bounded deadline without interaction', async () => {
  const changed = fixture(input.bodyHTML.replace('缺项先追问', '正文仍不同'), 'mobile_preview');
  let now = 0;
  let reads = 0;
  let clicks = 0;
  let intents = 0;
  const page = { evaluate: async expression => { reads++; return changed.page.evaluate(expression); }, click: async () => { clicks++; } };
  const beforeSubmit = async () => { intents++; };
  const result = await captureToutiaoLayout(page, input, 'mobile_preview', {
    timeoutMs: 500, intervalMs: 250, now: () => now,
    wait: async ms => { now += ms; },
  });
  assert.equal(result.ok, false);
  assert.ok(result.failures.includes('block_3_structure_or_text_mismatch'));
  assert.equal(reads, 3);
  now = 0;
  reads = 0;
  await assert.rejects(requireToutiaoLayoutBeforeSubmit(page, input, beforeSubmit, {
    timeoutMs: 500, intervalMs: 250, now: () => now,
    wait: async ms => { now += ms; },
  }));
  assert.equal(reads, 3);
  assert.equal(intents, 0);
  assert.equal(clicks, 0);
});

test('preview layout failure prevents submission intent; success still calls hold gate', async () => {
  let intent = 0;
  const f = fixture('<p>合并正文</p>', 'mobile_preview');
  await assert.rejects(requireToutiaoLayoutBeforeSubmit(f.page, input, () => { intent++; }), error => error.layout?.status === 'format_failed');
  assert.equal(intent, 0);
  const good = fixture(input.bodyHTML, 'mobile_preview');
  await assert.rejects(requireToutiaoLayoutBeforeSubmit(good.page, input, () => { intent++; throw new Error('publication_hold'); }), /publication_hold/);
  assert.equal(intent, 1);
});

test('actual submit entry blocks missing plan, title mismatch and flat body before any interaction', async () => {
  let intent = 0;
  const f = fixture('<p>合并正文</p>');
  for (const layoutInput of [undefined, { ...input, title: '其他标题' }, input]) {
    const result = await __test.submitToutiao(f.page, input.title, '/unused', { layoutInput, beforeSubmit: () => { intent++; } });
    assert.equal(result.status, 'format_failed'); assert.equal(result.submit_count, 0);
  }
  assert.equal(intent, 0);
});

test('actual final confirm cannot click if preview layout or publication hold rejects', async () => {
  for (const body of ['<p>合并正文</p>', input.bodyHTML]) {
    const f = fixture(body, 'mobile_preview');
    let clicks = 0;
    const page = { ...f.page, evaluateFunction: async () => ({ ok: true, x: 1, y: 1 }), click: async () => { clicks++; } };
    await assert.rejects(__test.confirmToutiaoPublish(page, () => requireToutiaoLayoutBeforeSubmit(page, input, () => { throw new Error('publication_hold'); })));
    assert.equal(clicks, 0);
  }
});

test('Toutiao Easy WebBridge final submit uses one semantic DOM click after the pre-submit gate', async () => {
  const events = [];
  const page = {bridgeCommand: async (action, args) => {
    events.push([action, args]);
    if (action === 'snapshot') return {interactive: [
      {tag: 'button', text: '取消', ref: '@e1', disabled: false},
      {tag: 'button', text: '确认发布', ref: '@e2', disabled: false},
    ]};
    assert.equal(action, 'click');
    assert.deepEqual(args, {selector: '@e2', mode: 'dom'});
  }, click: async () => {throw new Error('synthetic click must not run');}};
  let gateCalls = 0;
  const confirmed = await __test.confirmToutiaoPublish(page, async () => {events.push(['beforeSubmit']); gateCalls++;});
  assert.equal(confirmed, true);
  assert.equal(gateCalls, 1);
  assert.equal(page.__toutiaoNativeFinalConfirmationAttempted, true);
  assert.deepEqual(events.map(([action]) => action), ['beforeSubmit', 'snapshot', 'click']);
});

test('Toutiao Easy WebBridge final submit fails closed on ambiguous buttons and never retries', async () => {
  const events = [];
  const page = {bridgeCommand: async (action) => {
    events.push(action);
    return {interactive: [
      {tag: 'button', text: '发布', ref: '@e1', disabled: false},
      {tag: 'button', text: '立即发布', ref: '@e2', disabled: false},
    ]};
  }, click: async () => {throw new Error('synthetic click must not run');}};
  let gateCalls = 0;
  assert.equal(await __test.confirmToutiaoPublish(page, async () => {gateCalls++;}), false);
  assert.equal(gateCalls, 1);
  assert.deepEqual(events, ['snapshot']);
});

test('malformed observations fail without counting null blocks as successful structure', () => {
  for (const observation of [null, {}, { expected: { blocks: 'bad' }, native: { blocks: {} } }, { phase: 'editor', expected: { blocks: [null], unsupported: [] }, native: { blocks: [null], unsupported: [] } }]) {
    assert.equal(evaluateToutiaoLayout({ ...input, phase: 'editor' }, observation).ok, false);
  }
});

test('platform compiler preserves numbered steps, strips only matching main title and refuses unsupported source', () => {
  const markdown = `# ${input.title}\n\n先准备真实资料。\n\n## 核对输入\n\n缺项先追问。\n\n1. 整理规格。\n2. 核对输出。`;
  const html = __test.toutiaoMarkdownToRichTextHTML(markdown, input.title);
  assert.equal(html.includes('<h1>'), false);
  assert.equal(__test.buildToutiaoMarkdownFormatExpectation(markdown, input.title).headingCount, 1);
  assert.ok(html.includes('<ol><li>整理规格。</li><li>核对输出。</li></ol>'));
  assert.equal(check(html).ok, true);
  assert.ok(__test.toutiaoMarkdownToRichTextHTML('# 另一个标题\n\n正文', input.title).includes('<h1>另一个标题</h1>'));
  for (const unsupported of ['|字段|值|\n|---|---|---|\n|A|B|', '<p>原始HTML</p>', '- 第一步\n  - 嵌套步骤', '```js\na()']) {
    assert.throws(() => __test.toutiaoMarkdownToRichTextHTML(unsupported), /映射|闭合|表格.*列数/);
  }
  assert.ok(__test.toutiaoMarkdownToRichTextHTML('```\n<p>只是代码</p>\n```').includes('&lt;p&gt;只是代码&lt;/p&gt;'));
});

test('plain Chinese numbered sections compile to native headings without changing source text or weakening the layout gate', async () => {
  const title = 'aimeGeo免费上手第一篇';
  const sections = ['一、先选一个读者问题', '二、把答案写成首篇', '三、用记录决定下一篇'];
  const markdown = ['先用现有资料准备首篇文章。', ...sections.flatMap((heading, index) => [heading, `第${index + 1}节的第一段正文。`, `第${index + 1}节的第二段正文。`])].join('\n\n');
  const html = __test.toutiaoMarkdownToRichTextHTML(markdown, title);
  const sourceText = new JSDOM(html).window.document.body.textContent.replace(/\s+/gu, '');
  assert.equal(sourceText, markdown.replace(/\s+/gu, ''));
  assert.equal(__test.buildToutiaoMarkdownFormatExpectation(markdown, title).headingCount, 3);
  for (const phase of ['editor', 'mobile_preview']) {
    const f = fixture(html, phase, title);
    const result = await captureToutiaoLayout(f.page, { title, bodyHTML: html }, phase, {timeoutMs: 0});
    assert.equal(result.ok, true);
    assert.equal(result.publicationAllowed, false);
    assert.equal(result.counts.headings, 3);
    assert.equal(result.counts.paragraphs, 7);
    const flattened = fixture(html.replace(/<h2>/g, '<p>').replace(/<\/h2>/g, '</p>'), phase, title);
    const failed = await captureToutiaoLayout(flattened.page, { title, bodyHTML: html }, phase, {timeoutMs: 0});
    assert.equal(failed.ok, false);
    assert.ok(failed.failures.some(code => code.endsWith('_structure_or_text_mismatch')));
  }
});

test('Chinese section mapping keeps code, quotes, prose and consecutive numbered lines out of headings', () => {
  const markdown = ['```text', '一、代码里的短行', '', '# 代码里的井号', '```', '',
    '> 二、引用里的短行', '', '例如一、这只是正文。', '', '一、这是完整的正文句子。', '',
    '一、相邻编号行', '二、另一相邻编号行', '', `一、${'很长的普通正文'.repeat(8)}`].join('\n');
  const html = __test.toutiaoMarkdownToRichTextHTML(markdown);
  const doc = new JSDOM(html).window.document;
  assert.equal(doc.querySelectorAll('h1,h2,h3,h4,h5,h6').length, 0);
  assert.equal(__test.buildToutiaoMarkdownFormatExpectation(markdown).headingCount, 0);
  assert.ok(doc.querySelector('pre code').textContent.includes('一、代码里的短行'));
  assert.ok(doc.querySelector('blockquote').textContent.includes('二、引用里的短行'));
});

test('runtime DOM readers remain plain source outside client obfuscation and bytecode', () => {
  const buildScript = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../../../app/aigeo-client/scripts/build-with-bytecode.js'), 'utf8');
  assert.equal(buildScript.includes('packages/aimegeo-publisher'), true);
  assert.equal(buildScript.includes('to: "publisher"'), true);
});

test('Markdown ATX and isolated bold subheadings compile to native headings while the full native structure gate stays strict', async () => {
  const title = '常规技术文章';
  for (const sourceHeading of ['## 原生小标题', '### 原生小标题', '**原生小标题**', '__原生小标题__']) {
    const source = `开篇完整说明。\n\n${sourceHeading}\n\n第一段实质内容。\n\n第二段实质内容。\n`;
    const before = crypto.createHash('sha256').update(source).digest('hex');
    const html = __test.toutiaoMarkdownToRichTextHTML(source, title);
    const parsed = new JSDOM(html);
    try {
      assert.equal(parsed.window.document.querySelectorAll('h2,h3').length, 1);
      assert.equal(parsed.window.document.querySelector('h2,h3').textContent, '原生小标题');
      assert.equal(__test.buildToutiaoMarkdownFormatExpectation(source, title).headingCount, 1);
      assert.equal(crypto.createHash('sha256').update(source).digest('hex'), before);
      for (const phase of ['editor', 'mobile_preview']) {
        const f = fixture(html, phase, title);
        try {
          const result = await captureToutiaoLayout(f.page, {title, bodyHTML: html}, phase, {timeoutMs: 0});
          assert.equal(result.ok, true);assert.equal(result.counts.headings, 1);assert.equal(result.counts.paragraphs, 3);
        } finally {f.dom.window.close();}
        const flattened = fixture(html.replace(/<h[23]>/, '<p>').replace(/<\/h[23]>/, '</p>'), phase, title);
        try {
          const failed = await captureToutiaoLayout(flattened.page, {title, bodyHTML: html}, phase, {timeoutMs: 0});
          assert.equal(failed.ok, false);assert.ok(failed.failures.some(code => code.endsWith('_structure_or_text_mismatch')));
        } finally {flattened.dom.window.close();}
      }
    } finally {parsed.window.close();}
  }
});

test('Coze article 1922 isolated bold sections retain their exact text and pass editor/preview source heading requirements', async () => {
  const title = 'Coze Studio：拖拽搭建 AI 智能体，把工作流程跑起来';
  // Exact section notation from the approved article that stopped with
  // source_subheadings_missing; source prose stays separate from rendering.
  const sections = ['工作流、模型、知识库和插件怎么分工？', '用产品FAQ助手搭一条完整流程', '答案不对，先看哪一段？', '把调好的流程接入应用', '来源与核对日期'];
  const source = ['Coze Studio是一个可视化AI智能体开发平台。', '每一步都能放到画布上检查。',
    ...sections.flatMap(heading => [`**${heading}**`, '这里是该节已审核的正文内容。'])].join('\n\n') + '\n';
  const sourceHash = crypto.createHash('sha256').update(source).digest('hex');
  const html = __test.toutiaoMarkdownToRichTextHTML(source, title), doc = new JSDOM(html);
  try {
    assert.deepEqual([...doc.window.document.querySelectorAll('h2')].map(el => el.textContent), sections);
    assert.equal(doc.window.document.body.textContent.replace(/\s+/gu, ''), source.replace(/\*\*/g, '').replace(/\s+/gu, ''));
    assert.equal(__test.buildToutiaoMarkdownFormatExpectation(source, title).strongCount, 0);
    for (const phase of ['editor', 'mobile_preview']) {
      const f = fixture(html, phase, title);
      try {
        const result = await captureToutiaoLayout(f.page, {title, bodyHTML: html}, phase, {timeoutMs: 0});
        assert.equal(result.ok, true);assert.equal(result.counts.headings, sections.length);
        assert.equal(result.failures.includes('source_subheadings_missing'), false);
      } finally {f.dom.window.close();}
    }
    assert.equal(crypto.createHash('sha256').update(source).digest('hex'), sourceHash);
  } finally {doc.window.close();}
});

test('bold heading mapping never promotes inline emphasis, code, quotes, list items, adjacent lines or oversized prose', () => {
  const source = ['正文含有**行内强调**，仍是普通段落。', '', '```markdown', '**代码里的标题**', '```', '',
    '> **引用里的强调**', '', '- **列表里的强调**', '', '**和正文相连的强调**', '正文紧随其后，没有分段。', '',
    '**相邻强调一**', '**相邻强调二**', '', `**${'长'.repeat(65)}**`].join('\n');
  const html = __test.toutiaoMarkdownToRichTextHTML(source), parsed = new JSDOM(html);
  try {
    assert.equal(parsed.window.document.querySelectorAll('h1,h2,h3,h4,h5,h6').length, 0);
    assert.equal(__test.buildToutiaoMarkdownFormatExpectation(source).headingCount, 0);
    assert.equal(parsed.window.document.querySelector('pre code').textContent, '**代码里的标题**');
    assert.equal(parsed.window.document.querySelector('blockquote strong').textContent, '引用里的强调');
    assert.equal(parsed.window.document.querySelector('li strong').textContent, '列表里的强调');
    assert.ok(parsed.window.document.querySelector('p strong'));
  } finally {parsed.window.close();}
});

test('background native image upload confirms and verifies insertion without changing the selected tab', async () => {
  const f = pendingUploadFixture();
  try {
    const {allowSelectTaskTab, ...options} = f.options;
    const result = await __test.uploadToutiaoBodyImagesOnce(f.page, [f.file], 'input[type=file]', options);
    assert.equal(result.native_upload_verified, true);
    assert.deepEqual(f.counts, {attach: 1, confirm: 1, select: 0, restore: 0});
    assert.equal(f.evidence().task_tab_selected, false);
    assert.notEqual(f.evidence().focus_restored, true);
  } finally {f.cleanup();}
});

test('background upload timeout remains a failure without selection or reattachment', async () => {
  const f = pendingUploadFixture({readyAt: Infinity});
  try {
    await assert.rejects(__test.uploadToutiaoBodyImagesOnce(f.page, [f.file], 'input[type=file]', {...f.options, allowSelectTaskTab: false}),
      error => error.code === 'toutiao_native_upload_timeout');
    assert.deepEqual(f.counts, {attach: 1, confirm: 0, select: 0, restore: 0});
    assert.equal(f.evidence().success, false);
  } finally {f.cleanup();}
});

test('publication task selection is disabled unless explicitly allowed and reports skipped evidence accurately', async () => {
  let calls = 0;
  const selectTaskTab = async () => {calls++;return {restore: async () => ({restored: true})};};
  const skipped = await __test.selectPublicationTaskTab({}, {selectTaskTab});
  assert.equal(calls, 0);assert.equal(skipped.selected, false);
  assert.deepEqual(await skipped.restore(), {restored: false});
  const selected = await __test.selectPublicationTaskTab({}, {allowSelectTaskTab: true, selectTaskTab});
  assert.equal(calls, 1);assert.equal(selected.selected, true);
  assert.deepEqual(await selected.restore(), {restored: true});
});

const geoComparisonRows = [
  ['对比项','SEO','GEO'],
  ['优化目标','在搜索结果页获得靠前排名','在 AI 回答中被引用、被推荐'],
  ['用户行为','用户搜索关键词，点击网页链接','用户直接提问，AI 生成答案'],
  ['典型平台','Google、百度、必应','ChatGPT、豆包、DeepSeek、Kimi、Perplexity 等'],
  ['内容重点','标题、外链、收录、排名','可核验事实、结构化内容、段落可引用性'],
  ['度量方式','排名、点击、流量','AI 回答中的品牌提及与来源引用']
];
function realGeoTableArticle() {
  const file=path.resolve(__dirname,'../../../docs/content/aimegeo-promo/articles/01-GEO入门.md');
  const markdown=fs.readFileSync(file,'utf8'),title=markdown.match(/^# (.+)$/m)[1];
  return {file,markdown,title,hash:crypto.createHash('sha256').update(markdown).digest('hex'),bodyHTML:__test.toutiaoMarkdownToRichTextHTML(markdown,title)};
}

test('the real GEO/SEO comparison keeps all six rows and eighteen cells in native HTML without changing its source', async () => {
  const article=realGeoTableArticle(),dom=new JSDOM(article.bodyHTML),table=dom.window.document.querySelector('table');
  assert.ok(table);assert.equal(dom.window.document.querySelectorAll('table').length,1);
  assert.deepEqual([...table.rows].map(row=>[...row.cells].map(cell=>cell.textContent)),geoComparisonRows);
  assert.equal(table.querySelectorAll('th,td').length,18);assert.equal(table.querySelectorAll('th').length,3);
  assert.equal(__test.buildToutiaoMarkdownFormatExpectation(article.markdown,article.title).tableCount,1);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(article.file)).digest('hex'),article.hash);
  for(const phase of ['editor','mobile_preview']){
    const f=fixture(article.bodyHTML,phase,article.title);
    const result=await captureToutiaoLayout(f.page,article,phase,{timeoutMs:0});
    assert.equal(result.ok,true,JSON.stringify(result.failures));assert.equal(result.counts.tables,1);
    f.dom.window.close();
  }
  dom.window.close();
});

test('Toutiao final submit guard rejects changed cells, row or column order, lost cells and merged or duplicated tables', async () => {
  const article=realGeoTableArticle();
  const mutations=[
    table=>{table.rows[1].cells[1].textContent='保证搜索排名第一';},
    table=>{table.tBodies[0].insertBefore(table.rows[2],table.rows[1]);},
    table=>{table.rows[1].insertBefore(table.rows[1].cells[2],table.rows[1].cells[1]);},
    table=>{table.rows[1].cells[2].remove();},
    table=>{table.rows[1].cells[1].colSpan=2;},
    table=>{table.rows[1].cells[1].rowSpan=2;},
    table=>{table.after(table.cloneNode(true));},
    table=>{table.replaceWith(Object.assign(table.ownerDocument.createElement('p'),{textContent:table.textContent}));}
  ];
  for(const mutate of mutations){
    const document=new JSDOM(article.bodyHTML).window.document;mutate(document.querySelector('table'));
    const f=fixture(document.body.innerHTML,'mobile_preview',article.title);let submits=0;
    await assert.rejects(requireToutiaoLayoutBeforeSubmit(f.page,article,()=>{submits++;},{timeoutMs:0}),/排版未通过/);
    assert.equal(submits,0);f.dom.window.close();document.defaultView.close();
  }
  const f=fixture(article.bodyHTML,'mobile_preview',article.title);let submits=0;
  await requireToutiaoLayoutBeforeSubmit(f.page,article,()=>{submits++;},{timeoutMs:0});
  assert.equal(submits,1);f.dom.window.close();
});

test('table compiler handles escaped and code pipes as cell content and refuses inconsistent grids', () => {
  const markdown='| 名称 | 内容 |\n| :--- | ---: |\n| a \\| b | `x|y` |\n| 空值 |  |';
  const doc=new JSDOM(__test.toutiaoMarkdownToRichTextHTML(markdown)).window.document;
  assert.deepEqual([...doc.querySelector('table').rows].map(row=>[...row.cells].map(cell=>cell.textContent)),[['名称','内容'],['a | b','x|y'],['空值','']]);
  for(const body of ['| A | B |\n| --- | --- |\n| 仅一格 |','| A | B |\n| --- | --- | --- |\n| 1 | 2 |']){
    assert.throws(()=>__test.toutiaoMarkdownToRichTextHTML(body),/表格.*列数/);
  }
  const {snapshotNativeBlocks}=require('../src/selfmedia/native-layout-blocks');
  assert.deepEqual(snapshotNativeBlocks(doc.body).unsupported,['table_requires_platform_mapping']);
  assert.deepEqual(snapshotNativeBlocks(doc.body,{tables:true}).unsupported,[]);
  doc.defaultView.close();
});

test('Toutiao CodeMirror maps only marked empty-line cursor placeholders and preserves code whitespace', () => {
  const {snapshotNativeBlocks}=require('../src/selfmedia/native-layout-blocks');
  const html='<article><div code_block="true" contenteditable="false"><templ><pre><code>first\n\n  last</code></pre></templ>'
    +'<mask><div class="CodeMirror-code"><pre class="CodeMirror-line"><span>first</span></pre>'
    +'<pre class="CodeMirror-line"><span role="presentation"><span cm-text="">\u200b</span></span></pre>'
    +'<pre class="CodeMirror-line"><span>  last</span></pre></div></mask></div></article>';
  for(const kind of ['native','unmarked','text-drift','source-space','inline-zero-width']) {
    const dom=new JSDOM(html),root=dom.window.document.querySelector('article'),lines=root.querySelectorAll('.CodeMirror-line');
    if(kind==='unmarked')lines[1].querySelector('[cm-text]').removeAttribute('cm-text');
    if(kind==='text-drift')lines[2].textContent=' last';
    if(kind==='source-space')root.querySelector('templ code').textContent='first\n \n  last';
    if(kind==='inline-zero-width')lines[0].textContent='fi\u200brst';
    const snapshot=snapshotNativeBlocks(root);
    assert.deepEqual(snapshot.unsupported,kind==='native'?[]:['native_code_render_mismatch'],kind);
    if(kind==='native')assert.deepEqual(snapshot.blocks,[{type:'code',text:'first\n\n  last'}]);
    dom.window.close();
  }
});

test('Toutiao uses the native title constraint without shortening the saved source or writing the body',async()=>{
 const title='AI 如何操作已登录的浏览器：Easy WebBridge 是什么';
 for(const limit of [100,30]){
  const dom=new JSDOM(`<textarea placeholder="请输入文章标题" maxlength="${limit}"></textarea><div class="ProseMirror" contenteditable="true">保留正文</div>`,{runScripts:'outside-only'});
  try{const page={evaluateFunction:(fn,...args)=>vm.runInContext(`(${fn.toString()})(...${JSON.stringify(args)})`,dom.getInternalVMContext())};const r=await __test.setToutiaoOriginalTitle(page,title);assert.equal(r.ok,limit===100);assert.equal(r.title_limit,limit);assert.equal(dom.window.document.querySelector('textarea').value,title);assert.equal(dom.window.document.querySelector('.ProseMirror').textContent,'保留正文');if(limit===30)assert.match(r.message,/原生标题输入框限制30/);}finally{dom.window.close()}
 }
});
