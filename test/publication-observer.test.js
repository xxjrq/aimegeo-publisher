const test = require('node:test');
const assert = require('node:assert/strict');
const {createPublicationObserver} = require('../src/selfmedia/publication-observer');

for (const mode of ['before', 'after', 'business_error', 'disabled']) test(`publication sink ${mode} never repeats a platform effect or changes its outcome`, async () => {
  let calls = 0;
  const failure = new Error('original business failure');
  const trace = mode === 'disabled' ? null : {async run(name, input, fn) {
    if (mode === 'before') throw new Error('sink unavailable');
    await fn();
    throw new Error('sink failed after operation');
  }};
  const observer = createPublicationObserver(trace, {record_id: 10});
  const operation = () => { calls++; if (mode === 'business_error') throw failure; return {success: true, status: 'submitted'}; };
  if (mode === 'business_error') await assert.rejects(observer.run('publication.native', operation), error => error === failure);
  else assert.deepEqual(await observer.run('publication.native', operation), {success: true, status: 'submitted'});
  assert.equal(calls, 1);
});

test('native observation exports only bounded business fields and never copies native payloads', async () => {
  const seen = [];
  const observer = createPublicationObserver({async run(name, input, fn) {seen.push(input, await fn());},
    event(name, fields) {seen.push(fields); throw new Error('ignored');}},
  {record_id: 10, lease_job_id: 20, payload: {source_article_id: 30, publish_account_id: 40, platform: 'csdn', authorization: 'private'}});
  const native = {success: true, status: 'submitted', html: '<private>', cookie: 'private', image_base64: 'private'};
  assert.equal(await observer.run('publication.native', () => native), native);
  observer.event('publication.native_receipt', native);
  assert.equal(JSON.stringify(seen).includes('private'), false);
  assert.equal(seen[0].job_id, 20);
  assert.equal(seen[0].source_article_id, 30);
});

test('a stalled observer cannot keep a native task waiting or repeat a late callback',async()=>{
  let callback,calls=0
  const observer=createPublicationObserver({run(_name,_fields,fn){callback=fn;return new Promise(()=>{})}}, {})
  const value=await observer.run('publication.native',()=>{calls++;return {status:'submitted'}})
  assert.equal(value.status,'submitted');assert.equal(calls,1)
  await callback();assert.equal(calls,1)
})
