'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { sleep, markdownToParagraphs, reconnectTargetPage, pendingSubmissionReceipt, evaluateFunctionWithTimeout } = require('./shared/publish-utils');

async function fillBilibiliEditor(page, title, markdown, imagePaths, options = {}) {
  if (page.closed || !page.conn) {
    throw new Error("页面调试通道未连接");
  }
  if (!(await isBilibiliNewEditor(page).catch(() => false))) {
    // 老版编辑器已下线：新入口需要走“专栏投稿 → 新的创作”两步跳转。
    const opened = await openBilibiliNewEditor(page, {timeoutMs: Number(options.enterEditorTimeoutMs) > 0 ? Number(options.enterEditorTimeoutMs) : undefined});
    if (!opened.ok) {
      throw new Error(`没有进入 B站新版编辑器（${opened.stage}${opened.state ? `，当前 ${opened.state.url}` : ""}）`);
    }
  }
  if (await isBilibiliNewEditor(page).catch(() => false)) {
    return fillBilibiliNewEditor(page, title, markdown, imagePaths, options);
  }

  const paragraphs = markdownToParagraphs(markdown);
  const result = await page.evaluateFunction((inputTitle, inputParagraphs, inputImages) => {
    const titleInput = document.querySelector("input.editor-title-input, input[placeholder*='请输入标题']");
    if (!titleInput) return { ok: false, message: "没有找到 B站标题输入框" };
    titleInput.focus();
    titleInput.value = inputTitle;
    titleInput.dispatchEvent(new Event("input", { bubbles: true }));
    titleInput.dispatchEvent(new Event("change", { bubbles: true }));

    const editor = document.querySelector(".ql-editor[contenteditable='true'], [contenteditable='true'].ql-editor");
    if (!editor) return { ok: false, message: "没有找到 B站正文编辑器" };
    editor.focus();
    editor.innerHTML = "";
    inputParagraphs.forEach((text) => {
      const p = document.createElement("p");
      p.textContent = text;
      editor.appendChild(p);
    });
    inputImages.forEach((url) => {
      const p = document.createElement("p");
      p.textContent = `配图：${url}`;
      editor.appendChild(p);
    });
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    return { ok: true };
  }, title, paragraphs, imagePaths);
  if (!result?.ok) throw new Error(result?.message || "填写 B站正文失败");
  if (imagePaths.length === 0) {
    return { ok: false, message: "no_images", detail: "no image paths provided" };
  }
  const uploadResult = await uploadBilibiliImagesByApi(page, imagePaths).catch((error) => ({
    ok: false,
    message: "bilibili_api_upload_failed",
    detail: String(error?.message || error)
  }));
  if (uploadResult?.ok) {
    await insertBilibiliUploadedImages(page, uploadResult.uploads || []).catch(() => false);
    await page.evaluateFunction(() => {
      Array.from(document.querySelectorAll(".ql-editor[contenteditable='true'] p, [contenteditable='true'].ql-editor p")).forEach((p) => {
        if (/^配图：/.test((p.textContent || "").trim())) p.remove();
      });
    }).catch(() => undefined);
  }
  return uploadResult;
}

async function isBilibiliNewEditor(page) {
  return page.evaluateFunction(() => Boolean(document.querySelector("iframe[src*='/york/read-editor']")));
}

// B 站把专栏入口改成了“创作中心 → 专栏投稿 → 新的创作”两步跳转：
// 直接打开 /upload/text/new-edit 会被重定向回创作中心首页（主区空白，没有编辑器 iframe）。
// 因此必须落到 new-article（草稿箱壳页），等 read-draft iframe 就绪后点“新的创作”，
// 由前端路由切到 new-edit 并挂载 read-editor iframe。
const BILIBILI_NEW_ARTICLE_URL = "https://member.bilibili.com/platform/upload/text/new-article";

async function isBilibiliNewEditorReady(page) {
  return page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    if (!doc) return false;
    return Boolean(doc.querySelector("textarea.title-input__inner, textarea[placeholder*='请输入标题']"));
  }).catch(() => false);
}

