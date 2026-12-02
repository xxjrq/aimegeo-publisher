const test = require('node:test');
const assert = require('node:assert/strict');
const {__test} = require('../src/publish-service');

test('Toutiao reconnect retries only the same owned target after a transient read-only connection loss', async () => {
  const events = [];
  let connects = 0;
  const target = {id: 'tab-7'};
  const page = await __test.reconnectOwnedTargetReadOnly('controlled', target, {
    attempts: 3,
    delayMs: 0,
    getPages: async () => {events.push('list'); return [{id: 'tab-7', ownedByTask: true}];},
    connectTargetPage: async (_http, live, timeout) => {
      events.push(['connect', live.id, timeout]);
      connects += 1;
      if (connects < 2) throw new Error('Browser connection closed: <target>');
      return {tabId: live.id};
    }
  });
  assert.deepEqual(page, {tabId: 'tab-7'});
  assert.deepEqual(events, ['list', ['connect', 'tab-7', 15000], 'list', ['connect', 'tab-7', 15000]]);
});

test('Toutiao reconnect does not connect to an unowned target and stays bounded', async () => {
  let listed = 0;
  let connected = 0;
  await assert.rejects(__test.reconnectOwnedTargetReadOnly('controlled', {id: 'tab-7'}, {
    attempts: 2,
    delayMs: 0,
    getPages: async () => {listed += 1; return [{id: 'tab-7', ownedByTask: false}];},
    connectTargetPage: async () => {connected += 1; return {};}
  }), /原任务标签不再存在/);
  assert.equal(listed, 2);
  assert.equal(connected, 0);
});

test('cleanup preserves the owned upload page through shared execution state', async () => {
  let pageClosed = false;
  const executionState = {preserveTaskPageOnUploadFailure: true};
  const job = {executionState};
  await __test.cleanupPublishingControl({close: async () => {pageClosed = true;}}, {http: 'controlled'}, job, async () => {});
  assert.equal(pageClosed, false);
  assert.equal(executionState.uploadPagePreservedForReconciliation, true);
});

test('Toutiao upload confirmation invokes the native confirm once without synthetic replay', async () => {
  let evaluations = 0;
  let clicks = 0;
  const confirmed = await __test.confirmImageUploadDialog({
    evaluateFunction: async () => {evaluations += 1; return {ok: true, x: 10, y: 20, text: '确定'};},
    click: async (x, y) => {assert.equal(x, 10); assert.equal(y, 20); clicks += 1;}
  }, 'toutiao');
  assert.equal(confirmed, true);
  assert.equal(evaluations, 1);
  assert.equal(clicks, 1);
});

test('Toutiao Easy WebBridge confirmation clicks one enabled DOM button in the background and verifies the effect', async () => {
  const events = [];
  let state = {dialog_visible: true, body_image_count: 0};
  let controlReads = 0;
  const page = {
    bridgeCommand: async (action, args) => {
      events.push([action, args]);
      if (action === 'snapshot') return {interactive: [
        {tag: 'button', text: '取消', ref: '@e1', disabled: false},
        {tag: 'button', text: '确定', ref: '@e2', disabled: false}
      ]};
      assert.equal(action, 'click');
      assert.deepEqual(args, {selector: '@e2', mode: 'dom'});
      state = {dialog_visible: false, body_image_count: 1};
    },
    evaluateFunction: async () => ++controlReads === 1 ? {allowed: true, candidate_count: 1,
      disabled: false, in_viewport: true, hit_test: true} : state
  };
  const confirmed = await __test.waitForImageUploadDialog(page, 'toutiao', {timeoutMs: 10, intervalMs: 1, wait: async () => {}});
  assert.equal(confirmed, true);
  assert.deepEqual(events.map(([action]) => action), ['snapshot', 'click']);
  assert.equal(page.__toutiaoNativeConfirmationAttempted, true);
  assert.equal(page.__toutiaoNativeConfirmControl.allowed, true);
});

test('Toutiao native confirmation does not click again when the dialog remains open', async () => {
  const events = [];
  let reads = 0, controlReads = 0, now = 0;
  const page = {
    bridgeCommand: async (action, args) => {
      events.push([action, args]);
      if (action === 'snapshot') return {interactive: [{tag: 'button', text: '确定', ref: '@e7', disabled: false}]};
      return {clicked: true};
    },
    evaluateFunction: async () => {
      if (++controlReads === 1) return {allowed: true, candidate_count: 1, disabled: false,
        in_viewport: true, hit_test: true};
      reads += 1; return {dialog_visible: true, body_image_count: 0};
    }
  };
  const confirmed = await __test.waitForImageUploadDialog(page, 'toutiao', {timeoutMs: 1, intervalMs: 1,
    now: () => now, wait: async ms => {now += ms;}});
  assert.equal(confirmed, false);
  assert.deepEqual(events.map(([action]) => action), ['snapshot', 'click']);
  assert.equal(reads, 3);
  assert.equal(page.__toutiaoNativeConfirmControl.allowed, true);
});

test('Toutiao does not repeat confirmation when a dialog remains visible', async () => {
  let clicks = 0;
  const result = await __test.closeBlockingUploadDialog({
    evaluateFunction: async () => ({blocking: true, action: 'confirm', text: '确定'})
  }, 'toutiao', {allowConfirm: false});
  assert.equal(result.blocking, true);
  assert.equal(result.skipped_repeat_confirmation, true);
  assert.equal(clicks, 0);
});
