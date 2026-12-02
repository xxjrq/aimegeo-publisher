const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const AI_DECLARATION = '笔记含AI合成内容';
const COVER_INPUT = '.main-cover-editor-modal input[type="file"][aria-label="上传封面图片"]';

// These selectors come from the native video editor, not the image-note editor.
function inspectXhsVideoNativeFields() {
  const visible = node => Boolean(node?.getClientRects().length) && getComputedStyle(node).visibility !== 'hidden'
    && getComputedStyle(node).display !== 'none';
  const editors = [...document.querySelectorAll('.tiptap.ProseMirror[contenteditable="true"]')].filter(visible);
  const editor = editors.length === 1 ? editors[0] : null;
  const value = node => [...node.children].map(child => child.innerText === '\n' ? '' : child.innerText).join('\n');
  const tags = editor ? [...editor.querySelectorAll('a.tiptap-topic[data-topic]')].map(node => {
    try { const tag = JSON.parse(node.getAttribute('data-topic')); return {name: tag.name, id: tag.id}; }
    catch { return {name: '', id: ''}; }
  }) : [];
  let sourceDescription = '';
  if (editor) {
    // Read actual paragraphs after temporarily hiding only the platform's native
    // topic nodes in a detached clone; this does not mutate the live editor.
    sourceDescription = [...editor.children].map(child => {
      const clone = child.cloneNode(true);
      clone.querySelectorAll('a.tiptap-topic,.suggestion').forEach(node => node.remove());
      clone.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
      return clone.textContent;
    }).join('\n').trimEnd();
  }
  const declarations = [...document.querySelectorAll('.d-select-main')].filter(visible)
    .map(node => node.innerText.trim()).filter(text => text === '添加内容类型声明' || text === '笔记含AI合成内容'
      || text === '虚构演绎，仅供娱乐' || text === '内容包含营销广告' || text === '内容来源声明');
  const cover = [...document.querySelectorAll('.cover.cover--row > .default,.cover.cover--column > .default')].filter(visible);
  const key = cover.length === 1 ? getComputedStyle(cover[0]).backgroundImage : '';
  const modal = [...document.querySelectorAll('.main-cover-editor-modal')].find(node => {
    const closing = node.closest('.d-modal-mask.portal-fade-leave-active');
    return visible(node) && !(closing && getComputedStyle(closing).opacity === '0');
  });
  const input = modal?.querySelector('input[type="file"][aria-label="上传封面图片"]');
  const canvas = modal?.querySelector('canvas#zeusGL');
  const done = modal && [...modal.querySelectorAll('button.mojito-button')].find(node => node.innerText.trim() === '完成');
  const securityPrompt = /请先登录|扫码登录|身份验证|安全验证|请完成验证码/;
  const topicSuggestions = document.querySelector('#creator-editor-topic-container');
  const pageText = document.body.innerText;
  const suggestionText = topicSuggestions?.innerText || '';
  return {url: location.href, editor: Boolean(editor), description: editor ? value(editor).trim() : '', sourceDescription,
    tags, declaration: declarations.length === 1 ? declarations[0] : '', cover_key: key === 'none' ? '' : key,
    cover_editor: Boolean(modal), cover_input: Boolean(input),
    // The platform permits uploading a saved cover while its video preview is
    // loading. Completion is normally disabled until that cover is selected.
    cover_editor_ready: Boolean(input && canvas?.width > 0 && canvas?.height > 0 && visible(canvas)
      && done && !modal.querySelector('.loading-container')),
    selected_cover: input?.files?.length === 1 ? {name: input.files[0].name, size: input.files[0].size} : null,
    editor_images: modal ? [...modal.querySelectorAll('img')].filter(node => node.complete && node.naturalWidth > 0)
      .map(node => ({class: node.className, src: node.currentSrc || node.src, width: node.naturalWidth, height: node.naturalHeight}))
      .filter(node => !node.src.startsWith('data:')) : [],
    blocked: securityPrompt.test(suggestionText ? pageText.replace(suggestionText, '') : pageText)};
}

function resetXhsVideoTopicDescription(description) {
  const editors = [...document.querySelectorAll('.tiptap.ProseMirror[contenteditable="true"]')].filter(node => node.getClientRects().length);
  if (editors.length !== 1) return false;
  const editor = editors[0];
  editor.focus();
  const range = document.createRange(); range.selectNodeContents(editor);
  const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
  document.execCommand('insertText', false, `${description}\n`);
  editor.dispatchEvent(new Event('input', {bubbles: true}));
  return true;
}

