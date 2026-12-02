const test = require('node:test');
const assert = require('node:assert/strict');
const { __test } = require('../src/publish-service');
const { classifyPublication, safePublicationResult } = require('../src/selfmedia-publication-policy');
const { maybePublishXiaohongshu } = require('../src/selfmedia/xiaohongshu/xiaohongshu-workflow');

function xhsButtonTree() {
  return { root: { nodeName: 'HTML', children: [{ nodeName: 'XHS-PUBLISH-BTN', nodeId: 10,
    attributes: ['submit-disabled', 'false'], shadowRoots: [{ nodeName: '#document-fragment', children: [
      { nodeName: 'BUTTON', nodeId: 3, children: [{ nodeValue: '发布' }] }
    ] }] }] } };
}

test('Toutiao status read uses bounded retries and a bounded native API fetch timeout', async () => {
  const calls = [];
  let clock = 100;
  const result = await __test.queryToutiaoStatus({}, 'budget probe', {
    retries: 2, interval: 3, pages: 1, pageSize: 20, fetchTimeoutMs: 1800, totalTimeoutMs: 10,
    now: () => clock,
    wait: async ms => { clock += ms; },
    read: async (_page, fn, args, timeoutMs) => {
      calls.push({ args: args[0], timeoutMs });
      clock += timeoutMs;
      return { success: false, title: '', status: 'unknown' };
    }
  });
  assert.equal(result.success, false);
  assert.equal(calls.length, 1);
  assert.ok(calls.every(call => call.args.requestTimeoutMs <= 1800 && call.args.maxPages === 1));
  assert.ok(calls[0].timeoutMs <= 10);
});

test('actual XHS publish terminal returns pending within budget after one native click and a bounded hung read', async () => {
  const calls = [];
  const page = {
    evaluateFunction: async () => undefined,
    send: async (method, params, timeoutMs) => {
      calls.push({ method, timeoutMs });
      if (method === 'DOM.getDocument') return xhsButtonTree();
      if (method === 'DOM.resolveNode') return { object: { objectId: 'verified-button' } };
      if (method === 'Runtime.callFunctionOn') return { result: { value: { clicked: true, buttonText: '发布' } } };
      if (method === 'Runtime.releaseObject') return {};
      if (method === 'Runtime.evaluate') {
        assert.ok(timeoutMs <= 35);
        // Model a stalled read with the same timeout contract provided by CdpPage.send.
        await new Promise((resolve, reject) => setTimeout(() => reject(new Error('Runtime.evaluate 调用超时')), timeoutMs));
      }
      throw new Error(`unexpected read/write operation: ${method}`);
    }
  };
  const started = Date.now();
  const result = await maybePublishXiaohongshu(page, { publish: true, title: '预算验证', publishTimeoutMs: 35 });
  assert.equal(result.submitted, false);
  assert.equal(result.receipt_pending, true);
  assert.equal(result.submission_uncertain, true);
  assert.equal(result.no_resubmit, true);
  assert.equal(calls.filter(call => call.method === 'Runtime.callFunctionOn').length, 1);
  assert.equal(calls.filter(call => call.method === 'Runtime.evaluate').length, 1);
  assert.equal(calls.find(call => call.method === 'Runtime.evaluate').timeoutMs, 35);
  assert.ok(Date.now() - started < 250);
});

test('bounded native read passes its deadline to CDP and does not race an orphan command', async () => {
  let observed;
  const page = { send: async (method, params, timeoutMs) => {
    observed = { method, params, timeoutMs };
    await new Promise((resolve, reject) => setTimeout(() => reject(new Error('Runtime.evaluate 调用超时')), timeoutMs));
  } };
  await assert.rejects(__test.evaluateFunctionWithTimeout(page, () => document.title, [], 12), /Runtime.evaluate 调用超时/);
  assert.equal(observed.method, 'Runtime.evaluate');
  assert.equal(observed.timeoutMs, 12);
  assert.equal(observed.params.awaitPromise, true);
  assert.equal(observed.params.userGesture, false);
});

test('Toutiao explicit rejected, draft, duplicate and ID-less rows cannot count as accepted receipts', async () => {
  const originalFetch = global.fetch;
  try {
    for (const article of [
      { title: 'same', status_desc: '发布失败', item_id: '1' },
      { title: 'same', status_desc: '审核未通过', item_id: '1' },
      { title: 'same', status_desc: '草稿', item_id: '1' },
      { title: 'same', status_desc: '审核中', item_id: '' },
      { title: 'same', status_desc: '审核中', item_id: '1' },
    ]) {
      global.fetch = async () => ({ json: async () => ({ data: { articles: [article] } }) });
      const result = await __test.queryToutiaoStatus({}, 'same', {
        retries: 0, pages: 1, totalTimeoutMs: 100, read: async (_page, fn, args) => fn(...args)
      });
      assert.equal(result.success, article.status_desc === '审核中' && article.item_id === '1');
    }
    global.fetch = async () => ({ json: async () => ({ data: { articles: [
      { title: 'same', status_desc: '审核中', item_id: '1' },
      { title: 'same', status_desc: '审核中', item_id: '2' },
    ] } }) });
    const duplicate = await __test.queryToutiaoStatus({}, 'same', {
      retries: 0, pages: 1, totalTimeoutMs: 100, read: async (_page, fn, args) => fn(...args)
    });
    assert.equal(duplicate.success, false);
    assert.equal(duplicate.status, 'unknown');
  } finally {
    global.fetch = originalFetch;
  }
});

test('missing receipt is explicitly pending and permanently marked no-resubmit', () => {
  const result = __test.pendingSubmissionReceipt('头条', '未读取到回执');
  assert.equal(result.success, false);
  assert.equal(result.status, 'submission_unknown');
  assert.equal(result.receipt_pending, true);
  assert.equal(result.submission_uncertain, true);
  assert.equal(result.no_resubmit, true);
  assert.match(result.message, /保留提交意图/);
  assert.equal(classifyPublication(result), 'submission_unknown');
  const safe = safePublicationResult({ ...result, status: classifyPublication(result) });
  assert.equal(safe.status, 'submission_unknown');
  assert.equal(safe.receipt_pending, true);
  assert.equal(safe.submission_uncertain, true);
  assert.equal(safe.no_resubmit, true);
});
