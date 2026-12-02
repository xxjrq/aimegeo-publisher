const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {prepareBilibiliVideoNativeFields, verifyBilibiliVideoNativeFields, readBilibiliVideoNative} = require('../src/bilibili-video-native');

const url = 'https://archive.biliimg.com/bfs/archive/current-video-cover.jpg';
const fields = {tags: ['AI日报', '人工智能'], aiGenerated: true, category: '',
  cover: {path: '/tmp/source-cover.png', sha256: 'c'.repeat(64), size: 1000}};
const state = () => ({tags: [...fields.tags], statement: '含AI生成内容', category: '人工智能', coverModal: false,
  cover: [{url, loaded: true, width: 1200, height: 900}], previewImages: []});

test('Bilibili final native gate binds the applied loaded cover, exact tags, factual statement and category', async () => {
  let current = state();
  const page = {evaluateFunction: async () => current};
  const proof = {statement: '含AI生成内容', category: '人工智能',
    cover: {phase: 'complete', sha256: fields.cover.sha256, native_url: url}};
  assert.equal((await verifyBilibiliVideoNativeFields(page, fields, proof)).ok, true);
  for (const change of [{tags: ['AI日报', '旧标签']}, {statement: '内容无需标注'}, {category: '教程'},
    {cover: [{url, loaded: false}]}, {cover: [{url: `${url}.other`, loaded: true}]}, {coverModal: true}]) {
    current = {...state(), ...change};
    assert.equal((await verifyBilibiliVideoNativeFields(page, fields, proof)).ok, false);
  }
});

test('an uncertain native cover completion only observes the applied CSS image without uploading or clicking again', async t => {
  const evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aigeo-bili-cover-'));
  t.after(() => fs.rmSync(evidenceDir, {recursive: true, force: true}));
  let actions = 0, uploads = 0;
  const page = {evaluateFunction: async fn => {
    if (fn.name === 'readBilibiliVideoNative') return state();
    actions++;
    throw new Error(`unexpected mutation ${fn.name}`);
  }, uploadFiles: async () => {uploads++;}};
  const previous = {statement: '含AI生成内容', category: '人工智能',
    cover: {phase: 'confirm_intent', sha256: fields.cover.sha256, prior_urls: []}};
  const result = await prepareBilibiliVideoNativeFields(page, fields, {previous, evidenceDir, pause: async () => {}});
  assert.equal(result.ok, true);
  assert.equal(result.proof.cover.phase, 'complete');
  assert.equal(result.proof.cover.native_url, url);
  assert.equal(actions, 0);
  assert.equal(uploads, 0);
});

test('native CSS background image is decoded for actual load and size evidence without inserting an image into the editor', async t => {
  const previous = {document: global.document, Image: global.Image, getComputedStyle: global.getComputedStyle};
  t.after(() => Object.assign(global, previous));
  const node = {className: 'cover-img', getClientRects: () => [1]};
  global.document = {querySelector: () => null, querySelectorAll: selector => selector === '.cover-slot .cover-img' ? [node] : []};
  global.getComputedStyle = () => ({visibility: 'visible', backgroundImage: `url("${url}")`});
  let decoded = '';
  global.Image = class {
    constructor() {this.complete = false;this.naturalWidth = 0;this.naturalHeight = 0;}
    async decode() {decoded = this.src;this.complete = true;this.naturalWidth = 1200;this.naturalHeight = 900;}
  };
  const observed = await readBilibiliVideoNative();
  assert.equal(decoded, url);
  assert.deepEqual(observed.cover, [{url, loaded: true, width: 1200, height: 900, class: 'cover-img', readback: 'native_css_background_image_decode'}]);
});

test('tag preparation uses trusted input and Enter on the observed field, without browser activation', async () => {
  const current = {...state(), tags: []}; let typed = '', focused = false;
  const page = {
    evaluateFunction: async (fn, action) => {
      if (fn.name === 'readBilibiliVideoNative') return current;
      assert.equal(action, 'tag_focus'); focused = true; return true;
    },
    insertText: async text => {assert.equal(focused,true);typed=text;},
    pressKey: async key => {assert.equal(key,'Enter');current.tags.push(typed);focused=false;}
  };
  const result = await prepareBilibiliVideoNativeFields(page, {...fields,cover:null}, {pause:async()=>{}});
  assert.equal(result.ok,true);assert.deepEqual(current.tags,fields.tags);
});

test('current canvas cover editor accepts its enabled native completion without obsolete img previews', async t => {
  const evidenceDir=fs.mkdtempSync(path.join(os.tmpdir(),'aigeo-bili-canvas-'));
  t.after(()=>fs.rmSync(evidenceDir,{recursive:true,force:true}));
  let completes=0;
  const current={...state(),cover:[],coverModal:true,coverConfirmReady:true,previewImages:[],
    canvases:[{class:'lower-canvas',width:420,height:236},{class:'lower-canvas',width:420,height:236}]};
  const page={evaluateFunction:async(fn,action)=>{
    if(fn.name==='readBilibiliVideoNative')return current;
    if(fn.name==='readBilibiliSelectedCover')return {name:'source-cover.png',size:1000,sha256:fields.cover.sha256};
    assert.equal(action,'cover_complete');completes++;Object.assign(current,{coverModal:false,cover:state().cover});return true;
  },uploadFiles:async()=>assert.fail('selected original cover must not be uploaded again')};
  const result=await prepareBilibiliVideoNativeFields(page,fields,{evidenceDir,pause:async()=>{},previous:{cover:{phase:'selected_file',sha256:fields.cover.sha256,prior_urls:[]}}});
  assert.equal(result.ok,true);assert.equal(completes,1);assert.equal(result.proof.cover.phase,'complete');
});
