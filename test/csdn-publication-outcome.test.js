const test = require('node:test');
const assert = require('node:assert/strict');
const {JSDOM} = require('../../../app/frontend/node_modules/jsdom');
const {readCsdnPublicationOutcome, csdnDailyLimitResult} = require('../src/selfmedia/csdn-publication-outcome');
const {classifyDispatchedPublication, safePublicationResult} = require('../src/selfmedia-publication-policy');

test('native explicit daily limit is failed with its actual final-call count, never a user challenge or unknown', () => {
  for (const count of [0, 1]) {
    const result = csdnDailyLimitResult({url: 'https://editor.csdn.net/md/', editor_title: '原题',
      native_messages: ['今日发文额度已用完，可戳这里提升额度']}, '原题', {submitCount: count, observedAt: '2026-10-25T02:29:00Z'});
    assert.equal(result.retry_after, '2026-10-25T16:00:00.000Z');
    assert.equal(result.submit_count, count);
    assert.equal(result.submission_uncertain, false);
    assert.equal(classifyDispatchedPublication(result, true), 'failed');
    const safe = safePublicationResult(safePublicationResult(result));
    assert.equal(safe.native_rejection.message, result.native_rejection.message);
    assert.equal(safe.failure_code, 'native_daily_publish_limit');
    assert.equal(safe.requires_user_action, false);
  }
});

test('marketing, wrong source, wrong domain, or missing explicit message cannot clear unknown', () => {
  const base = {url: 'https://editor.csdn.net/md/', editor_title: '原题', native_messages: ['今日发文已达上限']};
  for (const state of [{...base, native_messages: ['发文上限卡住了？开通会员']}, {...base, editor_title: '别篇'},
    {...base, url: 'https://example.com/'}, {...base, native_messages: []}]) {
    assert.equal(csdnDailyLimitResult(state, '原题', {submitCount: 1}), null);
  }
});

test('browser reader excludes article prose and hidden messages but reads native visible limit text', () => {
  const dom = new JSDOM('<input class="article-bar__title--input" value="原题"><article>今日发文已达上限</article>'
    + '<div style="display:none">今日发文已达上限</div><div class="native"><span>今日发文额度已用完</span></div>',
  {url: 'https://editor.csdn.net/md/', runScripts: 'outside-only'});
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({width: 100, height: 20});
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {get() {return this.textContent;}});
  try {
    const result = dom.window.eval(`(${readCsdnPublicationOutcome.toString()})()`);
    assert.deepEqual(Array.from(result.native_messages), ['今日发文额度已用完']);
  } finally {dom.window.close();}
});

test('recognizes 当前已达发文上限 as native_daily_publish_limit without unknown', () => {
  const dom = new JSDOM('<input class="article-bar__title--input" value="原题"><div class="modal">当前已达发文上限，可开通会员提升额度</div>',
  {url: 'https://editor.csdn.net/md/', runScripts: 'outside-only'});
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({width: 100, height: 20});
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {get() {return this.textContent;}});
  try {
    const state = dom.window.eval(`(${readCsdnPublicationOutcome.toString()})()`);
    assert.deepEqual(Array.from(state.native_messages), ['当前已达发文上限，可开通会员提升额度']);
    const result = csdnDailyLimitResult(state, '原题', {submitCount: 1, observedAt: '2026-12-02T11:42:00Z'});
    assert.equal(result.failure_code, 'native_daily_publish_limit');
    assert.equal(result.accepted, false);
    assert.equal(result.submission_uncertain, false);
    assert.equal(classifyDispatchedPublication(result, true), 'failed');
  } finally {dom.window.close();}
});
