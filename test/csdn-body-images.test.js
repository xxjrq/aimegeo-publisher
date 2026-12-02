const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {JSDOM} = createRequire(path.resolve(__dirname, '../../../app/frontend/package.json'))('jsdom');
const {preflightCsdnBodyLogoFiles, normalizeCsdnUploadedImageURL, renderCsdnMappedMarkdown, uploadCsdnBodyLogoOnce} = require('../src/selfmedia/csdn-body-images');
const {__test} = require('../src/publish-service');
const {safePublicationResult} = require('../src/selfmedia-publication-policy');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const originalURL = 'https://raw.githubusercontent.com/xxjrq/selfmedia-interview-question-pack-cn/691cbb5e424c2cd2075728f2ce7e88e161bd4bde/icon-512.png';
const nativeURL = 'https://i-blog.csdnimg.cn/direct/d42c4b1fc6864859b676d0e1318456ca.png';
const markdown = `# 原稿标题\n\n文章只依据已保存的事实。\n\n![官方麦克风Logo](${originalURL})\n\n### 一、准备\n\n逐条核对来源。\n\n### 二、完成\n\n不得误认占位图。\n`;

function fixturePNG(width, height) {
  const crc32 = buffer => {let crc = 0xffffffff;for (const byte of buffer) {crc ^= byte;for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);}return (crc ^ 0xffffffff) >>> 0;};
  const chunk = (type, bytes) => {const name = Buffer.from(type), length = Buffer.alloc(4), crc = Buffer.alloc(4);length.writeUInt32BE(bytes.length);crc.writeUInt32BE(crc32(Buffer.concat([name, bytes])));return Buffer.concat([length, name, bytes, crc]);};
  const ihdr = Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height, 4);ihdr[8] = 8;ihdr[9] = 6;
  const pixels = Buffer.alloc((width * 4 + 1) * height);
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', require('node:zlib').deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

function nativeFixture(t, {restored = false, mode = 'normal', width = 512, height = 512} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aigeo-csdn-body-logo-'));t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const bytes = fixturePNG(width, height);
  const logo = path.join(root,'logo.png');fs.writeFileSync(logo,bytes);
  const cover = path.join(root,'cover.png');fs.writeFileSync(cover,Buffer.from('separate cover'));
  const expectation = {project_slug: 'selfmedia-interview-question-pack-cn', source_article_id: 1673,
    body_sha256: sha(markdown), source_url: originalURL, sha256: sha(bytes)};
  const dom = new JSDOM('<input class="article-bar__title--input" value="原稿标题"><pre class="editor__inner markdown-highlighting" contenteditable="true"></pre>'
    + '<div class="layout__panel--preview"><div class="preview__inner-2 markdown_views"></div></div>'
    + '<input id="import-markdown-file-input" type="file" accept=".md"><button data-title="图片（Ctrl+G）"><svg><path></path></svg>图片</button><input class="cfw-file-input" type="file" accept="image/png">', {runScripts: 'outside-only'});
  t.after(() => dom.window.close());
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({x: 10,y: 10,width: 100,height: 50});
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const doc = dom.window.document, editor = doc.querySelector('pre'), preview = doc.querySelector('.markdown_views');
  doc.execCommand = (command,_ui,value) => {assert.equal(command,'insertText');editor.textContent += value;return true;};
  const nativeWidth = width, nativeHeight = height;
  const addImage = (src, {width = nativeWidth, height = nativeHeight, complete = true} = {}) => {
    const img = doc.createElement('img');img.src = src;
    Object.defineProperties(img,{complete:{value:complete},naturalWidth:{value:width},naturalHeight:{value:height}});preview.append(img);
  };
  editor.textContent = restored ? `# 恢复的旧稿\n\n![已有同图](${nativeURL}#pic_center)` : '# 空草稿';
  if (restored) addImage(`${nativeURL}#pic_center`);
  let clicks = 0, uploads = 0;
  doc.elementFromPoint = () => doc.querySelector('button svg path');
  doc.querySelector('button').addEventListener('click', () => {
    clicks++;const panel=doc.createElement('div');panel.className='uploadPicture';
    panel.innerHTML='<input type="file" multiple accept="image/gif, image/jpeg, image/png">';
    if(mode==='ambiguous_input') panel.append(panel.firstElementChild.cloneNode());doc.body.append(panel);
  });
  const page = {evaluateFunction: async (fn,...args) => vm.runInContext(`(${fn.toString()})(...${JSON.stringify(args)})`,dom.getInternalVMContext()),
    click: async () => {throw new Error('Toolbar must use one native DOM click, never coordinates');},
    uploadFiles: async (files,selector) => {
      if(selector.includes('#import-markdown-file-input')) {
        editor.textContent=fs.readFileSync(files[0],'utf8');preview.textContent=editor.textContent;
        doc.querySelectorAll('.uploadPicture').forEach(n=>n.remove());return {fileCount:1};
      }
      uploads++;assert.deepEqual(files,[logo]);assert.ok(doc.querySelector(selector).closest('.uploadPicture'));
      assert.equal(doc.querySelector('.cfw-file-input').hasAttribute('data-aigeo-body-logo'),false);
      if(mode==='transport') throw new Error('Browser connection closed');
      if(mode==='zero_files') return {fileCount:0};
      if(mode!=='no_image') {
        const count=mode==='multiple_images'?2:1;
        for(let i=0;i<count;i++) {
          editor.textContent+=`\n\n![在这里插入图片描述](${nativeURL}#pic_center)`;
          addImage(`${nativeURL}#pic_center`,mode==='placeholder'?{width:1068,height:598}:mode==='unloaded'?{complete:false,width:0,height:0}:{});
        }
      }
      return {fileCount:1};
    }};
  return {dom,page,editor,preview,expectation,logo,cover,bytes,addImage,
    counts:()=>({clicks,uploads}),run:()=>uploadCsdnBodyLogoOnce(page,[cover,logo],expectation,{sleep:async()=>{}})};
}

test('native Logo upload scopes the real picture panel, hashes the file, and binds its one new URL', async t => {
  const f=nativeFixture(t);const mapping=await f.run();
  assert.equal(mapping.native_url,nativeURL);assert.equal(mapping.source_sha256,sha(f.bytes));
  assert.equal(mapping.source_url,originalURL);assert.equal(mapping.file_count,1);assert.equal(mapping.natural_width,512);
  assert.deepEqual(f.counts(),{clicks:1,uploads:1});
  await assert.rejects(f.run(),/禁止重复上传/);assert.deepEqual(f.counts(),{clicks:1,uploads:1});
});

test('the one native toolbar click rejects an overlay, disabled button or duplicate instead of trying another click', async t => {
  for(const mode of ['overlay','disabled','duplicate']) {
    const f=nativeFixture(t), doc=f.dom.window.document, button=doc.querySelector('button');
    if(mode==='overlay') doc.elementFromPoint=()=>doc.querySelector('.cfw-file-input');
    if(mode==='disabled') button.disabled=true;
    if(mode==='duplicate') doc.body.append(button.cloneNode(true));
    await assert.rejects(f.run(),/唯一原生图片工具按钮/);assert.deepEqual(f.counts(),{clicks:0,uploads:0});
  }
});

test('a restored draft can reuse a deduplicated native URL only when both native image counts increase by exactly one', async t => {
  const f=nativeFixture(t,{restored:true});const mapping=await f.run();
  assert.equal(mapping.native_url,nativeURL);assert.equal(f.preview.querySelectorAll('img').length,2);
  const rendered=renderCsdnMappedMarkdown(markdown,f.expectation,mapping);
  assert.equal(rendered,markdown.replace(originalURL,nativeURL));
  assert.equal(sha(markdown),f.expectation.body_sha256);assert.equal(rendered.endsWith('\n'),true);
});

