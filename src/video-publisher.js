const fs = require('fs');
const path = require('path');
const https = require('https');
const dns = require('dns').promises;
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const crypto = require('node:crypto');
const {beginBackgroundVideoRendering}=require('./background-video-rendering');
const easyWebBridge = require('./easy-webbridge-client');
const {clickXhsSubmitOnce} = require('./selfmedia/xiaohongshu/xhs-submit-button');
const {writeDouyinVideoText, readDouyinVideoNative, openDouyinSavedVideo, douyinSavedFieldStatus} = require('./douyin-video-native');
const {platforms: socialVideoPlatforms, runSocialVideoPublish} = require('./social-video-publisher');
const { validateVideoSource } = require('./publish-content');
const {readVideoPublicationFields, videoPreparationBinding, videoPreparationFile, readVideoPreparation, saveVideoPreparation,
  prepareNativeVideoFields, verifyNativeVideoFields} = require('./video-native-fields');

const VIDEO_TARGETS = {
  douyin: { url: 'https://creator.douyin.com/creator-micro/content/upload', management: 'https://creator.douyin.com/creator-micro/content/manage', submit: '发布' },
  bilibili: { url: 'https://member.bilibili.com/platform/upload/video/frame', management: 'https://member.bilibili.com/platform/upload-manager/article', submit: '立即投稿' },
  xiaohongshu: { url: 'https://creator.xiaohongshu.com/publish/publish?target=video', management: 'https://creator.xiaohongshu.com/new/note-manager', submit: '发布' }
};
const EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv']);
function verifyVideoFile(file) {
  if (!EXTENSIONS.has(path.extname(file).toLowerCase())) throw new Error('视频格式仅支持 MP4、MOV、M4V、WebM、MKV');
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size < 16 || stat.size > 16 * 1024 ** 3) throw new Error('视频必须为非空文件，且不能超过 16GB');
  const header = Buffer.alloc(16);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, header, 0, 16, 0); } finally { fs.closeSync(fd); }
  if (header.toString('ascii', 4, 8) !== 'ftyp' && header.readUInt32BE(0) !== 0x1a45dfa3) throw new Error('素材内容不是可识别的视频文件');
  return { path: file, size: stat.size };
}
function privateAddress(address) {
  const a = String(address).toLowerCase();
  if (a.includes(':')) return a === '::1' || a === '::' || a.startsWith('fc') || a.startsWith('fd') || a.startsWith('fe80:') || (a.startsWith('::ffff:') && privateAddress(a.slice(7)));
  const [x, y] = a.split('.').map(Number);
  return x === 0 || x === 10 || x === 127 || x >= 224 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127);
}
async function materializeVideo(payload, evidenceDir, signal) {
  const source = validateVideoSource(payload);
  if (source.video_path) return verifyVideoFile(source.video_path);
  const url = new URL(source.video_url);
  const ext = path.extname(url.pathname).toLowerCase();
  if (!EXTENSIONS.has(ext)) throw new Error('HTTPS 视频地址必须指向 MP4、MOV、M4V、WebM 或 MKV 文件');
  const addresses = await dns.lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(x => privateAddress(x.address))) throw new Error('视频下载地址不能指向本机或内网');
  const file = path.join(evidenceDir, `video-source${ext}`);
  const response = await new Promise((resolve, reject) => {
    const req = https.get(url, { signal, lookup: pinnedLookup(addresses) }, resolve);
    req.setTimeout(120000, () => req.destroy(new Error('视频下载超时')));
    req.on('error', reject);
  });
  if (response.statusCode !== 200) { response.destroy(); throw new Error(`视频下载失败 HTTP ${response.statusCode}，请使用直接 HTTPS 文件地址`); }
  let bytes = 0;
  const limiter = new Transform({ transform(chunk, _encoding, callback) {
    bytes += chunk.length;
    callback(bytes > 2 * 1024 ** 3 ? new Error('远程视频下载不能超过 2GB，请改用本机路径') : null, chunk);
  } });
  try {
    await pipeline(response, limiter, fs.createWriteStream(file, { mode: 0o600 }), { signal });
    return { ...verifyVideoFile(file), temporary: true };
  } catch (error) { fs.rmSync(file, { force: true }); throw error; }
}
function pinnedLookup(addresses) {
  return (_host, options, callback) => {
    const family = typeof options === 'number' ? options : options?.family;
    const matches = addresses.filter(x => !family || x.family === family);
    if (!matches.length) return callback(new Error('视频地址缺少请求的 IP 类型'));
    if (options?.all) return callback(null, matches);
    callback(null, matches[0].address, matches[0].family);
  };
}

