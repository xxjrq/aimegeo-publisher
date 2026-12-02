const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const test = require('node:test');
const {prepareDouyinVideoNativeFields, readDouyinVideoNative, verifyDouyinVideoNativeFields} = require('../src/douyin-video-native');
const {__test:{assertPublisherIdentity}} = require('../src/publish-service');

test('Douyin reads a native campaign token as the selected same-name topic', t => {
  const activity = {innerText:' \nVibe知识大赏 '};
  const hashtag = {innerText:' #马斯克 '};
  const line = (innerText, token) => ({innerText,
    querySelector: () => token, querySelectorAll: () => token ? [token] : []});
  const editor = {innerText:'简介\nVibe知识大赏\n#马斯克', querySelectorAll: () => [activity, hashtag],
    children:[line('简介'), line(' \nVibe知识大赏 ', activity), line(' #马斯克 ', hashtag)]};
  const originalDocument = globalThis.document;
  t.after(() => {globalThis.document = originalDocument;});
  globalThis.document = {querySelector: () => editor, querySelectorAll: () => []};
  const state = readDouyinVideoNative();
  assert.deepEqual(state.topics, ['Vibe知识大赏','马斯克']);
  assert.deepEqual(state.topicLines, ['#Vibe知识大赏','#马斯克']);
  assert.equal(state.sourceDescription, '简介');
  editor.children[1].innerText += '额外文字';
  assert.equal(readDouyinVideoNative().topicLines[0], '');
});

test('Douyin scrolls an offscreen topic control into view before native clicking', async t => {
  let scrolled = false;
  let marked = false;
  const control = {
    innerText: '#添加话题',
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({x:459, y:scrolled ? 375 : 815, width:556, height:32}),
    contains: node => node === control,
    scrollIntoView: options => {assert.equal(options.block, 'center'); scrolled = true;},
    setAttribute: (attribute, value) => {
      assert.equal(attribute, 'data-aigeo-douyin-video-control');
      assert.equal(value, 'true');
      assert.equal(scrolled, true);
      marked = true;
    },
  };
  const originalDocument = globalThis.document;
  t.after(() => {globalThis.document = originalDocument;});
  globalThis.document = {
    querySelectorAll: () => [control],
    querySelector: () => null,
    elementFromPoint: (_, y) => y < 759 ? control : null,
  };
  const page = {
    evaluateFunction: async (fn, action) => {
      if (!action) return {sourceDescription:'简介', topics:[]};
      if (action === 'description_end') return true;
      return fn(action);
    },
    pressKey: async () => {},
    bridgeCommand: async (command, params) => {
      assert.equal(command, 'click');
      assert.equal(params.mode, 'native');
      assert.equal(marked, true);
      throw new Error('click observed');
    },
  };
  const result = await prepareDouyinVideoNativeFields(page, {description:'简介', tags:['AI周报']}, {pause: async () => {}});
  assert.equal(result.message, 'click observed');
});

test('Douyin uses the sync-normalized public handle and still rejects a different signed-in account', async () => {
  const profile = {platform_user_id:'MS4wLjAB' + 'x'.repeat(45), username:'actual_h1', nickname:'同名', login_detected:true};
  const page = {evaluateFunction:async () => profile};
  assert.equal((await assertPublisherIdentity(page,'douyin',{platform_user_id:'actual_h1'})).platform_user_id,'actual_h1');
  await assert.rejects(assertPublisherIdentity(page,'douyin',{platform_user_id:'another_h2',account_name:'同名'}), /账号与任务绑定不匹配/);
});

test('Douyin waits for the ID field while a partially loaded profile already has a nickname', async () => {
  let reads = 0;
  const page = {evaluateFunction:async () => ({platform_user_id:'MS4wLjAB' + 'x'.repeat(45),
    username:++reads < 3 ? '' : 'actual_h1',nickname:'天丁',login_detected:true})};
  const result = await assertPublisherIdentity(page,'douyin',{platform_user_id:'actual_h1'},{pause:async () => {}});
  assert.equal(result.platform_user_id,'actual_h1');
  assert.equal(reads,3);
});

test('Douyin submit verifies both covers and native topics without requiring a declaration', async () => {
  const cover = {sha256:'a'.repeat(64),path:__filename}, landscapeCover = {sha256:'b'.repeat(64),path:__filename};
  const fields = {cover,landscapeCover,tags:['AI周报','Claude'],aiGenerated:false};
  const state = {covers:{portrait:'https://cover/p.jpg',landscape:'https://cover/l.jpg'},coverDialog:false,
    ai:false,topics:['AI周报','Claude'],topicLines:['#AI周报','#Claude']};
  const proof = {cover:{portrait:{...cover,url:state.covers.portrait},landscape:{...landscapeCover,url:state.covers.landscape}}};
  const verify = (current, evidence=proof, differences={portrait:0.02, landscape:0.04}) => verifyDouyinVideoNativeFields({
    screenshot: async filename => fs.writeFile(filename, 'mock screenshot'),
    evaluateFunction: async fn => {
      if (fn.name === 'readDouyinVideoNative') return current;
      if (fn.name === 'renderedCoverRegion') return {region:{}};
      if (fn.name === 'compareCoverPixels') return differences;
    },
  },fields,evidence);
  assert.equal((await verify(state)).ok,true);
  assert.equal((await verify({...state,topics:[]})).ok,false);
  assert.equal((await verify({...state,topicLines:['#AI周报','#Claude#Plain']})).ok,false);
  assert.equal((await verify({...state,coverDialog:true})).ok,false);
  assert.equal((await verify(state,{cover:{portrait:proof.cover.portrait}})).ok,false);
  const advisory = await verify(state,proof,{portrait:0.02, landscape:0.10});
  assert.equal(advisory.ok,true);
  assert.equal(advisory.evidence.cover_pixel_match,false);
  assert.equal((await verifyDouyinVideoNativeFields({
    screenshot: async filename => fs.writeFile(filename, 'mock screenshot'),
    evaluateFunction: async fn => {
      if (fn.name === 'readDouyinVideoNative') return state;
      if (fn.name === 'renderedCoverRegion') return {region:{}};
      if (fn.name === 'compareCoverPixels') return {portrait:0.02, landscape:0.10};
    },
  },fields,proof,{strictPixelMatch:true})).ok,false);
  assert.equal((await verify({...state,ai:null})).ok,true);
});