test('body Logo upload never uses wrong bytes, ambiguous inputs, placeholders, missing images or multiple mappings', async t => {
  const wrong=nativeFixture(t);wrong.expectation.sha256='0'.repeat(64);
  await assert.rejects(wrong.run(),/唯一可验证本机官方Logo/);assert.deepEqual(wrong.counts(),{clicks:0,uploads:0});
  for(const mode of ['ambiguous_input','transport','zero_files','multiple_images','placeholder','unloaded','no_image']) {
    const f=nativeFixture(t,{mode});await assert.rejects(f.run());
    assert.deepEqual(f.counts(),{clicks:1,uploads:mode==='ambiguous_input'?0:1});
    await assert.rejects(f.run(),/禁止重复上传/);
  }
});

test('shared imported-image preflight reports a body-image failure without naming another platform or a Logo', t => {
  const f = nativeFixture(t);
  const expectation = {...f.expectation, contract_version: 'imported-article-image-v1', width: 512, height: 512, sha256: '0'.repeat(64)};
  assert.throws(() => preflightCsdnBodyLogoFiles([f.cover, f.logo], expectation), error => {
    assert.match(error.message, /正文配图.*未开始上传/);
    assert.doesNotMatch(error.message, /CSDN|Logo/);
    return true;
  });
  assert.deepEqual(f.counts(), {clicks: 0, uploads: 0});
});

test('rendering changes only the unique image target and rejects altered original bytes, source hashes and arbitrary CDN URLs', async t => {
  const f=nativeFixture(t);const mapping=await f.run();
  for(const changed of [markdown.trim(),markdown.replace('已保存','未保存')]) {
    assert.throws(()=>renderCsdnMappedMarkdown(changed,f.expectation,mapping),/原稿哈希变化/);
  }
  for(const changed of [{...mapping,source_sha256:'0'.repeat(64)},{...mapping,source_url:originalURL.replace('icon-512','other')},
    {...mapping,native_url:'https://i-blog.csdnimg.cn/unknown.png'},{...mapping,native_url:`${nativeURL}#anything`},
    {...mapping,native_url:'https://img-home.csdnimg.cn/images/20230724024159.png'},[mapping,mapping]]) {
    assert.throws(()=>renderCsdnMappedMarkdown(markdown,f.expectation,changed),/上传映射/);
  }
  const two=markdown+`\n![第二张](${originalURL})\n`;
  assert.throws(()=>renderCsdnMappedMarkdown(two,{...f.expectation,body_sha256:sha(two)},mapping),/映射须唯一/);
  const alt=markdown.replace('官方麦克风Logo',originalURL);
  const mappedAlt=renderCsdnMappedMarkdown(alt,{...f.expectation,body_sha256:sha(alt)},mapping);
  assert.equal(mappedAlt.includes(`![${originalURL}](${nativeURL})`),true);
  assert.equal(normalizeCsdnUploadedImageURL(`${nativeURL}#pic_center`),nativeURL);
  assert.equal(normalizeCsdnUploadedImageURL(`${nativeURL}#anything`),'');
});

test('mapped native import requires the exact rendered body, one loaded 512 image and the same upload mapping', async t => {
  const f=nativeFixture(t);const mapping=await f.run();
  const rendered=renderCsdnMappedMarkdown(markdown,f.expectation,mapping);
  const expectation={...f.expectation,upload_mapping:mapping,rendered_body_sha256:sha(rendered.trim())};
  f.editor.textContent=rendered;f.preview.innerHTML='';f.addImage(`${nativeURL}#pic_center`);
  const read=()=>__test.captureCsdnMarkdownState(f.page,rendered,'原稿标题',expectation);
  const result=await read();assert.equal(result.ok,true);assert.equal(result.bodyMatched,true);
  assert.equal(result.body_image_evidence.images[0].match,'native_upload');
  assert.equal(safePublicationResult({body_image_evidence:result.body_image_evidence}).body_image_evidence.verified,true);
  f.editor.textContent=rendered.replace('不得误认','可以误认');
  const edited=await read();assert.equal(edited.ok,false);assert.equal(edited.bodyMatched,false);
  assert.ok(edited.body_comparison.first_difference>0);assert.equal(edited.body_comparison.content,undefined);
  f.editor.textContent=rendered;f.addImage(`${nativeURL}#pic_center`);
  assert.equal((await read()).body_image_evidence.reason,'image_count_mismatch');
  f.preview.innerHTML='';f.addImage(`${nativeURL}#anything`);
  assert.equal((await read()).body_image_evidence.verified,false);
  f.preview.innerHTML='';f.addImage(`${nativeURL}#pic_center`);
  const bad=await __test.captureCsdnMarkdownState(f.page,rendered,'原稿标题',{
    ...expectation,upload_mapping:{...mapping,source_sha256:'0'.repeat(64)}});
  assert.equal(bad.ok,false);assert.equal(bad.body_image_evidence.verified,false);
});

test('the production fill function uploads once, imports only the mapped draft and restores the real title', async t => {
  const f=nativeFixture(t,{restored:true}), doc=f.dom.window.document;
  const input=doc.createElement('input');input.id='import-markdown-file-input';input.type='file';input.accept='.md';doc.body.append(input);
  const bodyUpload=f.page.uploadFiles;let imports=0, importedFile;
  f.page.uploadFiles=async(files,selector)=>{
    if(!selector.includes('#import-markdown-file-input')) return bodyUpload(files,selector);
    imports++;importedFile=files[0];const rendered=fs.readFileSync(importedFile,'utf8');
    assert.equal(rendered.includes(originalURL),false);assert.equal(rendered.includes('外链图片转存失败'),false);
    f.editor.textContent=rendered;f.preview.innerHTML='';f.addImage(`${nativeURL}#pic_center`);
    doc.querySelector('.article-bar__title--input').value=path.basename(importedFile,'.md');
    return {fileCount:1};
  };
  t.after(()=>{if(importedFile&&fs.existsSync(importedFile))fs.unlinkSync(importedFile);});
  const context=vm.createContext({fs,path,os,crypto,normalizeCsdnMarkdown:value=>value.trim(),sleep:async()=>{},
    waitCsdnEditorReady:async()=>({ready:true}),ensureCsdnMarkdownMode:async()=>{},preflightCsdnBodyLogoFiles,uploadCsdnBodyLogoOnce,renderCsdnMappedMarkdown,
    captureCsdnMarkdownState:__test.captureCsdnMarkdownState});
  context.importCsdnMarkdownOnce=vm.runInContext(`(${__test.importCsdnMarkdownOnce.toString()})`,context);
  const fill=vm.runInContext(`(${__test.fillCsdnEditor.toString()})`,context);
  const result=await fill(f.page,'原稿标题',markdown,[f.cover,f.logo],{bodyImageExpectation:f.expectation});
  assert.equal(result.ok,true);assert.equal(result.markdownState.titleMatched,true);assert.equal(result.markdownState.bodyMatched,true);
  assert.equal(result.renderedMarkdown,markdown.trim().replace(originalURL,nativeURL));
  assert.equal(result.bodyImageExpectation.body_sha256,sha(markdown));
  assert.equal(result.markdownState.body_image_evidence.verified,true);
  assert.equal(imports,1);assert.deepEqual(f.counts(),{clicks:1,uploads:1});assert.equal(f.preview.querySelectorAll('img').length,1);
});