// All DOM reads run in the same task-owned native editor through WebBridge.
function inspectVideoEditor() {
  const visible = x => x.getClientRects().length > 0;
  const text = document.body.innerText;
  const topicSuggestions = location.hostname === 'creator.xiaohongshu.com'
    ? document.querySelector('#creator-editor-topic-container')?.innerText : '';
  const statusText = topicSuggestions ? text.replace(topicSuggestions, '') : text;
  const inputs = [...document.querySelectorAll('input[type="file"]')];
  inputs.forEach(x=>x.removeAttribute('data-aigeo-video-upload'));
  const candidates=inputs.filter(x=>/video|\.mp4|\.mov/i.test(x.accept||'')&&!x.webkitdirectory);
  const biliNative=candidates.filter(x=>x.name==='buploader');
  const biliWrapper=location.hostname==='member.bilibili.com'&&candidates.some(x=>x.closest('.bcc-upload-wrapper'));
  const input=biliNative.length===1?biliNative[0]:biliWrapper?null:candidates.length===1?candidates[0]:null;
  if (input) input.setAttribute('data-aigeo-video-upload', 'true');
  const fields = [...document.querySelectorAll('input:not([type="file"]),textarea,[contenteditable="true"]')].filter(visible);
  const hint = x => `${x.getAttribute('placeholder') || ''} ${x.getAttribute('data-placeholder') || ''} ${x.getAttribute('aria-label') || ''}`;
  const title = fields.find(x => /标题|title/i.test(hint(x)));
  const description = fields.find(x => x !== title && /描述|简介|正文|添加文案|作品介绍|输入文案|写点什么|description/i.test(hint(x)))
    || fields.find(x => x !== title && (x.tagName === 'TEXTAREA' || x.isContentEditable));
  if (title) title.setAttribute('data-aigeo-video-title', 'true');
  if (description) description.setAttribute('data-aigeo-video-description', 'true');
  const value = x => {
    if (!x) return '';
    if (x.classList?.contains('editor-comp-publish')) return x.innerText.replace(/\u200b/g, '');
    // Quill emits one <p> per source newline. Browser innerText inserts an
    // extra visual paragraph break, which is not a change to the native text.
    if (x.isContentEditable && (x.classList.contains('ql-editor') || x.classList.contains('ProseMirror'))) {
      return [...x.children].map(child => child.innerText === '\n' ? '' : child.innerText).join('\n');
    }
    return x.value ?? x.innerText ?? '';
  };
  let sourceDescription = value(description);
  if (description?.classList.contains('editor-comp-publish')) {
    sourceDescription = [...description.children].filter(line => !line.querySelector('[data-mention="#"], [data-mention="activity"]'))
      .map(line => line.innerText.replace(/\u200b/g, '')).join('\n').trimEnd();
  }
  if (description?.classList.contains('ProseMirror') && description.querySelector('a.tiptap-topic')) {
    sourceDescription = [...description.children].map(child => {
      const clone = child.cloneNode(true);
      clone.querySelectorAll('a.tiptap-topic,.suggestion').forEach(node => node.remove());
      clone.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
      return clone.textContent;
    }).join('\n').trimEnd();
  }
  return { url: location.href, hasVideoInput: Boolean(input), hasTitle: Boolean(title), hasDescription: Boolean(description),
    title: value(title), description: value(description), sourceDescription,
    nativeCoverEditorOpen: [...document.querySelectorAll('.cover-editor,.main-cover-editor-modal')].some(visible)
      || location.hostname === 'creator.douyin.com' && [...document.querySelectorAll('[role=dialog]')].some(node =>
        visible(node) && /设置[横竖]封面/.test(node.innerText) && node.querySelector('input[type=file][accept*="webp"]')),
    draftConflict: /你还有上次未发布的视频|是否继续编辑上次|恢复上次编辑|本地浏览器[\s\S]{0,30}未提交[\s\S]{0,10}视频/.test(text),
    blocked: /请先登录|扫码登录|身份验证|安全验证|请完成验证码|上传失败|转码失败/.test(statusText),
    uploadReady: Boolean(title) && /上传成功|上传完成|重新上传|更换视频|转码中|转码完成/.test(text) && !/上传中|正在上传/.test(text),
    text: text.slice(0, 4000) };
}
function writeVideoFields(title, description) {
  const assign = (selector, value) => {
    const node = document.querySelector(selector);
    if (!node) return !value;
    node.focus();
    if (node.isContentEditable) {
      document.execCommand('selectAll', false);
      document.execCommand('insertText', false, value);
    } else {
      const proto = node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, value);
    }
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  };
  return assign('[data-aigeo-video-title]', title) && assign('[data-aigeo-video-description]', description);
}
function selectVideoSubmit(label) {
  if (location.hostname === 'creator.xiaohongshu.com') {
    const hosts = [...document.querySelectorAll('xhs-publish-btn')];
    return hosts.length === 1 && hosts[0].getAttribute('submit-text') === label && hosts[0].getAttribute('submit-disabled') === 'false';
  }
  const candidates = [...document.querySelectorAll('button,[role="button"],.submit-button-anchor .submit-add')].filter(x => x.getClientRects().length && x.textContent.trim() === label && !x.disabled && x.getAttribute('aria-disabled') !== 'true'
    && !x.closest('.disabled,.is-disabled,[aria-disabled="true"]'));
  if (candidates.length !== 1) return false;
  candidates[0].setAttribute('data-aigeo-video-submit', 'true');
  return true;
}
function clickVideoSubmit(label) {
  const candidates = [...document.querySelectorAll('[data-aigeo-video-submit="true"]')];
  if (candidates.length !== 1) return {clicked: false};
  const button = candidates[0];
  if (!button.getClientRects().length || button.textContent.trim() !== label || button.disabled || button.getAttribute('aria-disabled') === 'true') return {clicked: false};
  button.removeAttribute('data-aigeo-video-submit');
  button.click();
  return {clicked: true};
}