async function openBilibiliNewEditor(page, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 45000;
  if (await isBilibiliNewEditorReady(page).catch(() => false)) return { ok: true, stage: "already-open" };

  const location = await page.evaluateFunction(() => ({url: String(location.href || ""), draft: Boolean(document.querySelector("iframe[src*='/york/read-draft']"))})).catch(() => ({url: "", draft: false}));
  if (!/\/platform\/upload\/text\//.test(location.url)) {
    await page.evaluateFunction((url) => { location.href = url; }, BILIBILI_NEW_ARTICLE_URL).catch(() => undefined);
    await sleep(6000);
  }

  // 壳页里的 read-draft iframe 承载草稿箱，“新的创作”按钮在 iframe 内部（同源可直接取 document）。
  const deadline = Date.now() + timeoutMs;
  let clicked = false;
  while (Date.now() < deadline) {
    if (await isBilibiliNewEditorReady(page).catch(() => false)) {
      return { ok: true, stage: clicked ? "clicked-新建创作" : "editor-ready" };
    }
    if (!clicked) {
      const clickResult = await page.evaluateFunction(() => {
        const frames = Array.from(document.querySelectorAll("iframe")).filter((f) => /york\/(read-draft|read-editor)/.test(f.src || ""));
        for (const frame of frames) {
          const doc = frame.contentDocument || frame.contentWindow?.document;
          if (!doc) continue;
          const button = Array.from(doc.querySelectorAll("button, a, div, span"))
            .filter((el) => (el.innerText || "").trim() === "新的创作")
            .pop();
          if (button) { button.click(); return "clicked"; }
        }
        return "pending";
      }).catch(() => "pending");
      clicked = clickResult === "clicked";
    }
    await sleep(1000);
  }
  const finalState = await page.evaluateFunction(() => ({
    url: String(location.href || ""),
    frames: Array.from(document.querySelectorAll("iframe")).map((f) => String(f.src || "")).filter((src) => /york\//.test(src))
  })).catch(() => ({}));
  return { ok: false, stage: clicked ? "clicked-but-no-editor" : "no-新的创作", state: finalState };
}

async function fillBilibiliNewEditor(page, title, markdown, imagePaths, options = {}) {
  const skipCover = options?.skipCover === true;
  const paragraphs = markdownToParagraphs(markdown);
  const result = await page.evaluateFunction((inputTitle, inputParagraphs) => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    if (!doc) return { ok: false, message: "没有找到 B站新版编辑器 iframe" };

    const titleInput = doc.querySelector("textarea.title-input__inner, textarea[placeholder*='请输入标题']");
    if (!titleInput) return { ok: false, message: "没有找到 B站新版标题输入框" };
    titleInput.focus();
    const textareaSetter = Object.getOwnPropertyDescriptor(doc.defaultView.HTMLTextAreaElement.prototype, "value")?.set;
    textareaSetter ? textareaSetter.call(titleInput, inputTitle) : (titleInput.value = inputTitle);
    titleInput.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: inputTitle }));
    titleInput.dispatchEvent(new Event("change", { bubbles: true }));

    const editor = doc.querySelector(".tiptap.ProseMirror.eva3-editor[contenteditable='true'], .ProseMirror[contenteditable='true']");
    if (!editor) return { ok: false, message: "没有找到 B站新版正文编辑器" };
    editor.focus();
    editor.innerHTML = "";
    inputParagraphs.forEach((text) => {
      const p = doc.createElement("p");
      p.setAttribute("data-eva3-scoped", "");
      p.textContent = text;
      editor.appendChild(p);
    });
    editor.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, inputType: "insertParagraph", data: inputParagraphs.join("\n") }));
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertParagraph", data: inputParagraphs.join("\n") }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    return {
      ok: true,
      title: titleInput.value,
      contentLength: editor.innerText.trim().length
    };
  }, title, paragraphs);

  if (!result?.ok) throw new Error(result?.message || "填写 B站新版编辑器失败");

  let bodyUpload = { ok: true, message: "no_images", uploaded: 0 };
  if (imagePaths.length > 0) {
    bodyUpload = await uploadBilibiliImagesByApi(page, imagePaths).catch((error) => ({
      ok: false,
      message: "bilibili_api_upload_failed",
      detail: String(error?.message || error)
    }));
    if (bodyUpload?.ok) {
      bodyUpload.inserted = Boolean(bodyUpload.inserted);
    } else {
      return {
        ok: false,
        message: bodyUpload.message || "bilibili_image_upload_path_not_stable",
        detail: bodyUpload.detail || "B站正文图片接口上传失败",
        editor: result
      };
    }
  }

  const coverResult = !skipCover && imagePaths.length > 0
    ? await uploadBilibiliNewCover(page, imagePaths[0]).catch((error) => ({
      ok: false,
      message: "bilibili_cover_upload_failed",
      detail: String(error?.message || error)
    }))
    : { ok: false, message: "no_images", detail: "no image paths provided" };

  if (!skipCover && imagePaths.length > 0 && !coverResult?.ok) {
    return {
      ok: false,
      ...bodyUpload,
      ...coverResult,
      editor: result,
      message: coverResult.message || "bilibili_cover_upload_failed"
    };
  }

  // 合并顺序很关键：bodyUpload / coverResult 都带 ok 字段，展开必须放在 ok 计算之前，
  // 否则 skipCover 场景会被 coverResult 的 ok:false（no_images）覆盖，误判成"正文图片未上传"。
  const merged = {
    ...bodyUpload,
    ...coverResult,
    coverInfo: coverResult?.coverInfo || coverResult?.cover || null,
    editor: result
  };
  return {
    ...merged,
    ok: skipCover ? true : (imagePaths.length === 0 ? true : Boolean(bodyUpload?.ok && coverResult?.ok)),
    message: skipCover ? "bilibili_new_editor_content_ready" : (coverResult?.ok ? "bilibili_new_editor_ready" : (coverResult.message || bodyUpload.message))
  };
}

async function ensureCustomCoverEnabledIfNeeded(page, context = {}) {
  const taskId = context.taskId || context.task_id || "?";
  const log = (msg) => console.log(`[bilibili][task:${taskId}] ${msg}`);

  log("entered_publish_settings");

  let state = await page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    if (!doc) return { ok: false, code: "no_bilibili_iframe" };
    let allItems = Array.from(doc.querySelectorAll(".form-item"));
    let coverItem = allItems.find((el) => /自定义封面/.test(el.textContent || ""));
    if (!coverItem) {
      const settingsToggle = Array.from(doc.querySelectorAll("button, [role='button'], div, span"))
        .find((el) => /^发布设置/.test((el.textContent || "").trim()) && el.getBoundingClientRect().width > 0);
      if (settingsToggle) {
        settingsToggle.click();
        return { ok: false, code: "expanded_settings" };
      }
      return { ok: false, code: "no_cover_setting" };
    }
    const isChecked = Boolean(coverItem.querySelector(
      ".vui_switch--switch.is-checked, .vui_switch--switch[aria-checked='true']"
    ));
    const switchEl = coverItem.querySelector(
      ".vui_switch--switch, .vui_switch-core, input[type='checkbox']"
    );
    return {
      ok: true,
      code: "custom_cover_switch_found",
      isChecked,
      hasSwitch: Boolean(switchEl)
    };
  });

  if (state?.code === "expanded_settings") {
    await sleep(800);
    state = await page.evaluateFunction(() => {
      const iframe = document.querySelector("iframe[src*='/york/read-editor']");
      const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
      if (!doc) return { ok: false, code: "no_bilibili_iframe" };
      const coverItem = Array.from(doc.querySelectorAll(".form-item")).find((el) => /自定义封面/.test(el.textContent || ""));
      if (!coverItem) return { ok: false, code: "no_cover_setting" };
      const isChecked = Boolean(coverItem.querySelector(".vui_switch--switch.is-checked, .vui_switch--switch[aria-checked='true']"));
      const switchEl = coverItem.querySelector(".vui_switch--switch, .vui_switch-core, input[type='checkbox']");
      return { ok: true, code: "custom_cover_switch_found", isChecked, hasSwitch: Boolean(switchEl) };
    });
  }

  if (!state.ok) {
    log(`custom_cover_switch_found=false code=${state.code}`);
    return { ok: false, status: "failed_cover_toggle", message: state.code || "no_cover_setting" };
  }

  log(`custom_cover_switch_found=true isChecked=${state.isChecked}`);

  if (state.isChecked) {
    log("custom_cover_switch_enabled=already");
    return { ok: true, status: "already_enabled", message: "已开启" };
  }

  if (!state.hasSwitch) {
    log("custom_cover_switch_found=false");
    return { ok: false, status: "failed_cover_toggle", message: "no_cover_switch" };
  }

  await page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    const coverItem = Array.from(doc.querySelectorAll(".form-item"))
      .find((el) => /自定义封面/.test(el.textContent || ""));
    const switchEl = coverItem.querySelector(".vui_switch--switch, .vui_switch-core, input[type='checkbox']");
    if (switchEl) switchEl.click();
  });
  await sleep(1500);

  const switchedOn = await page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    const coverItem = Array.from(doc.querySelectorAll(".form-item"))
      .find((el) => /自定义封面/.test(el.textContent || ""));
    return Boolean(coverItem.querySelector(
      ".vui_switch--switch.is-checked, .vui_switch--switch[aria-checked='true']"
    ));
  });

  if (!switchedOn) {
    log("custom_cover_switch_enabled=failed");
    return { ok: false, status: "failed_cover_toggle", message: "switch_did_not_toggle" };
  }

  log("custom_cover_switch_enabled=success");
  return { ok: true, status: "toggled_on", message: "已开启自定义封面" };
}