function officialLogoPayload(body, sourceSHA, {insert = true, width = 512, height = 512} = {}) {
  return {source_article_id: 1768, content_markdown: body,
    production_contract: {version: 'official-logo-v1', project_slug: 'aimegeo', source_article_id: 1768,
      body_sha256: sha(body), logo_sha256: sourceSHA, logo_source: originalURL, logo_width: width, logo_height: height, ...(insert ? {insert_at_start: true} : {})},
    image_assets: [{role: 'official_project_logo', source: originalURL, sha256: sourceSHA}, {role: 'cover'}]};
}
const ordinaryBody = '# 普通原稿\n\n这是已完成质量审核的原稿。\n\n### 一、准备\n\n核对来源。\n\n### 二、完成\n\n保留评分与原稿最后换行。\n';

test('ordinary article official-logo contract binds source article, exact source bytes and one official asset without geo100', async t => {
  const f = nativeFixture(t);
  const payload = officialLogoPayload(ordinaryBody, sha(f.bytes));
  const expectation = __test.buildCsdnBodyImageExpectation(payload, ordinaryBody);
  assert.equal(expectation.contract_version, 'official-logo-v1');assert.equal(expectation.insert_at_start, true);
  assert.equal(expectation.source_article_id, 1768);assert.equal(expectation.sha256, sha(f.bytes));
  assert.equal(expectation.source_url, originalURL);assert.equal(expectation.project_slug, 'aimegeo');
  const originalHash = sha(ordinaryBody), frozenPayload = JSON.stringify(payload);
  const mapping = await uploadCsdnBodyLogoOnce(f.page, [f.cover, f.logo], expectation, {sleep: async () => {}});
  const rendered = renderCsdnMappedMarkdown(ordinaryBody, expectation, mapping);
  assert.equal(rendered, `![项目官方Logo](${nativeURL})\n\n${ordinaryBody}`);
  assert.equal(sha(ordinaryBody), originalHash);assert.equal(JSON.stringify(payload), frozenPayload);
  assert.equal(rendered.endsWith('\n'), true);assert.equal(rendered.includes(originalURL), false);
  const readExpectation = {...expectation, upload_mapping: mapping, rendered_body_sha256: sha(rendered.trim())};
  f.editor.textContent = rendered;f.preview.innerHTML = '';f.addImage(`${nativeURL}#pic_center`);
  const result = await __test.captureCsdnMarkdownState(f.page, rendered, '原稿标题', readExpectation);
  assert.equal(result.ok, true);assert.equal(result.bodyMatched, true);
  assert.equal(result.body_image_evidence.verified, true);assert.equal(result.body_image_evidence.images.length, 1);
  assert.equal(result.body_image_evidence.images[0].natural_width, 512);
  assert.equal(result.body_image_evidence.body_sha256, originalHash);
  assert.equal(safePublicationResult({body_image_evidence: result.body_image_evidence}).body_image_evidence.verified, true);
  f.addImage(`${nativeURL}#pic_center`);
  assert.equal((await __test.captureCsdnMarkdownState(f.page, rendered, '原稿标题', readExpectation)).body_image_evidence.verified, false);
});

test('ordinary official-logo insertion rejects missing authorization, foreign URLs, changed hashes and source bytes', t => {
  const f = nativeFixture(t);
  const mutations = [
    p => {delete p.production_contract.insert_at_start;},
    p => {delete p.production_contract.project_slug;},
    p => {p.production_contract.logo_source = 'https://other.example/logo.png';},
    p => {p.image_assets[0].source = 'https://other.example/logo.png';},
    p => {p.production_contract.logo_sha256 = '0'.repeat(64);},
    p => {p.image_assets[0].sha256 = '0'.repeat(64);},
    p => {p.source_article_id = 1769;},
    p => {p.production_contract.body_sha256 = sha(ordinaryBody.trim());},
    p => {p.image_assets.push({...p.image_assets[0]});},
    p => {p.production_logo_source = 'https://other.example/logo.png';}
  ];
  for (const mutate of mutations) {
    const payload = officialLogoPayload(ordinaryBody, sha(f.bytes));mutate(payload);
    assert.throws(() => __test.buildCsdnBodyImageExpectation(payload, ordinaryBody));
  }
  for (const url of ['http://aimegeo.com/logo.png', 'https://user:password@aimegeo.com/logo.png',
    'https://aimegeo.com:443/logo.png', 'https://aimegeo.com/logo.png?token=secret', 'https://aimegeo.com/logo.png#image',
    'https://localhost/logo.png', 'https://127.0.0.1/logo.png', 'https://[::ffff:127.0.0.1]/logo.png',
    'https://aimegeo.com/a/../logo.png', 'https://aimegeo.com/%2e%2e/logo.png']) {
    const payload = officialLogoPayload(ordinaryBody, sha(f.bytes));
    payload.production_contract.logo_source = url;payload.image_assets[0].source = url;
    assert.throws(() => __test.buildCsdnBodyImageExpectation(payload, ordinaryBody));
  }
  const payload = officialLogoPayload(ordinaryBody, sha(f.bytes));
  for (const changed of [ordinaryBody.trim(), ordinaryBody.replace('完成质量审核', '绕过质量审核'), `${ordinaryBody}\n`]) {
    assert.throws(() => __test.buildCsdnBodyImageExpectation(payload, changed), /生产合同/);
  }
});

test('ordinary insertion only accepts an image-free source and a verified native upload, never a cover or injected URL', async t => {
  const f = nativeFixture(t);
  for (const image of [`![已有Logo](${originalURL})`, '![参考图][logo]', '<img src="https://aimegeo.com/logo.png">']) {
    const body = `${ordinaryBody}\n${image}\n`;
    assert.throws(() => __test.buildCsdnBodyImageExpectation(officialLogoPayload(body, sha(f.bytes)), body), /原稿无图片/);
  }
  const expectation = __test.buildCsdnBodyImageExpectation(officialLogoPayload(ordinaryBody, sha(f.bytes)), ordinaryBody);
  const mapping = await uploadCsdnBodyLogoOnce(f.page, [f.cover, f.logo], expectation, {sleep: async () => {}});
  for (const changed of [{...mapping, source_sha256: '0'.repeat(64)}, {...mapping, source_url: 'https://other.example/logo.png'},
    {...mapping, native_url: 'https://evil.example/logo.png'}, {...mapping, natural_width: 320}, {...mapping, verified: false}]) {
    assert.throws(() => renderCsdnMappedMarkdown(ordinaryBody, expectation, changed), /上传映射/);
  }
  assert.throws(() => renderCsdnMappedMarkdown(ordinaryBody.trim(), expectation, mapping), /原稿哈希变化/);
  assert.throws(() => renderCsdnMappedMarkdown(ordinaryBody, {...expectation, contract_version: 'geo100-v1'}, mapping), /通用官方图合同/);
  const injected = `${ordinaryBody}\n![已有](${originalURL})`;
  assert.throws(() => renderCsdnMappedMarkdown(injected, {...expectation, body_sha256: sha(injected)}, mapping), /原稿无图片/);
  const existing = officialLogoPayload(markdown, sha(f.bytes), {insert: false});
  const existingExpectation = __test.buildCsdnBodyImageExpectation(existing, markdown);
  assert.equal(existingExpectation.insert_at_start, false);
  assert.equal(renderCsdnMappedMarkdown(markdown, existingExpectation, mapping), markdown.replace(originalURL, nativeURL));
});