function focusXhsVideoTopicEnd() {
  const editor = document.querySelector('.tiptap.ProseMirror[contenteditable="true"]');
  if (!editor) return false;
  editor.scrollIntoView({block: 'center'}); editor.focus();
  const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false);
  const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
  return true;
}

function typeXhsVideoTopic(tag) {
  const editor = document.querySelector('.tiptap.ProseMirror[contenteditable="true"]');
  if (!editor || !editor.contains(getSelection()?.anchorNode)) return false;
  return document.execCommand('insertText', false, tag);
}

function markXhsVideoTopicCandidate(tag) {
  document.querySelectorAll('[data-aigeo-xhs-topic-option]').forEach(node => node.removeAttribute('data-aigeo-xhs-topic-option'));
  const visible = [...document.querySelectorAll('#creator-editor-topic-container .item')].filter(node => node.getClientRects().length);
  const exact = visible.filter(node => node.querySelector('.name')?.textContent === `#${tag}`);
  const options = exact.length ? exact : visible.filter(node => node.querySelector('.name')?.textContent.trim() === `#${tag}`);
  if (options.length !== 1) return false;
  options[0].setAttribute('data-aigeo-xhs-topic-option', 'true');
  return true;
}

function markXhsVideoDeclaration(part) {
  const selector = part === 'option' ? '.d-option-content' : '.d-select-main';
  const expected = part === 'option' ? '笔记含AI合成内容' : '添加内容类型声明';
  const attr = part === 'option' ? 'data-aigeo-xhs-ai-option' : 'data-aigeo-xhs-ai-select';
  document.querySelectorAll(`[${attr}]`).forEach(node => node.removeAttribute(attr));
  const nodes = [...document.querySelectorAll(selector)].filter(node => node.getClientRects().length && node.innerText.trim() === expected);
  if (nodes.length !== 1) return false;
  nodes[0].setAttribute(attr, 'true'); nodes[0].scrollIntoView({block: 'center'});
  return true;
}

function focusXhsVideoDeclaration() {
  const marked = document.querySelector('[data-aigeo-xhs-ai-select="true"]');
  const control = marked?.closest('.d-select-wrapper');
  if (!control || control.getAttribute('tabindex') === null) return false;
  control.focus();
  return document.activeElement === control;
}

function markXhsVideoCoverControl() {
  const modal = [...document.querySelectorAll('.main-cover-editor-modal')].find(node => node.getClientRects().length);
  if (modal) return 'open';
  document.querySelectorAll('[data-aigeo-xhs-cover-edit],[data-aigeo-xhs-cover-hover]').forEach(node => {
    node.removeAttribute('data-aigeo-xhs-cover-edit');
    node.removeAttribute('data-aigeo-xhs-cover-hover');
  });
  let nodes = [...document.querySelectorAll('.cover.cover--row .cover-edit-entry-text,.cover.cover--column .cover-edit-entry-text')]
    .filter(node => node.getClientRects().length && node.textContent.trim() === '编辑封面');
  if (nodes.length === 0) {
    const covers = [...document.querySelectorAll('.cover-plugin-preview .cover.cover--row > .default,.cover-plugin-preview .cover.cover--column > .default')]
      .filter(node => node.getClientRects().length && node.querySelector('.cover-edit-entry-text')?.textContent.trim() === '编辑封面');
    if (covers.length !== 1) return '';
    covers[0].setAttribute('data-aigeo-xhs-cover-hover', 'true');
    covers[0].scrollIntoView({block:'center'});
    return 'hover';
  }
  if (nodes.length !== 1) return '';
  nodes[0].setAttribute('data-aigeo-xhs-cover-edit', 'true');
  return 'marked';
}

function dismissXhsVideoCoverGuide() {
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
  const guide = [...document.querySelectorAll('.pk-cover-guide-popover')]
    .filter(node => visible(node) && node.innerText.includes('视频可以PK封面啦'));
  if (guide.length === 0) return true;
  if (guide.length !== 1) return false;
  const buttons = [...guide[0].querySelectorAll('button,[role="button"]')]
    .filter(node => visible(node) && node.textContent.trim() === '我知道了' && !node.disabled);
  if (buttons.length !== 1) return false;
  buttons[0].click();
  return true;
}