function coverPreparationPage({crop = true, wrongRatio = false, resume = false} = {}) {
  const fields = {description:'简介',tags:[],cover:{path:__filename,sha256:'a'.repeat(64),size:100},
    landscapeCover:{path:__filename,sha256:'b'.repeat(64),size:200}};
  const state = {sourceDescription:'简介',topics:[],topicLines:[],covers:{portrait:'',landscape:''},
    coverDialog:resume,coverCrop:resume ? {loaded:true,width:1080,height:1440} : null};
  let axis = 'portrait';
  let marked;
  let selected;
  const actions = [];
  const page = {
    evaluateFunction: async (fn, action, value) => {
      if (fn.name === 'readDouyinVideoNative') return structuredClone(state);
      if (fn.name === 'renderedCoverRegion') return {region:{}};
      if (fn.name === 'compareCoverPixels') return {portrait:0,landscape:0};
      if (fn.name !== 'markDouyinControl') return selected;
      marked = action;
      axis = value;
      if (action === 'cover_open') state.coverDialog = true;
      if (action === 'cover_done') return !state.coverCrop;
      return true;
    },
    uploadFiles: async () => {
      actions.push('upload:' + axis);
      selected = axis === 'portrait' ? fields.cover : fields.landscapeCover;
      if (crop) state.coverCrop = {loaded:true,width:axis === 'portrait' && !wrongRatio ? 1080 : 1440,
        height:axis === 'portrait' && !wrongRatio ? 1440 : 1080};
    },
    bridgeCommand: async () => {
      actions.push(marked + ':' + axis);
      if (marked === 'cover_crop_save') state.coverCrop = null;
      if (marked === 'cover_done') {
        assert.equal(state.coverCrop, null);
        state.coverDialog = false;
        state.covers[axis] = 'https://cover.example/' + axis + '.png';
      }
    },
    screenshot: async filename => fs.writeFile(filename, 'mock screenshot'),
  };
  const previous = resume ? {cover_setup:{before:{portrait:'',landscape:''},selected:{portrait:fields.cover}}} : {};
  return {page,fields,actions,previous};
}

test('Douyin saves each nested crop before completing the corresponding cover', async () => {
  const {page,fields,actions} = coverPreparationPage();
  const result = await prepareDouyinVideoNativeFields(page,fields,{pause:async () => {}});
  assert.equal(result.ok,true);
  for (const axis of ['portrait','landscape']) {
    assert.ok(actions.indexOf('cover_crop_save:' + axis) > actions.indexOf('upload:' + axis));
    assert.ok(actions.indexOf('cover_done:' + axis) > actions.indexOf('cover_crop_save:' + axis));
  }
});

test('Douyin still completes covers when no nested crop is shown', async () => {
  const {page,fields,actions} = coverPreparationPage({crop:false});
  const result = await prepareDouyinVideoNativeFields(page,fields,{pause:async () => {}});
  assert.equal(result.ok,true);
  assert.equal(actions.some(action => action.startsWith('cover_crop_save:')),false);
});

test('Douyin preserves a crop with the wrong source orientation without saving it', async () => {
  const {page,fields,actions} = coverPreparationPage({wrongRatio:true});
  const result = await prepareDouyinVideoNativeFields(page,fields,{pause:async () => {}});
  assert.equal(result.ok,false);
  assert.match(result.message,/横竖封面比例不符/);
  assert.deepEqual(actions,['cover_open:portrait','upload:portrait']);
});

test('Douyin resumes a bound pending crop without uploading that cover again', async () => {
  const {page,fields,actions,previous} = coverPreparationPage({resume:true});
  const result = await prepareDouyinVideoNativeFields(page,fields,{pause:async () => {},previous});
  assert.equal(result.ok,true);
  assert.equal(actions.includes('upload:portrait'),false);
  assert.ok(actions.includes('cover_crop_save:portrait'));
  assert.ok(actions.includes('upload:landscape'));
});

test('Douyin preserves an unbound pending crop for the original executor to reconcile', async () => {
  const {page,fields,actions} = coverPreparationPage({resume:true});
  const result = await prepareDouyinVideoNativeFields(page,fields,{pause:async () => {}});
  assert.equal(result.ok,false);
  assert.match(result.message,/缺少原封面绑定/);
  assert.deepEqual(actions,[]);
});

test('Douyin reads the source dimensions of a visible nested crop separately from the outer editor', t => {
  const image = {complete:true,naturalWidth:1080,naturalHeight:1440};
  const dialog = {innerText:'设置封面\n取消保存',getClientRects:() => [{}],
    querySelector:selector => selector === 'img.ReactCrop__image' ? image : null};
  const originalDocument = globalThis.document;
  t.after(() => {globalThis.document = originalDocument;});
  globalThis.document = {querySelector:() => null,
    querySelectorAll:selector => selector === '.semi-modal-content' ? [dialog] : []};
  assert.deepEqual(readDouyinVideoNative().coverCrop,{loaded:true,width:1080,height:1440});
  image.complete = false;
  assert.equal(readDouyinVideoNative().coverCrop.loaded,false);
});
