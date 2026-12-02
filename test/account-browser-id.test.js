const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveAccountBrowserId, accountEnvironmentCandidates } = require('../src/account-browser-id');

test('优先使用 easy_webbridge_browser_id，并统一 easybr- 前缀', () => {
  const resolved = resolveAccountBrowserId({ payload: { platform: 'xiaohongshu', easy_webbridge_browser_id: 'easybr-6a7bdf989d46d015154d2aef', browser_id: 'easybr-6a7bdf989d46d015154d2aef', environment_id: '6a7bdf989d46d015154d2aef' } });
  assert.equal(resolved.browser_id, '6a7bdf989d46d015154d2aef');
  assert.equal(resolved.easy_webbridge_browser_id, 'easybr-6a7bdf989d46d015154d2aef');
  assert.equal(resolved.source, 'easy_webbridge_browser_id');
  assert.deepEqual(resolved.conflicts, []);
});

test('只有 browerid 的老账号也能解析（bilibili 112 这类）', () => {
  const resolved = resolveAccountBrowserId({ payload: { platform: 'bilibili', environment_id: '6a7bdf989d46d015154d2aef', browerid: '6a7bdf989d46d015154d2aef' } });
  assert.equal(resolved.browser_id, '6a7bdf989d46d015154d2aef');
  assert.equal(resolved.source, 'browerid');
});

test('只有 wb_id 的微博账号也能解析（weibo 2189 这类）', () => {
  const resolved = resolveAccountBrowserId({ payload: { platform: 'weibo', environment_id: '6ab1e4e69d46d015154d5064', wb_id: 'easybr-6ab1e4e69d46d015154d5064' } });
  assert.equal(resolved.browser_id, '6ab1e4e69d46d015154d5064');
  assert.equal(resolved.source, 'wb_id');
});

test('environment_id 与 browerid 不一致时暴露冲突，并以 browerid 为准', () => {
  const resolved = resolveAccountBrowserId({ payload: { platform: 'baijiahao', environment_id: '6ab1e4e69d46d015154d5064', browerid: '69c8d99735b7d20a9b26a0f1' } });
  assert.equal(resolved.browser_id, '69c8d99735b7d20a9b26a0f1');
  assert.deepEqual(resolved.conflicts.map(item => item.field), ['browerid', 'environment_id']);
});

test('没有任何环境字段时返回空，不猜环境', () => {
  const resolved = resolveAccountBrowserId({ payload: { platform: 'zhihu' } });
  assert.equal(resolved.browser_id, '');
  assert.deepEqual(accountEnvironmentCandidates({ payload: { platform: 'zhihu' } }), []);
});