test('ordinary publication caller preserves exact source bytes before the generic contract gate', async t => {
  const f = nativeFixture(t), payload = officialLogoPayload(ordinaryBody, sha(f.bytes));
  let observedContent;
  const context = vm.createContext({isPublicationRehearsal:require('../src/selfmedia/publication-rehearsal').isPublicationRehearsal,path,createPublicationObserver:require('../src/selfmedia/publication-observer').createPublicationObserver,
    normalizeSelfMediaPlatform: value => value, normalizePlatformTitle: value => value,
    SELF_MEDIA_TARGETS: {csdn: {url: 'https://editor.csdn.net/md/'}}, resolveCsdnUpdateTarget: () => null,
    getEnvironmentControl: async () => ({http: 'controlled'}), firstNonEmpty: (...values) => values.map(value => String(value || '').trim()).find(Boolean) || '',
    collectSelfMediaImageSources: () => [], ensureEvidenceDir: () => '/isolated-evidence',
    ensureArticleImageAssets: async () => [], openPage: async () => ({id: 1}), connectTargetPage: async () => ({}),
    sleep: async () => {}, assertPublisherIdentity: async () => {}, cleanupPublishingControl: async () => {},
    buildCsdnBodyImageExpectation: (input, content) => {
      observedContent = content;__test.buildCsdnBodyImageExpectation(input, content);throw new Error('contract gate reached with saved bytes');
    }});
  const publish = vm.runInContext(`(${__test.publishSelfMediaArticle.toString()})`, context);
  await assert.rejects(publish({id: 1768, payload: {platform: 'csdn', title: '普通原稿', ...payload}}), /contract gate reached/);
  assert.equal(observedContent, ordinaryBody);assert.equal(sha(observedContent), payload.production_contract.body_sha256);
});

test('ordinary production fill uploads and imports one native Logo while retaining source and quality hashes', async t => {
  const f = nativeFixture(t, {restored: true}), doc = f.dom.window.document;
  const input = doc.createElement('input');input.id = 'import-markdown-file-input';input.type = 'file';input.accept = '.md';doc.body.append(input);
  const payload = officialLogoPayload(ordinaryBody, sha(f.bytes));
  const expectation = __test.buildCsdnBodyImageExpectation(payload, ordinaryBody);
  const bodyUpload = f.page.uploadFiles;let imports = 0, importedFile;
  f.page.uploadFiles = async (files, selector) => {
    if (!selector.includes('#import-markdown-file-input')) return bodyUpload(files, selector);
    imports++;importedFile = files[0];const rendered = fs.readFileSync(importedFile, 'utf8');
    assert.equal(rendered, `![项目官方Logo](${nativeURL})\n\n${ordinaryBody.trim()}\n`);
    f.editor.textContent = rendered;f.preview.innerHTML = '';f.addImage(`${nativeURL}#pic_center`);
    doc.querySelector('.article-bar__title--input').value = path.basename(importedFile, '.md');return {fileCount: 1};
  };
  t.after(() => {if (importedFile && fs.existsSync(importedFile)) fs.unlinkSync(importedFile);});
  const context = vm.createContext({fs, path, os, crypto, normalizeCsdnMarkdown: value => value.trim(), sleep: async () => {},
    waitCsdnEditorReady: async () => ({ready: true}), ensureCsdnMarkdownMode: async () => {}, preflightCsdnBodyLogoFiles, uploadCsdnBodyLogoOnce, renderCsdnMappedMarkdown,
    captureCsdnMarkdownState: __test.captureCsdnMarkdownState});
  context.importCsdnMarkdownOnce = vm.runInContext(`(${__test.importCsdnMarkdownOnce.toString()})`, context);
  const fill = vm.runInContext(`(${__test.fillCsdnEditor.toString()})`, context);
  const result = await fill(f.page, '原稿标题', ordinaryBody, [f.cover, f.logo], {bodyImageExpectation: expectation});
  assert.equal(result.ok, true);assert.equal(result.markdownState.bodyMatched, true);assert.equal(result.markdownState.titleMatched, true);
  assert.equal(result.markdownState.body_image_evidence.verified, true);assert.equal(result.markdownState.body_image_evidence.images.length, 1);
  assert.equal(result.bodyImageExpectation.body_sha256, payload.production_contract.body_sha256);
  assert.equal(result.bodyImageExpectation.rendered_body_sha256, sha(result.renderedMarkdown));
  assert.equal(payload.content_markdown, ordinaryBody);assert.equal(imports, 1);assert.deepEqual(f.counts(), {clicks: 1, uploads: 1});
});

test('generic 256 PNG production fill preserves native dimensions and safely persists the same source-bound evidence', async t => {
  const f = nativeFixture(t, {restored: true, width: 256, height: 256}), doc = f.dom.window.document;
  const input = doc.createElement('input');input.id = 'import-markdown-file-input';input.type = 'file';input.accept = '.md';doc.body.append(input);
  const payload = officialLogoPayload(ordinaryBody, sha(f.bytes), {width: 256, height: 256});
  const expectation = __test.buildCsdnBodyImageExpectation(payload, ordinaryBody);
  assert.equal(f.bytes.readUInt32BE(16), 256);assert.equal(f.bytes.readUInt32BE(20), 256);
  assert.equal(preflightCsdnBodyLogoFiles([f.cover, f.logo], expectation).width, 256);
  const originalBytes = fs.readFileSync(f.logo), bodyHash = sha(ordinaryBody);
  const upload = f.page.uploadFiles;let imports = 0, importedFile;
  f.page.uploadFiles = async (files, selector) => {
    if (!selector.includes('#import-markdown-file-input')) return upload(files, selector);
    imports++;importedFile = files[0];const rendered = fs.readFileSync(importedFile, 'utf8');
    f.editor.textContent = rendered;f.preview.innerHTML = '';f.addImage(`${nativeURL}#pic_center`);
    doc.querySelector('.article-bar__title--input').value = path.basename(importedFile, '.md');return {fileCount: 1};
  };
  t.after(() => {if (importedFile && fs.existsSync(importedFile)) fs.unlinkSync(importedFile);});
  const context = vm.createContext({fs, path, os, crypto, normalizeCsdnMarkdown: value => value.trim(), sleep: async () => {},
    waitCsdnEditorReady: async () => ({ready: true}), ensureCsdnMarkdownMode: async () => {}, preflightCsdnBodyLogoFiles,
    uploadCsdnBodyLogoOnce, renderCsdnMappedMarkdown, captureCsdnMarkdownState: __test.captureCsdnMarkdownState});
  context.importCsdnMarkdownOnce = vm.runInContext(`(${__test.importCsdnMarkdownOnce.toString()})`, context);
  const fill = vm.runInContext(`(${__test.fillCsdnEditor.toString()})`, context);
  const result = await fill(f.page, '原稿标题', ordinaryBody, [f.cover, f.logo], {bodyImageExpectation: expectation});
  assert.equal(result.ok, true);assert.equal(result.markdownState.bodyMatched, true);
  assert.equal(result.markdownState.body_image_evidence.verified, true);
  const proof = result.markdownState.body_image_evidence;
  assert.equal(proof.expected[0].width, 256);assert.equal(proof.expected[0].height, 256);
  assert.equal(proof.images[0].natural_width, 256);assert.equal(proof.upload_mapping.natural_height, 256);
  const saved = safePublicationResult({body_image_evidence: proof}).body_image_evidence;
  assert.equal(saved.verified, true);assert.equal(saved.logo_width, 256);assert.equal(saved.logo_height, 256);
  assert.equal(saved.expected[0].width, 256);assert.equal(saved.upload_mapping.natural_width, 256);
  assert.equal(saved.body_sha256, bodyHash);assert.equal(payload.content_markdown, ordinaryBody);
  assert.deepEqual(fs.readFileSync(f.logo), originalBytes);assert.equal(imports, 1);assert.deepEqual(f.counts(), {clicks: 1, uploads: 1});
  for (const altered of [{...proof, logo_width: 512}, {...proof, logo_height: undefined},
    {...proof, upload_mapping: {...proof.upload_mapping, natural_width: 512}}, {...proof, contract_version: 'geo100-v1'}]) {
    assert.equal(safePublicationResult({body_image_evidence: altered}).body_image_evidence, undefined);
  }
  const wrong = safePublicationResult({body_image_evidence: {...proof, images: [{...proof.images[0], natural_width: 1068, natural_height: 598}]}});
  assert.equal(wrong.body_image_evidence.verified, false);
  f.preview.innerHTML = '';f.addImage(`${nativeURL}#pic_center`, {width: 1068, height: 598});
  assert.equal((await __test.captureCsdnMarkdownState(f.page, result.renderedMarkdown, '原稿标题', result.bodyImageExpectation)).body_image_evidence.reason, 'image_dimensions_mismatch');
});