async function readSavedDouyinFields({control, managementPage, deps, fields, proof, pause}) {
  if (!easyWebBridge.isControlUri(control.http) || !managementPage || !proof?.cover) return {status:'pending'};
  let openedPage;
  try {
    const existingTabs = new Set((await easyWebBridge.getPages(control.http)).map(page=>page.id));
    await managementPage.send('Page.reload',{});
    for (let attempt=0;attempt<9;attempt++) {
      const opened = await managementPage.evaluateFunction(openDouyinSavedVideo,fields.title).catch(()=>false);
      if (opened) break;
      if (attempt===8) return {status:'pending'};
      await pause(400);
    }
    for (let attempt=0;attempt<14;attempt++) {
      if (!openedPage) {
        const candidates = (await easyWebBridge.getPages(control.http)).filter(tab=>!existingTabs.has(tab.id) && tab.ownedByTask
          && tab.url.startsWith('https://creator.douyin.com/creator-micro/content/post/video?'));
        if (candidates.length===1) openedPage = await deps.connectTargetPage(control.http,candidates[0]);
      }
      const current = openedPage || managementPage;
      const saved = await current.evaluateFunction(title=>{
        const input = document.querySelector('input[placeholder*="填写作品标题"]');
        return location.pathname==='/creator-micro/content/post/video' && /^\d+$/.test(new URL(location.href).searchParams.get('mid')||'')
          && input?.value===title && [...document.querySelectorAll('button')].some(node=>node.innerText.trim()==='提交修改');
      },fields.title).catch(()=>false);
      if (saved) {
        const state = await current.evaluateFunction(readDouyinVideoNative);
        const result = douyinSavedFieldStatus(state,proof.cover);
        if (result.status!=='pending') return result;
      }
      await pause(400);
    }
  } catch {
    return {status:'pending'};
  } finally {
    openedPage?.close();
  }
  return {status:'pending'};
}

