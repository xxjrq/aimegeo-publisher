const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {prepareVerifiedToutiaoCover, requireVerifiedToutiaoCover, readToutiaoCoverUI, operateToutiaoCoverUI, imageKey} = require('../src/selfmedia/toutiao-cover');

function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'toutiao-cover-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const file = path.join(directory, 'reviewed.png');
  fs.writeFileSync(file, 'the reviewed article cover');
  const old = 'https://p3-sign.toutiaoimg.com/account/green-qr~cover.image?old=1';
  const upload = 'https://image-tt-private.toutiao.com/article/new-file~obj.image?sig=1';
  const cropped = 'https://image-tt-private.toutiao.com/article/native-crop~cover.image?sig=2';
  const state = {coverCount: 1, cover: {url: old, loaded: true}, uploaded: [], uploadTab: false, fileInputCount: 0, confirmCount: 0};
  let clock = 0, uploads = 0, confirms = 0;
  const events = [];
  const page = {
    evaluateFunction: async (fn, action) => {
      if (fn.name === 'readToutiaoCoverUI') return structuredClone(state);
      assert.equal(fn.name, 'operateToutiaoCoverUI');
      events.push(action);
      if (action === 'open') state.uploadTab = true;
      if (action === 'upload_tab') state.fileInputCount = 1;
      if (action === 'confirm') {
        confirms++;
        state.uploaded = [];
        state.cover = {url: options.staleAfterConfirm ? old : cropped, loaded: true};
        state.confirmCount = 0;
      }
      return true;
    },
    uploadFiles: async (files, selector) => {
      uploads++;
      events.push('upload');
      assert.deepEqual(files, [file]);
      assert.equal(selector, '.btn-upload-handle input[type="file"]');
      if (!options.noEffect) {
        state.uploaded = [{url: upload, loaded: true}];
        state.confirmCount = 1;
      }
      if (options.changeFile) fs.writeFileSync(file, 'unexpected changed bytes');
      if (options.consumedInput) throw new Error('File selection changed: expected 1 files, selected 0');
    },
  };
  const config = {selectSingleCover: async () => ({ok: true, selected: true}),
    timeoutMs: 5, now: () => clock, wait: async ms => {clock += ms;}, evidenceDir: directory};
  return {page, file, state, config, events, counts: () => ({uploads, confirms})};
}

test('an existing green account cover is replaced with the current reviewed file, never accepted by presence', async t => {
  const f = fixture(t);
  const result = await prepareVerifiedToutiaoCover(f.page, f.file, f.config);
  assert.equal(result.ok, true);
  assert.deepEqual(f.events, ['open', 'upload_tab', 'upload', 'confirm']);
  assert.deepEqual(f.counts(), {uploads: 1, confirms: 1});
  assert.equal(result.proof.selected_image_key, '/article/native-crop');
  assert.match(result.proof.sha256, /^[a-f0-9]{64}$/);
  assert.equal(await requireVerifiedToutiaoCover(f.page, f.file, result.proof), result.proof);
});

test('a consumed native file input is reconciled from one fresh loaded upload without replaying attachment', async t => {
  const f = fixture(t, {consumedInput: true});
  const result = await prepareVerifiedToutiaoCover(f.page, f.file, f.config);
  assert.equal(result.ok, true);
  assert.equal(result.proof.consumed_input, true);
  assert.equal(f.counts().uploads, 1);
});

test('an upload response without a fresh image cannot approve the old cover or click confirmation', async t => {
  const f = fixture(t, {noEffect: true, consumedInput: true});
  const result = await prepareVerifiedToutiaoCover(f.page, f.file, f.config);
  assert.equal(result.ok, false);
  assert.deepEqual(f.counts(), {uploads: 1, confirms: 0});
});

test('a stale cover after native confirmation stays blocked', async t => {
  const f = fixture(t, {staleAfterConfirm: true});
  assert.equal((await prepareVerifiedToutiaoCover(f.page, f.file, f.config)).ok, false);
  assert.deepEqual(f.counts(), {uploads: 1, confirms: 1});
});

