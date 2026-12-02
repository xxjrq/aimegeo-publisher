const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const {createRequire} = require('node:module');
const {JSDOM} = createRequire(path.resolve(__dirname, '../../../app/frontend/package.json'))('jsdom');
const {__test} = require('../src/publish-service');
const coverURL = 'https://i-blog.csdnimg.cn/verified-cover.png';
const tags = ['文章发布', '公开核验'];
const title = '这是文章标题';
const summary = '这是冻结的文章摘要，说明适用范围和操作结论，与标题分别保存。';
function fixture(t, initial = '') {
  const dom = new JSDOM(`<input class="article-bar__title--input"><textarea id="outside">用户原有编辑内容</textarea>
    <div class="modal"><div class="publish-article-modal__header">发布文章</div>
    <div class="form-entry"><label class="form-entry__label">其他内容</label><textarea id="decoy" placeholder="内容摘要">保留其他字段</textarea></div>
    <div class="form-entry" id="summary-row"><label class="form-entry__label">文章摘要</label><textarea maxlength="256" id="summary"></textarea></div>
    <div class="mark_selection" typename="tags"><div class="mark_selection_title_el_tag"><span class="mark_selection_box_el_tag">文章发布</span><span class="mark_selection_box_el_tag">公开核验</span></div></div>
    <img class="preview" src="${coverURL}"><div class="publish-article-modal__footer"><button class="btn-b-red"><span>发布文章</span></button></div></div>`, {runScripts: 'outside-only'});
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {return {x: 10, y: 20, width: this.style.display === 'none' ? 0 : 200, height: 100};};
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  doc.querySelector('.article-bar__title--input').value = title;
  const textarea = doc.querySelector('#summary');textarea.value = initial;
  const image = doc.querySelector('img');Object.defineProperties(image, {complete: {value: true}, naturalWidth: {value: 320}, naturalHeight: {value: 240}});
  doc.elementFromPoint = () => doc.querySelector('.btn-b-red span');
  let evaluations = 0, inputs = 0;
  textarea.addEventListener('input', () => inputs++);
  const page = {evaluateFunction: async (fn, ...args) => {evaluations++;return vm.runInContext(`(${fn.toString()})(...${JSON.stringify(args)})`, dom.getInternalVMContext());}};
  const prepare = vm.runInNewContext(`(${__test.prepareCsdnPublishModal.toString()})`, {
    selectCsdnTags: async () => ({ok: true, tags}), ensureCsdnPublishModalCover: async () => ({ok: true, src: coverURL}),
    ensureCsdnCreationStatement: async () => ({ok: true, required: false}),
  });
  return {doc, page, textarea, prepare: (value) => prepare(page, title, '/private/reviewed-cover.png', tags, false, '', value),reuse: url => prepare(page,title,'/must-not-upload.png',tags,false,'',summary,url),
    confirm: (value) => __test.locateCsdnPublishConfirm(page, title, tags, coverURL, '', value),
    counts: () => ({evaluations, inputs})};
}

test('a prepared saved CSDN cover reuses only the exact loaded native URL',async t=>{
 const f=fixture(t),url=f.doc.querySelector('img.preview').getAttribute('src');
 const r=await f.reuse(url);assert.equal(r.cover.reused_original,true);assert.equal(r.cover.src,url);
 await assert.rejects(f.reuse('https://other.example/cover.png'),/封面未回读/);
});
test('background CSDN final action invokes only the unique native modal publish button without a coordinate click',async t=>{
 const f=fixture(t);let count=0;f.doc.querySelector('.btn-b-red').addEventListener('click',()=>count++);assert.equal(await __test.clickCsdnNativePublish(f.page),true);assert.equal(count,1);
 f.doc.querySelector('.btn-b-red').disabled=true;assert.equal(await __test.clickCsdnNativePublish(f.page),false);assert.equal(count,1);
});

test('CSDN writes and reads the explicit frozen summary only in the unique native article-summary row', async t => {
  const f = fixture(t, title);
  const result = await f.prepare(summary);
  assert.equal(result.summary.ok, true);assert.equal(result.summary.value, summary);assert.equal(f.textarea.value, summary);
  assert.notEqual(f.textarea.value, title);assert.equal(f.doc.querySelector('#decoy').value, '保留其他字段');
  assert.equal(f.doc.querySelector('#outside').value, '用户原有编辑内容');assert.equal(f.counts().inputs, 1);
  assert.equal((await f.confirm(result.summary.value)).button, true);
});