function markVideoTask(nonce) {
  document.documentElement.setAttribute('data-aigeo-video-task', nonce);
  return location.href;
}
function readVideoTask() {
  return {nonce: document.documentElement.getAttribute('data-aigeo-video-task'), url: location.href};
}
function readVideoManagement(title, platform, baseline = [], submittedAt = 0) {
  const canonical = value => value.split('?')[0].replace(/\/$/, '');
  const old = new Set(baseline.map(canonical));
  const nativeTime = value => {
    const parts = String(value || '').match(/(\d{4})[年-](\d{2})[月-](\d{2})日?\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!parts) return null;
    const [, y, m, d, h, minute, second] = parts;
    const at = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(h) - 8, Number(minute), Number(second || 0));
    return {at, precision: second ? 1000 : 60000};
  };
  const cards = platform === 'bilibili' ? [...document.querySelectorAll('.article-card')]
    : platform === 'xiaohongshu' ? [...document.querySelectorAll('.note-card')] : [];
  for (const card of cards) {
    const heading = card.querySelector(platform === 'bilibili' ? '.meta-title .name' : '.note-card__title');
    if (!heading || heading.textContent.trim() !== title) continue;
    let url = '';
    if (platform === 'bilibili') {
      if (/^https:\/\/www\.bilibili\.com\/video\/(?:BV[A-Za-z0-9]+|av\d+)\/?$/.test(heading.href || '')) url = canonical(heading.href);
    } else {
      try {
        const id = JSON.parse(card.getAttribute('data-impression') || '{}')?.noteTarget?.value?.noteId;
        if (/^[a-f\d]{24}$/.test(id || '')) url = `https://www.xiaohongshu.com/explore/${id}`;
      } catch {}
    }
    if (!url || old.has(url)) continue;
    const stamp = nativeTime(card.querySelector(platform === 'bilibili' ? '.date' : '.note-card__time')?.textContent);
    if (submittedAt && (!stamp || stamp.at < submittedAt - stamp.precision || stamp.at > Date.now() + 120000)) continue;
    return {matched: true, title_matched: true, management_seen: true, public_url: url,
      state: /审核中|待审核|处理中|进行中/.test(card.innerText) ? 'review' : 'visible',
      source: 'native_management_card', candidate_created_at: stamp ? new Date(stamp.at).toISOString() : ''};
  }
  if (cards.length) return {matched: false, title_matched: false, management_seen: false};
  const links = [...document.querySelectorAll('a[href]')];
  const pattern = platform === 'bilibili' ? /^https:\/\/www\.bilibili\.com\/video\/(BV[A-Za-z0-9]+|av\d+)\/?$/
    : platform === 'douyin' ? /^https:\/\/www\.douyin\.com\/video\/\d+\/?$/
      : /^https:\/\/www\.xiaohongshu\.com\/explore\/[a-f\d]+\/?(?:\?.*)?$/;
  for (const link of links) {
    const href = link.href;
    if (!pattern.test(href)) continue;
    if (old.has(canonical(href))) continue;
    let node = link;
    for (let level = 0; node && level < 5; level++, node = node.parentElement) {
      if (new Set([...node.querySelectorAll('a')].filter(x => pattern.test(x.href)).map(x => canonical(x.href))).size > 1) break;
      const exactTitle = node.textContent?.trim() === title || [...node.querySelectorAll('*')].some(x => x.textContent.trim() === title || x.getAttribute('title') === title);
      const timestamp = [...node.querySelectorAll('time[datetime]')].map(x => Date.parse(x.getAttribute('datetime'))).find(x => Number.isFinite(x) && x >= submittedAt);
      const secondsAgo = (node.innerText || '').match(/(\d+)\s*秒前/);
      const fresh = timestamp !== undefined || /刚刚/.test(node.innerText || '')
        || (secondsAgo && Number(secondsAgo[1]) <= Math.ceil((Date.now() - submittedAt) / 1000));
      // An old same-title card outside the first baseline page is still not this submission.
      // Only a native recent creation timestamp can disambiguate it without a returned post ID.
      if (exactTitle && (submittedAt === 0 || fresh)) return { matched: true, title_matched: true, management_seen: true, public_url: href.split('?')[0], state: /审核中|待审核|处理中/.test(node.innerText) ? 'review' : 'visible' };
    }
  }
  return { matched: false, title_matched: false, management_seen: false };
}
function videoManagementBaseline(platform, title) {
  // Page.reload can resolve before the new document has a body. Keep the
  // existing bounded management polling active until native content is ready.
  if (!document.body) return { ready: false, urls: [] };
  const text = document.body.innerText;
  const host = platform === 'bilibili' ? 'www.bilibili.com' : platform === 'douyin' ? 'www.douyin.com' : 'www.xiaohongshu.com';
  const urls = [...document.querySelectorAll('a[href]')].map(x => x.href.split('?')[0]).filter(x => {
    try { const url = new URL(x); return url.hostname === host && /\/(video|explore)\//.test(url.pathname); } catch { return false; }
  });
  if (platform === 'xiaohongshu') for (const card of document.querySelectorAll('.note-card')) {
    try {
      const id = JSON.parse(card.getAttribute('data-impression') || '{}')?.noteTarget?.value?.noteId;
      if (/^[a-f\d]{24}$/.test(id || '') && card.querySelector('.note-card__title')) urls.push(`https://www.xiaohongshu.com/explore/${id}`);
    } catch {}
  }
  const douyinTitles = platform === 'douyin' ? [...document.querySelectorAll('[class*="info-title-text-"], [class*="creator-work-card__title-"]')]
    .map(node => node.innerText?.trim() || '').filter(Boolean) : [];
  return { ready: /视频管理|稿件管理|视频稿件|作品管理|笔记管理|内容管理/.test(text)
    && !/扫码登录|请先登录|安全验证/.test(text) && (douyinTitles.length > 0 || urls.length > 0 || /暂无作品|暂无视频|没有找到|暂无稿件|暂无笔记|暂无数据|暂无内容|还没有作品/.test(text)),
    ...(platform === 'douyin' && title ? {titleAlreadyPresent:douyinTitles.some(text => text === title || text.startsWith(title + ' '))} : {}),
    urls: [...new Set(urls)] };
}

async function waitEditor(page, predicate, signal, timeout = 180000) {
  const start = Date.now();
  let lastState;
  do {
    if (signal?.aborted) throw signal.reason || new Error('任务已取消');
    let state;
    try { state = await page.evaluateFunction(inspectVideoEditor); }
    catch (error) {
      if (!/Browser connection closed: <target>|Cannot find context with specified id|Execution context was destroyed/.test(error.message)) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000));
      continue;
    }
    lastState=state;
    if (state.blocked || state.draftConflict) throw Object.assign(new Error(state.draftConflict ? '平台已有未发布视频，请先在该环境处理原草稿；本次没有覆盖原稿' : '视频上传失败或平台需要登录/安全验证，请人工处理'),{nativeEditorState:state});
    if (predicate(state)) return state;
    await new Promise(resolve => setTimeout(resolve, 1000));
  } while (Date.now() - start < timeout);
  throw Object.assign(new Error('未回读到视频上传完成及编辑器就绪，请检查平台上传状态'),{nativeEditorState:lastState});
}

