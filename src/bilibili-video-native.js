const fs = require('node:fs');
const path = require('node:path');

async function readBilibiliVideoNative() {
  const visible = node => node && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
  const tags = [...document.querySelectorAll('.tag-input-wrp')].find(root => visible(root)
    && root.querySelector('input[placeholder="按回车键Enter创建标签"]'));
  const statement = document.querySelector('input[placeholder="请选择符合您视频内容的创作声明"]');
  const categories = [...document.querySelectorAll('.select-item-cont-inserted')].filter(visible).map(node => node.textContent.trim());
  const modal = [...document.querySelectorAll('.cover-editor')].find(visible);
  const confirmButtons = modal ? [...modal.querySelectorAll('.cover-editor-button .button.submit')]
    .filter(node => visible(node) && node.textContent.trim() === '完成' && !node.classList.contains('disabled')) : [];
  const image = node => ({url: node.currentSrc || node.src, loaded: node.complete && node.naturalWidth > 0,
    width: node.naturalWidth, height: node.naturalHeight, class: node.className});
  const covers = [...document.querySelectorAll('.cover-slot img')].filter(node => !node.classList.contains('add-icon')).map(image);
  for (const node of [...document.querySelectorAll('.cover-slot .cover-img')].filter(visible)) {
    const url = getComputedStyle(node).backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
    if (!url || !/^https:\/\/(?:[^/]+\.)?(?:biliimg\.com|hdslb\.com)\//.test(url)) continue;
    // A CSS background has no naturalWidth. Decode the exact native displayed
    // URL without inserting an element or changing the editor's DOM.
    const probe = new Image(); probe.src = url;
    try {await Promise.race([probe.decode(),new Promise(resolve=>setTimeout(resolve,1500))]);} catch {}
    covers.push({url, loaded: probe.complete && probe.naturalWidth > 0, width: probe.naturalWidth,
      height: probe.naturalHeight, class: node.className, readback: 'native_css_background_image_decode'});
  }
  return {tags: tags ? [...tags.querySelectorAll('.label-item-v2-content')].map(node => node.textContent.trim()) : null,
    reservedTagNotice: (document.body?.innerText || '').includes('当前tag为话题专用，不允许自定义添加'),
    statement: statement?.value || '', category: categories.length === 1 ? categories[0] : '',
    categoryPickerOpen: [...document.querySelectorAll('.video-human-type .drop-list-v2-item')].some(visible),
    cover: covers, coverModal: Boolean(modal),
    coverInputCount: modal?.querySelectorAll('.cover-upload input[type=file]').length || 0,
    coverConfirmReady: confirmButtons.length === 1,
    modalImages: modal ? [...modal.querySelectorAll('img')].filter(node => node.naturalWidth >= 300 && node.naturalHeight >= 150).map(image) : [],
    previewImages: modal ? [...modal.querySelectorAll('.cover-phone-view-home-video-img img,.cover-phone-view-space-video-img img')].map(image) : [],
    canvases: modal ? [...modal.querySelectorAll('canvas')].map(node => ({width: node.width, height: node.height, class: node.className})) : [],
    modalText: modal?.innerText.slice(-3000) || ''};
}

function operateBilibiliVideoNative(action, value) {
  const visible = node => node && node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden';
  const one = candidates => candidates.length === 1 ? candidates[0] : null;
  let node;
  if (action === 'statement_open') {
    node = document.querySelector('input[placeholder="请选择符合您视频内容的创作声明"]')?.parentElement;
  } else if (action === 'statement_select') {
    node = one([...document.querySelectorAll('.bcc-option')].filter(node => visible(node) && node.textContent.trim() === value));
  } else if (action === 'category_open') {
    node = one([...document.querySelectorAll('.video-human-type .select-controller')].filter(visible));
  } else if (action === 'category_select') {
    node = one([...document.querySelectorAll('.video-human-type .drop-list-v2-item .item-cont-main')]
      .filter(item => visible(item) && item.textContent.trim() === value));
  } else if (action === 'tag_remove' || action === 'tag_write' || action === 'tag_enter' || action === 'tag_focus') {
    const root = [...document.querySelectorAll('.tag-input-wrp')].find(root => visible(root)
      && root.querySelector('input[placeholder="按回车键Enter创建标签"]'));
    if (!root) return false;
    if (action === 'tag_remove') {
      node = [...root.querySelectorAll('.label-item-v2-container')].find(node => node.querySelector('.label-item-v2-content')?.textContent.trim() === value)?.querySelector('.close');
    } else {
      const input = root.querySelector('input[placeholder="按回车键Enter创建标签"]');
      input.focus();
      if (action === 'tag_focus') { input.select(); return true; }
      if (action === 'tag_enter') {
        // The native Enter handler is attached to this exact input. A CDP key
        // event in an inactive tab need not reach it; dispatch on the observed
        // native field, then verify the created token before continuing.
        for (const type of ['keydown', 'keypress', 'keyup']) input.dispatchEvent(new KeyboardEvent(type,
          {key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true}));
        return true;
      }
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', {bubbles: true}));
      return input.value === value;
    }
  } else if (action === 'topic_open') {
    node = one([...document.querySelectorAll('.tag-more')].filter(visible));
  } else if (action === 'topic_focus') {
    const search = one([...document.querySelectorAll('.topic-dialog .bcc-search-input')].filter(visible));
    if (!search) return false;
    search.focus();
    search.select();
    return true;
  } else if (action === 'topic_option') {
    const exact = one([...document.querySelectorAll('.topic-dialog .dialog-item')].filter(node => visible(node)
      && node.querySelector('.topic-tag-name')?.textContent.trim() === value));
    const option = exact?.querySelector('.check-radio-v2-container');
    if (!option) return false;
    option.setAttribute('data-aigeo-bilibili-video-topic', 'true');
    return true;
  } else if (action === 'cover_open') {
    node = one([...document.querySelectorAll('.cover-empty-pill')].filter(visible));
  } else if (action === 'cover_mark_input') {
    const inputs = [...document.querySelectorAll('.cover-editor .cover-upload input[type=file]')];
    if (inputs.length !== 1) return false;
    inputs[0].setAttribute('data-aigeo-bilibili-cover-input', 'true');
    return true;
  } else if (action === 'cover_complete') {
    node = one([...document.querySelectorAll('.cover-editor .cover-editor-button .button.submit')]
      .filter(node => visible(node) && node.textContent.trim() === '完成' && !node.classList.contains('disabled')));
  } else return false;
  if (!node) return false;
  node.scrollIntoView({block: 'center', inline: 'center'});
  node.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}));
  return true;
}