async function applyCoverAndVerify(page, imagePath, context = {}) {
  const taskId = context.taskId || context.task_id || "?";
  const log = (msg) => console.log(`[bilibili][task:${taskId}] ${msg}`);
  const httpBase = context.httpBase || context.controlHttp || "";
  const fallbackTarget = context.fallbackTarget || null;
  if (httpBase) {
    page = await reconnectTargetPage(httpBase, page, "member.bilibili.com", fallbackTarget);
  }

  if (!imagePath || !fs.existsSync(imagePath)) {
    log("cover_asset_missing");
    return { ok: false, status: "failed_cover_asset_missing", message: "封面文件不存在" };
  }

  const panelVisible = await page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    if (!doc) return false;
    const coverItem = Array.from(doc.querySelectorAll(".form-item"))
      .find((el) => /自定义封面/.test(el.textContent || ""));
    if (!coverItem) return false;
    const rect = coverItem.getBoundingClientRect();
    const style = doc.defaultView.getComputedStyle(coverItem);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  });

  if (!panelVisible) {
    log("cover_panel_visible=false");
    return { ok: false, status: "failed_cover_panel_not_visible", message: "封面区域不可见" };
  }

  log("cover_panel_visible=true");

  const apiResult = await uploadBilibiliCoverByApi(page, imagePath);
  if (apiResult?.ok) {
    page._bilibiliCoverInfo = apiResult.cover;
    log("cover_selected=api");
    await applyBilibiliCoverInNewEditor(page, apiResult.cover).catch(() => false);
    const applyState = await readBilibiliCoverState(page);
    const verified = await verifyBilibiliCoverApplied(page, apiResult.cover);
    log(`cover_verified=${verified}`);
    if (verified) {
      return {
        ok: true,
        status: "cover_verified",
        message: "封面已上传并验证通过",
        cover: apiResult.cover,
        coverInfo: apiResult.cover,
        coverState: applyState,
        via: "api"
      };
    }
    log("cover_api_uploaded_without_preview");
    return {
      ok: true,
      status: "cover_hook_ready",
      message: "封面已上传，页面未回显，将在发布请求中注入",
      cover: apiResult.cover,
      coverInfo: apiResult.cover,
      coverState: applyState,
      via: "api_hook"
    };
  }

  const pickerOpened = await openBilibiliCoverPicker(page);
  if (!pickerOpened) {
    log("cover_apply=failed");
    await page.screenshot(path.join(os.tmpdir(), `aigeo-bilibili-cover-failed-${Date.now()}.png`)).catch(() => undefined);
    return {
      ok: false,
      status: apiResult?.ok ? "failed_cover_verify" : "failed_cover_apply",
      message: apiResult?.ok ? "封面已上传但验证未通过" : (apiResult?.message || "bilibili_cover_input_not_found"),
      detail: apiResult?.detail || "B站封面上传失败",
      cover: apiResult?.cover || null,
      via: apiResult?.ok ? "api_unverified" : "api_failed"
    };
  }

  const inputResult = await tryUploadBilibiliCoverViaInput(page, imagePath, { log });
  if (inputResult?.ok) {
    return inputResult;
  }

  log("cover_apply=failed");
  await page.screenshot(path.join(os.tmpdir(), `aigeo-bilibili-cover-failed-${Date.now()}.png`)).catch(() => undefined);
  return {
    ok: false,
    status: apiResult?.ok ? "failed_cover_verify" : "failed_cover_apply",
    message: apiResult?.ok ? "封面已上传但验证未通过" : (apiResult?.message || inputResult?.message || "bilibili_cover_input_not_found"),
    detail: inputResult?.detail || apiResult?.detail || "B站封面上传失败",
    cover: apiResult?.cover || inputResult?.cover || null,
    coverState: inputResult?.coverState || null,
    via: apiResult?.ok ? "api_then_input_failed" : "api_failed"
  };
}

async function verifyBilibiliCoverApplied(page, coverInfo = null) {
  const state = await readBilibiliCoverState(page);
  if (!state?.ok) return false;

  const expectedUrl = normalizeBilibiliAssetURL(coverInfo?.url || "");
  if (expectedUrl && state.images.some((img) => normalizeBilibiliAssetURL(img.src) === expectedUrl)) {
    return true;
  }

  // Strong verification: must have a visible image with real dimensions
  const hasImage = state.imageCount > 0 && state.images.some((img) => img.width > 40 && img.height > 30);
  if (hasImage) return true;

  // Fallback: text mentions cover-related keywords
  const text = (state.text || "").toLowerCase();
  return /(?:已选择|已上传|已设置|更换|重新上传|cover)/.test(text);
}