async function runVideoPublish(job, platform, deps) {
  if (socialVideoPlatforms.has(platform)) return runSocialVideoPublish(job, platform, {...deps,materializeVideo});
  const pause = deps.pause || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const target = VIDEO_TARGETS[platform];
  if (!target) throw new Error('当前视频上传流程支持抖音、B站和小红书，请选择对应账号');
  const payload = job.payload;
  if (payload.publish_mode === 'update') throw new Error('视频暂不支持原文更新，请使用新建投稿');
  const fields = readVideoPublicationFields(payload, platform);
  const {title, description} = fields;
  const evidenceDir = deps.evidenceDir;
  const timingStarted = Date.now(); let lastTiming = timingStarted;
  const timing = (phase, extra = {}) => {
    const now = Date.now();
    try {fs.appendFileSync(path.join(evidenceDir,'video-timings.ndjson'), JSON.stringify({at:new Date(now).toISOString(),phase,
      elapsed_ms:now-lastTiming,elapsed_from_start_ms:now-timingStarted,...extra})+'\n',{mode:0o600});} catch {}
    lastTiming=now;
  };
  const asset = await materializeVideo(payload, evidenceDir, job.signal);
  let binding;
  try {binding = await videoPreparationBinding(job, platform, asset, fields, job.signal);}
  catch (error) {
    if (asset.temporary) fs.rmSync(asset.path, {force: true});
    throw error;
  }
  timing('source_ready');
  const legacyProofFile = videoPreparationFile(evidenceDir, binding);
  const isolatedRehearsal = job.action === 'preview' && payload.dry_run === true
    && /^rehearsal-video-[a-f0-9-]{36}-(bilibili|xiaohongshu)$/.test(String(job.id||''));
  const proofFile = isolatedRehearsal ? path.join(evidenceDir,'video-rehearsal-checkpoint.json') : legacyProofFile;
  let proof, control, page, managementPage, identityPage, identityTarget, releaseRendering, releaseManagementRendering;
  let intent = false, uploaded = false, preserve = false, confirmed = false;
  const save = changes => {
    if (!proof) return;
    proof = {...proof, ...changes, observed_at: new Date().toISOString()};
    saveVideoPreparation(proofFile, proof);
    fs.writeFileSync(path.join(evidenceDir, 'video-preparation.json'), JSON.stringify(proof, null, 2), {mode: 0o600});
    timing(changes.native_fields ? 'native_fields' : changes.phase || 'checkpoint',
      changes.native_fields ? {cover_phase:changes.native_fields.cover?.stage || changes.native_fields.cover?.phase || null,
        tags_ready:Array.isArray(changes.native_fields.tags)} : {});
  };
  try {
    proof = readVideoPreparation(proofFile, binding);
    if (!proof && isolatedRehearsal) {
      const previous = readVideoPreparation(legacyProofFile,binding);
      if (previous?.evidence_dir === evidenceDir) proof = previous;
    }
    // 显式授权（discard_video_preparation）时丢弃上次遗留、且从未提交过投稿意图的准备记录：
    // 否则页面关掉后就永远无法再自动重试，只能逼用户手工处理。
    if (proof && payload.discard_video_preparation === true) {
      if (['submit_intent', 'submitted', 'submission_unknown'].includes(proof.phase)) {
        throw new Error('该视频已记录投稿意图，必须核验平台回执，不能丢弃准备记录后重投');
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '').replace('T', '-').replace('Z', '');
      const discarded = proofFile.replace(/\.json$/, `.discarded-${stamp}.json`);
      try { fs.renameSync(proofFile, discarded); } catch {}
      try { fs.rmSync(path.join(evidenceDir, 'video-preparation.json'), { force: true }); } catch {}
      proof = null;
      timing('preparation_discarded', { previous_phase: 'reset', discarded });
    }
    if (proof && ['submit_intent', 'submitted'].includes(proof.phase)) {
      return {success: false, status: 'submission_unknown', receipt_pending: true, submission_uncertain: true,
        no_resubmit: true, content_type: 'video', platform, evidenceDir,
        message: '原视频已保存投稿意图，必须核验原稿回执，不能再次投稿'};
    }
    control = await deps.getEnvironmentControl(payload);
    if (platform === 'douyin') {
      // Creator upload/manage pages only expose a nickname. Match the stable
      // owned account from the personal page in the exact same EasyBR control.
      identityTarget = await deps.openPage(control.http, 'https://www.douyin.com/user/self');
      identityPage = await deps.connectTargetPage(control.http, identityTarget);
      identityPage.abortSignal = job.signal;
    }
    let nativeControl;
    if (easyWebBridge.isControlUri(control.http)) nativeControl = easyWebBridge.resolveControlHandle(control.http);
    let prior, tabs;
    if (proof) {
      if (!nativeControl || nativeControl.browserId !== proof.browser_id) throw new Error('视频原稿所在浏览器与当前账号环境不一致');
      tabs = await easyWebBridge.getPages(control.http);
      prior = tabs.find(tab => Number(tab.id) === proof.tab_id);
      if (!prior && proof.phase === 'opened') proof = null;
      else if (!prior) throw new Error('视频原稿页面已不在，保留准备记录等待核验；本次不会重新上传');
    }
    if (proof) {
      preserve = true;
      page = await deps.connectTargetPage(control.http, prior);
      page.abortSignal = job.signal;
      const marker = await page.evaluateFunction(readVideoTask);
      const douyinEditor = platform === 'douyin' && /^https:\/\/creator\.douyin\.com\/creator-micro\/content\/post\/video(?:[?#]|$)/.test(marker.url);
      if (marker.nonce !== proof.nonce || (!String(marker.url).startsWith(target.url.split('?')[0]) && !douyinEditor)) throw new Error('视频原稿页标识已改变，停止恢复');
      await deps.assertIdentity(identityPage || page, platform, payload);
      nativeControl.ownedTabIds.add(proof.tab_id);
      nativeControl.session = proof.session;
      nativeControl.currentTabId = proof.tab_id;
      if (proof.management_tab_id) {
        const previousManagement = tabs.find(tab => Number(tab.id) === proof.management_tab_id);
        if (previousManagement) {
          managementPage = await deps.connectTargetPage(control.http, previousManagement);
          managementPage.abortSignal = job.signal;
          nativeControl.ownedTabIds.add(proof.management_tab_id);
          releaseManagementRendering = await beginBackgroundVideoRendering(managementPage);
        }
      }
      uploaded = proof.phase !== 'opened';
      if(payload.dry_run===true&&payload.rehearsal_input_repair===true&&!proof.input_selection_repaired&&proof.phase==='upload_started'){
        const current=await page.evaluateFunction(inspectVideoEditor);
        const emptyInput=await page.evaluateFunction(()=>[...document.querySelectorAll('input[type=file]')].every(n=>n.files.length===0));
        if(current.hasVideoInput&&!current.hasTitle&&!current.hasDescription&&!current.uploadReady&&!current.blocked&&!current.draftConflict
          &&emptyInput&&/点击上传或将视频拖拽到此区域/.test(current.text)&&!/上传中|正在上传/.test(current.text)){
          fs.writeFileSync(path.join(evidenceDir,'video-rehearsal-input-repair.json'),JSON.stringify({at:new Date().toISOString(),previous_phase:proof.phase,original_binding_sha256:binding.sha256,reason:'bilibili_native_buploader_selection_fixed',state:current,files_empty:true,final_calls:0}),{mode:0o600});
          uploaded=false;save({input_selection_repaired:true,upload_attempts:(proof.upload_attempts||1)+1});
        }
      }
    } else {
      const opened = await deps.openPage(control.http, target.url);
      page = await deps.connectTargetPage(control.http, opened);
      page.abortSignal = job.signal;
      await pause(3000);
      await waitEditor(page, state => state.hasVideoInput, job.signal, 15000);
      await deps.assertIdentity(identityPage || page, platform, payload);
      // A durable task/source/account binding is required before a real editor
      // can be kept for the later formal publish job.
      if (proofFile && nativeControl) {
        const nonce = crypto.randomBytes(24).toString('hex');
        await page.evaluateFunction(markVideoTask, nonce);
        proof = {version: 1, binding, nonce, phase: 'opened', tab_id: Number(page.tabId || opened.id),
          browser_id: nativeControl.browserId, session: nativeControl.session, baseline: [], evidence_dir: evidenceDir};
        save({});
      }
    }
    releaseRendering=await beginBackgroundVideoRendering(page);
    timing('background_rendering_ready');
    const dryRun = payload.dry_run === true || payload.dryRun === true;
    if (!dryRun && typeof job.beforeSubmit !== 'function') throw new Error('正式视频投稿必须通过发布任务的提交门禁');
    let baseline = proof?.baseline || [];
    if (!dryRun && !managementPage) {
      const managementTarget = await deps.openPage(control.http, target.management);
      managementPage = await deps.connectTargetPage(control.http, managementTarget);
      managementPage.abortSignal = job.signal;
      releaseManagementRendering = await beginBackgroundVideoRendering(managementPage);
      await pause(3000);
      await deps.assertIdentity(identityPage || managementPage, platform, payload);
      let initial;
      const baselineDeadline = Date.now() + 18000;
      do {
        if (job.signal?.aborted) throw job.signal.reason || new Error('任务已取消');
        initial = await managementPage.evaluateFunction(videoManagementBaseline, platform, title);
        if (initial.ready) break;
        await pause(850);
      } while (Date.now() < baselineDeadline);
      if (!initial.ready) throw new Error('未能回读视频管理页基线，请人工核验；本次未投稿');
      if (initial.titleAlreadyPresent) throw new Error('抖音管理页已有同标题作品，先核对原作品；本次未投稿');
      baseline = initial.urls;
      save({management_tab_id: Number(managementPage.tabId || managementTarget.id), baseline});
    }
    if (!uploaded) {
      if(payload.publication_diagnostic_screenshots===true)await page.screenshot(path.join(evidenceDir, 'video-before-upload.png'));
      save({phase: 'upload_started'});
      // Mark before invoking the platform handler: a transport failure can occur
      // after the platform consumed the selected file. Never upload a second time.
      uploaded = true;
      preserve = Boolean(proof);
      try {
        if(platform==='bilibili'&&typeof page.bridgeCommand==='function') {
          // Bilibili mounts a new BUploader input from its native upload area.
          // Selecting a previously queried hidden input can silently do nothing.
          await page.bridgeCommand('upload',{triggerSelector:'.bcc-upload-wrapper .upload-area',files:[asset.path],timeoutMs:10000});
        } else await page.uploadFiles([asset.path], '[data-aigeo-video-upload="true"]');
      }
      catch (error) {
        if (!/File selection changed: expected 1 files, selected 0/.test(error.message)) throw error;
      }
    }
    await waitEditor(page, state => state.uploadReady && state.hasTitle && (!description || state.hasDescription), job.signal);
    save({phase: 'uploaded'});
    const existing = await page.evaluateFunction(inspectVideoEditor);
    if (existing.title.trim() !== title || (existing.sourceDescription ?? existing.description).trim() !== description) {
      if (existing.nativeCoverEditorOpen) throw new Error('视频封面编辑器打开时文案回读不一致，保留原稿；未重写底层字段');
      const written = platform === 'douyin' && fields.landscapeCover
        ? await writeDouyinVideoText(page, title, description) : await page.evaluateFunction(writeVideoFields, title, description);
      if (!written) throw new Error('未找到完整视频标题或说明字段，已停止提交');
    }
    const filled = await page.evaluateFunction(inspectVideoEditor);
    if (filled.title.trim() !== title || (filled.sourceDescription ?? filled.description).trim() !== description) throw new Error('视频标题或说明回读不一致，已停止提交');
    timing('text_ready');
    const prepared = await (deps.prepareNativeVideoFields || prepareNativeVideoFields)(page, platform, fields,
      {evidenceDir, signal: job.signal, pause, previous: proof?.native_fields, save: native_fields => save({native_fields})});
    const evidence = {video_uploaded: true, title_matched: true, description_matched: true, identity_verified: true,
      ...(prepared.evidence || {})};
    if(payload.publication_diagnostic_screenshots===true)await page.screenshot(path.join(evidenceDir, 'video-prefilled.png'), {fullPage: true});
    if (!prepared.ok) {
      preserve = true;
      save({phase: 'uploaded', native_fields: prepared.proof || proof?.native_fields});
      return {success: false, status: 'failed', content_type: 'video', platform, evidenceDir, evidence,
        message: prepared.message || '视频已保留在原生编辑器，平台字段尚未完成'};
    }
    save({phase: 'fields_ready', native_fields: prepared.proof || proof?.native_fields});
    const nativeReceipt = {
      ...(fields.cover ? {native_cover_verified: true, native_cover_verification: prepared.proof?.cover} : {}),
      ...(fields.tags.length ? {native_tags_verified: true, native_tags_verification: {
        verified: true, tags: fields.tags, observed_at: new Date().toISOString()}} : {})
    };
    if (!await page.evaluateFunction(selectVideoSubmit, target.submit)) {
      preserve = true;
      return {success:false,status:dryRun?'rehearsal_blocked':'needs_user_action',content_type:'video',platform,evidenceDir,evidence,
        message:'未找到唯一可用投稿按钮，原稿已保留；本次未提交'};
    }
    if (dryRun) {
      timing('preclick_ready');
      preserve = Boolean(proof);
      return {success: true, status: 'dry_run_ready', dry_run: true, content_type: 'video', platform, evidenceDir, evidence, ...nativeReceipt,
        message: proof ? '视频及平台字段已预填并保留原稿，下次正式任务继续本页，未点击投稿' : '视频及平台字段已预填，未点击投稿'};
    }
    await deps.assertIdentity(identityPage || page, platform, payload);
    // Re-read the entire native form immediately before saving submission intent.
    const last = await page.evaluateFunction(inspectVideoEditor);
    const expectedDescription = prepared.expectedDescription ?? description;
    if (last.title.trim() !== title || last.description.trim() !== expectedDescription
      || platform === 'douyin' && fields.landscapeCover && (last.sourceDescription ?? '').trim() !== description) throw new Error('视频标题或说明在投稿前发生变化');
    const verifiedNative = await (deps.verifyNativeVideoFields || verifyNativeVideoFields)(page, platform, fields, prepared.proof);
    if (!verifiedNative.ok) throw new Error(verifiedNative.message || '视频封面、标签或原生声明已发生变化，停止投稿');
    let gateUsed = false;
    const beforeFinalSubmit = async (revalidate) => {
      if (gateUsed) throw new Error('视频提交门禁已使用，不能再次投稿');
      gateUsed = true;
      await job.beforeSubmit?.();
      if (revalidate) await revalidate();
      intent = true;
      save({phase: 'submit_intent', submitted_at: Date.now()});
      if (job.signal?.aborted) throw job.signal.reason || new Error('任务已取消');
    };
    const submittedAt = Date.now();
    let click;
    if (platform === 'xiaohongshu') click = await clickXhsSubmitOnce(page, {beforeSubmit: beforeFinalSubmit, signal: job.signal});
    else if (platform === 'douyin' && fields.landscapeCover && easyWebBridge.isControlUri(control.http)) {
      await beforeFinalSubmit(async () => {
        const current = await (deps.verifyNativeVideoFields || verifyNativeVideoFields)(page,platform,fields,prepared.proof);
        if (!current.ok || !await page.evaluateFunction(selectVideoSubmit,target.submit)) {
          throw new Error('抖音发布前的封面或话题发生变化');
        }
        await page.evaluateFunction(() => document.querySelector('[data-aigeo-video-submit="true"]')?.scrollIntoView({block:'center'}));
      });
      const result = await page.bridgeCommand('click',{selector:'[data-aigeo-video-submit="true"]',mode:'native'});
      click = {clicked:result?.ok !== false};
    } else {
      await beforeFinalSubmit();
      click = await page.evaluateFunction(clickVideoSubmit, target.submit);
    }
    if (click?.clicked !== true) throw new Error('原生投稿按钮状态已改变，保留原稿核验，本次没有重复点击');
    if (platform === 'douyin') {
      for (let attempt = 0; attempt < 12; attempt++) {
        const native = await page.evaluateFunction(() => {
          const lines = (document.body?.innerText || '').split('\n').map(line => line.trim());
          return lines.find(line => /^(发布成功|发布作品成功|作品发布成功|已提交审核)$/.test(line));
        }).catch(() => null);
        if (typeof native === 'string' && native) {
          confirmed = true;
          preserve = false;
          save({phase:'submitted',receipt:{native_message:native}});
          const savedFields = await readSavedDouyinFields({control,managementPage,deps,fields,proof:prepared.proof,pause});
          save({phase:'submitted',receipt:{native_message:native,platform_fields_readback:savedFields}});
          const warning = savedFields.status === 'verified' ? '' : savedFields.status === 'mismatch'
            ? '抖音已接收作品，管理页保存的封面与原稿不一致' : '抖音已接收作品，保存后的封面待核验';
          return {success:true,status:'submitted',content_type:'video',platform,management_url:target.management,evidenceDir,
            evidence:{...evidence,native_message:native},...nativeReceipt,
            native_cover_verified:savedFields.cover_verified===true,
            platform_fields_readback:savedFields.status,...(warning?{quality_warnings:[warning]}:{}),
            message:'抖音已返回投稿回执：' + native+(warning?'。'+warning:'')};
        }
        await pause(350);
      }
    }
    await pause(3000);
    if(payload.publication_diagnostic_screenshots===true)await page.screenshot(path.join(evidenceDir, 'video-after-submit.png')).catch(()=>{});
    // Never re-click when acknowledgement is uncertain. Read the native management view.
    await managementPage.send('Page.reload', {});
    await pause(1000);
    const start = Date.now();
    let receipt, lastRefresh = start;
    do {
      if (job.signal?.aborted) throw job.signal.reason || new Error('任务已取消');
      try {
        if (Date.now() - lastRefresh >= 8000) {
          lastRefresh = Date.now();
          await managementPage.send('Page.reload', {});
          await pause(500);
        }
        const current = await managementPage.evaluateFunction(videoManagementBaseline, platform);
        receipt = current.ready ? await managementPage.evaluateFunction(readVideoManagement, title, platform, baseline, submittedAt) : {matched: false};
      } catch (error) {
        if (!/Browser connection closed: <target>|Cannot find context with specified id|Execution context was destroyed/.test(error.message)) throw error;
        receipt = {matched: false};
      }
      if (receipt.matched) break;
      await pause(1000);
    } while (Date.now() - start < (deps.managementTimeoutMs ?? 30000));
    if(payload.publication_diagnostic_screenshots===true)await managementPage.screenshot(path.join(evidenceDir, 'video-management-readback.png')).catch(() => {});
    if (!receipt.matched) {
      preserve = true;
      return {success: false, status: 'submission_unknown', receipt_pending: true, content_type: 'video', platform,
        evidenceDir, evidence, submission_uncertain: true, no_resubmit: true,
        message: '已执行一次投稿，回执待核验；原稿页面保留，不能自动重投'};
    }
    confirmed = true;
    preserve = false;
    save({phase: 'submitted', receipt});
    return {success: true, status: 'submitted', content_type: 'video', platform, public_url: receipt.public_url,
      platform_article_id: new URL(receipt.public_url).pathname.split('/').filter(Boolean).pop(), management_url: target.management,
      evidenceDir, evidence: {...evidence, ...receipt, public_readback_verified: false},
      ...nativeReceipt,
      message: '已在平台管理页回读到对应视频，公开播放状态待核验'};
  } catch (error) {
    fs.writeFileSync(path.join(evidenceDir,'video-failure.json'),JSON.stringify({at:new Date().toISOString(),message:error.message,phase:proof?.phase||null,native_editor:error.nativeEditorState||null},null,2),{mode:0o600});
    if(payload.publication_diagnostic_screenshots===true)await page?.screenshot(path.join(evidenceDir, 'video-failure.png')).catch(() => {});
    if (uploaded) preserve = true;
    if (intent) return {success: false, status: 'submission_unknown', receipt_pending: true, platform, content_type: 'video',
      message: error.message, evidenceDir, submission_uncertain: true, no_resubmit: true};
    throw error;
  } finally {
    try {await releaseRendering?.();} catch(error) {job.cleanup_warning=String(error.message||error);}
    try {await releaseManagementRendering?.();} catch(error) {job.cleanup_warning=job.cleanup_warning||String(error.message||error);}
    const warnings = [];
    // Closing the JS connection leaves the browser tab in place. A prepared or
    // ambiguous editor must survive for the same formal task's recovery.
    for (const owned of [page, managementPage, identityPage]) {
      try { await owned?.close(); } catch (error) { warnings.push(`页面控制清理失败：${error.message}`); }
    }
    if (control?.http) {
      if (identityTarget?.id && deps.closeTarget) {
        try { await deps.closeTarget(control.http, identityTarget.id); } catch (error) { warnings.push(`身份核验页清理失败：${error.message}`); }
      }
      if (preserve && !confirmed) {
        job.preserveTaskPageOnPublicationFailure = true;
        if (job.executionState) job.executionState.preserveTaskPageOnPublicationFailure = true;
        if (easyWebBridge.isControlUri(control.http)) easyWebBridge.forgetControlHandle(control.http);
      } else {
        try { await deps.closeSession(control.http); } catch (error) { warnings.push(`本轮页面清理未完成：${error.message}`); }
      }
    }
    if (asset.temporary) { try { fs.rmSync(asset.path, {force: true}); } catch (error) { warnings.push(`临时视频清理失败：${error.message}`); } }
    if (warnings.length) job.cleanup_warning = warnings.join('；');
  }
}
module.exports = { VIDEO_TARGETS, runVideoPublish, verifyVideoFile, materializeVideo, privateAddress, pinnedLookup,
  __test: { inspectVideoEditor, writeVideoFields, selectVideoSubmit, readVideoManagement, videoManagementBaseline, waitEditor, clickVideoSubmit, markVideoTask, readVideoTask } };
