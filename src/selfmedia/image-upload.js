'use strict';

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { selectTaskTabForNativeUpload } = require('../cdp-client');
const { sleep } = require('./shared/publish-utils');

function safeToutiaoUploadError(error) {
  const raw = String(error?.message || error || '头条正文图片上传未确认');
  const message = /<(?:html|body|p|div|script)\b/i.test(raw) ? '[page content omitted]' : raw
    .replace(/data:[^\s,]+;base64,[A-Za-z0-9+/=]+/gi, '[image data omitted]')
    .replace(/\b(?:cookie|set-cookie)\s*:[^\r\n]*/gi, 'Cookie: [redacted]')
    .replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/((?:authorization|cookie|password|api[_-]?key|access[_-]?token)\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]')
    .replace(/https?:\/\/[^\s]+/gi, value => {try {const url = new URL(value);return `${url.origin}${url.pathname}`;} catch {return '[URL omitted]';}})
    .slice(0, 500);
  return {message, code: /^[A-Za-z0-9_-]{1,80}$/.test(error?.code || '') ? error.code : null,
    bridge_action: /^[a-z_]{1,40}$/.test(error?.bridgeAction || '') ? error.bridgeAction : null,
    bridge_failure_kind: /^[a-z_]{1,40}$/.test(error?.bridgeFailureKind || '') ? error.bridgeFailureKind : null};
}

