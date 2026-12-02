'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const COVER_LABELS = {portrait: '竖封面3:4', landscape: '横封面4:3'};

function readDouyinVideoNative() {
  const visible = node => node.getClientRects().length > 0;
  const clean = text => (text || '').replace(/\u200b/g, '').trim();
  const editor = document.querySelector('.editor-comp-publish[contenteditable=true]');
  const topicSelector = '[data-mention="#"], [data-mention="activity"]';
  // Douyin can resolve a hashtag to its same-name native campaign token.
  const topics = [...editor?.querySelectorAll(topicSelector) || []].map(node => clean(node.innerText).replace(/^#/, ''));
  const topicLines = [...editor?.children || []].filter(line => line.querySelector(topicSelector))
    .map(line => {
      const text = clean(line.innerText).replace(/\s/g, '');
      const nodes = [...line.querySelectorAll(topicSelector)];
      const token = nodes[0];
      if (nodes.length !== 1 || text !== clean(token.innerText).replace(/\s/g, '')) return '';
      return '#' + text.replace(/^#/, '');
    });
  const sourceDescription = [...editor?.children || []].filter(line => !line.querySelector(topicSelector))
    .map(line => line.innerText.replace(/\u200b/g, '')).join('\n').trim();
  const covers = {};
  for (const slot of document.querySelectorAll('[class*="coverControl-"]')) {
    const label = clean(slot.querySelector('[class*="cover-tip-"]')?.innerText);
    const axis = {'竖封面3:4': 'portrait', '横封面4:3': 'landscape'}[label];
    const background = slot.querySelector('[class*="background-"]');
    const image = background?.querySelector('img');
    if (axis && background) covers[axis] = getComputedStyle(background).backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1]
      || (image?.complete && image.naturalWidth > 0 ? image.currentSrc || image.src : '');
  }
  const dialog = [...document.querySelectorAll('[role=dialog]')].find(node => visible(node)
    && /设置[竖横]封面/.test(node.innerText) && node.querySelector('input[type=file][accept*="webp"]'));
  const coverAxis = clean(dialog?.querySelector('[class*="single-title-"],[class*="step-active-"]')?.innerText);
  const coverPrompt = [...document.querySelectorAll('[role=dialog],.semi-modal-content')].some(node => visible(node)
    && node.innerText.startsWith('设置横封面获更多流量'));
  const cropDialog = [...document.querySelectorAll('.semi-modal-content')].find(node => visible(node)
    && node.innerText.startsWith('设置封面') && node.querySelector('img.ReactCrop__image'));
  const cropImage = cropDialog?.querySelector('img.ReactCrop__image');
  const coverCrop = cropImage ? {width:cropImage.naturalWidth, height:cropImage.naturalHeight,
    loaded:cropImage.complete && cropImage.naturalWidth > 0 && cropImage.naturalHeight > 0} : null;
  return {topics, topicLines, sourceDescription, covers, coverDialog: Boolean(dialog), coverPrompt, coverAxis, coverCrop,
    description: clean(editor?.innerText)};
}

function openDouyinSavedVideo(title) {
  if (location.origin !== 'https://creator.douyin.com' || location.pathname !== '/creator-micro/content/manage') return false;
  const rows = [...document.querySelectorAll('[class*="info-title-text-"], [class*="creator-work-card__title-"]')]
    .filter(node => node.innerText.trim() === title || node.innerText.trim().startsWith(title + ' '));
  if (rows.length !== 1) return false;
  const controls = [...rows[0].parentElement.querySelectorAll('[class*="edit-btn-"] > span')]
    .filter(node => node.getClientRects().length && node.innerText.trim() === '编辑作品');
  if (controls.length !== 1) return false;
  controls[0].click();
  return true;
}

function douyinSavedFieldStatus(state, expectedCover) {
  const assetKey = value => {
    try {
      const {hostname,pathname} = new URL(value);
      return hostname.endsWith('.douyin.com') ? pathname.split('/').at(-1).split('~')[0] : '';
    } catch { return ''; }
  };
  const portrait = assetKey(state.covers?.portrait), landscape = assetKey(state.covers?.landscape);
  if (!portrait || !landscape) return {status:'pending'};
  const coversMatch = portrait !== landscape && portrait === assetKey(expectedCover?.portrait?.url)
    && landscape === assetKey(expectedCover?.landscape?.url);
  if (coversMatch) return {status:'verified', cover_verified:true};
  // mismatch 时把管理页实际保存的封面 URL 一并写入证据，才能区分
  // "真的被重置成默认首帧" 与 "抖音换了 CDN 存储 key"。
  return {status:'mismatch', cover_verified:false,
    actual_portrait:state.covers?.portrait || '', actual_landscape:state.covers?.landscape || '',
    expected_portrait:expectedCover?.portrait?.url || '', expected_landscape:expectedCover?.landscape?.url || '',
    asset_keys:{actual_portrait:portrait, actual_landscape:landscape,
      expected_portrait:assetKey(expectedCover?.portrait?.url), expected_landscape:assetKey(expectedCover?.landscape?.url)}};
}

function markDouyinControl(action, value) {
  const visible = node => node?.getClientRects().length > 0;
  const one = nodes => nodes.length === 1 ? nodes[0] : null;
  const editor = document.querySelector('.editor-comp-publish[contenteditable=true]');
  const text = node => node?.innerText?.replace(/\s+/g, '') || '';
  if (action === 'select_description' || action === 'description_end') {
    if (!visible(editor)) return false;
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    if (action === 'description_end') range.collapse(false);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  }
  if (action === 'select_title') {
    const input = document.querySelector('input[placeholder*="填写作品标题"]');
    if (!visible(input)) return false;
    input.focus();
    input.select();
    return true;
  }

  let target;
  if (action === 'topic_entry') {
    target = one([...document.querySelectorAll('[class*="toolbar-button-"]')].filter(node => visible(node)
      && /^#?添加话题$/.test(text(node))));
  } else if (action === 'topic_option') {
    const expected = '#' + value.toLowerCase();
    const choices = [...document.querySelectorAll('.mention-suggest-mount-dom span,.mention-suggest-mount-dom div')]
      .filter(node => visible(node) && node.textContent.trim().toLowerCase() === expected
        && ![...node.children].some(child => child.textContent.trim().toLowerCase() === expected));
    target = one(choices);
  } else if (action === 'cover_open') {
    const label = value === 'portrait' ? '竖封面3:4' : '横封面4:3';
    const slot = one([...document.querySelectorAll('[class*="coverControl-"]')].filter(node => visible(node)
      && text(node.querySelector('[class*="cover-tip-"]')) === label));
    target = slot?.querySelector(':scope > [class^="cover-"]:not([class^="cover-tip-"])');
  } else if (action === 'cover_next') {
    const prompt = one([...document.querySelectorAll('[role=dialog],.semi-modal-content')].filter(node => visible(node)
      && node.innerText.startsWith('设置横封面获更多流量')
      && ![...node.children].some(child => child.innerText?.startsWith('设置横封面获更多流量') && child.matches('[role=dialog],.semi-modal-content'))));
    target = one([...prompt?.querySelectorAll('button') || []].filter(node => visible(node) && text(node) === '设置横封面'));
  } else if (action === 'cover_crop_save') {
    const dialog = one([...document.querySelectorAll('.semi-modal-content')].filter(node => visible(node)
      && node.innerText.startsWith('设置封面') && node.querySelector('img.ReactCrop__image')));
    const image = dialog?.querySelector('img.ReactCrop__image');
    const expectedRatio = value === 'portrait' ? 3 / 4 : 4 / 3;
    if (!image?.complete || !image.naturalHeight || Math.abs(image.naturalWidth / image.naturalHeight - expectedRatio) > 0.02) return false;
    target = one([...dialog.querySelectorAll('button')].filter(node => visible(node) && text(node) === '保存' && !node.disabled));
  } else if (action === 'cover_input' || action === 'cover_done') {
    const axisText = value === 'portrait' ? '设置竖封面' : '设置横封面';
    const dialog = one([...document.querySelectorAll('[role=dialog]')].filter(node => visible(node)
      && text(node.querySelector('[class*="single-title-"],[class*="step-active-"]')) === axisText));
    if (action === 'cover_input') {
      const candidates = [...dialog?.querySelectorAll('input.semi-upload-hidden-input[type=file][accept*="webp"]') || []]
        .filter(node => {
          const area = node.closest('.semi-upload')?.parentElement;
          if (!area) return false;
          const rect = area.getBoundingClientRect();
          return area.innerText.includes('点击上传文件') && rect.width > 0 && rect.height > 0
            && area.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        });
      target = one(candidates);
      if (!target) return false;
      // The cropper can clear the native input after consuming the file. Read
      // the actual selected asset from the input change in that same editor.
      window.__aigeoDouyinCover = null;
      target.addEventListener('change', () => {
        const file = target.files?.length === 1 && target.files[0];
        if (!file) return;
        window.__aigeoDouyinCover = file.arrayBuffer().then(bytes => crypto.subtle.digest('SHA-256', bytes))
          .then(hash => ({size:file.size, sha256:[...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('')}));
      }, {once: true, capture: true});
      target.setAttribute('data-aigeo-douyin-video-cover', 'true');
      return true;
    }
    target = one([...dialog?.querySelectorAll('button') || []].filter(node => visible(node) && text(node) === '完成' && !node.disabled));
  }
  if (!visible(target)) return false;
  const bounds = target.getBoundingClientRect();
  const center = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  if (!target.contains(center)) target.scrollIntoView({block:'center', inline:'nearest', behavior:'instant'});
  document.querySelector('[data-aigeo-douyin-video-control]')?.removeAttribute('data-aigeo-douyin-video-control');
  target.setAttribute('data-aigeo-douyin-video-control', 'true');
  return true;
}

async function writeDouyinVideoText(page, title, description) {
  if (!await page.evaluateFunction(markDouyinControl, 'select_title')) return false;
  await page.insertText(title);
  if (!await page.evaluateFunction(markDouyinControl, 'select_description')) return false;
  for (const [index, line] of description.split('\n').entries()) {
    if (index) await page.pressKey('Enter');
    if (line) await page.insertText(line);
  }
  return true;
}

const sameTopics = (expected, actual) => expected.length === actual.length
  && expected.every((tag, index) => tag.toLowerCase() === actual[index].toLowerCase());

function renderedCoverRegion(labels) {
  const slots = [...document.querySelectorAll('[class*="coverControl-"]')];
  const region = {};
  for (const [axis, label] of Object.entries(labels)) {
    const slot = slots.find(node => node.querySelector('[class*="cover-tip-"]')?.innerText.replace(/\s/g, '') === label);
    const tile = slot?.querySelector(':scope > [class^="cover-"]:not([class^="cover-tip-"])');
    if (!tile) return null;
    const {x, y, width, height} = tile.getBoundingClientRect();
    if (width < 24 || height < 24 || x < 0 || y < 0 || x + width > innerWidth || y + height > innerHeight) {
      tile.scrollIntoView({block: 'center', behavior: 'instant'});
      return null;
    }
    region[axis] = [x, y, width, height];
  }
  return {width:innerWidth, height:innerHeight, region};
}

async function compareCoverPixels(key, layout) {
  const images = window[key];
  if (!images?.screenshot || !images.portrait || !images.landscape) return null;
  const decode = encoded => createImageBitmap(new Blob([Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0))]));
  const frame = await decode(images.screenshot.join(''));
  const scaleX = frame.width / layout.width, scaleY = frame.height / layout.height;
  if (Math.abs(scaleX - scaleY) > 0.03) return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 48;
  const context = canvas.getContext('2d', {willReadFrequently:true});
  context.imageSmoothingQuality = 'high';
  const sample = (image, crop) => {
    context.fillStyle = '#000';
    context.fillRect(0, 0, 48, 48);
    context.drawImage(image, ...crop, 0, 0, 48, 48);
    return context.getImageData(0, 0, 48, 48).data;
  };
  const differences = {};
  for (const [axis, location] of Object.entries(layout.region)) {
    const [x, y, w, h] = location;
    const image = await decode(images[axis].join(''));
    const actual = sample(frame, [x * scaleX, y * scaleY, w * scaleX, h * scaleY]);
    const expected = sample(image, [0, 0, image.width, image.height]);
    let delta = 0;
    for (let i = 0; i < actual.length; i += 4) {
      delta += Math.abs(actual[i] - expected[i]) + Math.abs(actual[i + 1] - expected[i + 1]) + Math.abs(actual[i + 2] - expected[i + 2]);
    }
    differences[axis] = delta / (48 * 48 * 3 * 255);
    image.close();
  }
  frame.close();
  return differences;
}

function douyinRenderedCoversMatch(differences) {
  return Object.keys(COVER_LABELS).every(axis => Number.isFinite(differences?.[axis]) && differences[axis] <= 0.06);
}

async function verifyDouyinRenderedCovers(page, fields) {
  let directory;
  let key;
  try {
    let layout = await page.evaluateFunction(renderedCoverRegion, COVER_LABELS);
    if (!layout) layout = await page.evaluateFunction(renderedCoverRegion, COVER_LABELS);
    if (!layout) return false;
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aigeo-douyin-cover-'));
    const filename = path.join(directory, 'editor.png');
    const [portrait, landscape] = await Promise.all([
      fs.readFile(fields.cover.path, 'base64'), fs.readFile(fields.landscapeCover.path, 'base64'), page.screenshot(filename),
    ]);
    const screenshot = await fs.readFile(filename, 'base64');
    key = 'aigeoDouyinCoverPixels-' + randomUUID();
    for (const [name, encoded] of Object.entries({screenshot, portrait, landscape})) {
      for (let offset = 0; offset < encoded.length; offset += 96 * 1024) {
        await page.evaluateFunction((key, name, chunk) => {
          const images = window[key] ||= {};
          const chunks = images[name] ||= [];
          chunks.push(chunk);
        }, key, name, encoded.slice(offset, offset + 96 * 1024));
      }
    }
    const differences = await page.evaluateFunction(compareCoverPixels, key, layout);
    return douyinRenderedCoversMatch(differences);
  } catch {
    return false;
  } finally {
    if (key) await page.evaluateFunction(key => { delete window[key]; }, key).catch(() => {});
    if (directory) await fs.rm(directory, {recursive:true,force:true}).catch(() => {});
  }
}

async function verifyDouyinVideoNativeFields(page, fields, proof = {}, options = {}) {
  const state = await page.evaluateFunction(readDouyinVideoNative);
  const pairs = [['portrait', fields.cover], ['landscape', fields.landscapeCover]];
  const coverBindingMatches = !state.coverDialog && !state.coverPrompt && pairs.every(([axis, asset]) => asset && proof.cover?.[axis]?.sha256 === asset.sha256
    && state.covers[axis] && state.covers[axis] === proof.cover[axis].url) && state.covers.portrait !== state.covers.landscape;
  const pixelMatch = coverBindingMatches ? await verifyDouyinRenderedCovers(page, fields).catch(() => false) : false;
  const verifiedCovers = coverBindingMatches && (options.strictPixelMatch === true ? pixelMatch : true);
  const verifiedTopics = sameTopics(fields.tags, state.topics)
    && sameTopics(fields.tags.map(tag => '#' + tag.replace(/\s/g, '')), state.topicLines);
  const ok = verifiedCovers && verifiedTopics
    && (fields.description === undefined || state.sourceDescription === fields.description);
  return {ok, proof, expectedDescription:state.description,
    evidence:{native_cover_verified:verifiedCovers, cover_pixel_match:pixelMatch, native_tags_verified:verifiedTopics},
    message:ok ? '' : verifiedCovers ? '抖音文案或原生话题未回读一致，保留原稿'
      : '抖音编辑页显示的横竖封面未与成品画面核对一致，保留原稿'};
}

async function prepareDouyinVideoNativeFields(page, fields, {pause, previous = {}, save, signal}) {
  let proof = {...previous};
  const read = () => page.evaluateFunction(readDouyinVideoNative);
  const wait = async (probe, message, attempts = 25) => {
    for (let index = 0; index < attempts; index++) {
      if (signal?.aborted) throw signal.reason || new Error('任务已取消');
      const value = await probe();
      if (value) return value;
      await pause(240);
    }
    throw new Error(message);
  };
  const mark = (action, value) => page.evaluateFunction(markDouyinControl, action, value);
  const click = async (action, value, message) => {
    await wait(() => mark(action, value), message);
    await page.bridgeCommand('click', {selector:'[data-aigeo-douyin-video-control="true"]', mode:'native'});
  };
  try {
    if (fields.category) throw new Error('抖音视频分类尚未接入此执行器');
    let state = await read();
    const plannedTopics = fields.tags.slice(0, state.topics.length);
    if (state.sourceDescription !== fields.description || !sameTopics(plannedTopics, state.topics)) {
      if (state.coverDialog) throw new Error('抖音封面编辑中，原生话题待核验');
      if (!await writeDouyinVideoText(page, fields.title, fields.description)) throw new Error('抖音视频文案不可编辑');
      state = await read();
      if (state.sourceDescription !== fields.description || state.topics.length) throw new Error('抖音简介清理后回读不一致');
    }
    if (state.topics.length < fields.tags.length) {
      for (let index = state.topics.length; index < fields.tags.length; index++) {
        const tag = fields.tags[index];
        if (!await mark('description_end')) throw new Error('抖音简介光标未就绪');
        await page.pressKey('Enter');
        await click('topic_entry', '', '抖音添加话题入口未就绪');
        await page.insertText(tag);
        await page.insertText('x');
        await page.pressKey('Backspace');
        await click('topic_option', tag, `抖音找不到唯一同名的原生话题：${tag}`);
        await wait(async () => sameTopics(fields.tags.slice(0,index+1), (await read()).topics), `抖音话题未生效：${tag}`);
      }
    }
    state = await read();
    const pairs = [['portrait', fields.cover], ['landscape', fields.landscapeCover]];
    let setup = proof.cover_setup;
    if (pairs.every(([axis, asset]) => proof.cover?.[axis]?.sha256 === asset.sha256 && state.covers[axis] === proof.cover[axis].url)) {
      const existing = await verifyDouyinVideoNativeFields(page, fields, proof);
      if (existing.evidence.native_cover_verified) return existing;
      setup = undefined;
    }
    setup ||= {before:{...state.covers},selected:{}};
    const persistSetup = () => { proof = {...proof,cover_setup:setup}; save?.(proof); };
    if (state.coverPrompt && !setup.selected.portrait) {
      const selected = await page.evaluateFunction(() => window.__aigeoDouyinCover || null);
      if (selected?.sha256 !== fields.cover.sha256 || selected.size !== fields.cover.size) throw new Error('抖音待确认竖封面无法与原文件对应');
      setup.selected.portrait = selected;
      persistSetup();
    }
    for (const [axis, asset] of pairs) {
      state = await read();
      if (axis === 'portrait' && state.coverPrompt && setup.selected.portrait?.sha256 === asset.sha256) continue;
      if (axis === 'landscape' && state.coverPrompt) {
        await click('cover_next', axis, '抖音横封面继续设置按钮未就绪');
      } else if (!state.coverDialog) {
        if (setup.selected[axis]?.sha256 === asset.sha256 && state.covers[axis] && state.covers[axis] !== setup.before[axis]) continue;
        await click('cover_open', axis, '抖音封面槽位未就绪：' + axis);
      }
      if (state.coverCrop) {
        const selected = setup.selected[axis];
        if (selected?.sha256 !== asset.sha256 || selected.size !== asset.size) throw new Error('抖音当前裁剪图缺少原封面绑定，保留原稿：' + axis);
      } else {
        await wait(() => mark('cover_input', axis), '抖音当前比例的封面上传控件未就绪：' + axis);
        try {await page.uploadFiles([asset.path], '[data-aigeo-douyin-video-cover="true"]');}
        catch (error) {if (!/File selection changed: expected 1 files, selected 0/.test(error.message)) throw error;}
        const selected = await wait(() => page.evaluateFunction(() => window.__aigeoDouyinCover || null), '抖音封面文件回读失败：' + axis);
        if (selected.sha256 !== asset.sha256 || selected.size !== asset.size) throw new Error('抖音上传的封面与成品不一致：' + axis);
        setup.selected[axis] = selected;
        persistSetup();
      }
      const cropPending = await wait(async () => {
        const current = await read();
        if (current.coverCrop) {
          if (!current.coverCrop.loaded) return false;
          const expectedRatio = axis === 'portrait' ? 3 / 4 : 4 / 3;
          if (Math.abs(current.coverCrop.width / current.coverCrop.height - expectedRatio) > 0.02) {
            throw new Error('抖音裁剪图与横竖封面比例不符，保留原稿：' + axis);
          }
          return {crop:true};
        }
        return await mark('cover_done', axis) ? {crop:false} : false;
      }, '抖音封面裁剪或完成控件未就绪：' + axis);
      if (cropPending.crop) {
        await click('cover_crop_save', axis, '抖音封面裁剪保存按钮未就绪：' + axis);
        await wait(async () => !(await read()).coverCrop, '抖音封面裁剪保存后未关闭：' + axis);
      }
      await click('cover_done', axis, '抖音封面完成按钮未就绪：' + axis);
      await wait(async () => {
        const current = await read();
        const applied = current.covers[axis];
        if (axis === 'portrait' && current.coverPrompt) return true;
        return !current.coverDialog && !current.coverPrompt && applied && applied !== setup.before[axis] && /^https:\/\//.test(applied);
      }, '抖音封面未回填到稿件：' + axis, 50);
    }
    // 抖音点完封面「完成」后仍会异步跑一次默认抽帧，1~2 秒内可能把刚设置的封面覆写回视频首帧。
    // 连续两次回读（间隔 1.5s）完全一致，才认为两张封面已经落定，再进入发布门禁。
    const coverSettled = current => !current.coverDialog && !current.coverPrompt
      && current.covers.portrait !== current.covers.landscape
      && pairs.every(([axis]) => /^https:\/\//.test(current.covers[axis] || '') && current.covers[axis] !== setup.before[axis]);
    state = await wait(async () => {
      const first = await read();
      if (!coverSettled(first)) return false;
      await pause(1500);
      const second = await read();
      if (!coverSettled(second)) return false;
      return pairs.every(([axis]) => second.covers[axis] === first.covers[axis]) ? second : false;
    }, '抖音封面提交后仍被平台改写，封面未稳定，保留原稿', 6);
    const applied = Object.fromEntries(pairs.map(([axis,asset]) => {
      const url = state.covers[axis];
      if (state.coverDialog || state.coverPrompt || setup.selected[axis]?.sha256 !== asset.sha256 || !url
        || url === setup.before[axis] || !/^https:\/\//.test(url)) throw new Error('抖音封面确认后未应用：' + axis);
      return [axis,{url,sha256:asset.sha256}];
    }));
    proof = {...proof,cover:applied};
    save?.(proof);
    return verifyDouyinVideoNativeFields(page, fields, proof);
  } catch (error) {
    return {ok:false,proof,message:String(error?.message || error)};
  }
}

module.exports = {writeDouyinVideoText, prepareDouyinVideoNativeFields, verifyDouyinVideoNativeFields,
  readDouyinVideoNative,openDouyinSavedVideo,douyinSavedFieldStatus,douyinRenderedCoversMatch};