async function uploadBilibiliNewCover(page, imagePath) {
  if (!imagePath || !fs.existsSync(imagePath)) {
    return { ok: false, message: "no_image", detail: "B站封面文件不存在" };
  }

  const prepared = await page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const frameRect = iframe?.getBoundingClientRect();
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    if (!doc || !frameRect) return { ok: false, message: "no_bilibili_iframe" };

    const coverItem = Array.from(doc.querySelectorAll(".form-item"))
      .find((el) => /自定义封面/.test(el.textContent || ""));
    if (!coverItem) return { ok: false, message: "no_cover_setting" };
    const isChecked = Boolean(coverItem.querySelector(".vui_switch--switch.is-checked, .vui_switch--switch[aria-checked='true']"));
    if (!isChecked) {
      const switchEl = coverItem.querySelector(".vui_switch--switch, .vui_switch-core, input[type='checkbox']");
      if (!switchEl) return { ok: false, message: "no_cover_switch" };
      switchEl.scrollIntoView({ block: "center", inline: "center" });
      const rect = switchEl.getBoundingClientRect();
      return {
        ok: true,
        needsSwitch: true,
        x: frameRect.x + rect.x + rect.width / 2,
        y: frameRect.y + rect.y + rect.height / 2
      };
    }
    return { ok: true, switched: true };
  });

  if (!prepared?.ok) return prepared || { ok: false, message: "bilibili_cover_prepare_failed" };
  if (prepared.needsSwitch) {
    await page.click(prepared.x, prepared.y);
    await sleep(1500);
  }

  const apiResult = await uploadBilibiliCoverByApi(page, imagePath);
  if (apiResult?.ok) {
    page._bilibiliCoverInfo = apiResult.cover;
    await applyBilibiliCoverInNewEditor(page, apiResult.cover).catch(() => false);
    const coverState = await readBilibiliCoverState(page);
    const verified = await verifyBilibiliCoverApplied(page, apiResult.cover);
    return {
      ok: true,
      message: verified ? "bilibili_cover_api_applied" : "bilibili_cover_api_ready_for_inject",
      cover: apiResult.cover,
      coverInfo: apiResult.cover,
      coverState,
      uploaded: 1,
      imagePath,
      via: verified ? "api" : "api_hook"
    };
  }

  const pickerOpened = await openBilibiliCoverPicker(page);
  const inputResult = pickerOpened
    ? await tryUploadBilibiliCoverViaInput(page, imagePath)
    : { ok: false, message: "bilibili_cover_input_not_found", detail: "B站封面文件输入框不可用" };
  if (inputResult?.ok) {
    return {
      ...inputResult,
      uploaded: 1,
      imagePath
    };
  }

  await page.screenshot(path.join(os.tmpdir(), `aigeo-bilibili-cover-failed-${Date.now()}.png`)).catch(() => undefined);
  return {
    ok: false,
    message: apiResult?.ok ? "bilibili_cover_uploaded_not_detected" : (inputResult?.message || "bilibili_cover_input_not_found"),
    detail: inputResult?.detail || apiResult?.detail || "B站封面上传失败，已禁止点击上传按钮触发系统文件选择框",
    cover: apiResult?.cover || null,
    inputResult,
    apiResult
  };
}

async function openBilibiliCoverPicker(page) {
  const opened = await page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    if (!doc) return false;
    const coverItem = Array.from(doc.querySelectorAll(".form-item"))
      .find((el) => /自定义封面/.test(el.textContent || ""));
    if (!coverItem) return false;
    const addBtn = Array.from(coverItem.querySelectorAll("span, div, a, button"))
      .find((el) => /添加封面/.test(el.textContent || ""));
    if (!addBtn) return false;
    addBtn.click();
    return true;
  }).catch(() => false);
  if (opened) {
    await sleep(2000);
  }
  return Boolean(opened);
}

async function tryUploadBilibiliCoverViaInput(page, imagePath, context = {}) {
  const log = typeof context.log === "function" ? context.log : null;
  const inputState = await findBilibiliIframeFileInput(page, "cover");
  if (!inputState?.ok || !inputState.selector) {
    return {
      ok: false,
      message: "bilibili_cover_input_not_found",
      detail: inputState?.message || "没有找到 B 站封面文件输入框",
      inputState
    };
  }

  try {
    await setFileInputFilesByExpression(
      page,
      `(() => {
        const direct = document.querySelector(${JSON.stringify(inputState.selector)});
        if (direct) return direct;
        const iframe = document.querySelector("iframe[src*='/york/read-editor']");
        const doc = iframe && (iframe.contentDocument || iframe.contentWindow?.document);
        return doc ? doc.querySelector(${JSON.stringify(inputState.selector)}) : null;
      })()`,
      [imagePath]
    );
    await sleep(6000);
    await confirmBilibiliCoverCrop(page);
    const coverState = await readBilibiliCoverState(page);
    const verified = coverState?.ok ? await verifyBilibiliCoverApplied(page, coverState.coverInfo || null) : false;
    if (log) log(`cover_verified=${verified}`);
    if (!verified) {
      return {
        ok: false,
        message: "bilibili_cover_uploaded_not_detected",
        detail: "文件输入框已选择封面，但页面未识别到已应用的封面",
        coverState,
        inputState
      };
    }
    if (log) log("cover_selected=input");
    return {
      ok: true,
      status: "cover_verified",
      message: "封面已上传并验证",
      coverInfo: coverState.coverInfo || null,
      cover: coverState,
      coverState,
      inputState,
      via: "input"
    };
  } catch (error) {
    if (log) log(`cover_input_failed=${error.message}`);
    return {
      ok: false,
      message: "bilibili_cover_input_failed",
      detail: String(error?.message || error),
      inputState: {
        ...inputState,
        inputError: String(error?.message || error)
      }
    };
  }
}

async function findBilibiliIframeFileInput(page, role = "cover") {
  const token = `bilibili-${role}-${Date.now()}`;
  return page.evaluateFunction((uploadToken, targetRole) => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    if (!doc) return { ok: false, message: "no_bilibili_iframe" };
    const inputs = Array.from(doc.querySelectorAll("input[type='file']"))
      .filter((input) => /jpg|jpeg|png|gif|webp|image|\*/i.test(input.getAttribute("accept") || ""));
    const input = inputs[inputs.length - 1] || inputs[0];
    if (!input) return { ok: false, message: targetRole === "body" ? "bilibili_body_input_not_found" : "bilibili_cover_input_not_found" };
    input.setAttribute("data-aigeo-upload-token", uploadToken);
    return {
      ok: true,
      selector: `input[type="file"][data-aigeo-upload-token="${uploadToken}"]`
    };
  }, token, role);
}

async function readBilibiliCoverState(page) {
  return page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    const coverItem = Array.from(doc?.querySelectorAll(".form-item") || [])
      .find((el) => /自定义封面/.test(el.textContent || ""));
    const images = Array.from(coverItem?.querySelectorAll("img") || []).map((img) => {
      const rect = img.getBoundingClientRect();
      return { src: img.src || "", width: rect.width, height: rect.height };
    }).filter((img) => img.width > 40 && img.height > 30);
    const text = (coverItem?.innerText || "").replace(/\s+/g, " ").slice(0, 600);
    const primary = images[0] || null;
    return {
      ok: images.length > 0 || /更换|重新上传|裁剪|封面/.test(text),
      imageCount: images.length,
      images,
      text,
      coverInfo: primary?.src ? { url: primary.src } : null
    };
  });
}