function openXhsVideoCoverEntry() {
  const marked = document.querySelector('[data-aigeo-xhs-cover-edit="true"]');
  const entry = marked?.closest('.cover-edit-entry');
  if (!entry || !entry.getClientRects().length) return false;
  entry.click();
  return true;
}

async function readXhsSelectedCoverHash() {
  const input = document.querySelector('.main-cover-editor-modal input[type="file"][aria-label="上传封面图片"]');
  if (input?.files?.length !== 1) return null;
  const file = input.files[0];
  const sha = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 16;
  const ctx = canvas.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bitmap, 0, 0, 16, 16);
  const pixels = [...ctx.getImageData(0, 0, 16, 16).data];
  const result = {name: file.name, size: file.size, width: bitmap.width, height: bitmap.height, pixels, pixel_version: 2,
    sha256: [...new Uint8Array(sha)].map(value => value.toString(16).padStart(2, '0')).join('')};
  bitmap.close();
  return result;
}

async function readXhsNativeUploadedCover() {
  const modal = [...document.querySelectorAll('.main-cover-editor-modal')].find(node => node.getClientRects().length);
  const images = modal ? [...modal.querySelectorAll('img.uploaded-thumbnail-img')].filter(node => node.complete && node.naturalWidth > 0) : [];
  if (images.length !== 1) return null;
  // The native editor removes its input after a completed upload. Verify the
  // exact native uploaded image bytes instead of selecting the file again.
  const src = images[0].currentSrc || images[0].src;
  if (!/^https:\/\/ros-preview\.xhscdn\.com\//.test(src)) return null;
  const controller = new AbortController(), timer = setTimeout(()=>controller.abort(),4000);
  let bytes;
  try {const response = await fetch(src,{signal:controller.signal});if(!response.ok)return null;bytes=await response.arrayBuffer();}
  catch {return null;} finally {clearTimeout(timer);}
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const bitmap = await createImageBitmap(new Blob([bytes]));
  const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 16;
  const ctx = canvas.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bitmap, 0, 0, 16, 16);
  const result = {source: 'native_uploaded_image', src, size: bytes.byteLength, width: bitmap.width, height: bitmap.height, pixel_version: 2,
    pixels: [...ctx.getImageData(0, 0, 16, 16).data],
    sha256: [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('')};
  bitmap.close();
  return result;
}

function configureXhsVideoCoverAspect(ratio) {
  const modal = [...document.querySelectorAll('.main-cover-editor-modal')].find(node => node.getClientRects().length);
  if (!modal) return false;
  const crop = [...modal.querySelectorAll('.category .item')].filter(node => node.innerText.trim() === '裁剪');
  if (crop.length !== 1) return false;
  if (!crop[0].classList.contains('active')) { crop[0].click(); return false; }
  const options = [...modal.querySelectorAll('.ratio-option')].filter(node => node.innerText.trim() === ratio);
  if (options.length !== 1) return false;
  if (!options[0].classList.contains('active')) { options[0].click(); return false; }
  return true;
}

function ensureXhsVideoCoverEditMode() {
  const modal=[...document.querySelectorAll('.main-cover-editor-modal')].find(node=>node.getClientRects().length);
  const edit=modal?[...modal.querySelectorAll('.video-panel-switch-item')].filter(node=>node.innerText.trim()==='编辑'):[];
  if(edit.length!==1)return false;
  if(edit[0].classList.contains('active'))return true;
  edit[0].click();
  return false;
}

function selectXhsUploadedCover(src) {
  const modal=[...document.querySelectorAll('.main-cover-editor-modal')].find(node=>node.getClientRects().length);
  const images=modal?[...modal.querySelectorAll('img.uploaded-thumbnail-img')].filter(node=>node.complete&&node.naturalWidth>0
    &&(!src||(node.currentSrc||node.src)===src)):[];
  if(images.length!==1)return false;
  const entry=images[0].closest('.uploaded-thumbnail');
  if(!entry)return false;
  entry.click();
  return true;
}

function showXhsVideoCoverPreview() {
  const modal = [...document.querySelectorAll('.main-cover-editor-modal')].find(node => node.getClientRects().length);
  const buttons = modal ? [...modal.querySelectorAll('.video-panel-switch-item')].filter(node => node.innerText.trim() === '预览') : [];
  if (buttons.length !== 1) return false;
  if (!buttons[0].classList.contains('active')) buttons[0].click();
  return true;
}

async function readXhsVideoCoverPixels(reference, applied = false) {
  if (!reference?.pixels || reference.pixels.length !== 1024) return null;
  const modal = [...document.querySelectorAll('.main-cover-editor-modal')].find(node => {
    const closing = node.closest('.d-modal-mask.portal-fade-leave-active');
    return node.getClientRects().length && !(closing && getComputedStyle(closing).opacity === '0');
  });
  let images;
  if (applied) {
    if (modal) return null;
    const cover = document.querySelector('.cover.cover--row > .default,.cover.cover--column > .default');
    const key = cover && getComputedStyle(cover).backgroundImage;
    const src = key?.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
    if (!src) return null;
    const image = new Image(); image.crossOrigin = 'anonymous'; image.src = src;
    try { await Promise.race([image.decode(),new Promise((_,reject)=>setTimeout(()=>reject(new Error('cover_decode_timeout')),1500))]); }
    catch { return null; }
    images = [image];
  } else {
    if (!modal) return null;
    images = [...modal.querySelectorAll('img.cover')].filter(node => node.complete && node.naturalWidth > 0
      && node.src.startsWith('blob:'));
  }
  let best = null;
  for (const image of images) {
    const ratio = image.naturalWidth / image.naturalHeight;
    if (Math.abs(ratio - reference.width / reference.height) > 0.02) continue;
    const canvas = document.createElement('canvas'); canvas.width = 16; canvas.height = 16;
    const ctx = canvas.getContext('2d'); ctx.imageSmoothingQuality = 'high';
    let pixels;
    try { ctx.drawImage(image, 0, 0, 16, 16); pixels = [...ctx.getImageData(0, 0, 16, 16).data]; } catch { continue; }
    const error = pixels.reduce((sum, value, index) => index % 4 === 3 ? sum : sum + Math.abs(value - reference.pixels[index]), 0) / 768;
    if (!best || error < best.pixel_error) best = {src: image.currentSrc || image.src, width: image.naturalWidth,
      height: image.naturalHeight, pixel_error: error, pixels};
  }
  return best && best.pixel_error <= 14 ? best : null;
}

function markXhsVideoCoverComplete() {
  const modal = [...document.querySelectorAll('.main-cover-editor-modal')].find(node => node.getClientRects().length);
  const buttons = modal ? [...modal.querySelectorAll('button.mojito-button')].filter(node => node.innerText.trim() === '完成'
    && !node.disabled && node.getAttribute('aria-disabled') !== 'true') : [];
  if (buttons.length !== 1) return false;
  buttons[0].setAttribute('data-aigeo-xhs-cover-complete', 'true');
  return true;
}

function sameNames(actual, expected) {
  return actual.length === expected.length && actual.every((tag, index) => tag.name === expected[index]
    && /^[a-f\d]{24}$/i.test(tag.id || ''));
}

function assertXhsState(state) {
  if (!state?.editor || !/^https:\/\/creator\.xiaohongshu\.com\/publish\/publish\?/.test(state.url || '') || state.blocked) {
    throw new Error('小红书视频原稿页面或登录状态变化，已停止原生字段操作');
  }
}

async function verifyXhsVideoNativeFields(page, fields, proof = {}) {
  const state = await page.evaluateFunction(inspectXhsVideoNativeFields);
  assertXhsState(state);
  const reasons = [];
  if (state.sourceDescription !== fields.description) reasons.push('描述');
  if (!sameNames(state.tags, fields.tags || [])) reasons.push('原生话题');
  if (proof.tags && state.tags.some((tag, index) => tag.id !== proof.tags[index]?.id)) reasons.push('话题身份');
  if (fields.aiGenerated === true && state.declaration !== AI_DECLARATION) reasons.push('AI合成声明');
  if (fields.aiGenerated === false && state.declaration === AI_DECLARATION) reasons.push('AI合成声明');
  if (fields.category) reasons.push('未核验的分类');
  if (fields.cover && (proof.cover?.stage !== 'complete' || proof.cover.sha256 !== fields.cover.sha256
    || !proof.cover.loaded_key || state.cover_key !== proof.cover.loaded_key || state.cover_editor)) reasons.push('自定义封面');
  return {ok: reasons.length === 0, evidence: {tags: state.tags, ai_declaration: state.declaration,
    cover_key: state.cover_key, cover_verified: fields.cover ? !reasons.includes('自定义封面') : true},
  expectedDescription: state.description, message: reasons.length ? `小红书${reasons.join('、')}尚未通过原生回读` : ''};
}

async function prepareXhsVideoNativeFields(page, fields, options = {}) {
  const pause = options.pause || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const checkAbort = () => { if (options.signal?.aborted) throw options.signal.reason || new Error('任务已取消'); };
  const proof = JSON.parse(JSON.stringify(options.previous || {version: 1}));
  const save = async () => { checkAbort(); await options.save?.(proof); };
  const read = async () => { checkAbort(); const state = await page.evaluateFunction(inspectXhsVideoNativeFields); assertXhsState(state); return state; };
  const waitFor = async (predicate, attempts = 30) => {
    for (let index = 0; index < attempts; index++) {
      checkAbort(); const state = await read(); if (await predicate(state)) return state;
      await pause(300);
    }
    return null;
  };
  const click = async (selector, native = false) => {
    checkAbort(); return page.bridgeCommand('click', {selector, ...(native ? {mode: 'native'} : {})});
  };
  let state = await read();
  if (fields.category) return {ok: false, proof, message: '小红书视频没有已核验的独立分类控件，保留原稿'};
  if (state.sourceDescription !== fields.description) return {ok: false, proof, message: '小红书原生描述与来源不一致，保留原稿'};
  if (!sameNames(state.tags, fields.tags || [])) {
    if (state.tags.some(tag => !(fields.tags || []).includes(tag.name))) return {ok: false, proof, message: '小红书原稿含其他话题，保留原稿等待核验'};
    if (!await page.evaluateFunction(resetXhsVideoTopicDescription, fields.description)) throw new Error('小红书话题段落无法准备');
    for (let index = 0; index < (fields.tags || []).length; index++) {
      const tag = fields.tags[index];
      checkAbort();
      if (!await page.evaluateFunction(focusXhsVideoTopicEnd)) throw new Error('小红书话题光标无法定位');
      await click('#topicBtn');
      if (!await page.evaluateFunction(typeXhsVideoTopic, tag)) throw new Error('小红书原生话题无法输入');
      const match = await waitFor(async () => page.evaluateFunction(markXhsVideoTopicCandidate, tag));
      if (!match) return {ok: false, proof, message: `小红书未找到完全匹配的话题“${tag}”，保留原稿`};
      await click('[data-aigeo-xhs-topic-option="true"]');
      state = await waitFor(current => current.tags.length === index + 1 && current.tags[index].name === tag);
      if (!state) return {ok: false, proof, message: `小红书话题“${tag}”尚未完成原生回读`};
    }
    state = await read();
  }
  proof.tags = state.tags;
  await save();
  if (fields.aiGenerated === true && state.declaration !== AI_DECLARATION) {
    const optionReady = await page.evaluateFunction(markXhsVideoDeclaration, 'option');
    if (!optionReady) {
      if (!await page.evaluateFunction(markXhsVideoDeclaration, 'select')) return {ok: false, proof, message: '小红书内容类型声明控件无法唯一确认'};
      if (!await page.evaluateFunction(focusXhsVideoDeclaration)) return {ok:false,proof,message:'小红书内容类型声明键盘入口未就绪'};
      await page.pressKey('Enter');
      if (!await waitFor(async () => page.evaluateFunction(markXhsVideoDeclaration, 'option'))) return {ok: false, proof, message: '小红书AI合成声明选项未展开'};
    }
    await click('[data-aigeo-xhs-ai-option="true"]');
    state = await waitFor(current => current.declaration === AI_DECLARATION);
    if (!state) return {ok: false, proof, message: '小红书AI合成声明尚未完成原生回读'};
  }
  proof.ai_declaration = state.declaration;
  await save();
  if (fields.cover) {
    const local = fs.readFileSync(fields.cover.path);
    if (local.length !== fields.cover.size || crypto.createHash('sha256').update(local).digest('hex') !== fields.cover.sha256) throw new Error('小红书封面与已绑定文件不一致');
    if (proof.cover?.sha256 && proof.cover.sha256 !== fields.cover.sha256) throw new Error('小红书原生封面准备记录属于其他素材');
    if (proof.cover?.stage === 'complete') {
      const verified = await verifyXhsVideoNativeFields(page, fields, proof);
      return {...verified, proof};
    }
    if (!proof.cover || proof.cover.stage === 'native_selection_lost') {
      if (proof.cover && (!proof.cover.recovery_reason || proof.cover.recovery_count !== 1)) {
        return {ok: false, proof, message: '小红书封面选择失败的恢复记录不完整，保留原稿'};
      }
      if (!await page.evaluateFunction(dismissXhsVideoCoverGuide)) return {ok:false,proof,message:'小红书封面引导提示未关闭'};
      let control = await page.evaluateFunction(markXhsVideoCoverControl);
      if (control === 'hover') {
        const point = await page.evaluateFunction(() => {
          const node = document.querySelector('[data-aigeo-xhs-cover-hover="true"]');
          const rect = node?.getBoundingClientRect();
          return rect?.width > 0 && rect.height > 0 ? {x:rect.x+rect.width/2,y:rect.y+rect.height/2} : null;
        });
        if (!point) return {ok:false,proof,message:'小红书封面悬停入口已变化'};
        await page.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point,button:'none'});
        control = await page.evaluateFunction(markXhsVideoCoverControl);
      }
      if (control === 'marked' && !await page.evaluateFunction(openXhsVideoCoverEntry)) return {ok:false,proof,message:'小红书封面编辑入口已变化'};
      if (!control || !await waitFor(current => current.cover_editor_ready)) return {ok: false, proof, message: '小红书原生封面编辑器未就绪'};
      if(!await waitFor(async()=>page.evaluateFunction(ensureXhsVideoCoverEditMode)))return {ok:false,proof,message:'小红书封面编辑模式未就绪'};
      // The editor mounts asynchronously. An input alone can precede the canvas
      // initialization and be replaced, losing a just-selected native File.
      await pause(800);
      if (!(await read()).cover_editor_ready) return {ok: false, proof, message: '小红书封面编辑器尚未稳定，保留原稿'};
      const attempts = proof.cover?.attempts || [];
      if (proof.cover?.stage === 'native_selection_lost' && proof.cover.selection) attempts.push({attempt: 1,
        selected_at: proof.cover.selected_at, selection: proof.cover.selection, before_key: proof.cover.before_key,
        outcome: 'native_selection_lost', reason: proof.cover.recovery_reason});
      proof.cover = {...proof.cover, attempts, attempt: proof.cover?.recovery_count === 1 ? 2 : 1,
        sha256: fields.cover.sha256, stage: 'selection_intent', before_key: state.cover_key,
        selected_at: new Date().toISOString()};
      await save();
      // There is intentionally no retry after an uncertain selection result.
      await page.bridgeCommand('upload', {selector: COVER_INPUT, files: [fields.cover.path]});
      let selected;
      await waitFor(async () => {
        selected = await page.evaluateFunction(readXhsSelectedCoverHash)
          || await page.evaluateFunction(readXhsNativeUploadedCover);
        return selected?.sha256 === fields.cover.sha256;
      });
      if (selected?.sha256 !== fields.cover.sha256 || selected.size !== fields.cover.size
        || (selected.source !== 'native_uploaded_image' && selected.name !== path.basename(fields.cover.path))) return {ok: false, proof, message: '小红书封面已选择但文件回读不一致，保留编辑器核验'};
      proof.cover = {...proof.cover, stage: 'file_selected', selection: selected};
      await save();
    }
    if (proof.cover.stage === 'selection_intent') {
      // A transport error can happen after Chrome selected the file. Recover
      // from the native File object only; never replay the selection command.
      const selected = await page.evaluateFunction(readXhsSelectedCoverHash)
        || await page.evaluateFunction(readXhsNativeUploadedCover);
      if (selected?.sha256 === fields.cover.sha256 && selected.size === fields.cover.size
        && (selected.source === 'native_uploaded_image' || selected.name === path.basename(fields.cover.path))) {
        proof.cover = {...proof.cover, stage: 'file_selected', selection: selected};
        await save();
      }
    }
    if (proof.cover.stage === 'file_selected' && proof.cover.selection?.pixel_version !== 2) {
      const uploaded = await page.evaluateFunction(readXhsNativeUploadedCover);
      if (uploaded?.sha256 === fields.cover.sha256 && uploaded.size === fields.cover.size) {
        proof.cover.selection = uploaded;
        await save();
      }
    }
    if (proof.cover.stage === 'file_selected' && proof.cover.selection?.pixels) {
      const selected = proof.cover.selection;
      if(!await waitFor(async()=>page.evaluateFunction(ensureXhsVideoCoverEditMode)))return {ok:false,proof,message:'小红书封面编辑模式未就绪'};
      if (!proof.cover.editor_selection_requested) {
        proof.cover={...proof.cover,editor_selection_requested:true};
        await save();
        if(!await page.evaluateFunction(selectXhsUploadedCover,selected.src||''))return {ok:false,proof,message:'小红书已上传封面尚未进入原生编辑区，保留原稿'};
      }
      const ratio = Math.abs(selected.width / selected.height - 0.75) < 0.02 ? '3:4'
        : Math.abs(selected.width / selected.height - 4 / 3) < 0.02 ? '4:3'
          : Math.abs(selected.width / selected.height - 1) < 0.02 ? '1:1' : '';
      if (!ratio) return {ok: false, proof, message: '小红书封面比例不在已核验的原生裁剪选项内'};
      if (!await waitFor(async () => page.evaluateFunction(configureXhsVideoCoverAspect, ratio))) {
        return {ok: false, proof, message: '小红书封面原生裁剪比例尚未就绪，保留当前原稿'};
      }
      // The original upload is already bound by exact bytes. Normal submission
      // uses the platform's crop selection and applied cover field; exporting
      // another preview and fetching its CDN pixels is a diagnostic operation.
      let preview;
      if (options.diagnosticPixels === true) {
        if (!await page.evaluateFunction(showXhsVideoCoverPreview)) return {ok:false,proof,message:'小红书封面原生预览切换未就绪'};
        let nativeImage;
        if (!await waitFor(async()=>{nativeImage=await page.evaluateFunction(readXhsVideoCoverPixels,selected,false);return Boolean(nativeImage);},50)) return {ok:false,proof,message:'小红书封面诊断预览未就绪'};
        preview={src:nativeImage.src,width:nativeImage.width,height:nativeImage.height,pixel_error:nativeImage.pixel_error};
      }
      proof.cover = {...proof.cover, stage: 'complete_intent', ratio,...(preview?{preview}:{})};
      await save();
      if (!await page.evaluateFunction(markXhsVideoCoverComplete)) return {ok: false, proof, message: '小红书封面完成按钮未就绪'};
      // This applies the cover metadata only. The publication button is never
      // accessed here, and the completion intent is never clicked a second time.
      await click('[data-aigeo-xhs-cover-complete="true"]');
    }
    if (proof.cover.stage === 'complete_intent') {
      let applied;
      state = await waitFor(async current => {
        if (current.cover_editor || !current.cover_key || current.cover_key === proof.cover.before_key) return false;
        if (options.diagnosticPixels === true) {
          applied = await page.evaluateFunction(readXhsVideoCoverPixels,proof.cover.selection,true);
          return Boolean(applied);
        }
        const src=current.cover_key.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
        if (!/^https:\/\/(?:[^/]+\.)?xhscdn\.com\//.test(src||'')) return false;
        applied={src,verification:'native_applied_cover_field_after_exact_source_upload'};
        return true;
      }, 70);
      if (!state) return {ok: false, proof, message: '小红书封面已执行完成，等待原稿封面回读；不会再次应用或上传'};
      proof.cover = {...proof.cover, stage: 'complete', loaded_key: state.cover_key,
        applied,
        completed_at: new Date().toISOString()};
      await save();
      return {...await verifyXhsVideoNativeFields(page, fields, proof), proof};
    }
    state = await read();
    // Native crop/complete must be observed for this platform before treating a
    // selected file as an applied cover. The checkpoint resumes the same page.
    return {ok: false, proof, evidence: {tags: state.tags, ai_declaration: state.declaration,
      cover_stage: proof.cover.stage, cover_editor_images: state.editor_images}, expectedDescription: state.description,
    message: '小红书封面文件已选择，等待原生裁剪与完成状态核验；保留原稿继续处理'};
  }
  return {...await verifyXhsVideoNativeFields(page, fields, proof), proof};
}

module.exports = {prepareXhsVideoNativeFields, verifyXhsVideoNativeFields, inspectXhsVideoNativeFields,
  __test:{inspectXhsVideoNativeFields,readXhsSelectedCoverHash,readXhsNativeUploadedCover,markXhsVideoCoverControl,focusXhsVideoDeclaration}};
