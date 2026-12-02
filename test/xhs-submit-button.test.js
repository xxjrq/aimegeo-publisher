const test = require('node:test');
const assert = require('node:assert/strict');
const {clickXhsSubmitOnce} = require('../src/selfmedia/xiaohongshu/xhs-submit-button');

function tree({disabled = false, label = '发布'} = {}) {
  return {root: {nodeName: 'HTML', children: [{nodeName: 'XHS-PUBLISH-BTN', nodeId: 10,
    attributes: ['submit-disabled', disabled ? 'true' : 'false'], shadowRoots: [{nodeName: '#document-fragment', children: [
      {nodeName: 'BUTTON', nodeId: 2, children: [{nodeValue: '暂存离开'}]},
      {nodeName: 'BUTTON', nodeId: 3, children: [{nodeValue: label}]}
    ]}]}]}};
}

function page({callResult = {clicked: true, buttonText: '发布'}, callError = null} = {}) {
  const actions = [];
  return {actions, evaluateFunction: async () => {}, send: async (method, args) => {
    actions.push({method, args});
    if (method === 'DOM.getDocument') return tree();
    if (method === 'DOM.resolveNode') return {object: {objectId: 'button-object'}};
    if (method === 'Runtime.callFunctionOn') {
      if (callError) throw callError;
      assert.match(args.functionDeclaration, /this\.click\(\)/);
      assert.match(args.functionDeclaration, /this\.tagName !== 'BUTTON'/);
      assert.match(args.functionDeclaration, /this\.disabled/);
      assert.match(args.functionDeclaration, /host\.getAttribute\('submit-disabled'\)/);
      return {result: {value: callResult}};
    }
    if (method === 'Runtime.releaseObject') return {};
    throw new Error(`unexpected CDP method ${method}`);
  }};
}

test('resolves the exact closed-shadow button then invokes its native handler once', async () => {
  const target = page(); let intents = 0;
  const result = await clickXhsSubmitOnce(target, {beforeSubmit: async () => {intents++;}});
  assert.equal(result.clicked, true);
  assert.equal(result.submitCount, 1);
  assert.equal(result.via, 'CDP resolved native button handler');
  assert.equal(intents, 1);
  assert.deepEqual(target.actions.map(action => action.method), [
    'DOM.getDocument', 'DOM.resolveNode', 'Runtime.callFunctionOn', 'Runtime.releaseObject'
  ]);
  assert.equal(target.actions[1].args.nodeId, 3);
  assert.equal(target.actions[2].args.objectId, 'button-object');
});

test('button-state drift is rejected by the resolved-node check without a click', async () => {
  const target = page({callResult: {clicked: false, reason: 'button_text_changed'}}); let intents = 0;
  const result = await clickXhsSubmitOnce(target, {beforeSubmit: async () => {intents++;}});
  assert.equal(result.clicked, false);
  assert.equal(result.attempted, true);
  assert.equal(intents, 1);
  assert.equal(target.actions.filter(action => action.method === 'Runtime.callFunctionOn').length, 1);
});

test('a final call error is marked uncertain and is never replayed', async () => {
  const error = Object.assign(new Error('target navigated'), {bridgeAction: 'cdp', cdpMethod: 'Runtime.callFunctionOn'});
  const target = page({callError: error}); let intents = 0;
  await assert.rejects(clickXhsSubmitOnce(target, {beforeSubmit: async () => {intents++;}}), /target navigated/);
  assert.equal(error.xhsFinalClickAttempted, true);
  assert.equal(error.xhsSubmitCount, 1);
  assert.equal(intents, 1);
  assert.equal(target.actions.filter(action => action.method === 'Runtime.callFunctionOn').length, 1);
  assert.equal(target.actions.filter(action => action.method === 'Runtime.releaseObject').length, 1);
});

test('pre-intent checks reject a disabled host and a non-final button label', async () => {
  const disabled = page(); disabled.send = async (method, args) => {
    if (method === 'DOM.getDocument') return tree({disabled: true});
    throw new Error(`unexpected ${method}`);
  };
  assert.equal((await clickXhsSubmitOnce(disabled)).clicked, false);
  const wrong = page(); wrong.send = async (method, args) => {
    if (method === 'DOM.getDocument') return tree({label: '暂存离开'});
    throw new Error(`unexpected ${method}`);
  };
  assert.equal((await clickXhsSubmitOnce(wrong)).clicked, false);
});

test('intent failure and cancellation stop before the final CDP call', async () => {
  const first = page();
  await assert.rejects(clickXhsSubmitOnce(first, {beforeSubmit: async () => {throw Error('lease lost');}}), /lease lost/);
  assert.equal(first.actions.some(action => action.method === 'Runtime.callFunctionOn'), false);
  const second = page(); const controller = new AbortController(); controller.abort(Error('cancelled'));
  await assert.rejects(clickXhsSubmitOnce(second, {signal: controller.signal}), /cancelled/);
  assert.equal(second.actions.some(action => action.method === 'Runtime.callFunctionOn'), false);
});
