const test=require('node:test');const assert=require('node:assert/strict');const {selectCsdnTags,normalizeCsdnTags,resolveCsdnTags,csdnTagsHash}=require('../src/selfmedia/csdn-tags');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {JSDOM} = createRequire(require('node:path').resolve(__dirname, '../../../app/frontend/package.json'))('jsdom');
const {__test} = require('../src/publish-service');

function nativeTagFixture(initial = [], options = {}) {
  const dom = new JSDOM(`<main>正文保留</main><span id="outside" class="mark_selection_box_el_tag">无关正文标签<i class="el-tag__close el-icon-close"></i></span>
    <div class="modal" style="display:none"><div class="publish-article-modal__header">发布文章</div><span class="mark_selection_box_el_tag">其他草稿</span></div>
    <div class="modal" id="current"><div class="publish-article-modal__header">发布文章</div>
      <div class="mark_selection" typename="tags"><div id="tags" class="mark_selection_title_el_tag"></div>
      <button class="tag__btn-tag">添加文章标签</button>
      <div class="mark_selection_box" style="display:none"><input placeholder="请输入文字搜索，Enter键入可添加自定义标签">
        <button class="modal__close-button" aria-label="关闭">关闭</button></div></div>
      <div class="mark_selection" typename="categories"><button class="tag__btn-tag" id="new-column">新建分类专栏</button></div>
      <button id="publish">发布文章</button></div>`, {runScripts: 'outside-only'});
  const doc = dom.window.document, modal = doc.querySelector('#current'), events = [];
  dom.window.HTMLElement.prototype.getBoundingClientRect = function() {
    return {width: this.closest('[style*="display: none"], [style*="display:none"]') ? 0 : 200, height: 100};
  };
  const add = name => {
    const chip = doc.createElement('span');chip.className = 'mark_selection_box_el_tag';chip.append(name);
    const close = doc.createElement('i');close.className = 'el-tag__close el-icon-close';chip.append(close);
    close.addEventListener('click', () => {
      events.push(`remove:${name}`);
      if (options.removeWrong) modal.querySelector('.mark_selection_box_el_tag').remove();
      else if (!options.removeNoop) chip.remove();
    });
    doc.querySelector('#tags').append(chip);
    return chip;
  };
  initial.forEach(add);
  const popup = modal.querySelector('.mark_selection_box'), input = popup.querySelector('input');
  modal.querySelector('.tag__btn-tag').addEventListener('click', () => {popup.style.display = '';events.push('open');});
  popup.querySelector('button').addEventListener('click', () => {popup.style.display = 'none';events.push('close');});
  modal.querySelector('#publish').addEventListener('click', () => events.push('SUBMITTED'));
  modal.querySelector('#new-column').addEventListener('click', () => events.push('NEW_COLUMN'));
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    if (doc.querySelector('#tags').children.length >= 5) return;
    events.push(`add:${input.value}`);add(input.value);input.value = '';
    if (options.addUnexpected) add('无关推荐');
  });
  return {dom, doc, modal, events, add, read: () => [...doc.querySelector('#tags').children].map(x => x.textContent), page: {
    evaluateFunction: async (fn, ...args) => JSON.parse(JSON.stringify(await vm.runInContext(
      `(${fn.toString()})(...${JSON.stringify(args)})`, dom.getInternalVMContext()))),
    send: async (method, payload) => {
      if (method === 'Input.insertText') {
        events.push(`insert:${payload.text}`);
        const focused = doc.activeElement;
        focused.setRangeText(payload.text, focused.selectionStart, focused.selectionEnd, 'end');
        focused.dispatchEvent(new dom.window.Event('input', {bubbles: true}));
      } else if (method === 'Input.dispatchKeyEvent') {
        doc.activeElement.dispatchEvent(new dom.window.KeyboardEvent(payload.type === 'keyDown' ? 'keydown' : 'keyup', {key: payload.key, bubbles: true}));
      }
    }
  }};
}