async function confirmBilibiliCoverCrop(page) {
  const cropConfirm = await page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const frameRect = iframe?.getBoundingClientRect();
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    if (!doc || !frameRect) return { ok: false };
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = doc.defaultView.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const button = Array.from(doc.querySelectorAll("button, [role='button'], div, span"))
      .filter((el) => visible(el) && (el.textContent || "").replace(/\s+/g, "") === "确定")
      .sort((a, b) => {
        const ar = a.getBoundingClientRect();
        const br = b.getBoundingClientRect();
        return (br.width * br.height) - (ar.width * ar.height);
      })[0];
    if (!button) return { ok: false };
    button.scrollIntoView({ block: "center", inline: "center" });
    const rect = button.getBoundingClientRect();
    return {
      ok: true,
      x: frameRect.x + rect.x + rect.width / 2,
      y: frameRect.y + rect.y + rect.height / 2
    };
  }).catch(() => ({ ok: false }));
  if (cropConfirm?.ok) {
    await page.click(cropConfirm.x, cropConfirm.y);
    await sleep(5000);
  }
  return cropConfirm;
}

async function uploadBilibiliCoverByApi() {
  return {ok:false,message:'native_upload_required',detail:'仅通过 Easy WebBridge 原生文件控件上传封面'};
}

async function applyBilibiliCoverInNewEditor(page, coverInfo) {
  if (!coverInfo?.url) return false;
  const result = await page.evaluateFunction((cover) => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document;
    if (!doc) return { ok: false, message: "no_bilibili_iframe" };
    const coverItem = Array.from(doc.querySelectorAll(".form-item"))
      .find((el) => /自定义封面/.test(el.textContent || ""));
    if (!coverItem) return { ok: false, message: "no_cover_setting" };
    let container = coverItem.querySelector("[data-aigeo-cover-preview]");
    if (!container) {
      container = coverItem.querySelector(".select-cover, .cover-preview, [class*='cover']");
    }
    if (!container) {
      container = doc.createElement("div");
      container.setAttribute("data-aigeo-cover-preview", "1");
      container.style.marginTop = "12px";
      container.style.maxWidth = "240px";
      coverItem.appendChild(container);
    }
    let img = container.querySelector("img");
    if (!img) {
      img = doc.createElement("img");
      img.alt = "自定义封面";
      img.style.display = "block";
      img.style.width = "160px";
      img.style.height = "90px";
      img.style.objectFit = "cover";
      img.style.borderRadius = "6px";
      container.appendChild(img);
    }
    img.src = cover.url;
    img.width = Number(cover.width || 160) || 160;
    img.height = Number(cover.height || 90) || 90;
    img.dispatchEvent(new Event("load", { bubbles: true }));
    coverItem.dispatchEvent(new Event("input", { bubbles: true }));
    coverItem.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, hasImage: true };
  }, coverInfo);
  return Boolean(result?.ok);
}

async function setFileInputFilesByExpression(page, expression, files) {
  await page.send("DOM.enable").catch(() => undefined);
  await page.send("Runtime.enable").catch(() => undefined);
  const iframeInfo = await page.send("Page.getFrameTree").catch(() => ({}));
  const frames = flattenFrameTree(iframeInfo.frameTree);
  const bilibiliFrame = frames.find((frame) => /\/york\/read-editor/.test(frame.url || ""));
  if (bilibiliFrame?.id) {
    const isolated = await page.send("Page.createIsolatedWorld", {
      frameId: bilibiliFrame.id,
      worldName: `aigeo-upload-${Date.now()}`,
      grantUniveralAccess: true
    }).catch(() => ({}));
    if (isolated.executionContextId) {
      const frameInput = await page.send("Runtime.evaluate", {
        expression: `document.querySelector("input[type='file'][accept*='jpg'], input[type='file'][accept*='jpeg'], input[type='file'][accept*='png'], input[type='file']")`,
        awaitPromise: true,
        returnByValue: false,
        userGesture: true,
        contextId: isolated.executionContextId
      });
      const frameObjectId = frameInput.result?.subtype === "null" ? "" : frameInput.result?.objectId;
      if (frameObjectId) {
        await page.send("DOM.setFileInputFiles", {
          objectId: frameObjectId,
          files
        });
        return;
      }
    }
  }
  let contextId = 0;
  if (bilibiliFrame?.id) {
    const contextEvent = page.events.find((event) => (
      event.method === "Runtime.executionContextCreated"
      && event.params?.context?.auxData?.frameId === bilibiliFrame.id
    ));
    contextId = contextEvent?.params?.context?.id || 0;
  }
  const runtime = await page.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: false,
    userGesture: true,
    ...(contextId ? { contextId } : {})
  });
  let objectId = runtime.result?.objectId;
  if ((!objectId || runtime.result?.subtype === "null") && bilibiliFrame?.id) {
    const isolated = await page.send("Page.createIsolatedWorld", {
      frameId: bilibiliFrame.id,
      worldName: `aigeo-upload-${Date.now()}`,
      grantUniveralAccess: true
    }).catch(() => ({}));
    const fallback = await page.send("Runtime.evaluate", {
      expression: `document.querySelector("input[type='file'][accept*='jpg'], input[type='file'][accept*='png'], input[type='file']")`,
      awaitPromise: true,
      returnByValue: false,
      userGesture: true,
      ...(isolated.executionContextId ? { contextId: isolated.executionContextId } : {})
    });
    objectId = fallback.result?.subtype === "null" ? "" : fallback.result?.objectId;
  }
  if (!objectId) {
    throw new Error("没有找到图片上传入口");
  }
  const node = await page.send("DOM.requestNode", { objectId });
  if (!node.nodeId) throw new Error("没有找到图片上传入口");
  await page.send("DOM.setFileInputFiles", {
    nodeId: node.nodeId,
    files
  });
}

function flattenFrameTree(node, result = []) {
  if (!node) return result;
  if (node.frame) result.push(node.frame);
  for (const child of node.childFrames || []) flattenFrameTree(child, result);
  return result;
}

async function uploadBilibiliImagesByApi(page, imagePaths) {
  const files = imagePaths.filter((file) => fs.existsSync(file)).slice(0, 6);
  if (files.length === 0) return { ok: false, message: "no_images", detail: "no existing image files" };

  const result = await uploadBilibiliBodyImagesViaInput(page, files);
  if (result?.ok && !result.inserted) {
    const inserted = await insertBilibiliUploadedImages(page, result.uploads || []).catch(() => false);
    result.inserted = inserted;
  }

  return {
    ...result,
    inserted: Boolean(result?.inserted),
    detail: result?.ok
      ? (result.inserted
        ? "B站正文图片已通过原生文件控件上传并插入正文。"
        : "B站正文图片已上传，可用于封面或后续注入。")
      : (result?.detail || "B站正文图片原生上传失败")
  };
}

