const crypto = require('crypto');

function normalizeCsdnTags(requested, {allowEmpty = false} = {}) {
  if (requested != null && !Array.isArray(requested) && typeof requested !== 'string') throw new Error('CSDN标签必须是文字名称，不接受伪造实体对象');
  if (typeof requested === 'string' && requested.length > 4096) throw new Error('CSDN标签输入过长');
  const values = Array.isArray(requested) ? requested : String(requested || '').split(/[,，;；\r\n]+/);
  if (values.length > 30) throw new Error('CSDN标签输入过多');
  if (values.some(x => typeof x !== 'string')) throw new Error('CSDN标签必须是文字名称，不接受伪造实体对象');
  const tags = [...new Set(values.map(x => x.trim()).filter(Boolean))];
  if (tags.some(tag => /[\u0000-\u001f\u007f\u2028\u2029]/.test(tag) || [...tag].length > 20)) throw new Error('CSDN标签每项最多20个字符，不能包含控制字符');
  if ((!allowEmpty && !tags.length) || tags.length > 5) throw new Error('请提供本篇相关的1–5个CSDN标签，不自动填无关推荐');
  return tags;
}

function csdnTagsHash(tags) {
  return crypto.createHash('sha256').update(JSON.stringify(tags), 'utf8').digest('hex');
}

function resolveCsdnTags(...payloads) {
  for (let index = 0; index < payloads.length; index++) {
    const payload = payloads[index] || {};
    for (const field of ['selected_tags', 'tags', 'keywords']) {
      if (payload[field] == null) continue;
      const tags = normalizeCsdnTags(payload[field], {allowEmpty: true});
      if (tags.length) return {tags, payloadIndex: index, field};
    }
  }
  return {tags: [], payloadIndex: -1, field: ''};
}

async function selectCsdnTags(page, requested) {
  const tags = normalizeCsdnTags(requested);
  const read = async () => {
    const state = await csdnTagControl(page, 'read');
    if (!state?.ok || !Array.isArray(state.tags)) throw new Error('CSDN原生标签控件不可达或不唯一');
    if (new Set(state.tags).size !== state.tags.length) throw new Error('CSDN原生标签重复，停止提交');
    return state.tags;
  };
  let selected = await read();
  // A restored/new draft can inherit CSDN's default tags. Remove only the
  // unwanted chips in this publication dialog using their native close icon.
  // Do this before adding so the platform's five-tag limit cannot retain them.
  for (const extra of selected.filter(tag => !tags.includes(tag))) {
    const before = selected;
    const removal = await csdnTagControl(page, 'remove', extra);
    if (removal?.clicked !== true) throw new Error('草稿存在未指定标签，但原生删除控件不可验证，停止提交');
    await new Promise(r => setTimeout(r, 150));
    selected = await read();
    const expected = before.filter(tag => tag !== extra);
    if (selected.length !== expected.length || selected.some(tag => !expected.includes(tag))) {
      throw new Error('CSDN旧标签删除未回读确认或影响了其他标签，停止提交');
    }
  }
  for (const tag of tags) {
    if (selected.includes(tag)) continue;
    const focus = async () => (await csdnTagControl(page, 'focus'))?.focused === true;
    if (!await focus()) {
      if ((await csdnTagControl(page, 'open'))?.clicked !== true) throw new Error('CSDN原生标签控件不可达');
      await new Promise(r => setTimeout(r, 150));
      if (!await focus()) throw new Error('CSDN标签搜索控件未就绪');
    }
    // A background tab can receive CDP text without updating the editor's
    // input model. Dispatch the native input and keyboard events on the exact
    // owned control in MAIN, without selecting or activating a browser tab.
    if((await csdnTagControl(page,'input',tag))?.entered!==true)throw new Error('CSDN原生标签输入未确认');
    await new Promise(resolve=>setTimeout(resolve,350));
    if((await csdnTagControl(page,'enter',tag))?.entered!==true)throw new Error('CSDN原生标签确认未完成');
    await new Promise(r => setTimeout(r, 150));
    selected = await read();
    if (!selected.includes(tag)) throw new Error('CSDN标签选择未回读确认');
  }
  if (selected.length !== tags.length || selected.some(tag => !tags.includes(tag))) throw new Error('CSDN标签回读与本次指定集合不一致，停止提交');
  await closeCsdnTagPicker(page);
  selected = await read();
  if (selected.length !== tags.length || selected.some(tag => !tags.includes(tag))) throw new Error('CSDN标签关闭后回读与本次指定集合不一致，停止提交');
  return { ok: true, tags: selected, nativeControl: true, pickerClosed: true };
}