test('generic dimensions are mandatory, bounded integers and must match original PNG before any editor interaction', async t => {
  const f = nativeFixture(t, {width: 256, height: 256});
  for (const [width, height] of [[undefined,256],[256,undefined],[0,256],[-1,256],[256.5,256],['256',256],[4097,256],[256,Infinity]]) {
    const p = officialLogoPayload(ordinaryBody, sha(f.bytes), {width, height});
    p.production_contract.logo_width = width;p.production_contract.logo_height = height;
    assert.throws(() => __test.buildCsdnBodyImageExpectation(p, ordinaryBody), /生产合同/);
  }
  const p = officialLogoPayload(ordinaryBody, sha(f.bytes), {width: 256, height: 256});
  const valid = __test.buildCsdnBodyImageExpectation(p, ordinaryBody);
  const wrong = {...valid, logo_width: 512};
  assert.throws(() => preflightCsdnBodyLogoFiles([f.logo], wrong), /原始PNG字节或合同尺寸/);
  let interactions = 0;
  const context = vm.createContext({preflightCsdnBodyLogoFiles});
  const fill = vm.runInContext(`(${__test.fillCsdnEditor.toString()})`, context);
  await assert.rejects(fill({evaluateFunction: async () => {interactions++;}}, '原稿标题', ordinaryBody, [f.logo], {bodyImageExpectation: wrong}), /原始PNG字节或合同尺寸/);
  assert.equal(interactions, 0);assert.deepEqual(f.counts(), {clicks: 0, uploads: 0});
  assert.throws(() => preflightCsdnBodyLogoFiles([f.logo], {...valid, contract_version: 'geo100-v1'}), /合同尺寸512×512/);
  const malformed = Buffer.from(f.bytes);malformed.write('IDAT',12);fs.writeFileSync(f.logo,malformed);
  assert.throws(() => preflightCsdnBodyLogoFiles([f.logo], {...valid, sha256: sha(malformed)}), /原始PNG字节/);
});

test('generic upload rejects mismatched native dimensions and loaded placeholders without repeating selection', async t => {
  for (const mode of ['placeholder', 'unloaded']) {
    const f = nativeFixture(t, {width: 256, height: 256, mode});
    const expectation = __test.buildCsdnBodyImageExpectation(officialLogoPayload(ordinaryBody, sha(f.bytes), {width: 256, height: 256}), ordinaryBody);
    await assert.rejects(uploadCsdnBodyLogoOnce(f.page, [f.logo], expectation, {sleep: async () => {}}));
    assert.deepEqual(f.counts(), {clicks: 1, uploads: 1});
    await assert.rejects(uploadCsdnBodyLogoOnce(f.page, [f.logo], expectation), /禁止重复上传/);
  }
});

function articleMediaFixture(t) {
  const f = nativeFixture(t, {width: 1440, height: 1080});
  const card = path.join(path.dirname(f.logo), 'body-card.png'), cardBytes = fixturePNG(1440, 900);
  fs.writeFileSync(card, cardBytes);
  const payload = {source_article_id: 1922, production_contract: {version: 'article-media-v1', source_article_id: 1922,
    body_sha256: sha(ordinaryBody), manifest_sha256: 'a'.repeat(64), images: [
      {role: 'cover', sha256: sha(f.bytes), width: 1440, height: 1080, insert_at: 'start'},
      {role: 'body_card', sha256: sha(cardBytes), width: 1440, height: 900, insert_at: 'end'}]},
    image_assets: [{role: 'cover', sha256: sha(f.bytes)}, {role: 'portrait', sha256: 'b'.repeat(64)}, {role: 'body_card', sha256: sha(cardBytes)}]};
  const expectation = __test.buildCsdnBodyImageExpectation(payload, ordinaryBody);
  const cardURL = 'https://i-blog.csdnimg.cn/direct/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png';
  let uploads = 0;
  const importFile=f.page.uploadFiles;
  f.page.uploadFiles = async (files, selector) => {
    if(selector.includes('#import-markdown-file-input'))return importFile(files,selector);
    assert.equal(files.length, 1);assert.ok(f.dom.window.document.querySelector(selector).closest('.uploadPicture'));
    const isCover = files[0] === f.logo;
    assert.ok(isCover || files[0] === card);uploads++;
    const url = isCover ? nativeURL : cardURL, height = isCover ? 1080 : 900;
    f.editor.textContent += `\n\n![图片](${url}#pic_center)`;
    f.addImage(`${url}#pic_center`, {width: 1440, height});
    return {fileCount: 1};
  };
  return {...f, payload, expectation, card, cardURL, uploads: () => uploads, paths: [f.logo, card]};
}

const {preflightCsdnArticleMediaFiles, uploadCsdnArticleMediaOnce, renderCsdnArticleMediaMarkdown} = require('../src/selfmedia/csdn-body-images');

test('two-image production contract binds exact source, roles, distinct hashes and contract dimensions without any Logo', t => {
  const f = articleMediaFixture(t), frozen = JSON.stringify(f.payload);
  assert.equal(f.expectation.contract_version, 'article-media-v1');assert.equal(f.expectation.images.length, 2);
  assert.equal(f.expectation.source_url, undefined);assert.equal(preflightCsdnArticleMediaFiles(f.paths, f.expectation).length, 2);
  assert.equal(JSON.stringify(f.payload), frozen);
  for (const mutate of [p => {p.source_article_id++;}, p => {p.production_contract.body_sha256 = '0'.repeat(64);},
    p => {p.production_contract.manifest_sha256 = '';}, p => {p.production_contract.images.reverse();},
    p => {p.production_contract.images[1].width = 0;}, p => {p.production_contract.images[1].insert_at = 'start';},
    p => {p.image_assets[2].sha256 = '0'.repeat(64);}, p => {p.image_assets.push({...p.image_assets[0]});}]) {
    const payload = JSON.parse(frozen);mutate(payload);
    assert.throws(() => __test.buildCsdnBodyImageExpectation(payload, ordinaryBody), /生产合同/);
  }
  assert.throws(() => __test.buildCsdnBodyImageExpectation(f.payload, ordinaryBody.trim()), /生产合同/);
});