async function attachBilibiliReservedTag(page, tag, pause) {
  if (!await page.evaluateFunction(operateBilibiliVideoNative, 'topic_open')) throw new Error('B站原生话题搜索入口未就绪');
  if (!await page.evaluateFunction(operateBilibiliVideoNative, 'topic_focus')) throw new Error('B站原生话题输入框未就绪');
  await page.insertText(tag);
  await page.pressKey('Enter');
  for (let attempt = 0; attempt < 20; attempt++) {
    if (await page.evaluateFunction(operateBilibiliVideoNative, 'topic_option', tag)) {
      await page.bridgeCommand('click', {selector: '[data-aigeo-bilibili-video-topic="true"]', mode: 'native'});
      await page.bridgeCommand('click', {selector: '.topic-dialog .submit-add', mode: 'native'});
      return;
    }
    await pause(200);
  }
  throw new Error(`B站找不到原稿对应的原生话题：${tag}`);
}

async function readBilibiliSelectedCover() {
  const input = document.querySelector('.cover-editor .cover-upload input[type=file]');
  if (input?.files?.length !== 1) return null;
  const file = input.files[0];
  const bytes = await file.arrayBuffer(), hash = await crypto.subtle.digest('SHA-256', bytes);
  return {name: file.name, size: file.size, sha256: [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, '0')).join('')};
}

