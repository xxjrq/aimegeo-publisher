'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const bridge = require('./easy-webbridge-client');
const {beginBackgroundVideoRendering} = require('./background-video-rendering');
const {readVideoPublicationFields, videoPreparationBinding, videoPreparationFile, readVideoPreparation,
  saveVideoPreparation} = require('./video-native-fields');
const {createNativeVideoEditor, readSocialVideoAccount, readSocialVideoReceipt} = require('./social-video-native');

const platforms = new Set(['weibo', 'youtube', 'facebook', 'instagram']);

function socialVideoAccount(platform, payload) {
  const key = String(payload.platform_user_id || '').trim();
  const name = String(payload.nickname || payload.account_name || '').trim();
  if (!name || !(/^(?:weibo|facebook)$/.test(platform) ? /^\d+$/.test(key)
    : platform === 'youtube' ? /^UC[A-Za-z0-9_-]{22}$/.test(key) : /^[\w.]{1,30}$/.test(key))) {
    throw new Error('视频发布账号缺少已绑定的平台标识');
  }
  const url = {
    weibo: `https://weibo.com/u/${key}`,
    youtube: `https://studio.youtube.com/channel/${key}/videos/upload`,
    facebook: `https://www.facebook.com/profile.php?id=${key}&sk=reels_tab`,
    instagram: `https://www.instagram.com/${key}/reels/`,
  }[platform];
  return {key, name, url, origin:new URL(url).origin};
}

