const test = require('node:test');
const assert = require('node:assert/strict');
const {maybePublishXiaohongshu} = require('../src/selfmedia/xiaohongshu/xiaohongshu-workflow');

function buttonTree() {
  return {root: {nodeName: 'HTML', children: [{nodeName: 'XHS-PUBLISH-BTN', nodeId: 10,
    attributes: ['submit-disabled', 'false'], shadowRoots: [{nodeName: '#document-fragment', children: [
      {nodeName: 'BUTTON', nodeId: 3, children: [{nodeValue: '发布'}]}
    ]}]}]}};
}

function page({callError, successNotice = false} = {}) {
  const calls = [];
  return {calls, evaluateFunction: async () => ({}), send: async (method, args, timeoutMs) => {
      calls.push({method, timeoutMs});
      if (method === 'DOM.getDocument') return buttonTree();
      if (method === 'DOM.resolveNode') return {object: {objectId: 'button'}};
      if (method === 'Runtime.callFunctionOn') throw callError;
      if (method === 'Runtime.releaseObject') return {};
      if (method === 'Runtime.evaluate') return {result: {value: successNotice
        ? {success: true, href: 'https://creator.xiaohongshu.com/publish/success', pageTitle: '发布成功', evidence: '发布成功'}
        : {success: false, href: 'https://creator.xiaohongshu.com/publish/publish', pageTitle: '创作中心', evidence: ''}}};
      throw new Error(`unexpected ${method}`);
    }};
}

test('a final-call navigation error is reconciled only by a native success notice', async () => {
  const error = Object.assign(new Error('target navigated'), {xhsFinalClickAttempted: true, xhsButtonText: '发布',
    xhsFinalClickEvidence:{phase:'runtime_call_function_on',name:'Error',code:'',http_status:null,failure_kind:'unknown'}});
  const result = await maybePublishXiaohongshu(page({callError: error, successNotice: true}), {publish: true, title: '测试'});
  assert.equal(result.submitted, true);
  assert.equal(result.readback, 'native_success_notice');
  assert.equal(result.submit_count, 1);
});

test('a final-call error without readback evidence remains unknown and forbids resubmission', async () => {
  const secret = 'secret=do-not-persist';
  const error = Object.assign(new Error(`Runtime transport failed ${secret}`), {xhsFinalClickAttempted: true, xhsButtonText: '发布',
    name:'RuntimeError with unsafe detail',code:secret,httpStatus:503});
  const target = page({callError: error});
  const result = await maybePublishXiaohongshu(target, {publish: true, title: '测试'});
  assert.equal(result.attempted, true);
  assert.equal(result.submitted, false);
  assert.equal(result.submission_uncertain, true);
  assert.equal(result.no_resubmit, true);
  assert.equal(target.calls.filter(call => call.method === 'Runtime.callFunctionOn').length, 1);
  assert.equal(target.calls.filter(call => call.method === 'Runtime.evaluate').length, 1);
  assert.deepEqual(result.final_click_evidence,{phase:'runtime_call_function_on',name:'Error',code:'',http_status:503,failure_kind:'unknown'});
  assert.equal(JSON.stringify(result).includes(secret),false);
});

test('only the exact known browser connection closed class is retained', async () => {
  const error = Object.assign(new Error('Browser connection closed: browser-private-id'), {
    xhsFinalClickAttempted:true,xhsButtonText:'发布',httpStatus:502,code:'ERR_BRIDGE'
  });
  const result = await maybePublishXiaohongshu(page({callError:error}),{publish:true,title:'测试'});
  assert.equal(result.submission_uncertain,true);
  assert.deepEqual(result.final_click_evidence,{phase:'runtime_call_function_on',name:'Error',code:'ERR_BRIDGE',http_status:502,failure_kind:'browser_connection_closed'});
  assert.equal(JSON.stringify(result).includes('browser-private-id'),false);
});