async function verifyBilibiliVideoNativeFields(page, fields, proof = {}) {
  const state = await page.evaluateFunction(readBilibiliVideoNative);
  const statement = fields.aiGenerated === undefined ? proof.statement : fields.aiGenerated ? '含AI生成内容' : '内容无需标注';
  const tagsMatch = Array.isArray(state.tags) && state.tags.length === fields.tags.length && fields.tags.every(tag => state.tags.includes(tag));
  const category = Array.isArray(fields.category) ? fields.category.at(-1) : fields.category || proof.category;
  const coverMatch = !fields.cover || proof.cover?.phase === 'complete' && proof.cover.sha256 === fields.cover.sha256
    && proof.cover.native_url && state.cover.some(image => image.loaded && image.url === proof.cover.native_url) && !state.coverModal;
  const ok = tagsMatch && state.statement === statement && Boolean(category) && state.category === category && Boolean(coverMatch);
  return {ok, proof, evidence: {native_tags_verified: tagsMatch, native_cover_verified: Boolean(coverMatch),
    ai_statement_verified: state.statement === statement, category_verified: state.category === category},
  message: ok ? '' : 'B站视频封面、标签、分区或创作声明在提交前发生变化，已停止投稿'};
}

async function prepareBilibiliVideoNativeFields(page, fields, options = {}) {
  const pause = options.pause || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let proof = {...(options.previous || {})};
  const persist = changes => {proof = {...proof, ...changes}; options.save?.(proof);};
  const read = () => page.evaluateFunction(readBilibiliVideoNative);
  const poll = async (predicate, phase = 'native_fields') => {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (options.signal?.aborted) throw options.signal.reason || new Error('任务已取消');
      const state = await read();
      if (predicate(state)) return state;
      await pause(200);
    }
    throw new Error(`B站原生视频字段未完成（${phase}），原稿保留等待核验`);
  };
  const requestedCategory = Array.isArray(fields.category) ? fields.category.at(-1) : fields.category;
  const ensureCategory = async state => {
    const category = requestedCategory || proof.category;
    if (!category || state.category === category) return state;
    if (!state.categoryPickerOpen && !await page.evaluateFunction(operateBilibiliVideoNative, 'category_open')) {
      throw new Error('B站原生分区入口不唯一');
    }
    await poll(value => value.categoryPickerOpen, 'category_picker');
    if (!await page.evaluateFunction(operateBilibiliVideoNative, 'category_select', category)) {
      throw new Error('B站未显示任务确认的分区：' + category);
    }
    return poll(value => !value.categoryPickerOpen && value.category === category, 'category');
  };
  try {
    let current = await read();
    // Only a factual explicit choice changes the required native declaration.
    if (fields.aiGenerated !== undefined) {
      const statement = fields.aiGenerated ? '含AI生成内容' : '内容无需标注';
      if (current.statement !== statement) {
        if (!await page.evaluateFunction(operateBilibiliVideoNative, 'statement_open')) throw new Error('B站创作声明入口不唯一');
        await pause(200);
        if (!await page.evaluateFunction(operateBilibiliVideoNative, 'statement_select', statement)) throw new Error('B站缺少对应事实的创作声明选项');
        current = await poll(state => state.statement === statement, 'creation_statement');
      }
    }
    if (!current.statement) throw new Error('B站创作声明尚未选择');
    current = await ensureCategory(current);
    if (!current.category) throw new Error('B站原生分区尚未加载');
    if (!current.tags) throw new Error('B站视频标签输入框未出现');
    for (const tag of current.tags) {
      if (fields.tags.includes(tag)) continue;
      if (!await page.evaluateFunction(operateBilibiliVideoNative, 'tag_remove', tag)) throw new Error('B站默认旧标签无法移除');
      await poll(state => !state.tags.includes(tag), `remove_tag:${tag}`);
    }
    for (const tag of fields.tags) {
      current = await read();
      if (current.tags.includes(tag)) continue;
      if (current.reservedTagNotice) await poll(s => !s.reservedTagNotice, 'previous_tag_notice_clear');
      if (!await page.evaluateFunction(operateBilibiliVideoNative, 'tag_focus')) throw new Error('B站标签输入未就绪');
      // The native tag component does not accept synthetic input/Enter events.
      // CDP types into the observed field without activating the browser tab.
      await page.insertText(tag);
      await page.pressKey('Enter');
      const applied = await poll(state => state.tags.includes(tag) || state.reservedTagNotice, `create_tag:${tag}`);
      if (!applied.tags.includes(tag)) {
        await attachBilibiliReservedTag(page, tag, pause);
        const updated = await poll(state => state.tags.includes(tag), `attach_topic:${tag}`);
        const missing = fields.tags.find(previous => applied.tags.includes(previous) && !updated.tags.includes(previous));
        if (missing) throw new Error(`B站只保留一个原生话题，${tag} 会替换已有的 ${missing}，原稿保留`);
      }
    }
    current = await read();
    if (current.tags.length !== fields.tags.length || fields.tags.some(tag => !current.tags.includes(tag))) throw new Error('B站标签回读不一致');
    persist({tags: [...fields.tags], statement: current.statement, category: current.category});
    if (fields.cover) {
      if (proof.cover?.sha256 && proof.cover.sha256 !== fields.cover.sha256) throw new Error('B站已准备封面与当前文件不一致');
      if (!proof.cover?.phase) {
        if (!current.coverModal && !await page.evaluateFunction(operateBilibiliVideoNative, 'cover_open')) throw new Error('B站封面入口不唯一');
        await poll(state => state.coverModal && state.coverInputCount === 1, 'cover_file_input');
        if (!await page.evaluateFunction(operateBilibiliVideoNative, 'cover_mark_input')) throw new Error('B站封面上传输入不唯一');
        persist({cover: {phase: 'upload_started', sha256: fields.cover.sha256, prior_urls: current.cover.map(image => image.url)}});
        try {await page.uploadFiles([fields.cover.path], '[data-aigeo-bilibili-cover-input="true"]');}
        catch (error) {if (!/File selection changed: expected 1 files, selected 0/.test(error.message)) throw error;}
        await pause(1000);
        persist({cover: {...proof.cover, phase: 'selected_file'}});
      }
      current = await read();
      fs.writeFileSync(path.join(options.evidenceDir, 'bilibili-video-cover-stage.json'), JSON.stringify(current, null, 2), {mode: 0o600});
      if (proof.cover.phase === 'complete') {
        await ensureCategory(current);
        return verifyBilibiliVideoNativeFields(page, fields, proof);
      }
      if (proof.cover.phase === 'selected_file' || proof.cover.phase === 'upload_started') {
        const selection = await page.evaluateFunction(readBilibiliSelectedCover);
        if (selection?.sha256 !== fields.cover.sha256 || selection.size !== fields.cover.size || selection.name !== path.basename(fields.cover.path)) {
          throw new Error('B站封面原生File与当前保存图片不一致，保留原稿核验');
        }
        current = await poll(state => state.coverModal && (state.previewImages.length === 2
          && state.previewImages.every(image => image.loaded && image.url.startsWith('blob:https://member.bilibili.com/'))
          || state.coverConfirmReady && state.canvases.filter(canvas => canvas.class === 'lower-canvas'
            && canvas.width > 0 && canvas.height > 0).length === 2), 'cover_editor_ready');
        persist({cover: {...proof.cover, selection, preview_images: current.previewImages, phase: 'confirm_intent'}});
        if (!await page.evaluateFunction(operateBilibiliVideoNative, 'cover_complete')) throw new Error('B站封面完成按钮不唯一');
      }
      current = await poll(state => !state.coverModal && state.cover.some(image => image.loaded
        && !proof.cover.prior_urls.includes(image.url)), 'applied_cover_image');
      const selected = current.cover.find(image => image.loaded && !proof.cover.prior_urls.includes(image.url));
      persist({cover: {...proof.cover, phase: 'complete', verified: true, native_url: selected.url, observed_at: new Date().toISOString()}});
      await ensureCategory(current);
      return verifyBilibiliVideoNativeFields(page, fields, proof);
    }
    return {ok: true, proof, evidence: {native_tags_verified: true}};
  } catch (error) {
    return {ok: false, proof, message: String(error?.message || error)};
  }
}

module.exports = {prepareBilibiliVideoNativeFields, verifyBilibiliVideoNativeFields,
  readBilibiliVideoNative, operateBilibiliVideoNative, readBilibiliSelectedCover};