async function pasteImageIntoBilibiliEditor(page, filePath) {
  const bytes = fs.readFileSync(filePath);
  const encoded = bytes.toString("base64");
  const ext = path.extname(filePath).toLowerCase();
  const mime = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" }[ext] || "image/png";
  const key = "__aigeo_bili_img_" + Date.now();
  try {
    await page.evaluateFunction((k) => { window[k] = ""; }, key);
    for (let i = 0; i < encoded.length; i += 196608) {
      await page.evaluateFunction(({ k, chunk }) => { window[k] += chunk; }, { k: key, chunk: encoded.slice(i, i + 196608) });
    }
    return await page.evaluateFunction(async ({ k, name, type }) => {
      const iframe = document.querySelector("iframe[src*='/york/read-editor']");
      const doc = iframe?.contentDocument || iframe?.contentWindow?.document || document;
      const win = iframe?.contentWindow || window;
      const editor = doc.querySelector(".tiptap.ProseMirror[contenteditable='true'], .ProseMirror[contenteditable='true'], .ql-editor[contenteditable='true']");
      if (!editor) return { ok: false, message: "no_editor" };
      const raw = atob(window[k] || "");
      const arr = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
      const file = new win.File([arr], name, { type });
      const dt = new win.DataTransfer();
      dt.items.add(file);
      editor.focus();
      const sel = doc.getSelection();
      const range = doc.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      sel?.removeAllRanges();
      sel?.addRange(range);
      const pasteEvt = new win.ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
      editor.dispatchEvent(pasteEvt);
      return { ok: true, mode: "paste" };
    }, { k: key, name: path.basename(filePath), type: mime });
  } finally {
    await page.evaluateFunction((k) => { delete window[k]; }, key).catch(() => undefined);
  }
}

async function uploadBilibiliBodyImagesViaInput(page, files) {
  const readEditorImages = () => page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document || document;
    const editor = doc.querySelector(".tiptap.ProseMirror[contenteditable='true'], .ProseMirror[contenteditable='true'], .ql-editor[contenteditable='true']");
    const imgs = Array.from(editor?.querySelectorAll("img") || []).map((img) => ({
      src: img.currentSrc || img.src || "",
      loaded: Boolean(img.complete && img.naturalWidth > 0)
    }));
    return { hasEditor: Boolean(editor), imgs };
  });

  const before = await readEditorImages().catch(() => ({ hasEditor: false, imgs: [] }));
  const beforeSrcs = new Set(before.imgs.map((img) => img.src));
  let inputState = await findBilibiliIframeFileInput(page, "body").catch(() => ({ ok: false }));
  if (!inputState?.ok) {
    await page.evaluateFunction(() => {
      const iframe = document.querySelector("iframe[src*='/york/read-editor']");
      const doc = iframe?.contentDocument || iframe?.contentWindow?.document || document;
      const btn = Array.from(doc.querySelectorAll("button, [role='button'], [title*='图片'], [aria-label*='图片'], .toolbar-item"))
        .find((el) => /图片|上传图片/.test(`${el.getAttribute("title") || ""} ${el.getAttribute("aria-label") || ""} ${el.textContent || ""}`));
      if (btn) btn.click();
    }).catch(() => undefined);
    await sleep(1500);
    inputState = await findBilibiliIframeFileInput(page, "body").catch(() => ({ ok: false }));
  }
  const usePasteFallback = !inputState?.ok || !inputState.selector;

  const uploads = [];
  for (const file of files) {
    try {
      if (usePasteFallback) {
        const pasted = await pasteImageIntoBilibiliEditor(page, file);
        if (!pasted?.ok) {
          return { ok: false, message: "bilibili_body_input_not_found", detail: inputState?.message || pasted?.message || "未找到B站正文图片文件输入框", uploads };
        }
      } else {
        await setFileInputFilesByExpression(
          page,
          `(() => {
            const direct = document.querySelector(${JSON.stringify(inputState.selector)});
            if (direct) return direct;
            const iframe = document.querySelector("iframe[src*='/york/read-editor']");
            const doc = iframe && (iframe.contentDocument || iframe.contentWindow?.document);
            return doc ? doc.querySelector(${JSON.stringify(inputState.selector)}) : null;
          })()`,
          [file]
        );
      }
    } catch (error) {
      return { ok: false, message: "bilibili_body_upload_attach_failed", detail: String(error?.message || error), uploads };
    }
    const deadline = Date.now() + 20000;
    let added = null;
    while (Date.now() < deadline) {
      const current = await readEditorImages().catch(() => ({ imgs: [] }));
      added = (current.imgs || []).find((img) => img.src && !beforeSrcs.has(img.src) && img.loaded);
      if (added) break;
      await sleep(500);
    }
    if (!added) {
      return { ok: false, message: usePasteFallback ? "bilibili_body_input_not_found" : "bilibili_body_image_not_inserted", detail: "已尝试插入图片但20秒内未检测到B站正文新图片加载", uploads };
    }
    beforeSrcs.add(added.src);
    uploads.push({ url: added.src });
  }
  return { ok: true, uploaded: uploads.length, uploads, inserted: true, via: usePasteFallback ? "native_paste" : "native_input" };
}

async function insertBilibiliUploadedImages(page, uploads) {
  const urls = uploads
    .filter((item) => item?.ok && item.url)
    .map((item) => String(item.url).replace(/^http:\/\//i, "https://"));
  if (urls.length === 0) return false;
  const result = await page.evaluateFunction((imageUrls) => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document || document;
    const editor = doc.querySelector(".tiptap.ProseMirror.eva3-editor[contenteditable='true'], .ProseMirror[contenteditable='true'], .ql-editor[contenteditable='true'], [contenteditable='true'].ql-editor");
    if (!editor) return { ok: false, message: "bilibili_editor_not_found" };
    editor.focus();
    Array.from(editor.querySelectorAll("p")).forEach((p) => {
      if (/^配图：/.test((p.textContent || "").trim())) p.remove();
    });
    const selection = doc.getSelection();
    const range = doc.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection?.removeAllRanges();
    selection?.addRange(range);
    let inserted = 0;
    imageUrls.forEach((url) => {
      const html = `<p data-eva3-scoped=""><img src="${url}" alt="配图" style="max-width:100%;display:block;" /></p>`;
      if (doc.queryCommandSupported?.("insertHTML")) {
        doc.execCommand("insertHTML", false, html);
      } else {
        const temp = doc.createElement("div");
        temp.innerHTML = html;
        while (temp.firstChild) editor.appendChild(temp.firstChild);
      }
      inserted += 1;
    });
    editor.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, inputType: "insertFromPaste", data: "" }));
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: "" }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    return {
      ok: editor.querySelectorAll("img[src]").length >= imageUrls.length,
      imageCount: editor.querySelectorAll("img[src]").length,
      inserted
    };
  }, urls);
  return Boolean(result?.ok);
}