test('changed source bytes after upload are rejected before confirmation', async t => {
  const f = fixture(t, {changeFile: true});
  assert.equal((await prepareVerifiedToutiaoCover(f.page, f.file, f.config)).ok, false);
  assert.equal(f.counts().confirms, 0);
});

test('final cover drift or source-file mutation invalidates the upload proof', async t => {
  const f = fixture(t);
  const result = await prepareVerifiedToutiaoCover(f.page, f.file, f.config);
  const correct = f.state.cover.url;
  f.state.cover.url = 'https://p3-sign.toutiaoimg.com/account/green-qr~cover.image';
  await assert.rejects(requireVerifiedToutiaoCover(f.page, f.file, result.proof), /停止投稿/);
  f.state.cover.url = correct;
  fs.writeFileSync(f.file, 'changed after proof');
  await assert.rejects(requireVerifiedToutiaoCover(f.page, f.file, result.proof), /停止投稿/);
});

test('a bare existing cover without current-file upload proof never passes the final gate', async t => {
  const f = fixture(t);
  await assert.rejects(requireVerifiedToutiaoCover(f.page, f.file, undefined), /停止投稿/);
});

test('CDN signatures and resize suffixes preserve image identity, different account images do not', () => {
  assert.equal(imageKey('https://p3-sign.toutiaoimg.com/a/id~small.image?s=1'), imageKey('https://p11-sign.toutiaoimg.com/a/id~crop.image?s=2'));
  assert.notEqual(imageKey('https://p3-sign.toutiaoimg.com/a/old~cover.image'), imageKey('https://p3-sign.toutiaoimg.com/a/new~cover.image'));
  assert.equal(imageKey('javascript:invalid'), '');
});

test('serialized DOM readers distinguish an old selected cover, the real upload result and the inert drag input', () => {
  const vm = require('node:vm');
  const {createRequire} = require('node:module');
  const {JSDOM} = createRequire(path.resolve(__dirname, '../../../app/frontend/package.json'))('jsdom');
  const dom = new JSDOM('<div class="article-cover"><div class="article-cover-img-wrap"><img src="https://p3-sign.toutiaoimg.com/account/green~cover.image"></div><a class="article-cover-img-replace">替换</a></div><div class="byte-tabs-header-title">上传图片</div><div class="upload-image-wrapper"><img src="https://image-tt-private.toutiao.com/article/new~obj.image"></div><div class="btn-upload-handle"><input type="file"></div><input id="upload-drag-input" type="file"><button>确定</button>', {runScripts: 'outside-only'});
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  for (const img of dom.window.document.images) {
    Object.defineProperties(img, {complete: {value: true}, naturalWidth: {value: 1440}, naturalHeight: {value: 1080}});
  }
  const evaluate = (fn, argument) => vm.runInContext(`(${fn.toString()})(${JSON.stringify(argument)})`, dom.getInternalVMContext());
  const result = evaluate(readToutiaoCoverUI);
  assert.equal(result.cover.loaded, true);
  assert.match(result.cover.url, /account\/green/);
  assert.equal(result.uploaded.length, 1);
  assert.equal(result.fileInputCount, 1);
  assert.equal(result.confirmCount, 1);
  let clicked = 0;
  dom.window.document.querySelector('.article-cover-img-replace').onclick = () => {clicked++;};
  assert.equal(evaluate(operateToutiaoCoverUI, 'open'), true);
  assert.equal(clicked, 1);
});

test('browser DOM functions stay as uncompiled source outside client obfuscation and bytecode', () => {
  const evalFiles = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.js')) {
        if (fs.readFileSync(full, 'utf8').includes('evaluateFunction(')) evalFiles.push(entry.name);
      }
    }
  };
  walk(path.resolve(__dirname, '../src'));
  assert.ok(evalFiles.length >= 30);
  const clientPkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../app/aigeo-client/package.json'), 'utf8'));
  const hasPublisherResource = (clientPkg.build?.extraResources || []).some(item => item.to === 'publisher');
  assert.equal(hasPublisherResource, true, 'aigeo-client extraResources must bundle packages/aimegeo-publisher as plain source');
});