test('the complete pair is checked before any native write and an invalid second image never uploads the first', async t => {
  const f = articleMediaFixture(t);
  fs.writeFileSync(f.card, fixturePNG(200, 200));
  await assert.rejects(uploadCsdnArticleMediaOnce(f.page, f.paths, f.expectation), /正文配图.*未开始上传/);
  assert.equal(f.uploads(), 0);assert.equal(f.counts().clicks, 0);
});

test('two different source hashes upload once each and only memory receives first/last native images', async t => {
  const f = articleMediaFixture(t), sourceHash = sha(ordinaryBody);
  const mappings = await uploadCsdnArticleMediaOnce(f.page, f.paths, f.expectation, {sleep: async () => {}});
  assert.equal(f.uploads(), 2);assert.equal(mappings[0].native_url, nativeURL);assert.equal(mappings[1].native_url, f.cardURL);
  assert.equal(mappings[0].role, 'cover');assert.equal(mappings[1].role, 'body_card');
  const rendered = renderCsdnArticleMediaMarkdown(ordinaryBody, f.expectation, mappings);
  assert.equal(rendered, `![文章封面](${nativeURL})\n\n${ordinaryBody}\n![正文配图](${f.cardURL})\n`);
  assert.equal(sha(ordinaryBody), sourceHash);assert.ok(rendered.includes(ordinaryBody));assert.equal(rendered.includes('Logo'), false);
  await assert.rejects(uploadCsdnArticleMediaOnce(f.page, f.paths, f.expectation), /禁止重复上传/);assert.equal(f.uploads(), 2);
  assert.throws(() => renderCsdnArticleMediaMarkdown(ordinaryBody.trim(), f.expectation, mappings), /原稿哈希变化/);
  assert.throws(() => renderCsdnArticleMediaMarkdown(ordinaryBody, f.expectation, [mappings[1], mappings[0]]), /上传映射/);
});

test('two-image native readback binds both ordered loaded images, body and rendered hash; fails closed on any altered evidence', async t => {
  const f = articleMediaFixture(t);
  const mappings = await uploadCsdnArticleMediaOnce(f.page, f.paths, f.expectation, {sleep: async () => {}});
  const rendered = renderCsdnArticleMediaMarkdown(ordinaryBody, f.expectation, mappings);
  const expected = {...f.expectation, upload_mappings: mappings, rendered_body_sha256: sha(rendered)};
  f.editor.textContent = rendered;f.preview.innerHTML='';f.addImage(nativeURL,{width:1440,height:1080});f.addImage(f.cardURL,{width:1440,height:900});
  const read = (expectation = expected) => __test.captureCsdnMarkdownState(f.page, rendered, '原稿标题', expectation);
  let state = await read();assert.equal(state.ok, true);assert.equal(state.body_image_evidence.verified, true);
  assert.equal(state.body_image_evidence.expected[1].role, 'body_card');assert.equal(state.body_image_evidence.manifest_sha256, 'a'.repeat(64));
  for (const mutate of [e => {e.upload_mappings.pop();}, e => {e.upload_mappings[1].source_sha256 = '0'.repeat(64);},
    e => {e.upload_mappings[1].source_article_id++;}, e => {e.upload_mappings[1].manifest_sha256 = '0'.repeat(64);},
    e => {e.upload_mappings[1].body_sha256 = '0'.repeat(64);}, e => {e.rendered_body_sha256 = '0'.repeat(64);},
    e => {e.upload_mappings[1].native_url = nativeURL;}]) {
    const changed = JSON.parse(JSON.stringify(expected));mutate(changed);
    assert.equal((await read(changed)).ok, false);
  }
  f.editor.textContent = rendered.replace('质量审核', '未经审核');assert.equal((await read()).ok, false);f.editor.textContent = rendered;
  f.preview.append(f.preview.firstElementChild);assert.equal((await read()).body_image_evidence.reason, 'image_source_mismatch');
  f.preview.prepend(f.preview.lastElementChild);assert.equal((await read()).ok, true);
  f.addImage(nativeURL, {width: 1440, height: 1080});assert.equal((await read()).body_image_evidence.reason, 'image_count_mismatch');
});

test('full two-image production fill imports final article once after image scratch baselines, keeps exact source bytes and restores title', async t => {
  const f = articleMediaFixture(t), doc = f.dom.window.document;
  const upload = f.page.uploadFiles;let imports = 0, importedFile;
  f.page.uploadFiles = async (files, selector) => {
    if (!selector.includes('#import-markdown-file-input') || path.basename(files[0])==='article-image-prepare.md') return upload(files, selector);
    imports++;importedFile = files[0];const text = fs.readFileSync(importedFile, 'utf8');
    assert.ok(text.includes(ordinaryBody));assert.equal(text.includes('Logo'), false);
    f.editor.textContent = text;f.preview.innerHTML = '';
    f.addImage(nativeURL, {width: 1440, height: 1080});f.addImage(f.cardURL, {width: 1440, height: 900});
    doc.querySelector('input').value = '临时导入名';return {fileCount: 1};
  };
  t.after(() => {if (importedFile) fs.rmSync(importedFile, {force: true});});
  const context = vm.createContext({fs,path,os,crypto,normalizeCsdnMarkdown:value=>value.trim(),sleep:async()=>{},
    waitCsdnEditorReady:async()=>({ready:true}),ensureCsdnMarkdownMode:async()=>{},preflightCsdnArticleMediaFiles,uploadCsdnArticleMediaOnce,renderCsdnArticleMediaMarkdown,
    captureCsdnMarkdownState:__test.captureCsdnMarkdownState});
  context.importCsdnMarkdownOnce = vm.runInContext(`(${__test.importCsdnMarkdownOnce.toString()})`, context);
  const fill = vm.runInContext(`(${__test.fillCsdnEditor.toString()})`, context);
  const result = await fill(f.page, '原稿标题', ordinaryBody, f.paths, {bodyImageExpectation:f.expectation});
  assert.equal(result.ok, true);assert.equal(result.markdownState.body_image_evidence.verified, true);
  assert.equal(result.bodyImageExpectation.body_sha256, sha(ordinaryBody));assert.equal(f.uploads(), 2);assert.equal(imports, 1);
  assert.equal(fs.readFileSync(importedFile, 'utf8'), result.renderedMarkdown);
});

test('each article image starts from verified native plain-text import instead of editor selection tricks',async t=>{
  const f=articleMediaFixture(t),evaluate=f.page.evaluateFunction,events=[];
  f.page.evaluateFunction=async(fn,...args)=>{assert.equal(String(fn).includes("execCommand('insertText'"),false);return evaluate(fn,...args);};
  const mappings=await uploadCsdnArticleMediaOnce(f.page,f.paths,f.expectation,{sleep:async()=>{},onImageEvent:event=>events.push(event)});
  assert.equal(mappings.length,2);assert.equal(events.filter(e=>e.phase==='scratch_import_verified').length,2);
  assert.deepEqual(events.filter(e=>e.phase==='native_mapping_verified').map(e=>[e.index,e.role,e.mapping.native_url]),[[0,'cover',nativeURL],[1,'body_card',f.cardURL]]);
  assert.deepEqual(events.filter(e=>e.phase==='native_file_selection_intent').map(e=>e.source_sha256),f.expectation.images.map(i=>i.sha256));
});

test('a second-image failure retains the completed first mapping and exact failed index in diagnostics',async t=>{
  const f=articleMediaFixture(t),upload=f.page.uploadFiles,events=[];
  f.page.uploadFiles=async(files,selector)=>{if(files[0]===f.card)throw Error('native body-card failed');return upload(files,selector);};
  await assert.rejects(uploadCsdnArticleMediaOnce(f.page,f.paths,f.expectation,{sleep:async()=>{},onImageEvent:event=>events.push(event)}),/native body-card failed/);
  const first=events.find(e=>e.phase==='native_mapping_verified'),failed=events.find(e=>e.phase==='image_attempt_failed');
  assert.equal(first.index,0);assert.equal(first.mapping.source_sha256,f.expectation.images[0].sha256);
  assert.equal(failed.index,1);assert.equal(failed.role,'body_card');assert.equal(failed.completed_image_count,1);
});

