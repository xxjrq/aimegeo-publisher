const test = require('node:test');
const assert = require('node:assert/strict');
const {createNativeVideoEditor, readSocialVideoAccount, readSocialVideoReceipt} = require('../src/social-video-native');
const {socialVideoAccount} = require('../src/social-video-publisher');

function youtubePage(t, rows, text = '静寺 AI 实验室\nChannel content') {
  const account = socialVideoAccount('youtube', {
    platform_user_id: 'UC5WSaN1p8K2DpsJTnSFHEaQ',
    account_name: '静寺 AI 实验室',
  });
  const original = {document: globalThis.document, location: globalThis.location};
  t.after(() => Object.assign(globalThis, original));
  globalThis.location = new URL(account.url);
  globalThis.document = {
    body: {innerText: text},
    querySelector: selector => selector === '#create-icon,ytcp-video-row' ? {} : null,
    querySelectorAll: selector => selector === 'ytcp-video-row' ? rows : [],
  };
  return account;
}

test('YouTube deduplication excludes only the original matching private draft', t => {
  const title = '本周 AI 五件大事';
  const videoId = 'abcDEF_1234';
  const original = {innerText: title + '\nDraft', querySelectorAll: () => [{pathname: '/video/' + videoId + '/edit'}]};
  const rows = [original];
  const account = youtubePage(t, rows, '静寺 AI 实验室\nChannel content\n' + title);
  assert.equal(readSocialVideoAccount('youtube', account, title).duplicate, true);
  assert.equal(readSocialVideoAccount('youtube', account, title, videoId).duplicate, false);
  rows.push({innerText: title + '\nPublic'});
  assert.equal(readSocialVideoAccount('youtube', account, title, videoId).duplicate, true);
  rows.pop();
  original.innerText = title + '\nPublic';
  assert.equal(readSocialVideoAccount('youtube', account, title, videoId).duplicate, true);
});

test('native social video receipts distinguish a valid confirmation from the editor state', t => {
  youtubePage(t, [], 'Reel settings\nPost');
  assert.equal(readSocialVideoReceipt('facebook'), null);
  document.body.innerText = 'Your Post is successfully shared with EVERYONE';
  assert.equal(readSocialVideoReceipt('facebook').message, document.body.innerText);
  document.body.innerText = 'Your reel has been shared.';
  assert.equal(readSocialVideoReceipt('instagram').message, document.body.innerText);
  document.body.innerText = '视频已上传成功，将在转码后发布，发布进度请查';
  assert.equal(readSocialVideoReceipt('weibo').message, document.body.innerText);
});

test('Facebook waits for the AI checkbox to receive a native click and reads back its checked state', async t => {
  const original = globalThis.document;
  t.after(() => { globalThis.document = original; });

  let hitTests = 0;
  let clicks = 0;
  const option = {
    checked: false,
    getAttribute: name => name === 'aria-label' ? 'Add AI label' : null,
    getBoundingClientRect: () => ({x: 350, y: 468, width: 52, height: 28}),
    scrollIntoView() {},
  };
  const settings = {
    innerText: 'Reel settings\nAnyone on or off Facebook',
    getClientRects: () => [{}],
    querySelectorAll: selector => selector === '[role=switch]' ? [option] : [],
  };
  globalThis.document = {
    querySelectorAll: selector => selector === '[role=dialog]' ? [settings] : [{value: '模型榜单', getClientRects: () => [{}]}],
    elementFromPoint: () => ++hitTests === 1 ? null : option,
  };
  const page = {
    evaluateFunction: async (fn, ...args) => fn(...args),
    async click(x, y) {
      assert.deepEqual([x, y], [376, 482]);
      option.checked = true;
      clicks++;
    },
  };
  const wait = async probe => (await probe()) || await probe();
  const editor = createNativeVideoEditor({page, platform: 'facebook', fields: {
    title: '模型榜单', tags: [], aiGenerated: true,
  }, wait});
  const evidence = await editor.prepare({}, () => {});
  assert.equal(hitTests, 2);
  assert.equal(clicks, 1);
  assert.equal(evidence.ai_statement_verified, true);
});

test('Facebook can prepare and verify a Reel without reading an optional AI switch', async () => {
  const page = {
    async evaluateFunction(fn) {
      assert.notEqual(fn.name, 'readMetaAiLabel');
      return true;
    },
  };
  const editor = createNativeVideoEditor({page, platform: 'facebook', fields: {
    title: '代码渲染的模型榜单', tags: [], aiGenerated: false,
  }, wait: async probe => probe()});

  const evidence = await editor.prepare({ai_statement_verified: true}, () => {});
  await editor.verify(evidence);
  assert.equal(evidence.caption_verified, true);
  assert.equal(evidence.visibility, 'public');
  assert.equal(evidence.ai_statement_verified, undefined);
});

test('a Reel requiring its custom cover cannot submit with only the default preview', async () => {
  const cover = {sha256: 'expected-cover'};
  const page = {evaluateFunction: async () => true};
  const editor = createNativeVideoEditor({page, platform: 'facebook', fields: {
    title: '一支原创动画', tags: [], cover, requireCover: true, aiGenerated: false,
  }});
  await assert.rejects(editor.verify({cover_selection: true}), /指定的 Reel 封面未核实/);
  await assert.rejects(editor.verify({cover_sha256: 'different-cover'}), /指定的 Reel 封面未核实/);
  await editor.verify({cover_sha256: cover.sha256});
});

test('YouTube checks the native publish button instead of matching both the wrapper and its button', async () => {
  const page = {
    async evaluateFunction(fn, options) {
      if (fn.name === 'markSocialControl') {
        assert.deepEqual(options.label, ['Publish', '发布']);
        assert.equal(options.scope, 'ytcp-uploads-dialog');
        assert.match(options.selector, /#done-button button/);
      }
      return true;
    },
  };
  const editor = createNativeVideoEditor({page, platform: 'youtube', fields: {title: '古风短片', tags: []},
    wait: async probe => probe()});
  await editor.verify({fields_written: true});
});
