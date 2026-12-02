const test = require('node:test');
const assert = require('node:assert/strict');
const {JSDOM} = require('../../../app/frontend/node_modules/jsdom/lib/api.js');
const {readXhsEditorMode, selectXhsPublicationRoute, inspectXiaohongshuDraftReady, runXiaohongshuImagePublishFlow} = require('../src/selfmedia/xiaohongshu/xiaohongshu-workflow');
const {validateXhsEditorLayout} = require('../src/selfmedia/xiaohongshu/xhs-format-validator');
const {markdownToXhsBlocks, xhsBlocksToPlainText} = require('../src/selfmedia/xiaohongshu/xhs-content-normalizer');
const {markdownToXhsHtml} = require('../src/selfmedia/xiaohongshu/xhs-editor-writer');

function fixture({mode = 'image_text', title = '真实输入框标题', content = '第一段说明具体用途。'.repeat(3)+'\n\n第二段列出操作步骤。'.repeat(3)+'\n\n第三段给出判断依据。'.repeat(3)} = {}) {
  const long = mode === 'long_article', dom = new JSDOM(`<body>${long ? '<button>暂存离开</button><button>一键排版</button><textarea placeholder="输入标题" maxlength="64"></textarea>' : '<div>图片编辑</div><input placeholder="填写标题" maxlength="20">'}<div class="tiptap ProseMirror" contenteditable="true">${markdownToXhsHtml(content)}</div></body>`,
    {url: `https://creator.xiaohongshu.com/publish/publish?target=${long ? 'article' : 'image'}`, runScripts: 'outside-only'});
  const {window} = dom;
  Object.defineProperty(window.HTMLElement.prototype, 'innerText', {get() {return this.textContent;}, configurable: true});
  window.HTMLElement.prototype.getBoundingClientRect = function () {return {x: 0, y: 0, width: 600, height: 100};};
  window.document.querySelector('input,textarea').value = title;
  const calls = [];
  const page = {evaluateFunction: async (fn, ...args) => {calls.push(fn.toString());return window.eval(`(${fn.toString()})`)(...args);}};
  return {dom, page, calls, title, content, close: () => window.close()};
}

test('complete 2k articles and titles above the gallery limit route to native long articles without truncation', () => {
  const title = 'Coze Studio：拖拽搭建 AI 智能体，把工作流程跑起来', content = '完整正文'.repeat(510);
  const route = selectXhsPublicationRoute({title, content, hasImages: true});
  assert.equal(route.mode, 'long_article');assert.equal(route.reason, 'complete_body_exceeds_gallery_limit');
  assert.equal(route.titleLength, [...title].length);assert.equal(route.readableLength, [...content].length);
  assert.equal(selectXhsPublicationRoute({title: '短标题', content: '文'.repeat(1000), hasImages: true}).mode, 'image_text');
  assert.equal(selectXhsPublicationRoute({title: '短标题', content: '文'.repeat(1001), hasImages: true}).mode, 'long_article');
  assert.equal(selectXhsPublicationRoute({title: '完整标题'.repeat(6), content: '短正文', hasImages: true}).mode, 'long_article');
  assert.equal(selectXhsPublicationRoute({title: '短标题', content: '文'.repeat(1500), hasImages: true, capabilities: {mode: 'image_text', bodyLimit: 2000, titleLimit: 20}}).mode, 'image_text');
});

test('native long identity requires the observed article URL, 64-character textarea and native long controls', async () => {
  const long = fixture({mode: 'long_article'}), gallery = fixture();
  try {
    assert.deepEqual(JSON.parse(JSON.stringify(await readXhsEditorMode(long.page))).mode, 'long_article');
    const ordinary = await readXhsEditorMode(gallery.page);
    assert.equal(ordinary.mode, 'image_text');assert.equal(ordinary.ready, false);
    long.dom.window.document.querySelector('textarea').setAttribute('maxlength', '20');
    assert.equal((await readXhsEditorMode(long.page)).ready, false);
  } finally {long.close();gallery.close();}
});

