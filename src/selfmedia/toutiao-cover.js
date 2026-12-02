const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function imageKey(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return '';
    // CDN hosts, signatures and crop suffixes change; the underlying path is stable.
    return url.pathname.split('~')[0];
  } catch { return ''; }
}

function readToutiaoCoverUI() {
  const loaded = image => Boolean(image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0);
  const covers = [...document.querySelectorAll('.article-cover-img-wrap img')];
  const uploaded = [...document.querySelectorAll('.upload-image-wrapper img')];
  return {
    coverCount: covers.length,
    cover: covers.length === 1 ? {url: covers[0].currentSrc || covers[0].src, loaded: loaded(covers[0])} : null,
    uploaded: uploaded.map(image => ({url: image.currentSrc || image.src, loaded: loaded(image)})),
    uploadTab: [...document.querySelectorAll('.byte-tabs-header-title')].some(el => el.textContent.trim() === '上传图片'),
    fileInputCount: document.querySelectorAll('.btn-upload-handle input[type="file"]').length,
    confirmCount: [...document.querySelectorAll('button')].filter(button => button.textContent.trim() === '确定' && !button.disabled).length,
  };
}

function operateToutiaoCoverUI(action) {
  const visible = el => {
    const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  let candidates;
  if (action === 'open') {
    const root = document.querySelector('.article-cover');
    candidates = [...(root?.querySelectorAll('.article-cover-img-replace, .article-cover-add') || [])];
    // Replace menus are shown on hover; clicking their native DOM control is intentional.
  } else if (action === 'upload_tab') {
    candidates = [...document.querySelectorAll('.byte-tabs-header-title')].filter(el => el.textContent.trim() === '上传图片' && visible(el));
  } else if (action === 'confirm') {
    candidates = [...document.querySelectorAll('button')].filter(button => button.textContent.trim() === '确定' && !button.disabled && visible(button));
  } else return false;
  if (candidates.length !== 1) return false;
  candidates[0].scrollIntoView({block: 'center', inline: 'center'});
  candidates[0].click();
  return true;
}

async function prepareVerifiedToutiaoCover(page, file, options = {}) {
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) return {ok: false, message: 'no_cover_image'};
  const sha256 = digest(file), wait = options.wait || sleep, now = options.now || Date.now;
  const poll = async predicate => {
    const deadline = now() + (options.timeoutMs ?? 12000);
    do {
      const state = await page.evaluateFunction(readToutiaoCoverUI);
      if (predicate(state)) return state;
      if (now() >= deadline) break;
      await wait(200);
    } while (true);
    throw new Error('头条本稿封面未确认，停止投稿');
  };
  let focus;
  try {
    const single = await options.selectSingleCover();
    if (!single?.ok || !single.selected) throw new Error('头条单图封面未选中');
    const before = await page.evaluateFunction(readToutiaoCoverUI);
    const oldKey = imageKey(before.cover?.url);
    const existingUploads = new Set(before.uploaded.map(item => imageKey(item.url)));
    // Presence is never identity. Account defaults and old draft pictures must be replaced.
    if (!await page.evaluateFunction(operateToutiaoCoverUI, 'open')) throw new Error('头条封面入口不唯一');
    await poll(state => state.uploadTab);
    if (!await page.evaluateFunction(operateToutiaoCoverUI, 'upload_tab')) throw new Error('头条封面上传页签不唯一');
    await poll(state => state.fileInputCount === 1);
    focus = options.nativeUploadFocus ? await options.nativeUploadFocus(page, {phase: 'before_cover_upload'}) : null;
    let consumedInput = false;
    try {
      // Exclude #upload-drag-input: it accepts files without invoking the uploader.
      await page.uploadFiles([file], '.btn-upload-handle input[type="file"]');
    } catch (error) {
      if (!/File selection changed: expected 1 files, selected 0/.test(String(error?.message || error))) throw error;
      // The native handler clears the input after consuming it. Verify its result; never replay.
      consumedInput = true;
    }
    const uploaded = await poll(state => state.uploaded.length === 1 && state.uploaded[0].loaded
      && imageKey(state.uploaded[0].url) && !existingUploads.has(imageKey(state.uploaded[0].url)) && state.confirmCount === 1);
    if (digest(file) !== sha256) throw new Error('头条封面文件在上传后发生变化');
    if (!await page.evaluateFunction(operateToutiaoCoverUI, 'confirm')) throw new Error('头条封面确认按钮不唯一');
    const selected = await poll(state => state.coverCount === 1 && state.cover?.loaded
      && imageKey(state.cover.url) && imageKey(state.cover.url) !== oldKey && state.uploaded.length === 0);
    const proof = {version: 1, method: 'native_upload_and_selected_cover', sha256,
      uploaded_image_key: imageKey(uploaded.uploaded[0].url), selected_image_key: imageKey(selected.cover.url),
      native_url: selected.cover.url, observed_at: new Date().toISOString(), consumed_input: consumedInput};
    if (options.evidenceDir) fs.writeFileSync(path.join(options.evidenceDir, 'toutiao-native-cover.json'), JSON.stringify(proof, null, 2));
    options.log?.('cover_verified', {sha256, selected_image_key: proof.selected_image_key, mode: proof.method});
    return {ok: true, selected: true, message: 'cover_verified_for_current_file', proof};
  } catch (error) {
    return {ok: false, selected: false, message: String(error?.message || error)};
  } finally {
    if (focus && options.nativeUploadFocus) await options.nativeUploadFocus(page, {phase: 'after_cover_upload', session: focus}).catch(() => undefined);
  }
}

async function requireVerifiedToutiaoCover(page, file, proof) {
  const current = await page.evaluateFunction(readToutiaoCoverUI);
  if (!proof || !fs.existsSync(file) || digest(file) !== proof.sha256
    || !proof.uploaded_image_key || !proof.selected_image_key || current.coverCount !== 1
    || !current.cover?.loaded || imageKey(current.cover.url) !== proof.selected_image_key) {
    throw new Error('头条当前封面与本稿上传证据不符，停止投稿');
  }
  return proof;
}

module.exports = {prepareVerifiedToutiaoCover, requireVerifiedToutiaoCover, readToutiaoCoverUI, operateToutiaoCoverUI, imageKey};