test('CSDN refuses object tags and missing related tags before page changes',async()=>{let touched=false;const page={evaluateFunction:async()=>{touched=true}};await assert.rejects(selectCsdnTags(page,[{name:'Python',id:1}]),/文字名称/);await assert.rejects(selectCsdnTags(page,[]),/相关/);assert.equal(touched,false);});
test('matching native tags are verified as a set without adding or deleting', async () => {
  const f = nativeTagFixture(['浏览器', 'EasyBR']);
  try {const result = await selectCsdnTags(f.page, ['EasyBR', '浏览器']);assert.deepEqual(result.tags, ['浏览器', 'EasyBR']);assert.deepEqual(f.events, []);}
  finally {f.dom.window.close();}
});
test('the live duplicate tag__btn-tag class in category controls never blocks or receives the article-tag click', async () => {
  const f = nativeTagFixture([]);
  try {
    assert.equal(f.modal.querySelectorAll('button.tag__btn-tag').length, 2);
    const result = await selectCsdnTags(f.page, ['人工智能']);
    assert.deepEqual(result.tags, ['人工智能']);
    assert.equal(f.events.filter(x => x === 'open').length, 1);
    assert.equal(f.events.includes('NEW_COLUMN'), false);
    assert.equal(f.events.includes('SUBMITTED'), false);
  } finally {f.dom.window.close();}
});
test('Easy WebBridge tag DOM commands use the native MAIN evaluate path while preserving exact tags', async () => {
  const f = nativeTagFixture([]), commands = [];
  try {
    f.page.bridgeCommand = async (action, args) => {
      commands.push(action);assert.equal(action, 'evaluate');assert.equal(args.world, 'MAIN');
      return JSON.parse(JSON.stringify(await vm.runInContext(args.code, f.dom.getInternalVMContext())));
    };
    f.page.evaluateFunction = async () => {throw new Error('unexpected legacy CDP evaluation');};
    f.page.send = async () => {throw new Error('background tag entry must not depend on CDP keyboard focus');};
    const result = await selectCsdnTags(f.page, ['人工智能']);
    assert.deepEqual(result.tags, ['人工智能']);assert.ok(commands.length > 0);
    assert.equal(f.events.includes('SUBMITTED'), false);
  } finally {f.dom.window.close();}
});
test('modal preparation delegates one tag control path without clicking a broad ancestor or toggling twice', async () => {
  const f = nativeTagFixture([]), root = f.modal.querySelector('.mark_selection');
  let ancestorClicks = 0;
  root.addEventListener('click', event => {if (event.target === root) ancestorClicks += 1;});
  const prepare = vm.runInNewContext(`(${__test.prepareCsdnPublishModal.toString()})`, {
    sleep: async () => {}, selectCsdnTags,
    ensureCsdnPublishModalCover: async () => ({ok: true, src: 'https://i-blog.csdnimg.cn/native.png'}),
    ensureCsdnCreationStatement: async () => ({ok: true, required: false}),
  });
  try {
    const summaryRow = f.dom.window.document.createElement('div');summaryRow.className = 'form-entry';
    summaryRow.innerHTML = '<label class="form-entry__label">文章摘要</label><textarea maxlength="256"></textarea>';f.modal.append(summaryRow);
    const result = await prepare(f.page, '当前稿件', 'local-cover.png', ['人工智能']);
    assert.equal(result.tags.ok, true);assert.equal(result.cover.ok, true);
    assert.equal(ancestorClicks, 0);assert.equal(f.events.filter(x => x === 'open').length, 1);
    assert.equal(f.events.includes('NEW_COLUMN'), false);assert.equal(f.events.includes('SUBMITTED'), false);
  } finally {f.dom.window.close();}
});
test('native close removes only old tags before additions at the five-tag limit, then verifies exact set', async () => {
  const expected = ['EasyBR', '浏览器', '团队协作', '代理配置', '环境隔离'];
  const f = nativeTagFixture(['python', 'EasyBR', '浏览器', '团队协作', '旧标签']);
  try {
    f.modal.querySelector('input').value = '上次未完成搜索';
    const result = await selectCsdnTags(f.page, expected);
    assert.equal(result.pickerClosed, true);assert.deepEqual([...result.tags].sort(), [...expected].sort());
    assert.deepEqual(f.events.filter(x => x.startsWith('remove:')), ['remove:python', 'remove:旧标签']);
    assert.ok(f.events.indexOf('remove:旧标签') < f.events.indexOf('add:代理配置'));
    assert.deepEqual(f.events.filter(x => x.startsWith('add:')), ['add:代理配置', 'add:环境隔离']);
    assert.equal(f.doc.querySelector('#outside').textContent, '无关正文标签');
    assert.equal(f.doc.querySelector('.modal:not(#current) .mark_selection_box_el_tag').textContent, '其他草稿');
    assert.equal(f.doc.querySelector('main').textContent, '正文保留');assert.equal(f.events.includes('SUBMITTED'), false);
  } finally {f.dom.window.close();}
});
test('missing, disabled, hidden or ambiguous native close controls stop before adding', async () => {
  for (const mutate of [
    close => close.remove(), close => close.setAttribute('aria-disabled', 'true'),
    close => {close.style.display = 'none';}, close => close.parentElement.append(close.cloneNode(true))
  ]) {
    const f = nativeTagFixture(['python']);
    try {
      mutate(f.modal.querySelector('.el-tag__close'));
      await assert.rejects(selectCsdnTags(f.page, ['EasyBR']), /删除控件不可验证/);
      assert.deepEqual(f.read(), ['python']);assert.deepEqual(f.events, []);
    } finally {f.dom.window.close();}
  }
});
test('native deletion must remove exactly its target and must be confirmed before any new input', async () => {
  for (const options of [{removeWrong: true}, {removeNoop: true}]) {
    const f = nativeTagFixture(['EasyBR', 'python'], options);
    try {
      await assert.rejects(selectCsdnTags(f.page, ['EasyBR', '浏览器']), /删除未回读确认/);
      assert.deepEqual(f.events, ['remove:python']);
    } finally {f.dom.window.close();}
  }
});
test('ambiguous visible publication dialogs and duplicate chips never trigger edits', async () => {
  for (const ambiguity of ['dialog', 'tag']) {
    const f = nativeTagFixture(['EasyBR']);
    try {
      if (ambiguity === 'dialog') f.doc.querySelector('.modal:not(#current)').style.display = '';
      else f.add('EasyBR');
      await assert.rejects(selectCsdnTags(f.page, ['EasyBR']), /不可达或不唯一|原生标签重复/);
      assert.deepEqual(f.events, []);
    } finally {f.dom.window.close();}
  }
});
test('unexpected native recommendations fail the final exact-set check without submission', async () => {
  const f = nativeTagFixture(['EasyBR'], {addUnexpected: true});
  try {
    await assert.rejects(selectCsdnTags(f.page, ['EasyBR', '浏览器']), /指定集合不一致/);
    assert.equal(f.events.includes('SUBMITTED'), false);
  } finally {f.dom.window.close();}
});
test('related tag normalization is bounded and never truncates, combines recommendations or accepts fabricated entities',()=>{
  assert.deepEqual(normalizeCsdnTags(' 文章发布，公开核验；投稿异常\n收录查询,文章发布 '),['文章发布','公开核验','投稿异常','收录查询']);
  assert.deepEqual(resolveCsdnTags({tags:[]},{},{tags:' ',keywords:['公开核验','收录查询']}),{tags:['公开核验','收录查询'],payloadIndex:2,field:'keywords'});
  for(const tags of [[{name:'文章发布'}],Array.from({length:6},(_,i)=>'标签'+i),['很'.repeat(21)],['公开\u2028核验'],['公开\n核验']]) assert.throws(()=>normalizeCsdnTags(tags));
  assert.deepEqual(normalizeCsdnTags(['😀'.repeat(20)]),['😀'.repeat(20)]);
  assert.throws(()=>resolveCsdnTags({tags:[{name:'无效'}]},{tags:['不得回退掩盖错误']}));
  assert.notEqual(csdnTagsHash(['文章发布','公开核验']),csdnTagsHash(['公开核验','文章发布']));
});