test('explicit staged long-article workflows keep short articles out of the gallery submission path', () => {
  const article = {title: '第一篇 GEO 文章', content: '完整原文'.repeat(100), hasImages: true,
    capabilities: {mode: 'image_text', bodyLimit: 1000, titleLimit: 20}};
  assert.equal(selectXhsPublicationRoute(article).mode, 'image_text');
  const staged = selectXhsPublicationRoute({...article, stagedLongArticle: true});
  assert.equal(staged.mode, 'long_article');
  assert.equal(staged.reason, 'staged_long_article_workflow');
  assert.equal(staged.readableLength, [...article.content].length);
});

test('gallery readiness reads input.value and the entire native body rather than searching body text or a prefix', async () => {
  const f = fixture();
  try {
    assert.equal(f.dom.window.document.body.innerText.includes(f.title), false, 'input values are absent from body.innerText');
    const note = {title: f.title, content: f.content, blocks: markdownToXhsBlocks(f.content)};
    const ready = await inspectXiaohongshuDraftReady(f.page, note, {uploaded: 2});
    assert.equal(ready.ready, true);assert.equal(ready.titleVisible, true);assert.equal(ready.contentVisible, true);
    f.dom.window.document.querySelector('.ProseMirror').lastElementChild.textContent += '正文被改';
    const changed = await inspectXiaohongshuDraftReady(f.page, note, {uploaded: 2});
    assert.equal(changed.ready, false);assert.ok(changed.failed_predicates.includes('complete_body_matched'));
  } finally {f.close();}
});

test('an overlong gallery fails native validation and cannot start uploads through a direct flow call', async () => {
  const content = '长文正文'.repeat(511), f = fixture({content});
  try {
    const validation = await validateXhsEditorLayout(f.page, markdownToXhsBlocks(content));
    assert.equal(validation.bodyLengthOk, false);assert.equal(validation.passed, false);assert.equal(validation.bodyLimit, 1000);
    const result = await runXiaohongshuImagePublishFlow(f.page, {title: f.title, content, images: ['/never/upload.png']}, {publish: true});
    assert.equal(result.status, 'long_article_required');assert.equal(result.submit_count, 0);
    assert.equal(f.calls.some(code => code.includes('input[type="file"]')), false);
  } finally {f.close();}
});

test('source code blocks retain their full text during route measurement and gallery normalization', () => {
  const code = 'source_line();'.repeat(40), blocks = markdownToXhsBlocks('```js\n'+code+'\n```');
  assert.ok(xhsBlocksToPlainText(blocks).includes(code));
});

const {__test: publishTest} = require('../src/publish-service');

test('long editor entry waits for its asynchronous identity without repeating either native click', async () => {
  let time = 0, reads = 0;
  const clicks = [], ready = {mode: 'long_article', ready: true, hasTitle: true, hasEditor: true};
  const result = await publishTest.switchToLongArticleEditor({}, {
    readMode: async () => ++reads < 4 ? {mode: 'unknown', ready: false} : ready,
    clickText: async (_, label) => {clicks.push(label);return {clicked: true};},
    now: () => time, wait: async ms => {time += ms;}, timeoutMs: 1000
  });
  assert.equal(result.clicked, true);assert.equal(result.observations, 3);
  assert.deepEqual(clicks, ['写长文', '新的创作']);assert.equal(time, 500);
});

test('a foreign or incomplete editor stays rejected at the bounded mount deadline', async () => {
  for (const state of [{mode: 'image_text', ready: true}, {mode: 'long_article', ready: false}]) {
    let time = 0;const clicks = [];
    const result = await publishTest.switchToLongArticleEditor({}, {
      readMode: async () => state,
      clickText: async (_, label) => {clicks.push(label);return {clicked: true};},
      now: () => time, wait: async ms => {time += ms;}, timeoutMs: 500
    });
    assert.equal(result.clicked, false);assert.equal(result.phase, 'native_editor_mount');
    assert.deepEqual(clicks, ['写长文', '新的创作']);assert.equal(time, 500);
  }
});