async function csdnTagControl(page, action, tag = '') {
  const evaluate = (fn, ...args) => typeof page.bridgeCommand === 'function'
    ? page.bridgeCommand('evaluate', {world: 'MAIN', code: `(${fn.toString()})(...${JSON.stringify(args)})`})
    : page.evaluateFunction(fn, ...args);
  return evaluate((action, tag) => {
    const visible = el => {
      if (!el) return false;
      const rect = el.getBoundingClientRect(), style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const modals = [...document.querySelectorAll('.modal')].filter(modal => visible(modal)
      && [...modal.querySelectorAll('.publish-article-modal__header')].some(header => visible(header)
        && /发布文章/.test(header.textContent || '')));
    if (modals.length !== 1) return {ok: false};
    const modal = modals[0];
    const roots = [...modal.querySelectorAll('.mark_selection[typename="tags"]')].filter(visible);
    if (roots.length !== 1) return {ok: false};
    const root = roots[0];
    const chips = [...root.querySelectorAll('.mark_selection_title_el_tag .mark_selection_box_el_tag')].filter(visible);
    if(action==='input'||action==='enter'){
      const inputs=[...root.querySelectorAll('input[placeholder^="请输入文字搜索"]')].filter(visible);
      if(inputs.length!==1||inputs[0].disabled||inputs[0].readOnly)return{ok:false};
      const input=inputs[0];
      if(action==='input'){Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,tag);input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:tag}));}
      else{if(input.value!==tag)return{ok:false};for(const type of ['keydown','keyup'])input.dispatchEvent(new KeyboardEvent(type,{bubbles:true,cancelable:true,key:'Enter',code:'Enter',keyCode:13,which:13}));}
      return{ok:true,entered:true};
    }
    if (action === 'read') return {ok: true, tags: chips.map(chip => chip.textContent.trim())};
    if (action === 'remove') {
      const matches = chips.filter(chip => chip.textContent.trim() === tag);
      if (matches.length !== 1) return {ok: false};
      const controls = [...matches[0].querySelectorAll('.el-tag__close.el-icon-close')].filter(visible);
      if (controls.length !== 1 || controls[0].disabled || controls[0].getAttribute('aria-disabled') === 'true') return {ok: false};
      controls[0].click();
      return {ok: true, clicked: true};
    }
    if (action === 'focus') {
      const inputs = [...root.querySelectorAll('input[placeholder^="请输入文字搜索"]')].filter(visible);
      if (inputs.length !== 1 || inputs[0].disabled || inputs[0].readOnly) return {ok: false};
      inputs[0].focus();
      inputs[0].select();
      return {ok: true, focused: true};
    }
    if (action === 'open') {
      const buttons = [...root.querySelectorAll('button.tag__btn-tag')].filter(el => visible(el)
        && el.textContent.replace(/\s+/g, '') === '添加文章标签');
      if (buttons.length !== 1 || buttons[0].disabled || buttons[0].getAttribute('aria-disabled') === 'true') return {ok: false};
      buttons[0].click();
      return {ok: true, clicked: true};
    }
    const boxes = [...root.querySelectorAll('.mark_selection_box')].filter(visible);
    if (!boxes.length) return {ok: true, closed: true};
    if (action !== 'close' || boxes.length !== 1) return {ok: false};
    const controls = [...boxes[0].querySelectorAll('button.modal__close-button[aria-label="关闭"]')].filter(visible);
    if (controls.length !== 1 || controls[0].disabled || controls[0].getAttribute('aria-disabled') === 'true') return {ok: false};
    controls[0].click();
    return {ok: true, clicked: true};
  }, action, tag);
}

async function closeCsdnTagPicker(page) {
  const state = await csdnTagControl(page, 'close');
  if (state?.closed === true) return;
  if (state?.clicked !== true) throw new Error('CSDN标签浮层无法关闭，停止提交');
  await new Promise(resolve => setTimeout(resolve, 150));
  if ((await csdnTagControl(page, 'closed'))?.closed !== true) throw new Error('CSDN标签浮层仍然打开，停止提交');
}
module.exports = { selectCsdnTags, normalizeCsdnTags, resolveCsdnTags, csdnTagsHash, closeCsdnTagPicker };