const {buildCsdnImportedImageExpectation} = require('../src/selfmedia/csdn-body-images');
const importedSource = '../assets/materials/overview.png';
const importedBody = `${ordinaryBody}\n![aimeGeo功能示意，非真实投稿或引用成绩](${importedSource})\n`;
function importedPayload(body, image) {
  return {source_article_id:1992,content_sha256:sha(body),content_markdown:body,
    article_image_references:[{index:0,source:importedSource}],
    image_assets:[{key:'cover',role:'cover',sha256:'a'.repeat(64)},
      {key:'figure',role:'inline',path:'assets/materials/overview.png',sha256:sha(image.bytes),width:1672,height:941}]};
}

test('imported article uploads only its saved inline image and replaces only its exact original Markdown target', async t => {
  const f=nativeFixture(t,{restored:true,width:1672,height:941}),payload=importedPayload(importedBody,f);
  const frozen=JSON.stringify(payload),sourceHash=sha(importedBody);
  const expectation=buildCsdnImportedImageExpectation(payload,importedBody);
  assert.equal(expectation.contract_version,'imported-article-image-v1');
  assert.equal(expectation.width,1672);assert.equal(expectation.height,941);assert.equal(expectation.role,'inline');
  const events=[];
  const mapping=await uploadCsdnBodyLogoOnce(f.page,[f.cover,f.logo],expectation,{sleep:async()=>{},onImageEvent:event=>events.push(event)});
  assert.equal(mapping.source_url,importedSource);assert.equal(mapping.source_article_id,1992);
  assert.equal(mapping.body_sha256,sourceHash);assert.equal(mapping.role,'inline');
  assert.equal(mapping.natural_width,1672);assert.equal(mapping.natural_height,941);
  assert.equal(events.filter(event=>event.phase==='scratch_import_verified').length,1);
  const rendered=renderCsdnMappedMarkdown(importedBody,expectation,mapping);
  assert.equal(rendered,importedBody.replace(importedSource,nativeURL));
  assert.equal((rendered.match(/!\[/g)||[]).length,1);assert.equal(rendered.endsWith('\n'),true);
  assert.equal(sha(importedBody),sourceHash);assert.equal(JSON.stringify(payload),frozen);
  assert.deepEqual(f.counts(),{clicks:1,uploads:1});
  await assert.rejects(uploadCsdnBodyLogoOnce(f.page,[f.cover,f.logo],expectation),/禁止重复上传/);
  for(const mutation of [m=>{m.source_article_id++;},m=>{m.body_sha256='0'.repeat(64);},m=>{m.role='cover';},m=>{m.source_url='other.png';}]){
    const changed={...mapping};mutation(changed);
    assert.throws(()=>renderCsdnMappedMarkdown(importedBody,expectation,changed),/上传映射/);
  }
});

test('new imported cover-only media is accepted as native inline only through its byte-bound Markdown alias', () => {
  const bytes=fixturePNG(64,48),source='../assets/easy-search-family-banner.png';
  const body=`![产品组合图](${source})\n\n正文保留原样。\n`,digest=sha(bytes);
  const payload={source_article_id:2843,content_markdown:body,content_sha256:sha(body),
    content_images:[`data:image/png;base64,${bytes.toString('base64')}`],cover_image:`data:image/png;base64,${bytes.toString('base64')}`,
    article_image_references:[{source,index:0}],
    image_assets:[{key:'cover',role:'cover',path:'assets/easy-search-family-banner.png',sha256:digest,width:64,height:48}],
    imported_article:{schema_version:1,source_markdown_path:'articles/01.md',source_markdown_sha256:sha(body)}};
  const before=JSON.stringify(payload),expectation=buildCsdnImportedImageExpectation(payload,body);
  assert.equal(expectation.contract_version,'imported-article-image-v1');
  assert.equal(expectation.source_url,source);assert.equal(expectation.source_asset_role,'cover');
  assert.equal(expectation.role,'inline');assert.equal(expectation.sha256,digest);
  assert.equal(expectation.width,64);assert.equal(expectation.height,48);
  assert.equal(JSON.stringify(payload),before);
  for(const mutate of [
    p=>{p.article_image_references[0].index=1;},
    p=>{p.image_assets[0].sha256='0'.repeat(64);},
    p=>{p.article_image_references[0].source='../assets/other.png';},
    p=>{p.article_image_references.push({source,index:0});}
  ]){
    const changed=structuredClone(payload);mutate(changed);
    assert.throws(()=>buildCsdnImportedImageExpectation(changed,body));
  }
  const fenced=`\`\`\`md\n![示例](${source})\n\`\`\`\n`;
  const fencedPayload={...payload,content_markdown:fenced,content_sha256:sha(fenced),
    article_image_references:[],imported_article:{...payload.imported_article,source_markdown_sha256:sha(fenced)}};
  assert.equal(buildCsdnImportedImageExpectation(fencedPayload,fenced),null);
});

test('packaged CSDN module loads with its local resolver and without the repository tools tree', t => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'aigeo-selfmedia-standalone-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  for(const file of ['csdn-body-images.js','imported-article-media.js']){
    fs.copyFileSync(path.join(__dirname,'../src/selfmedia',file),path.join(directory,file));
  }
  const standaloneRequire=createRequire(path.join(directory,'standalone-entry.cjs'));
  const clientModule=standaloneRequire('./csdn-body-images.js');
  assert.equal(typeof clientModule.buildCsdnImportedImageExpectation,'function');
});

test('imported image preflight rejects a changed source, missing reference, ambiguous asset or image markup before any upload', t => {
  const f=nativeFixture(t,{width:1672,height:941});
  for(const mutate of [p=>{p.source_article_id=0;},p=>{p.content_sha256='0'.repeat(64);},p=>{delete p.article_image_references;},
    p=>{p.article_image_references.push({...p.article_image_references[0]});},p=>{p.article_image_references[0].source='../assets/other.png';},
    p=>{p.image_assets[1].path='other.png';},p=>{p.image_assets.push({...p.image_assets[1]});},p=>{p.image_assets[1].width=0;},
    p=>{p.image_assets[1].sha256='bad';},p=>{p.article_image_references[0].index=-1;}]){
    const payload=importedPayload(importedBody,f);mutate(payload);
    assert.throws(()=>buildCsdnImportedImageExpectation(payload,importedBody),/保存资产不一致/);
  }
  for(const body of [importedBody.trim(),importedBody+`\n![重复](${importedSource})\n`,importedBody+'\n![不支持][ref]\n',importedBody+'\n<img src="other.png">\n']){
    const payload=importedPayload(body,f);
    if(body===importedBody.trim())payload.content_sha256=sha(importedBody);
    assert.throws(()=>buildCsdnImportedImageExpectation(payload,body),/保存资产不一致/);
  }
  assert.equal(buildCsdnImportedImageExpectation({source_article_id:1992},ordinaryBody),null);
  assert.deepEqual(f.counts(),{clicks:0,uploads:0});
});