function toutiaoUploadTargets(files) {
  return files.map((file, index) => {try {const bytes = fs.readFileSync(file);return {index, bytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex')};} catch {return {index, readable: false};}});
}

function saveToutiaoUploadEvidence(directory, evidence) {
  if (!path.isAbsolute(directory || '')) return false;
  try {fs.writeFileSync(path.join(directory, 'toutiao-body-upload.json'), JSON.stringify(evidence, null, 2), {mode: 0o600});return true;}
  catch {return false;}
}

// Read only the upload panel and body image nodes, never article text or HTML.
function readToutiaoNativeUploadState() {
  const visible = node => {const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';};
  const panel = [...document.querySelectorAll('[role="dialog"],[class*="modal"],[class*="dialog"],[class*="drawer"],[class*="upload"]')]
    .filter(visible).find(node => /已上传\s*\d+\s*张图片/.test(node.innerText || node.textContent || ''));
  const text = panel?.innerText || panel?.textContent || '';
  const count = /已上传\s*(\d+)\s*张图片/.exec(text);
  const editor = document.querySelector('.ProseMirror[contenteditable="true"]');
  const images = [...editor?.querySelectorAll('img') || []];
  return {dialog_visible: Boolean(panel), uploaded_count: count ? Number(count[1]) : null,
    progress_visible: Boolean(panel && [...panel.querySelectorAll('[aria-busy="true"],[role="progressbar"],progress,[class*="loading"],[class*="progress"]')].some(visible)),
    native_failure: /上传失败|上传出错|文件过大|不支持[^\n]{0,20}(?:图片|格式)|重试上传/.test(text),
    body_image_count: editor?.querySelectorAll('.pgc-img').length || 0,
    loaded_body_images: images.filter(image => image.complete && image.naturalWidth > 0).length};
}

/** One attachment, then bounded reads of that same native upload. A consumed
 * input with real progress is pending work, never permission to attach again. */
async function selectPublicationTaskTab(page, options = {}) {
  // A background publish must not change the user's selected tab. Skipping
  // selection does not imply that upload, native click or readback succeeded.
  if (options.allowSelectTaskTab !== true) return {selected: false, restore: async () => ({restored: false})};
  const selection = await (options.selectTaskTab || selectTaskTabForNativeUpload)(page, {focus: false});
  return {...selection, selected: true};
}

async function uploadToutiaoBodyImagesOnce(page, files, selector, options = {}) {
  const read = options.readState || (() => page.evaluateFunction(readToutiaoNativeUploadState));
  const wait = options.wait || sleep, now = options.now || Date.now;
  const select = () => selectPublicationTaskTab(page, options);
  const timeoutMs = options.timeoutMs ?? 30000, selectAfterMs = options.selectAfterMs ?? 2000;
  const owned = page.control?.ownedTabIds instanceof Set && page.control.ownedTabIds.has(Number(page.tabId));
  const evidence = {phase: 'attach', selector_family: 'input[type="file"][data-aigeo-upload-token]',
    targets: toutiaoUploadTargets(files), attach_calls: 0, task_tab_selected: false, focus_requested: false, observed_at: new Date().toISOString()};
  let selected, state, attachError, failedError;
  const started = now(), deadline = started + timeoutMs;
  const ready = value => value && !value.native_failure && !value.progress_visible
    && (value.dialog_visible && value.uploaded_count === files.length
      || !value.dialog_visible && value.body_image_count === files.length && value.loaded_body_images >= files.length);
  const readUntil = async condition => {
    for (;;) {
      if (page.abortSignal?.aborted) throw page.abortSignal.reason || new Error('任务已取消');
      state = await read();evidence.last_state = state;
      if (state?.native_failure) throw Object.assign(new Error('头条原生图片面板显示上传失败'), {code: 'toutiao_native_upload_rejected'});
      if (condition(state)) return;
      if (now() >= deadline) throw Object.assign(new Error('头条正文图片上传未在限定时间内完成，已停止提交'), {code: 'toutiao_native_upload_timeout'});
      if (options.allowSelectTaskTab === true && !selected && owned && now() - started >= selectAfterMs) {
        selected = await select();evidence.task_tab_selected = selected.selected === true;
      }
      await wait(Math.min(500, Math.max(1, deadline - now())));
    }
  };
  try {
    if (!owned) throw Object.assign(new Error('头条正文图片只能上传到本任务标签'), {code: 'toutiao_upload_task_not_owned'});
    evidence.attach_calls++;
    // Do not invoke the generic empty-input compensation for this native TT
    // operation. A consumed input must never cause a second attachment.
    try {await page.bridgeCommand('upload', {files, selector});} catch (error) {attachError = error;evidence.attachment_error = safeToutiaoUploadError(error);}
    try {state = await read();evidence.after_attachment = state;}
    catch (error) {evidence.state_read_error = safeToutiaoUploadError(error);throw attachError || error;}
    if (attachError) {
      const consumed = new RegExp(`^File selection changed: expected ${files.length} files, selected 0$`, 'i').test(String(attachError.message || ''));
      // File input clearing and the native progress indicator can settle in
      // separate frames. Observe once more, without reattaching the file.
      if (consumed && owned && !state?.progress_visible && !state?.uploaded_count && !state?.body_image_count) {
        await wait(Math.min(250, Math.max(1, deadline - now())));
        state = await read();evidence.attachment_settled_observation = state;
      }
      const startedUpload = state?.progress_visible || Number(state?.uploaded_count || 0) > 0 || state?.body_image_count > 0
        || attachError.uploadRetryEvidence?.owned_task_tab === true && attachError.uploadRetryEvidence?.after?.progressVisible === true;
      if (!consumed || !owned || !startedUpload) throw attachError;
      evidence.consumed_input_with_native_progress = true;
    }
    evidence.phase = 'await_upload';await readUntil(ready);
    let confirmed = false;
    if (state.dialog_visible) {
      evidence.phase = 'native_confirmation';
      // Keep native confirmation and loaded-image checks in background mode.
      if (options.allowSelectTaskTab === true && !selected) {
        selected = await select();evidence.task_tab_selected = selected.selected === true;
        evidence.task_tab_selection_reason = 'native_image_confirmation';
      }
      const confirm = options.confirm || ((target, timeout) => waitForImageUploadDialog(target, 'toutiao', {
        timeoutMs: timeout, expectedImageCount: files.length}));
      confirmed = await confirm(page, Math.max(1, deadline - now()));
      evidence.confirmation_attempted = page.__toutiaoNativeConfirmationAttempted === true || confirmed;
    }
    evidence.phase = 'await_body_insertion';
    await readUntil(value => !value?.dialog_visible && value?.body_image_count === files.length && value?.loaded_body_images >= files.length);
    evidence.phase = 'complete';evidence.success = true;
    return {ok: true, uploaded: files.length, confirmed, already_inserted: !evidence.confirmation_attempted,
      editorImageCount: state.body_image_count, selector, native_upload_verified: true};
  } catch (error) {
    failedError = error;error.toutiaoUploadPhase = evidence.phase;evidence.failure = safeToutiaoUploadError(error);evidence.success = false;
    throw error;
  } finally {
    if (page.__toutiaoNativeConfirmControl) evidence.confirmation_control = page.__toutiaoNativeConfirmControl;
    if (selected) {try {const result = await selected.restore();evidence.focus_restored = result?.restored === true;} catch {evidence.focus_restored = false;}}
    evidence.elapsed_ms = now() - started;
    const saved = saveToutiaoUploadEvidence(options.evidenceDir, evidence);
    if (failedError && saved) failedError.toutiaoUploadEvidenceSaved = true;
    if (typeof options.log === 'function') options.log('body_upload_observation', {phase: evidence.phase, success: evidence.success,
      attach_calls: evidence.attach_calls, targets: evidence.targets, last_state: evidence.last_state || evidence.after_attachment,
      attachment_error: evidence.attachment_error, failure: evidence.failure, task_tab_selected: evidence.task_tab_selected === true,
      focus_requested: false, focus_restored: evidence.focus_restored, evidence_saved: saved});
  }
}

async function uploadArticleImages(page, imagePaths, platform, options = {}) {
  const nativeUploadFocus = platform === "toutiao" && typeof options.nativeUploadFocus === "function"
    ? options.nativeUploadFocus : null;
  let nativeUploadSession = null;
  if (nativeUploadFocus) nativeUploadSession = await nativeUploadFocus(page, { phase: "before_upload" });
  const uploadToken = `aigeo-upload-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const prepared = await page.evaluateFunction((name, token) => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const visibleFileInputs = () => Array.from(document.querySelectorAll("input[type=file]"))
      .filter((input) => !input.disabled)
      .filter((input) => !(name === "csdn" && /\.md/i.test(input.getAttribute("accept") || "")))
      .map((input) => {
        const accept = input.getAttribute("accept") || "";
        const rect = input.getBoundingClientRect();
        return {
          input,
          accept,
          visible: isVisible(input),
          rect,
          score: /image|\*/i.test(accept) ? 20 : 0
        };
      });
    const chooseInput = () => {
      const inputs = visibleFileInputs();
      const best = inputs
        .sort((a, b) => (b.score + (b.visible ? 5 : 0)) - (a.score + (a.visible ? 5 : 0)))[0];
      if (!best) return null;
      best.input.setAttribute("data-aigeo-upload-token", token);
      return best;
    };
    const inputBefore = chooseInput();
    if (inputBefore) {
      return {
        clicked: false,
        directInput: true,
        selector: `input[type="file"][data-aigeo-upload-token="${token}"]`,
        fileInputs: document.querySelectorAll("input[type=file]").length,
        imageFileInputs: visibleFileInputs().filter((item) => /image|\*/i.test(item.accept)).length,
        platform: name
      };
    }

    if (name === "bilibili") {
      return {
        clicked: false,
        directInput: false,
        selector: "",
        bilibiliBlockedClickFallback: true,
        fileInputs: document.querySelectorAll("input[type=file]").length,
        platform: name
      };
    }

    const platformSelectors = {
      bilibili: [],
      toutiao: [
        ".syl-toolbar-tool.image button",
        ".syl-toolbar-tool.image",
        ".syl-toolbar .image button"
      ],
      csdn: [
        "button[data-title^='图片']",
        "button[data-title*='图片']",
        ".navigation-bar__button[title*='图片']",
        ".navigation-bar__button:has(.csdnedu-editor-icon-picture)",
        ".csdnedu-editor-icon-picture",
        ".navigation-bar__button:has([class*='picture'])",
        ".navigation-bar__button:has([class*='image'])",
        ".editor-toolbar button[title*='图片']",
        ".editor-toolbar [class*='image']",
        ".editor-toolbar [class*='upload']"
      ],
      baijiahao: [
        "#bjhNewsCover",
        "[data-testid*='cover']"
      ]
    };
    for (const selector of platformSelectors[name] || []) {
      const item = Array.from(document.querySelectorAll(selector)).find(isVisible);
      if (item) {
        item.scrollIntoView({ block: "center", inline: "center" });
        ["pointerdown", "mousedown", "mouseup", "click"].forEach((type) => {
          item.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
        });
        item.click?.();
        const rect = item.getBoundingClientRect();
        return {
          clicked: true,
          directInput: false,
          selector: "",
          triggerText: (item.textContent || item.getAttribute("aria-label") || item.getAttribute("title") || selector).trim().slice(0, 80),
          triggerClass: String(item.className || "").slice(0, 100),
          triggerScore: 100,
          triggerSelector: selector,
          triggerRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          fileInputs: document.querySelectorAll("input[type=file]").length,
          platform: name
        };
      }
    }

    const controls = Array.from(document.querySelectorAll("button, [role='button'], div, span, a, i, svg, label"));
    const candidates = controls
      .filter(isVisible)
      .map((item) => {
      const text = (item.textContent || "").trim();
      const className = String(item.className || "");
      const ariaLabel = item.getAttribute("aria-label") || "";
        const title = item.getAttribute("title") || "";
        const parentText = (item.closest("button,[role='button'],label")?.textContent || "").trim();
        const combined = `${text} ${ariaLabel} ${title} ${parentText} ${className}`;
        let score = 0;
        if (/插入图片|添加图片|上传图片|正文图片|本地上传|上传封面|选择封面/.test(combined)) score += 50;
        if (/图片|封面|上传|插入/.test(combined)) score += 20;
        if (/image|upload|cover|picture|photo|insert/i.test(combined)) score += 16;
        if (name === "bilibili" && /image|img|picture|photo|upload|插入图片|图片/.test(combined)) score += 16;
        if (name === "toutiao" && /image|img|picture|photo|upload|插入图片|图片|素材/.test(combined)) score += 16;
        if (name === "toutiao" && /单图|三图|无封面|展示封面|article-cover-radio/.test(combined)) score -= 80;
        if (/头像|账号|logo|广告|会员|表情|emoji|草稿|预览|发布/.test(combined)) score -= 30;
        return { item, score, text, className, ariaLabel, title };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);
    const trigger = candidates[0]?.item || null;
    if (trigger) {
      trigger.scrollIntoView({ block: "center", inline: "center" });
      ["pointerdown", "mousedown", "mouseup", "click"].forEach((type) => {
        trigger.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      });
      trigger.click?.();
    }
    return {
      clicked: Boolean(trigger),
      directInput: false,
      selector: "",
      triggerText: trigger ? (trigger.textContent || trigger.getAttribute("aria-label") || trigger.getAttribute("title") || "").trim().slice(0, 80) : "",
      triggerClass: trigger ? String(trigger.className || "").slice(0, 100) : "",
      triggerScore: candidates[0]?.score || 0,
      fileInputs: document.querySelectorAll("input[type=file]").length,
      platform: name
    };
  }, platform, uploadToken);

  if (platform === "bilibili" && prepared.bilibiliBlockedClickFallback) {
    return {
      ok: false,
      message: "bilibili_image_upload_path_not_stable",
      detail: "B站当前原生文件输入控件未确认，已停止上传；不使用系统输入或上传接口兜底",
      fileInputs: prepared.fileInputs
    };
  }

  if (!prepared.clicked && !prepared.directInput) {
    return {
      ok: false,
      message: "image_input_not_found",
      detail: `platform=${platform}, no visible image trigger found`,
      triggerText: prepared.triggerText,
      triggerClass: prepared.triggerClass,
      fileInputs: prepared.fileInputs
    };
  }

  await sleep(prepared.directInput || prepared.fileInputs > 0 ? 500 : 2200);

  const selector = prepared.selector || await page.evaluateFunction((token, name) => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const inputs = Array.from(document.querySelectorAll("input[type=file]"))
      .filter((input) => !input.disabled)
      .filter((input) => !(name === "csdn" && /\.md/i.test(input.getAttribute("accept") || "")))
      .map((input) => {
        const accept = input.getAttribute("accept") || "";
        const score = (/image|\*/i.test(accept) ? 20 : 0) + (isVisible(input) ? 5 : 0);
        return { input, score };
      })
      .sort((a, b) => b.score - a.score);
    const best = inputs[0]?.input || null;
    if (!best) return "";
    best.setAttribute("data-aigeo-upload-token", token);
    return `input[type="file"][data-aigeo-upload-token="${token}"]`;
  }, uploadToken, platform);

  if (!selector) {
    return {
      ok: false,
      message: "image_upload_failed",
      detail: `platform=${platform}, trigger clicked but no file input appeared`,
      triggerText: prepared.triggerText,
      triggerScore: prepared.triggerScore,
      fileInputs: 0
    };
  }

  if (platform === 'toutiao' && typeof page.bridgeCommand === 'function' && !nativeUploadFocus) {
    return uploadToutiaoBodyImagesOnce(page, imagePaths, selector, options);
  }

  let fileAttachError = null;
  try { await page.uploadFiles(imagePaths, selector); }
  catch (error) { fileAttachError = error; }
  let focusObservation = null;
  if (nativeUploadFocus) {
    focusObservation = await nativeUploadFocus(page, {
      phase: "after_attach", session: nativeUploadSession,
      upload_error: fileAttachError ? String(fileAttachError.message || fileAttachError).slice(0, 240) : "",
      upload_retry_evidence: fileAttachError?.uploadRetryEvidence || null
    });
  }
  if (fileAttachError && focusObservation?.completed !== true) throw fileAttachError;
  await sleep(platform === "toutiao" ? 1000 : 8000);
  // A focus transition can flush a confirmation click that was already in
  // flight. The source adapter reports that it observed the image inserted
  // and the dialog closed; never click the same confirmation again.
  const alreadyInsertedBeforeConfirm = shouldSkipToutiaoUploadConfirmation(platform, focusObservation);
  const confirmed = alreadyInsertedBeforeConfirm ? false : await waitForImageUploadDialog(page, platform,
    platform === "toutiao" ? { timeoutMs: 25000 } : {}).catch(() => false);
  if (confirmed) await sleep(4000);
  const modalState = await closeBlockingUploadDialog(page, platform, {
    allowConfirm: !(platform === "toutiao" && (confirmed || alreadyInsertedBeforeConfirm || page.__toutiaoNativeConfirmationAttempted === true)),
  }).catch(() => ({ blocking: false }));

  const state = await page.evaluateFunction((name) => {
    const editorRoots = Array.from(document.querySelectorAll(
      ".ProseMirror[contenteditable='true'], .ql-editor[contenteditable='true'], [contenteditable='true'].ql-editor, [contenteditable='true'], #bjhNewsCover, .editor__inner"
    ));
    const hasLargeImage = Array.from(document.images).some((img) => {
      const rect = img.getBoundingClientRect();
      return rect.width > 40 && rect.height > 40;
    });
    const editorImageCount = editorRoots.reduce((sum, root) => sum + root.querySelectorAll("img").length, 0);
    const markdownImageCount = Array.from(document.querySelectorAll("textarea, .editor__inner"))
      .filter((el) => el.value !== undefined || el.innerText !== undefined)
      .reduce((sum, el) => sum + ((el.value || el.innerText || "").match(/!\[[^\]]*\]\([^)]+\)/g) || []).length, 0);
    return {
      hasLargeImage,
      editorImageCount,
      markdownImageCount,
      uploadElements: document.querySelectorAll("[class*='upload'], [class*='cover'], [class*='image']").length,
      fileInputs: document.querySelectorAll("input[type=file]").length,
      imageCount: document.images.length,
      body: (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 800),
      platform: name
    };
  }, platform);

  if (nativeUploadFocus) {
    try {
      await nativeUploadFocus(page, {
        phase: "after_confirmation", session: nativeUploadSession,
        confirmed, upload_state: state
      });
    } finally {
      await nativeUploadFocus(page, { phase: "restore", session: nativeUploadSession }).catch(() => undefined);
    }
  }

  if (modalState?.blocking && platform === "csdn" && !state.hasLargeImage && state.editorImageCount === 0 && state.markdownImageCount === 0) {
    return {
      ok: false,
      message: "image_upload_dialog_not_closed",
      detail: "CSDN 图片上传弹窗未关闭，禁止继续发布",
      ...state,
      uploaded: imagePaths.length,
      modalState
    };
  }

  if (!state.hasLargeImage && state.editorImageCount === 0 && state.markdownImageCount === 0 && (platform === "csdn" || state.uploadElements === 0)) {
    return {
      ok: false,
      message: "image_uploaded_not_inserted",
      detail: `platform=${platform}, upload attempted but no image detected in page`,
      ...state,
      uploaded: imagePaths.length
    };
  }

  if (platform === "toutiao" && modalState?.blocking) {
    return {
      ok: false,
      message: "image_upload_dialog_not_closed",
      detail: "头条图片确认已执行一次，但弹窗仍显示；为避免重复插入图片已停止",
      ...state,
      uploaded: imagePaths.length,
      modalState
    };
  }

  return { ok: true, ...state, uploaded: imagePaths.length, selector, confirmed };
}

async function closeBlockingUploadDialog(page, platform, options = {}) {
  const state = await page.evaluateFunction((name) => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const modal = Array.from(document.querySelectorAll("[class*='modal'], [class*='dialog'], [class*='upload'], body > div"))
      .filter(visible)
      .find((el) => {
        const text = (el.innerText || "").replace(/\s+/g, "");
        if (/发布文章/.test(text)) return false;
        return /上传图片|选择图片|链接添加/.test(text);
      });
    if (!modal) return { blocking: false };
    const controls = Array.from(modal.querySelectorAll("button, [role='button'], div, span, i"))
      .filter(visible)
      .map((el) => ({ el, text: (el.textContent || el.getAttribute("aria-label") || el.getAttribute("title") || "").replace(/\s+/g, ""), className: String(el.className || ""), rect: el.getBoundingClientRect() }));
    const confirm = controls.find((item) => /^(确定|完成|插入|选择图片|确认)$/.test(item.text) && !/取消/.test(item.text))
      || controls.find((item) => /confirm|ok|sure|primary/i.test(item.className) && !/cancel|close/i.test(item.className));
    if (confirm) {
      confirm.el.scrollIntoView({ block: "center", inline: "center" });
      return { blocking: true, action: "confirm", x: confirm.rect.x + confirm.rect.width / 2, y: confirm.rect.y + confirm.rect.height / 2, text: confirm.text, platform: name };
    }
    const close = controls.find((item) => /关闭|取消|close/i.test(`${item.text} ${item.className}`));
    if (close) {
      close.el.scrollIntoView({ block: "center", inline: "center" });
      return { blocking: true, action: "close", x: close.rect.x + close.rect.width / 2, y: close.rect.y + close.rect.height / 2, text: close.text, platform: name };
    }
    return { blocking: true, action: "none", text: (modal.innerText || "").replace(/\s+/g, " ").slice(0, 300), platform: name };
  }, platform);
  if (state?.blocking && state.action === "confirm" && options.allowConfirm === false) {
    return { ...state, blocking: true, skipped_repeat_confirmation: true };
  }
  if (state?.blocking && state.action !== "none") {
    await page.click(state.x, state.y);
    await sleep(2500);
  }
  const stillBlocking = await page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    return Array.from(document.querySelectorAll("[class*='modal'], [class*='dialog'], [class*='upload'], body > div"))
      .filter(visible)
      .some((el) => {
        const text = (el.innerText || "").replace(/\s+/g, "");
        if (/发布文章/.test(text)) return false;
        return /上传图片|选择图片|链接添加/.test(text);
      });
  }).catch(() => false);
  return { ...state, blocking: Boolean(stillBlocking) };
}

async function confirmImageUploadDialog(page, platform) {
  if (platform === "toutiao" && typeof page?.bridgeCommand === "function") {
    const control = await page.evaluateFunction(() => {
      const candidates = [...document.querySelectorAll('button')].filter(node => {
        const rect = node.getBoundingClientRect(), style = getComputedStyle(node);
        return node.textContent.trim() === '确定' && rect.width > 0 && rect.height > 0
          && style.display !== 'none' && style.visibility !== 'hidden';
      });
      if (candidates.length !== 1) return {allowed: false, candidate_count: candidates.length};
      const node = candidates[0], rect = node.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      const disabled = node.disabled === true || node.getAttribute('aria-disabled') === 'true';
      const inViewport = rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
      const hitTest = Boolean(hit && (hit === node || node.contains(hit)));
      const pointerEvents = getComputedStyle(node).pointerEvents;
      return {allowed: !disabled && inViewport && hitTest && pointerEvents !== 'none', candidate_count: 1,
        disabled, aria_disabled: node.getAttribute('aria-disabled'), in_viewport: inViewport, hit_test: hitTest,
        pointer_events: pointerEvents, rect: {x: rect.x, y: rect.y, width: rect.width, height: rect.height}};
    });
    page.__toutiaoNativeConfirmControl = control;
    if (control?.allowed !== true) return false;
    const snapshot = await page.bridgeCommand("snapshot", {compact: true, maxElements: 100, textMode: "none"});
    const buttons = snapshot?.interactive?.filter((item) => item.tag === "button"
      && item.text?.trim() === "确定" && item.disabled !== true) || [];
    if (buttons.length !== 1 || !buttons[0].ref) return false;
    page.__toutiaoNativeConfirmationAttempted = true;
    // The public confirmation button handles DOM clicks in background tabs;
    // CDP coordinates can acknowledge a click without delivering it there.
    await page.bridgeCommand("click", {selector: buttons[0].ref, mode: "dom"});
    await sleep(600);
    const state = await readToutiaoUploadConfirmationState(page).catch(() => null);
    return state?.dialog_visible === false;
  }
  const position = await page.evaluateFunction((name) => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const roots = Array.from(document.querySelectorAll(
      "[class*='modal'], [class*='dialog'], [class*='popover'], [class*='upload'], [class*='image-tab'], [class*='image-panel'], body"
    )).filter(visible);
    const buttons = roots.flatMap((root) => Array.from(root.querySelectorAll("button, [role='button'], div, span")))
      .filter((el) => visible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true")
      .map((el) => {
        const text = (el.textContent || "").replace(/\s+/g, "");
        const className = String(el.className || "");
        let score = 0;
        if (/^(确定|完成|插入|使用|确认|添加)$/.test(text)) score += 80;
        if (/确定|完成|插入|使用|确认|添加/.test(text)) score += 30;
        if (/primary|confirm|submit|ok/i.test(className)) score += 20;
        if (/取消|关闭|返回|发布|预览|定时/.test(text)) score -= 80;
        if (name === "toutiao" && /确定/.test(text)) score += 20;
        const rect = el.getBoundingClientRect();
        return { el, text, className, score, rect };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);
    const button = buttons[0];
    if (!button) return { ok: false };
    button.el.scrollIntoView({ block: "center", inline: "center" });
    return {
      ok: true,
      x: button.rect.x + button.rect.width / 2,
      y: button.rect.y + button.rect.height / 2,
      text: button.text,
      score: button.score
    };
  }, platform);
  if (!position?.ok) return false;
  await page.click(position.x, position.y);
  await sleep(600);
  return true;
}

async function waitForImageUploadDialog(page, platform, options = {}) {
  const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 0;
  const intervalMs = Number.isSafeInteger(options.intervalMs) && options.intervalMs > 0 ? options.intervalMs : 1000;
  const confirm = typeof options.confirm === "function" ? options.confirm : confirmImageUploadDialog;
  const wait = typeof options.wait === "function" ? options.wait : sleep;
  const now = typeof options.now === "function" ? options.now : Date.now;
  if (platform === "toutiao" && typeof page?.bridgeCommand === "function") {
    // The native control is a one-shot action. After clicking, poll the DOM
    // read-only and require the dialog to disappear and exactly one body image.
    const clicked = await confirm(page, platform);
    if (!clicked && page.__toutiaoNativeConfirmationAttempted !== true) return false;
    const started = now();
    for (;;) {
      const state = await readToutiaoUploadConfirmationState(page).catch(() => null);
      if (state?.dialog_visible === false && state.body_image_count === (options.expectedImageCount || 1)) return true;
      const remaining = timeoutMs - (now() - started);
      if (remaining <= 0) return false;
      await wait(Math.min(intervalMs, remaining));
    }
  }
  const started = now();
  for (;;) {
    if (await confirm(page, platform)) return true;
    const remaining = timeoutMs - (now() - started);
    if (remaining <= 0) return false;
    await wait(Math.min(intervalMs, remaining));
  }
}

async function readToutiaoUploadConfirmationState(page) {
  return page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const dialogVisible = [...document.querySelectorAll("[role='dialog'], [class*='modal'], [class*='dialog'], [class*='drawer'], [class*='upload']")]
      .filter(visible)
      .some((el) => /上传图片|已上传\s*\d+\s*张图片/.test((el.innerText || el.textContent || "").replace(/\s+/g, "")));
    const editor = document.querySelector(".ProseMirror[contenteditable='true']");
    return {dialog_visible: dialogVisible, body_image_count: editor ? editor.querySelectorAll(".pgc-img").length : 0};
  });
}

function shouldSkipToutiaoUploadConfirmation(platform, focusObservation) {
  return platform === "toutiao" && focusObservation?.already_inserted === true;
}

module.exports = {safeToutiaoUploadError, toutiaoUploadTargets, saveToutiaoUploadEvidence, readToutiaoNativeUploadState, selectPublicationTaskTab, uploadToutiaoBodyImagesOnce, uploadArticleImages, closeBlockingUploadDialog, confirmImageUploadDialog, waitForImageUploadDialog, readToutiaoUploadConfirmationState, shouldSkipToutiaoUploadConfirmation};