test('an already confirmed long editor is retained without any switch or creation click', async () => {
  const result = await publishTest.switchToLongArticleEditor({}, {
    readMode: async () => ({mode: 'long_article', ready: true}),
    clickText: async () => {throw new Error('must not click');}
  });
  assert.equal(result.clicked, true);assert.equal(result.alreadyReady, true);
});

test('new creation control absence returns its exact phase and cannot be mistaken for a mounted editor', async () => {
  const labels = [];
  const result = await publishTest.switchToLongArticleEditor({}, {
    readMode: async () => ({mode: 'unknown', ready: false}),
    clickText: async (_, label) => {labels.push(label);return label === '写长文' ? {clicked: true} : {ok: false, message: 'not visible'};}
  });
  assert.equal(result.clicked, false);assert.equal(result.phase, 'new_creation_control');
  assert.equal(result.observations, 0);assert.deepEqual(labels, ['写长文', '新的创作']);
});

test('native text control waits only by reading before its single click and never clicks a missing control', async () => {
  for (const found of [true, false]) {
    let time = 0, reads = 0, clicks = 0;
    const page = {evaluateFunction: async () => ++reads === 3 && found ? {ok: true, x: 4, y: 7} : {ok: false},
      click: async (x, y) => {assert.deepEqual([x,y],[4,7]);clicks++;}};
    const result = await publishTest.clickVisibleText(page, '新的创作', {waitForControlMs: 500, waitMs: 0,
      now: () => time, wait: async ms => {time += ms;}});
    assert.equal(result.clicked === true, found);assert.equal(clicks, found ? 1 : 0);
    assert.equal(reads, 3);assert.equal(time, 500);
  }
});

test('long entry uses the two observed public DOM controls in background instead of acknowledged coordinate clicks', async () => {
  const dom = new JSDOM('<body><div class="creator-tab">写长文</div></body>', {
    url:'https://creator.xiaohongshu.com/publish/publish?target=image',runScripts:'outside-only'});
  const {window}=dom;
  Object.defineProperty(window.HTMLElement.prototype,'innerText',{get(){return this.textContent;}});
  window.HTMLElement.prototype.getBoundingClientRect=()=>({x:0,y:0,width:120,height:40});
  const commands=[];
  const page={evaluateFunction:async(fn,...args)=>window.eval(`(${fn.toString()})`)(...args),
    click:async()=>{throw Error('coordinate click must not be used');},
    bridgeCommand:async(action,args)=>{
      commands.push({action,args});assert.equal(action,'click');assert.equal(args.mode,undefined);
      const control=window.document.querySelector(args.selector);assert.ok(control);
      if(control.textContent==='写长文'){
        window.history.replaceState({},'', '?target=article');
        window.document.body.innerHTML='<button class="d-button new-btn">新的创作</button>';
      }else window.document.body.innerHTML='<button>暂存离开</button><button>一键排版</button><textarea placeholder="输入标题" maxlength="64"></textarea><div class="tiptap ProseMirror" contenteditable="true"></div>';
    }};
  try {
    const result=await publishTest.switchToLongArticleEditor(page);
    assert.equal(result.clicked,true);assert.equal(result.capabilities.ready,true);
    assert.equal(commands.length,2);
    assert.ok(commands[0].args.selector.startsWith('.creator-tab['));
    assert.ok(commands[1].args.selector.startsWith('button.new-btn['));
  }finally{window.close();}
});

test('ambiguous observed XHS entry controls never issue a click', async () => {
  const dom=new JSDOM('<body><div class="creator-tab">写长文</div><div class="creator-tab">写长文</div></body>',{runScripts:'outside-only'});
  const {window}=dom;let clicks=0;
  window.HTMLElement.prototype.getBoundingClientRect=()=>({x:0,y:0,width:120,height:40});
  try{
    const result=await publishTest.clickVisibleText({evaluateFunction:async(fn,...args)=>window.eval(`(${fn.toString()})`)(...args),
      bridgeCommand:async()=>{clicks++;}},'写长文',{domSelector:'.creator-tab',waitMs:0});
    assert.equal(result.ok,false);assert.equal(result.count,2);assert.equal(clicks,0);
  }finally{window.close();}
});