test('imported image file hash, original dimensions and source layout survive fenced sample URLs and cannot use a cover instead', async t => {
  const f=nativeFixture(t,{width:1672,height:941});
  const body=`${importedBody}\n\`\`\`\`md\n![示例](${importedSource})\n\`\`\`\n`;
  const payload=importedPayload(body,f),expectation=buildCsdnImportedImageExpectation(payload,body);
  await assert.rejects(uploadCsdnBodyLogoOnce(f.page,[f.cover],expectation),/正文配图.*未开始上传/);
  assert.deepEqual(f.counts(),{clicks:0,uploads:0});
  const g=nativeFixture(t,{width:1672,height:941});
  const mapping=await uploadCsdnBodyLogoOnce(g.page,[g.logo],expectation,{sleep:async()=>{}});
  const rendered=renderCsdnMappedMarkdown(body,expectation,mapping);
  assert.ok(rendered.includes(`\`\`\`\`md\n![示例](${importedSource})`));
  assert.equal(rendered,body.replace(importedSource,nativeURL));
});

test('imported production fill preserves exact source bytes, maps one existing image and verifies the same native preview', async t => {
  const f=nativeFixture(t,{restored:true,width:1672,height:941}),doc=f.dom.window.document;
  const payload={...importedPayload(importedBody,f),imported_article:{cover_revision:'centered-v5'}};
  const expectation=__test.buildCsdnBodyImageExpectation(payload,importedBody);
  assert.equal(expectation.contract_version,'imported-article-image-v1');
  const upload=f.page.uploadFiles;let finalImports=0,importedFile;
  f.page.uploadFiles=async(files,selector)=>{
    if(!selector.includes('#import-markdown-file-input')||path.basename(files[0])==='article-image-prepare.md')return upload(files,selector);
    finalImports++;importedFile=files[0];const text=fs.readFileSync(importedFile,'utf8');
    assert.equal(text,importedBody.replace(importedSource,nativeURL));
    f.editor.textContent=text;f.preview.innerHTML='';f.addImage(nativeURL,{width:1672,height:941});
    doc.querySelector('.article-bar__title--input').value='导入临时名';return {fileCount:1};
  };
  t.after(()=>{if(importedFile)fs.rmSync(importedFile,{force:true});});
  const context=vm.createContext({fs,path,os,crypto,normalizeCsdnMarkdown:value=>value.trim(),sleep:async()=>{},
    waitCsdnEditorReady:async()=>({ready:true}),ensureCsdnMarkdownMode:async()=>{},preflightCsdnBodyLogoFiles,uploadCsdnBodyLogoOnce,renderCsdnMappedMarkdown,
    captureCsdnMarkdownState:__test.captureCsdnMarkdownState});
  context.importCsdnMarkdownOnce=vm.runInContext(`(${__test.importCsdnMarkdownOnce.toString()})`,context);
  const fill=vm.runInContext(`(${__test.fillCsdnEditor.toString()})`,context);
  const result=await fill(f.page,'原稿标题',importedBody,[f.cover,f.logo],{bodyImageExpectation:expectation});
  assert.equal(result.ok,true);assert.equal(result.markdownState.titleMatched,true);assert.equal(result.markdownState.bodyMatched,true);
  assert.equal(result.renderedMarkdown,importedBody.replace(importedSource,nativeURL));
  assert.equal(result.bodyImageExpectation.body_sha256,sha(importedBody));
  assert.equal(fs.readFileSync(importedFile,'utf8'),result.renderedMarkdown);
  assert.equal(finalImports,1);assert.deepEqual(f.counts(),{clicks:1,uploads:1});assert.equal(f.preview.querySelectorAll('img').length,1);
  const proof=result.markdownState.body_image_evidence;
  assert.equal(proof.verified,true);assert.equal(proof.contract_version,'imported-article-image-v1');assert.equal(proof.expected[0].role,'inline');
  assert.equal(proof.upload_mapping.source_article_id,1992);assert.equal(proof.body_sha256,sha(importedBody));
  const expected=result.bodyImageExpectation;
  const read=e=>__test.captureCsdnMarkdownState(f.page,result.renderedMarkdown,'原稿标题',e);
  for(const mutate of [e=>{e.upload_mapping.role='cover';},e=>{e.upload_mapping.source_article_id++;},
    e=>{e.upload_mapping.body_sha256='0'.repeat(64);},e=>{e.rendered_body_sha256='0'.repeat(64);}]){
    const changed=JSON.parse(JSON.stringify(expected));mutate(changed);assert.equal((await read(changed)).ok,false);
  }
  f.editor.textContent=result.renderedMarkdown.replace('已完成','已破坏');assert.equal((await read(expected)).ok,false);
});

test('imported image aliases preserve one actual Markdown image and bind lossless normalized assets', () => {
  const {buildCsdnImportedImageExpectation} = require('../src/selfmedia/csdn-body-images');
  const source='../assets/articles/配图-00.png',body=`# 原题\n![原图](${source})\n`,original={role:'inline',path:'assets/articles/配图-00.png',sha256:'a'.repeat(64),width:2730,height:1536};
  const payload={source_article_id:2297,content_sha256:sha(body),article_image_references:[{index:1,source},{index:1,source:encodeURI(source)}],image_assets:[{...original,path:'assets/publication-png/article-00-inline.png',sha256:'b'.repeat(64),source:{kind:'lossless_format_conversion',original_path:original.path,original_sha256:original.sha256}}],publication_media_normalization:{revision:'existing-assets-png-v1',original_assets:[original]}};
  const expected=buildCsdnImportedImageExpectation(payload,body);assert.equal(expected.source_url,source);assert.equal(expected.sha256,'b'.repeat(64));
  assert.throws(()=>buildCsdnImportedImageExpectation({...payload,article_image_references:[...payload.article_image_references,{index:0,source}]},body));
  assert.throws(()=>buildCsdnImportedImageExpectation({...payload,image_assets:[{...payload.image_assets[0],source:{...payload.image_assets[0].source,original_sha256:'c'.repeat(64)}}]},body));
  assert.throws(()=>buildCsdnImportedImageExpectation(payload,body+`![duplicate](${source})`));
});

test('a retained original upload is reused without another file selection, and changed native images stop it',async t=>{
 const f=nativeFixture(t),mapping=await f.run();
 const reused=await uploadCsdnBodyLogoOnce(f.page,[f.cover,f.logo],f.expectation,{retainedMapping:mapping});
 assert.deepEqual(reused,mapping);assert.deepEqual(f.counts(),{clicks:1,uploads:1});
 await assert.rejects(uploadCsdnBodyLogoOnce(f.page,[f.cover,f.logo],f.expectation,{retainedMapping:{...mapping,source_sha256:'f'.repeat(64)}}),/映射未/);
 f.preview.querySelector('img').remove();
 await assert.rejects(uploadCsdnBodyLogoOnce(f.page,[f.cover,f.logo],f.expectation,{retainedMapping:mapping}),/回读变化/);
 assert.deepEqual(f.counts(),{clicks:1,uploads:1});
});

test('a verified empty restored original uses the old URL without reselecting the image file',async t=>{
 const f=nativeFixture(t),mapping=await f.run();f.editor.textContent='\n';f.preview.innerHTML='';
 await assert.rejects(uploadCsdnBodyLogoOnce(f.page,[f.cover,f.logo],f.expectation,{retainedMapping:mapping}),/回读变化/);
 const reused=await uploadCsdnBodyLogoOnce(f.page,[f.cover,f.logo],f.expectation,{retainedMapping:{...mapping,restored_empty_original:true}});
 assert.equal(reused.native_url,mapping.native_url);assert.deepEqual(f.counts(),{clicks:1,uploads:1});
});