async function submitBilibili(page, expectedTitle, evidenceDir, coverInfo = null, beforeSubmit) {
  const cover = coverInfo || page._bilibiliCoverInfo || null;
  if (cover?.url) {
    // The native editor owns cover persistence; publication requests are never rewritten.
  }
  const quota = await checkBilibiliPublishQuota(page).catch((error) => ({ allowed: false, message: error.message }));
  if (quota && quota.allowed === false) {
    return { success: false, publishURL: "", message: quota.message || "B站发布前检查未通过", quota };
  }
  if (typeof page.ensureNetworkCapture === "function") await page.ensureNetworkCapture().catch(() => undefined);
  const eventStart = page.events.length;
  const buttonPosition = await page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const frameRect = iframe?.getBoundingClientRect();
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document || document;
    const controls = Array.from(doc.querySelectorAll("button, [role='button'], .e-submit-btn, .e-submit-post, .e-submit-ctnr div"));
    const button = controls.find((item) => {
      const text = (item.textContent || "").replace(/\s+/g, "").trim();
      const className = String(item.className || "");
      return /^(发布文章|发布)$/.test(text) && /e-submit-post|e-submit-btn|submit|button|blue/i.test(className || text);
    }) || controls.find((item) => /^(发布文章|发布)$/.test((item.textContent || "").replace(/\s+/g, "").trim()));
    if (!button) return { ok: false };
    button.scrollIntoView({ block: "center", inline: "center" });
    const rect = button.getBoundingClientRect();
    const offsetX = frameRect && doc !== document ? frameRect.x : 0;
    const offsetY = frameRect && doc !== document ? frameRect.y : 0;
    return {
      ok: true,
      x: offsetX + rect.x + rect.width / 2,
      y: offsetY + rect.y + rect.height / 2,
      text: (button.textContent || "").trim(),
      className: String(button.className || "")
    };
  });
  if (!buttonPosition?.ok) throw new Error("没有找到 B站发布按钮");
  await beforeSubmit?.();
  await page.click(buttonPosition.x, buttonPosition.y);
  const receiptStartedAt = Date.now();
  const receiptBudgetMs = 9000;
  const apiResult = await waitBilibiliCreateOpusResponse(page, eventStart, 8000).catch((error) => ({ ok: false, message: error.message }));
  if (!apiResult?.ok) {
    const remaining = receiptBudgetMs - (Date.now() - receiptStartedAt);
    const modalSuccess = remaining > 0
      ? await detectBilibiliSubmitSuccess(page, remaining).catch(() => ({ success: false }))
      : { success: false };
    if (modalSuccess?.success) {
      return {
        success: true,
        status: "submitted",
        message: "B站原生页面已确认提交，作品编号待异步回执核验",
        apiResult,
        modalSuccess,
      };
    }
    return pendingSubmissionReceipt("B站", "8秒内未捕获到发布接口回执");
  }
  if (apiResult.code !== 0) {
    return { success: false, publishURL: "", message: apiResult.message || apiResult.msg || `B站发布接口返回异常: ${apiResult.code}`, apiResult };
  }
  return {
    success: true,
    status: "submitted",
    ...(apiResult.raw?.data?.dyn_id ? { platform_article_id: String(apiResult.raw.data.dyn_id) } : {}),
    ...(apiResult.raw?.data?.rid ? { platform_item_id: String(apiResult.raw.data.rid) } : {}),
    message: "B站发布接口已确认接收，公开链接与状态待异步核验",
    apiResult: { ok: true, code: apiResult.code, httpStatus: apiResult.httpStatus }
  };
}

async function detectBilibiliSubmitSuccess(page, timeoutMs = 1000) {
  return evaluateFunctionWithTimeout(page, () => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document || document;
    const text = (doc.body?.innerText || document.body?.innerText || "").replace(/\s+/g, " ");
    return {
      success: /你的专栏已提交成功|提交成功|发布成功/.test(text),
      text: text.slice(0, 800)
    };
  }, [], timeoutMs);
}

async function clickBilibiliSuccessViewButton(page) {
  const button = await page.evaluateFunction(() => {
    const iframe = document.querySelector("iframe[src*='/york/read-editor']");
    const frameRect = iframe?.getBoundingClientRect();
    const doc = iframe?.contentDocument || iframe?.contentWindow?.document || document;
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = doc.defaultView.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const item = Array.from(doc.querySelectorAll("button, [role='button'], div, span"))
      .find((el) => visible(el) && /点击查看|查看/.test((el.textContent || "").replace(/\s+/g, "")));
    if (!item) return { ok: false };
    item.scrollIntoView({ block: "center", inline: "center" });
    const rect = item.getBoundingClientRect();
    const offsetX = frameRect && doc !== document ? frameRect.x : 0;
    const offsetY = frameRect && doc !== document ? frameRect.y : 0;
    return { ok: true, x: offsetX + rect.x + rect.width / 2, y: offsetY + rect.y + rect.height / 2 };
  });
  if (!button?.ok) return false;
  await page.click(button.x, button.y);
  return true;
}

async function checkBilibiliPublishQuota(page) {
  return page.evaluateFunction(async () => {
    const csrf = (document.cookie.match(/(?:^|; )bili_jct=([^;]+)/) || [])[1] || "";
    if (!csrf) return { allowed: false, message: "缺少 bili_jct cookie，B站登录态不可用于发布" };
    const response = await fetch(`https://api.bilibili.com/x/dynamic/feed/create/opus_init_check?csrf=${encodeURIComponent(csrf)}`, {
      credentials: "include"
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      return { allowed: false, message: `B站发布前检查响应不是 JSON: ${text.slice(0, 200)}` };
    }
    if (json.code !== 0) {
      return { allowed: false, code: json.code, message: json.message || json.msg || `B站发布前检查失败: ${json.code}`, raw: json };
    }
    const verify = json.data?.verify || {};
    const exceeded = Number(verify.post_count_exceeded?.result || 0) === 1;
    const quotaTip = json.data?.top_tips?.text || "";
    if (exceeded) return { allowed: false, message: quotaTip || "B站当日投稿数量已达上限，明天再提交", raw: json };
    return { allowed: true, message: quotaTip, raw: json };
  });
}

async function waitBilibiliCreateOpusResponse(page, eventStart, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const events = page.events.slice(eventStart).filter((event) => {
      const url = event.params?.response?.url || "";
      return event.method === "Network.responseReceived" && /\/x\/dynamic\/feed\/create\/opus/.test(url);
    });
    const event = events[events.length - 1];
    if (event) {
      const requestId = event.params?.requestId;
      let body = null;
      if (requestId) {
        const remainingMs = Math.max(1, timeoutMs - (Date.now() - started));
        body = await page.send("Network.getResponseBody", { requestId }, remainingMs).catch(() => null);
      }
      let json = null;
      try {
        json = JSON.parse(body?.body || "{}");
      } catch {}
      return {
        ok: event.params?.response?.status >= 200 && event.params?.response?.status < 300,
        httpStatus: event.params?.response?.status,
        url: event.params?.response?.url,
        code: json?.code,
        message: json?.message || json?.msg || "",
        raw: json
      };
    }
    await sleep(Math.min(500, Math.max(1, timeoutMs - (Date.now() - started))));
  }
  return { ok: false, message: "未捕获到 B站 /x/dynamic/feed/create/opus 发布接口响应，页面仍停留在编辑器" };
}

