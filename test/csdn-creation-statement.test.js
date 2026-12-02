const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const path = require('node:path');
const {JSDOM} = createRequire(path.resolve(__dirname, '../../../app/frontend/package.json'))('jsdom');
const {__test} = require('../src/publish-service');
const label = '部分内容由AI辅助生成';

function fixture({selected = '无声明', duplicate = false, unavailable = false} = {}) {
  const dom = new JSDOM(`<div class="modal"><div class="publish-article-modal__header">发布文章</div>
    <div class="form-entry"><label class="form-entry__label">创作声明</label>
      <div class="el-select"><input readonly placeholder="无声明" value="${selected}"></div></div>
    <button id="final">发布文章</button></div>
    <div class="el-select-dropdown" style="display:none"><ul>
      <li class="el-select-dropdown__item"><span>无声明</span></li>
      ${unavailable ? '' : `<li class="el-select-dropdown__item"><span>${label}</span></li>`}
      ${duplicate ? `<li class="el-select-dropdown__item"><span>${label}</span></li>` : ''}
    </ul></div>`, {runScripts: 'outside-only'});
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
    return {width: this.closest('[style*="display:none"], [style*="display: none"]') ? 0 : 100, height: 20};
  };
  const doc = dom.window.document, input = doc.querySelector('input'), dropdown = doc.querySelector('.el-select-dropdown');
  const events = [];
  input.addEventListener('click', () => {events.push('open');dropdown.style.display = '';});
  for (const li of dropdown.querySelectorAll('li')) li.addEventListener('click', () => {
    events.push(`select:${li.textContent}`);input.value = li.textContent;dropdown.style.display = 'none';
  });
  doc.querySelector('#final').addEventListener('click', () => events.push('FINAL'));
  return {dom, events, input, page: {bridgeCommand: async (action, args) => {
    assert.equal(action, 'evaluate');assert.equal(args.world, 'MAIN');
    return JSON.parse(JSON.stringify(vm.runInContext(args.code, dom.getInternalVMContext())));
  }}};
}

test('auto declaration chooses and reads the real native AI-assisted option without publishing', async () => {
  const f = fixture();
  try {
    const result = await __test.ensureCsdnCreationStatement(f.page, 'auto');
    assert.equal(result.label, label);assert.equal(f.input.value, label);
    assert.deepEqual(f.events, ['open', `select:${label}`]);
  } finally {f.dom.window.close();}
});

test('already-selected declaration stays untouched and unspecified tasks do not invent a declaration', async () => {
  const f = fixture({selected: label});
  try {
    assert.equal((await __test.ensureCsdnCreationStatement(f.page, 'auto')).required, true);
    assert.equal((await __test.ensureCsdnCreationStatement(f.page)).required, false);
    assert.deepEqual(f.events, []);
  } finally {f.dom.window.close();}
});

test('missing or ambiguous native declaration options stop without choosing another value or final submit', async () => {
  for (const options of [{duplicate: true}, {unavailable: true}]) {
    const f = fixture(options);
    try {
      await assert.rejects(__test.ensureCsdnCreationStatement(f.page, 'auto'), /选项不唯一或不可达/);
      assert.equal(f.input.value, '无声明');assert.equal(f.events.includes('FINAL'), false);
      assert.equal(f.events.some(value => value.startsWith('select:')), false);
    } finally {f.dom.window.close();}
  }
});
