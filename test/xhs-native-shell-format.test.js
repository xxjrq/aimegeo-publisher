const test=require('node:test');
const assert=require('node:assert/strict');
const {markdownToXhsHtml}=require('../src/selfmedia/xiaohongshu/xhs-editor-writer');
const {JSDOM}=require('../../../app/frontend/node_modules/jsdom/lib/api.js');
const {mapShellContinuation,canonicalizeShellWords}=require('../../../app/shared/native-shell-format.cjs');

test('native shell formatting removes only unquoted continuations and canonicalizes word separators',async()=>{
  const code=`curl -X POST https://example.test/run \\\n  -H 'Content-Type: application/json' \\\n  -d '{"input": "two  spaces", "value":"a\\\\b"}'`;
  const mapped=canonicalizeShellWords(mapShellContinuation(code));
  const html=markdownToXhsHtml('```bash\n'+code+'\n```');
  assert.equal(new JSDOM(html).window.document.body.textContent,mapped);
  assert.ok(html.startsWith('<p><code>'));assert.ok(mapped.includes('two  spaces'));
  const dy=await import('../../../tools/geo-langgraph/douyin-native.mjs');
  assert.equal(dy.mapDouyinShellContinuation,mapShellContinuation);
  assert.equal(dy.canonicalizeDouyinShellWords,canonicalizeShellWords);
});

test('non-shell code and unsafe shell structures retain the original preformatted representation',()=>{
  for(const [lang,code] of [['json','{"x":1}'],['bash','curl x; echo y \\\n -H z'],['bash',"curl 'quoted\nnewline' \\\n x"],['python','curl x \\\n y']]){
    const html=markdownToXhsHtml('```'+lang+'\n'+code+'\n```');
    assert.ok(html.startsWith('<pre><code>'));assert.equal(new JSDOM(html).window.document.body.textContent,code);
  }
});


test('native quotation conversion preserves authored text without adding labels or blank quote markers',()=>{
  const html=markdownToXhsHtml('> 请保留原文。\n>\n> - 只核对事实。');
  const text=new JSDOM(html).window.document.body.textContent;
  assert.equal(text,'请保留原文。- 只核对事实。');
  assert.ok(!text.includes('提示：'));assert.ok(!text.includes('>'));
});