async function confirmBilibiliPublish(page) {
  const button = await page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const controls = Array.from(document.querySelectorAll("button, [role='button'], div, span"))
      .filter((el) => visible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true")
      .map((el) => ({ el, text: (el.textContent || "").replace(/\s+/g, ""), className: String(el.className || "") }));
    const item = controls.find((entry) => /^(确认发布|发布|确定|确认)$/.test(entry.text) && !/取消|草稿/.test(entry.text));
    if (!item) return { ok: false };
    item.el.scrollIntoView({ block: "center", inline: "center" });
    const rect = item.el.getBoundingClientRect();
    return { ok: true, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, text: item.text };
  });
  if (!button?.ok) return false;
  await page.click(button.x, button.y);
  return true;
}

async function verifyBilibiliPublished(page, expectedTitle) {
  const normalize = (value) => String(value || "").replace(/\s+/g, "").toLowerCase();
  const expected = normalize(expectedTitle);
  await page.evaluateFunction(() => {
    location.href = "https://member.bilibili.com/opus/management/opus";
  }).catch(() => undefined);
  await sleep(5000);
  const result = await page.evaluateFunction((target) => {
    const normalizeText = (value) => String(value || "").replace(/\s+/g, "").toLowerCase();
    const body = document.body?.innerText || "";
    const matched = normalizeText(body).includes(target);
    const links = Array.from(document.querySelectorAll("a[href]")).map((item) => ({ text: item.textContent || "", href: item.href || "" }));
    const link = links.find((item) => normalizeText(item.text).includes(target) && /bilibili\.com\/(?:read\/|opus\/)/.test(item.href))
      || links.find((item) => /bilibili\.com\/(?:read\/|opus\/)/.test(item.href));
    const hasDefaultCoverNearTitle = matched && /图文管理|默认|专栏/.test(body);
    return {
      success: matched,
      publishURL: link?.href || "",
      matchedTitle: matched,
      message: matched ? "B站图文管理列表已匹配到目标标题" : "B站图文管理列表未匹配到目标标题",
      hasDefaultCoverNearTitle,
      body: body.replace(/\s+/g, " ").slice(0, 1200)
    };
  }, expected);
  if (result?.success && result.publishURL) {
    return { success: true, publishURL: result.publishURL, message: result.message, verification: result };
  }

  // The management page renders a paginated list, while this endpoint returns
  // the canonical dyn_id/rid needed for a public article URL.
  const apiResult = await page.evaluateFunction(async (target) => {
    const endpoint = "https://api.bilibili.com/x/polymer/web-dynamic/v1/opus/creationlist?ps=10&pn=1&classification_type=0&creation_type=0&web_location=333.1374";
    try {
      const response = await fetch(endpoint, { credentials: "include" });
      const json = await response.json();
      const items = json?.data?.items || [];
      const normalizeText = (value) => String(value || "").replace(/\s+/g, "").toLowerCase();
      const item = items.find((entry) => normalizeText(entry?.title).includes(target));
      if (!item) return { success: false, code: json?.code, total: json?.data?.total || "", itemCount: items.length };
      const dynId = String(item.dyn_id || "").trim();
      const rid = String(item.rid || "").trim();
      return {
        success: Boolean(dynId || rid),
        title: item.title || "",
        dynId,
        rid,
        publishURL: dynId ? `https://www.bilibili.com/opus/${dynId}` : (rid ? `https://www.bilibili.com/read/cv${rid}` : ""),
        legacyURL: rid ? `https://www.bilibili.com/read/cv${rid}` : "",
        pubTime: item.pub_time || "",
        stat: item.stat || {}
      };
    } catch (error) {
      return { success: false, message: error.message };
    }
  }, expected);
  if (apiResult?.success && apiResult.publishURL) {
    return {
      success: true,
      publishURL: apiResult.publishURL,
      message: `B站图文管理接口已匹配到目标标题${apiResult.pubTime ? `（${apiResult.pubTime}）` : ""}`,
      verification: { ...result, api: apiResult }
    };
  }
  return {
    success: false,
    publishURL: "",
    message: result?.message || apiResult?.message || "B站未匹配到目标图文",
    verification: { ...result, api: apiResult }
  };
}

function normalizeBilibiliAssetURL(url) {
  return String(url || "").replace(/^http:\/\//i, "https://").trim();
}

const uploadBilibiliImageFilesByApi = uploadBilibiliBodyImagesViaInput;

module.exports = {fillBilibiliEditor, isBilibiliNewEditor, isBilibiliNewEditorReady, openBilibiliNewEditor, fillBilibiliNewEditor, ensureCustomCoverEnabledIfNeeded, applyCoverAndVerify, verifyBilibiliCoverApplied, uploadBilibiliNewCover, openBilibiliCoverPicker, tryUploadBilibiliCoverViaInput, findBilibiliIframeFileInput, readBilibiliCoverState, confirmBilibiliCoverCrop, uploadBilibiliCoverByApi, applyBilibiliCoverInNewEditor, setFileInputFilesByExpression, flattenFrameTree, uploadBilibiliImagesByApi, uploadBilibiliImageFilesByApi, uploadBilibiliBodyImagesViaInput, insertBilibiliUploadedImages, submitBilibili, detectBilibiliSubmitSuccess, clickBilibiliSuccessViewButton, checkBilibiliPublishQuota, waitBilibiliCreateOpusResponse, confirmBilibiliPublish, verifyBilibiliPublished, normalizeBilibiliAssetURL};