test('CSDN preserves exact explicit summary whitespace and rejects platform overflow without truncating or writing', async t => {
  const f = fixture(t, '平台旧摘要');
  const exact = ' 前导空格及末尾换行也属于冻结摘要。\n';
  assert.equal((await f.prepare(exact)).summary.value, exact);assert.equal(f.textarea.value, exact);
  assert.equal((await f.confirm(exact)).button, true);
  const boundary = '摘'.repeat(256);assert.equal((await f.prepare(boundary)).summary.value, boundary);
  const overflow = fixture(t, '原摘要保留');
  await assert.rejects(overflow.prepare('摘'.repeat(257)), /超过平台256/);
  assert.deepEqual(overflow.counts(), {evaluations: 0, inputs: 0});assert.equal(overflow.textarea.value, '原摘要保留');
  await assert.rejects(overflow.prepare({summary}), /必须为文本/);
});

test('missing summary retains a usable native summary or falls back to the title when blank', async t => {
  const existing = fixture(t, '已保存的原生摘要');
  assert.equal((await existing.prepare()).summary.value, '已保存的原生摘要');assert.equal(existing.counts().inputs, 0);
  const blank = fixture(t);
  assert.equal((await blank.prepare()).summary.value, title);assert.equal(blank.textarea.value, title);
});

test('CSDN summary row ambiguity, disabled/hidden fields and failed native readback stop before any final action', async t => {
  for (const mode of ['missing', 'duplicate_row', 'duplicate_input', 'disabled', 'readonly', 'hidden', 'changed_on_input']) {
    const f = fixture(t);
    if (mode === 'missing') f.doc.querySelector('#summary-row').remove();
    if (mode === 'duplicate_row') f.doc.querySelector('.modal').append(f.doc.querySelector('#summary-row').cloneNode(true));
    if (mode === 'duplicate_input') f.doc.querySelector('#summary-row').append(f.textarea.cloneNode(true));
    if (mode === 'disabled') f.textarea.disabled = true;
    if (mode === 'readonly') f.textarea.readOnly = true;
    if (mode === 'hidden') f.textarea.style.display = 'none';
    if (mode === 'changed_on_input') f.textarea.addEventListener('input', () => {f.textarea.value = title;});
    await assert.rejects(f.prepare(summary), /摘要/);
    assert.equal(f.doc.querySelector('#outside').value, '用户原有编辑内容');
  }
});

test('final CSDN confirmation blocks changed, removed or duplicated article summary before the submission intent', async t => {
  for (const mode of ['changed', 'missing', 'duplicate']) {
    const f = fixture(t);const prepared = await f.prepare(summary);
    assert.equal((await f.confirm(prepared.summary.value)).button, true);
    if (mode === 'changed') f.textarea.value = title;
    if (mode === 'missing') f.textarea.remove();
    if (mode === 'duplicate') f.doc.querySelector('#summary-row').append(f.textarea.cloneNode(true));
    const result = await f.confirm(prepared.summary.value);
    assert.equal(result.button, false);assert.match(result.reason, /文章摘要与任务不一致/);
  }
});

test('CSDN cover preparation may replace suggested tags; the final requested tag selection wins',async t=>{
 const f=fixture(t),native={tags:['旧标签']};
 const prepare=vm.runInNewContext(`(${__test.prepareCsdnPublishModal.toString()})`,{
  ensureCsdnPublishModalCover:async()=>{native.tags=['负载均衡','运维'];return{ok:true,src:coverURL}},
  selectCsdnTags:async(_p,wanted)=>{native.tags=[...wanted];return{ok:true,tags:native.tags}},
  ensureCsdnCreationStatement:async()=>({ok:true,required:false})
 });
 const prepared=await prepare(f.page,title,'/private/cover.png',tags,false,'',summary);
 assert.deepEqual(native.tags,tags);assert.deepEqual(prepared.tags.tags,tags);
});