async function runSocialVideoPublish(job, platform, deps) {
  const payload = job.payload;
  if (payload.publish_mode === 'update') throw new Error('此视频执行器仅接收新建投稿任务');
  const dryRun = payload.dry_run === true || payload.dryRun === true;
  if (!dryRun && typeof job.beforeSubmit !== 'function') throw new Error('视频投稿缺少 LG 单次提交门禁');
  const account = socialVideoAccount(platform, payload);
  const fields = readVideoPublicationFields(payload, platform);
  const asset = await deps.materializeVideo(payload, deps.evidenceDir, job.signal);
  const pause = deps.pause || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  let control, page, profilePage, profileTarget, release, proof, preserve = false, submitted = false, intent = false;
  const saveEvidence = (name, value) => fs.writeFileSync(path.join(deps.evidenceDir,name+'.json'), JSON.stringify(value,null,2), {mode:0o600});
  const checkAbort = () => { if (job.signal?.aborted) throw job.signal.reason || new Error('发布任务已取消'); };
  const wait = async (probe, label, time = 16000) => {
    const limit = Date.now() + time;
    do {
      checkAbort();
      try { const value = await probe(); if (value) return value; }
      catch (error) { if (!/context.*destroyed|frame.*removed|cannot find context|navigation/i.test(error.message)) throw error; }
      await pause(350);
    } while (Date.now() < limit);
    throw new Error(label);
  };
  const verifiedAccount = (tab, title, ownedYouTubeDraft) => wait(async () => {
    const value = await tab.evaluateFunction(readSocialVideoAccount, platform, account, title, ownedYouTubeDraft || null);
    if (value?.duplicate) throw new Error('平台账号已存在同标题作品，先核对原作品');
    return value?.ready && value;
  }, '未能核验已绑定的视频发布账号');
  const checkRecentReels = async links => {
    if (platform !== 'facebook' && platform !== 'instagram') return;
    const recent = links.filter(link => {
      const url = new URL(link);
      return url.origin === account.origin && /\/(?:reel|p)\/[\w-]+\/?$/.test(url.pathname);
    }).slice(0, 6);
    // Profile grids can omit captions. Inspect each visible recent reel before
    // attaching the file, still using the owned account/browser.
    for (const url of recent) {
      const target = await deps.openPage(control.http,url);
      const tab = await deps.connectTargetPage(control.http,target);
      try {
        const match = await wait(() => tab.evaluateFunction((url,title) => {
          if (location.origin !== new URL(url).origin || !document.body?.innerText?.trim()) return null;
          const meta = [...document.querySelectorAll('meta[property="og:description"],meta[property="og:title"]')].map(node=>node.content);
          const ready = meta.length || document.querySelector('video,[aria-label="Mute"],main article');
          if (!ready) return null;
          const flat = value=>value.replace(/\s/g,'').toLowerCase();
          return {duplicate:flat([document.body.innerText,...meta].join('\n')).includes(flat(title))};
        },url,fields.title),'新近作品的标题或正文无法读取',10000);
        if (match.duplicate) throw new Error('平台已有同标题作品，保留原记录供核对');
      } finally {tab.close();await deps.closeTarget(control.http,target.id).catch(()=>{});}
    }
  };

  try {
    const binding = await videoPreparationBinding(job, platform, asset, fields, job.signal);
    const filename = videoPreparationFile(deps.evidenceDir, binding);
    const save = changes => {
      proof = {...proof,...changes,observed_at:new Date().toISOString()};
      saveVideoPreparation(filename,proof);
      saveEvidence('video-preparation',proof);
    };
    proof = readVideoPreparation(filename,binding);
    if (proof && ['submit_intent','submitted'].includes(proof.phase)) {
      return {success:false,status:'submission_unknown',submission_uncertain:true,no_resubmit:true,receipt_pending:true,
        message:'已记录原任务的投稿意图，仅核对结果',platform,content_type:'video',evidenceDir:deps.evidenceDir};
    }
    if (!filename) throw new Error('视频发布缺少工作台任务、来源或账号绑定');
    control = await deps.getEnvironmentControl(payload);
    if (!bridge.isControlUri(control.http)) throw new Error('视频发布须使用已绑定的 Easy WebBridge 环境');
    const handle = bridge.resolveControlHandle(control.http);
    if (proof) {
      if (proof.browser_id !== handle.browserId) throw new Error('原稿所在环境与当前发布账号不一致');
      const pages = await bridge.getPages(control.http);
      const owned = pages.find(item => Number(item.id) === proof.tab_id);
      if (!owned) throw new Error('原任务编辑页已不在，待核对原稿');
      page = await deps.connectTargetPage(control.http,owned);
      release = await beginBackgroundVideoRendering(page);
      const marker = await page.evaluateFunction(() => ({id:sessionStorage.getItem('aigeoSocialVideoTask'),origin:location.origin}));
      if (marker.id !== proof.nonce || marker.origin !== account.origin) throw new Error('原任务编辑页标识已变化');
      handle.ownedTabIds.add(proof.tab_id);
      handle.session = proof.session;
      preserve = true;
    } else {
      const target = await deps.openPage(control.http, account.url);
      page = await deps.connectTargetPage(control.http,target);
      release = await beginBackgroundVideoRendering(page);
      const baseline = await verifiedAccount(page,fields.title);
      await checkRecentReels(baseline.links);
      const nonce = randomUUID();
      await page.evaluateFunction(nonce => sessionStorage.setItem('aigeoSocialVideoTask',nonce),nonce);
      proof = {version:1,binding,nonce,browser_id:handle.browserId,tab_id:Number(page.tabId || target.id),
        session:handle.session,baseline:baseline.links,editor_origin:account.origin};
      save({phase:'opened'});
    }
    page.abortSignal = job.signal;
    // A per-task Facebook choice changes the native form, while the saved
    // source and the upload's original binding still identify the same video.
    const editorFields = {...fields, requireCover:payload.require_video_cover === true,
      ...(platform === 'weibo' && payload.article_category === '音乐故事' ? {category:'音乐'} : {}),
      ...(platform === 'facebook' && payload.facebook_ai_label === false ? {aiGenerated:false} : {})};
    const editor = createNativeVideoEditor({page,platform,account,fields:editorFields,asset,wait,pause});
    const emptyUpload = proof.phase === 'upload_started' && await editor.canResumeUpload?.();
    if (proof.phase === 'opened' || emptyUpload) {
      preserve = true;
      await editor.upload(() => save({phase:'upload_started'}));
    }
    const evidence = await editor.prepare(proof.native_fields || {}, native_fields => save({phase:'upload_started',native_fields}));
    save({phase:'fields_ready',native_fields:evidence});
    if (dryRun) {
      await editor.verify(evidence);
      return {success:true,status:'dry_run_ready',dry_run:true,platform,content_type:'video',evidence,evidenceDir:deps.evidenceDir};
    }
    // Account and duplicate checks use a read-only tab in the same EasyBR environment.
    profileTarget = await deps.openPage(control.http,account.url);
    profilePage = await deps.connectTargetPage(control.http,profileTarget);
    const baseline = await verifiedAccount(profilePage,fields.title,evidence.draft_id);
    if (platform === 'facebook' || platform === 'instagram') {
      const original = new Set(proof.baseline);
      if (baseline.links.some(link => !original.has(link))) throw new Error('视频准备期间作品列表有变化，先核对新增作品');
    }
    await editor.verify(evidence);
    await job.beforeSubmit();
    checkAbort();
    await editor.verify(evidence);
    intent = true;
    save({phase:'submit_intent'});
    await editor.submit();
    // Reels can transfer the selected file after the final click. Allow the
    // native confirmation to arrive before treating a large upload as unknown.
    const receiptTimeout = (platform === 'instagram' || platform === 'facebook') && asset.size >= 50 * 1024 ** 2
      ? 210000 : 80000;
    const receipt = await wait(() => page.evaluateFunction(readSocialVideoReceipt,platform), '已点击投稿，平台回执待核对',receiptTimeout);
    submitted = true;
    save({phase:'submitted',receipt});
    saveEvidence('native-video-receipt',receipt);
    const coverVerified = Boolean(fields.cover && evidence.cover_sha256 === fields.cover.sha256);
    const coverWarning = platform === 'facebook' && fields.cover && !coverVerified
      ? 'Facebook Reel 投稿脚本未上传任务指定的自定义封面' : '';
    return {success:true,status:'submitted',platform,content_type:'video',evidenceDir:deps.evidenceDir,
      ...(receipt.url ? {public_url:receipt.url} : {}),
      ...(coverVerified ? {native_cover_verified:true} : {}),
      ...(coverWarning ? {native_cover_verified:false,quality_warnings:[coverWarning]} : {}),
      evidence:{...evidence,native_message:receipt.message},message:receipt.message};
  } catch (error) {
    const surface = await page?.evaluateFunction(() => {
      const dialogs = [...document.querySelectorAll('[role=dialog],ytcp-uploads-dialog')].filter(node=>node.getClientRects().length);
      return {path:location.pathname,dialog:dialogs.map(node=>node.innerText.slice(0,180)).slice(0,3),
        editor_controls:dialogs.flatMap(root=>[...root.querySelectorAll('button,[role=button],label')]
          .filter(node=>node.getClientRects().length).map(node=>(node.getAttribute('aria-label')||node.innerText).trim().slice(0,80)).filter(Boolean)).slice(0,30),
        upload:[...document.querySelectorAll('input[type=file]')].map(node=>({id:node.id,name:node.name,accept:node.accept,inside_editor:dialogs.some(root=>root.contains(node))}))};
    }).catch(() => null);
    saveEvidence('video-failure',{message:error.message,phase:proof?.phase || null,surface});
    if (intent) return {success:false,status:'submission_unknown',platform,content_type:'video',evidenceDir:deps.evidenceDir,
      message:error.message,submission_uncertain:true,no_resubmit:true,receipt_pending:true};
    return {success:false,status:'failed',platform,content_type:'video',evidenceDir:deps.evidenceDir,
      message:error.message,submit_count:0,submission_uncertain:false};
  } finally {
    await release?.().catch(() => {});
    page?.close();
    profilePage?.close();
    if (control?.http && profileTarget?.id) await deps.closeTarget?.(control.http,profileTarget.id).catch(() => {});
    if (control?.http && (!preserve || submitted)) await deps.closeSession(control.http).catch(() => {});
    if (control?.http && preserve && !submitted) {
      job.preserveTaskPageOnPublicationFailure = true;
      if (job.executionState) job.executionState.preserveTaskPageOnPublicationFailure = true;
      bridge.forgetControlHandle(control.http);
    }
    if (asset.temporary) fs.rmSync(asset.path,{force:true});
  }
}

module.exports = {platforms, runSocialVideoPublish, socialVideoAccount};
