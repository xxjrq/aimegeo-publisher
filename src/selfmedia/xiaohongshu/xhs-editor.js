'use strict';

const path = require('path');
const { clickXhsSubmitOnce } = require('./xhs-submit-button');
const { readXhsEditorMode } = require('./xiaohongshu-workflow');
const { sleep, clickVisibleText, evaluateFunctionWithTimeout, pendingSubmissionReceipt } = require('../shared/publish-utils');

async function readXiaohongshuProfile(page) {
  return page.evaluateFunction(async () => {
    function pick(selectors, reader) {
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el) continue;
        const value = typeof reader === "function"
          ? reader(el)
          : (el.getAttribute("content") || el.getAttribute("href") || el.getAttribute("src") || el.textContent || "");
        const text = String(value || "").trim();
        if (text) return text;
      }
      return "";
    }
    function absoluteURL(value) {
      const text = String(value || "").trim();
      if (!text) return "";
      if (/^https?:\/\//i.test(text)) return text;
      if (text.startsWith("/")) return `${location.origin}${text}`;
      return text;
    }
    let userId = "";
    let username = "";
    let nickname = "";
    let avatarURL = "";
    try {
      const response = await fetch("https://creator.xiaohongshu.com/api/galaxy/user/info", { credentials: "include" });
      const data = await response.json();
      if (data.success && data.data) {
        userId = String(data.data.userId || "");
        username = String(data.data.redId || "");
        nickname = String(data.data.userName || "");
        avatarURL = absoluteURL(data.data.userAvatar || "");
      }
    } catch {}
    if (!userId) {
      try {
        const stored = JSON.parse(localStorage.getItem("USER_INFO_FOR_BIZ") || "{}");
        userId = stored.userId || "";
        username = stored.redId || "";
        nickname = stored.userName || nickname;
        avatarURL = stored.userAvatar || avatarURL;
      } catch {}
    }
    nickname = nickname || pick([".user-name", ".name", "[class*='userName']", "[class*='nickname']"]);
    avatarURL = avatarURL || pick(["img[class*='avatar']", "[class*='avatar'] img"], (el) => el.currentSrc || el.getAttribute("src"));
    userId = userId || (location.pathname.match(/user\/profile\/([^/?#]+)/) || [])[1] || "";
    return {
      success: Boolean(userId || username || nickname),
      userId, username, nickname, avatar_url: avatarURL
    };
  });
}

async function switchToLongArticleEditor(page, options = {}) {
  const readMode = options.readMode || (() => readXhsEditorMode(page));
  const clickText = options.clickText || clickVisibleText;
  const wait = options.wait || sleep, now = options.now || Date.now;
  const ready = value => value?.mode === 'long_article' && value.ready === true;
  const alreadyReady = await readMode();
  if (ready(alreadyReady)) {
    return {clicked: true, mode: 'long_article', alreadyReady: true, capabilities: alreadyReady, message: ''};
  }
  const controlOptions = {waitForControlMs: options.timeoutMs ?? 10000, waitMs: 0, wait, now};
  const switchResult = await clickText(page, "写长文", {...controlOptions, classPattern: "creator-tab", domSelector: ".creator-tab"});
  if (!switchResult.clicked) return {...switchResult, phase: 'long_article_tab'};
  const createResult = await clickText(page, "新的创作", {...controlOptions, classPattern: "button|btn|new", domSelector: "button.new-btn"});
  let capabilities = null, observations = 0;
  if (createResult.clicked) {
    const deadline = now() + (options.timeoutMs ?? 10000);
    for (;;) {
      if (page.abortSignal?.aborted) throw page.abortSignal.reason || new Error('任务已取消');
      capabilities = await readMode();observations++;
      if (ready(capabilities) || now() >= deadline) break;
      await wait(Math.min(250, Math.max(1, deadline - now())));
    }
  }
  return {clicked: Boolean(createResult.clicked && ready(capabilities)),
    mode: 'long_article', switchResult, createResult, capabilities, observations,
    phase: createResult.clicked ? 'native_editor_mount' : 'new_creation_control',
    message: ready(capabilities) ? '' : createResult.message || '原生长文编辑器身份未确认'};
}

async function fillXiaohongshuEditor(page, title, content, imagePaths) {
  const switchResult = await switchToLongArticleEditor(page);
  if (!switchResult.clicked) {
    return { ok: false, message: `切换到写长文编辑器失败: ${switchResult.message || "unknown"}`, switchResult };
  }
  await sleep(2000);
  const nativeCapabilities = await readXhsEditorMode(page);
  if (nativeCapabilities.mode !== 'long_article' || !nativeCapabilities.ready || !nativeCapabilities.titleLimit
    || [...title].length > nativeCapabilities.titleLimit) return {ok: false, message: '原生长文标题限制未通过；保留完整源题，需显式审定平台短标题', nativeCapabilities};

  const titlePosition = await page.evaluateFunction(() => {
    function pick(selectors) {
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (el) return el;
      }
      return null;
    }
    function visiblePosition(el) {
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      if (rect.width <= 0 || rect.height <= 0 || style.display === "none" || style.visibility === "hidden") return null;
      return { ok: true, x: rect.x + Math.min(24, rect.width / 2), y: rect.y + Math.min(20, rect.height / 2) };
    }
    const titleInput = pick([
      "textarea[placeholder*='输入标题']", "input[placeholder*='添加标题']",
      "input[placeholder*='请输入标题']", "input[placeholder*='标题']",
      "input[placeholder*='填写标题']", "input[name='title']",
      "[data-testid='note-title']", ".note-title input", ".title-input input",
      "input[class*='title']", "[contenteditable='true'][placeholder*='标题']"
    ]);
    return visiblePosition(titleInput) || { ok: false, message: "没有找到标题输入框" };
  });
  if (!titlePosition?.ok) {
    return { ok: false, changed: { title: false, content: false }, message: titlePosition?.message || "没有找到标题输入框", switchResult };
  }
  await page.click(titlePosition.x, titlePosition.y);
  await page.pressKey("A", { modifiers: 2 }).catch(() => undefined);
  await page.pressKey("Backspace").catch(() => undefined);
  await page.insertText(title);

  const contentPosition = await page.evaluateFunction(() => {
    function pick(selectors) {
      for (const selector of selectors) {
        const items = Array.from(document.querySelectorAll(selector));
        for (const el of items) {
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          if (rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden") {
            return { ok: true, x: rect.x + Math.min(24, rect.width / 2), y: rect.y + Math.min(24, rect.height / 2), selector };
          }
        }
      }
      return null;
    }
    return pick([
      ".ProseMirror[contenteditable='true']",
      "[contenteditable='true'][data-placeholder*='正文']", "[contenteditable='true'][data-placeholder*='输入正文']",
      "textarea[placeholder*='正文']", "textarea[placeholder*='输入正文']",
      "textarea[name='content']", "[data-testid='note-content']", ".note-content textarea",
      "[contenteditable='true'].editor-content", ".editor-textarea textarea", "textarea[class*='content']"
    ]) || { ok: false, message: "没有找到正文编辑器" };
  });
  if (!contentPosition?.ok) {
    return { ok: false, changed: { title: true, content: false }, message: contentPosition?.message || "没有找到正文编辑器", switchResult };
  }
  await page.click(contentPosition.x, contentPosition.y);
  await page.pressKey("A", { modifiers: 2 }).catch(() => undefined);
  await page.pressKey("Backspace").catch(() => undefined);
  await page.insertText(content);

  const readback = await page.evaluateFunction((expected) => {
    const titleInput = document.querySelector("textarea[placeholder*='输入标题']");
    const editor = document.querySelector('.tiptap.ProseMirror[contenteditable=true],.ProseMirror[contenteditable=true]');
    const actualTitle = String(titleInput?.value || ''), actualBody = String(editor?.innerText || editor?.textContent || '');
    const normalize = value => String(value || '').replace(/\s+/g, '');
    return {title: actualTitle, source_title: expected.title, titleMatched: actualTitle === expected.title,
      bodyMatched: !!editor && normalize(actualBody) === normalize(expected.content), bodyLength: [...actualBody].length,
      expectedBodyLength: [...expected.content].length, titleLimit: Number(titleInput?.getAttribute('maxlength')) || 0};
  }, {title, content});
  return {ok: readback.titleMatched === true && readback.bodyMatched === true,
    changed: {title: true, content: true}, message: readback.titleMatched && readback.bodyMatched ? '' : '原生长文完整标题或正文回读不一致',
    titlePosition, contentPosition, switchResult, nativeCapabilities, readback};
}

async function detectXiaohongshuImageTextEditor(page) {
  return page.evaluateFunction(() => {
    const proseMirror = document.querySelector(".ProseMirror[contenteditable='true']");
    const imageTitleInput = document.querySelector("input[placeholder*='填写标题']") || document.querySelector("input[placeholder*='标题']");
    const inImageTextMode = !!(proseMirror && imageTitleInput);
    return { alreadyInEditor: inImageTextMode, hasTitle: !!imageTitleInput, hasContent: !!proseMirror, mode: inImageTextMode ? "image-text" : "unknown" };
  });
}

async function switchToImageTextMode(page) {
  // 1. Detect initial video-upload state (tab=2 without from=tab_switch)
  const initialState = await page.evaluateFunction(() => {
    const href = location.href;
    const isTab2 = /[?&]tab=2(?:&|$)/.test(href);
    const isFromTabSwitch = /[?&]from=tab_switch(?:&|$)/.test(href);
    const videoInput = document.querySelector("input[type='file']");
    const isVideoUpload = videoInput && /video|mp4|mov|avi/i.test(videoInput.accept || "");
    const imageTextBtn = Array.from(document.querySelectorAll('button, div, span, a, [role="tab"], [class*="tab"]')).find(el => {
      const text = String(el.textContent || el.innerText || "").trim();
      return text === "上传图文";
    });
    return {
      isTab2,
      isFromTabSwitch,
      isVideoUpload,
      hasImageTextBtn: !!imageTextBtn,
      href
    };
  });

  // If already in image-upload chooser state (after clicking 上传图文)
  if (initialState.isFromTabSwitch) {
    const imageChooserReady = await page.evaluateFunction(() => {
      const href = location.href;
      const isFromTabSwitch = /[?&]from=tab_switch(?:&|$)/.test(href);
      const imageInput = Array.from(document.querySelectorAll("input[type='file']")).find(input => {
        const accept = String(input.accept || "").toLowerCase();
        return accept.includes(".jpg") || accept.includes(".jpeg") || accept.includes(".png") || accept.includes(".webp");
      });
      const uploadPicBtn = Array.from(document.querySelectorAll('button, div, span, a')).find(el => {
        const text = String(el.textContent || el.innerText || "").trim();
        return text === "上传图片";
      });
      return {
        isFromTabSwitch,
        hasImageInput: !!imageInput,
        hasUploadPicBtn: !!uploadPicBtn,
        imageInputAccept: imageInput?.accept || ""
      };
    });

    if (imageChooserReady.isFromTabSwitch && imageChooserReady.hasImageInput) {
      return { clicked: true, alreadyInEditor: false, mode: "image-upload-chooser", imageInputAccept: imageChooserReady.imageInputAccept };
    }
  }

  // If already in real editor state (ProseMirror + title input)
  const alreadyInEditor = await page.evaluateFunction(() => {
    const proseMirror = document.querySelector(".ProseMirror[contenteditable='true']");
    const imageTitleInput = document.querySelector("input[placeholder*='填写标题']") || document.querySelector("input[placeholder*='标题']");
    const inImageTextMode = !!(proseMirror && imageTitleInput);
    return { alreadyInEditor: inImageTextMode, hasTitle: !!imageTitleInput, hasContent: !!proseMirror, mode: inImageTextMode ? "image-text" : "unknown" };
  });

  if (alreadyInEditor.alreadyInEditor) {
    return { clicked: true, alreadyInEditor: true, mode: alreadyInEditor.mode };
  }

  // 2. Click visible 上传图文 button
  const result = await page.evaluateFunction(() => {
    function clickInDocument(doc) {
      const allElements = Array.from(doc.querySelectorAll('button, div, span, a, [role="tab"], [class*="tab"]'));
      for (const el of allElements) {
        const text = String(el.textContent || el.innerText || "").trim();
        if (text === "上传图文") {
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          const visible = rect.width > 0 && rect.height > 0 && rect.x >= 0 && rect.y >= 0 && style.visibility !== "hidden" && style.display !== "none";
          if (visible) {
            el.scrollIntoView({ block: "center", inline: "center" });
            el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
            el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
            el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
            return { clicked: true, buttonText: text, tagName: el.tagName, className: el.className, method: "dispatchEvent" };
          }
        }
      }
      return null;
    }
    const mainResult = clickInDocument(document);
    if (mainResult) return mainResult;
    const iframes = Array.from(document.querySelectorAll('iframe'));
    for (const iframe of iframes) {
      try {
        const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
        if (iframeDoc) {
          const iframeResult = clickInDocument(iframeDoc);
          if (iframeResult) {
            iframeResult.inIframe = true;
            return iframeResult;
          }
        }
      } catch (e) {}
    }
    return { clicked: false, checkedIframes: iframes.length };
  });

  if (!result.clicked) {
    return { clicked: false, message: "点击上传图文失败" };
  }

  // 3. Wait for URL/state to become tab=2&from=tab_switch
  let switched = false;
  for (let i = 0; i < 15; i++) {
    const state = await page.evaluateFunction(() => {
      const href = location.href;
      const isFromTabSwitch = /[?&]from=tab_switch(?:&|$)/.test(href);
      const imageInput = Array.from(document.querySelectorAll("input[type='file']")).find(input => {
        const accept = String(input.accept || "").toLowerCase();
        return accept.includes(".jpg") || accept.includes(".jpeg") || accept.includes(".png") || accept.includes(".webp");
      });
      const uploadPicBtn = Array.from(document.querySelectorAll('button, div, span, a')).find(el => {
        const text = String(el.textContent || el.innerText || "").trim();
        return text === "上传图片";
      });
      return {
        isFromTabSwitch,
        hasImageInput: !!imageInput,
        hasUploadPicBtn: !!uploadPicBtn,
        imageInputAccept: imageInput?.accept || "",
        href
      };
    });

    if (state.isFromTabSwitch && state.hasImageInput) {
      switched = true;
      result.imageInputAccept = state.imageInputAccept;
      break;
    }
    await sleep(2000);
  }

  if (!switched) {
    return { clicked: false, message: "切换到图文上传模式超时" };
  }

  // 4. Confirm hidden image input exists with accept containing .jpg,.jpeg,.png,.webp
  const imageInputCheck = await page.evaluateFunction(() => {
    const imageInput = Array.from(document.querySelectorAll("input[type='file']")).find(input => {
      const accept = String(input.accept || "").toLowerCase();
      return accept.includes(".jpg") || accept.includes(".jpeg") || accept.includes(".png") || accept.includes(".webp");
    });
    return {
      hasImageInput: !!imageInput,
      accept: imageInput?.accept || ""
    };
  });

  if (!imageInputCheck.hasImageInput) {
    return { clicked: false, message: "未找到图片上传输入框" };
  }

  // 5. DO NOT click 文字配图 in formal publish path
  // 6. Return success when image-upload chooser state is ready
  return { clicked: true, mode: "image-upload-chooser", imageInputAccept: imageInputCheck.accept };
}

async function uploadXiaohongshuCoverImage(page, imagePath) {
  // 1. Find hidden file input by accept string — match only .jpg,.jpeg,.png,.webp
  const uploadToken = `xhs-img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const found = await page.evaluateFunction((token) => {
    const inputs = Array.from(document.querySelectorAll("input[type='file']"));
    const imageInput = inputs.find(input => {
      const accept = String(input.accept || "").toLowerCase();
      return accept.includes(".jpg") || accept.includes(".jpeg") || accept.includes(".png") || accept.includes(".webp");
    });
    if (!imageInput) return false;
    imageInput.setAttribute("data-aigeo-xhs-upload-token", token);
    return true;
  }, uploadToken);
  if (!found) {
    return { ok: false, message: "没有找到匹配的图片上传输入框（accept 需包含 .jpg/.jpeg/.png/.webp）" };
  }

  // 2. Use CDP DOM.setFileInputFiles with proper node/object handle
  try {
    await page.send("DOM.enable").catch(() => undefined);
    await page.send("Runtime.enable").catch(() => undefined);
    const runtime = await page.send("Runtime.evaluate", {
      expression: `document.querySelector('input[type="file"][data-aigeo-xhs-upload-token="${uploadToken}"]')`,
      awaitPromise: true,
      returnByValue: false,
      userGesture: true
    });
    const objectId = runtime.result?.objectId;
    if (!objectId) {
      throw new Error("未通过 CDP 获取文件输入元素对象");
    }
    const node = await page.send("DOM.requestNode", { objectId }).catch(() => null);
    if (node?.nodeId) {
      await page.send("DOM.setFileInputFiles", {
        nodeId: node.nodeId,
        files: [imagePath]
      });
    } else {
      await page.send("DOM.setFileInputFiles", {
        objectId,
        files: [imagePath]
      });
    }
    await sleep(3000);
    return { ok: true, message: "图片已通过 CDP 注入上传 input" };
  } catch (error) {
    return { ok: false, message: "图片上传失败: " + error.message };
  }
}

async function captureXiaohongshuPublishDiagnostic(page) {
  return page.evaluateFunction(() => {
    const visibleTexts = Array.from(document.querySelectorAll('button, div, span, a'))
      .filter(el => {
        const t = String(el.textContent || '').trim();
        return t.length > 0 && t.length <= 30 && (t.includes('发布') || t.includes('暂存'));
      })
      .map(el => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return {
          text: String(el.textContent || '').trim(),
          tag: el.tagName,
          className: String(el.className || '').slice(0, 80),
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
          visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
        };
      });
    return {
      url: location.href,
      scrollY: window.scrollY,
      viewportH: window.innerHeight,
      docH: document.documentElement.scrollHeight,
      hasTitle: !!document.querySelector("input[placeholder*='填写标题'], input[placeholder*='标题'], textarea[placeholder*='填写标题'], textarea[placeholder*='标题']"),
      hasProseMirror: !!document.querySelector(".ProseMirror[contenteditable='true']"),
      publishCandidates: visibleTexts
    };
  });
}

async function clickXiaohongshuPublishButton(page) {
  return clickXhsSubmitOnce(page);
}

async function waitForXiaohongshuPublishedURL(page, timeoutMs = 8000) {
  const startTime = Date.now();
  while (Date.now() - startTime < timeoutMs) {
    const remaining = timeoutMs - (Date.now() - startTime);
    const state = await evaluateFunctionWithTimeout(page, () => {
      const href = location.href;
      const ready = /xiaohongshu\.com\/(explore|user)/i.test(href) || document.title.includes("发布成功");
      return { ready, href, title: document.title };
    }, [], remaining).catch(() => null);
    if (state.ready) {
      return { success: true, publishURL: state.href, pageTitle: state.title };
    }
    await sleep(Math.min(1000, Math.max(1, timeoutMs - (Date.now() - startTime))));
  }
  return { success: false, message: "等待发布完成超时", publishURL: "" };
}

async function submitXiaohongshuImageText(page, title, content, imagePaths, evidenceDir) {
  const switchResult = await switchToImageTextMode(page);
  if (!switchResult.clicked) {
    return { success: false, status: "draft_saved_no_publish_entry", message: "切换到图文模式失败: " + (switchResult.message || "unknown") };
  }
  await sleep(2000);

  if (imagePaths && imagePaths.length > 0) {
    // Explicitly click visible 上传图片 button to activate the file-chooser state
    const uploadPicResult = await page.evaluateFunction(() => {
      const candidates = Array.from(document.querySelectorAll('button, div, span, a'));
      const target = candidates.find(el => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        const visible = rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
        return visible && String(el.textContent || el.innerText || '').trim() === '上传图片';
      });
      if (!target) return { clicked: false, message: '没有找到上传图片按钮' };
      target.scrollIntoView({ block: 'center', inline: 'center' });
      target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
      target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      return { clicked: true };
    });
    if (!uploadPicResult.clicked) {
      return { success: false, status: 'draft_saved_no_publish_entry', message: uploadPicResult.message || '点击上传图片失败' };
    }
    await sleep(2000);
    const uploadResult = await uploadXiaohongshuCoverImage(page, imagePaths[0]);
    if (!uploadResult.ok) {
      return { success: false, status: "draft_saved_no_publish_entry", message: uploadResult.message };
    }
    // Wait after file injection until title input + ProseMirror editor are both present
    let editorReady = false;
    for (let i = 0; i < 30; i++) {
      const ready = await page.evaluateFunction(() => {
        const titleInput = document.querySelector("input[placeholder*='填写标题'], input[placeholder*='标题'], textarea[placeholder*='填写标题'], textarea[placeholder*='标题']");
        const proseMirror = document.querySelector(".ProseMirror[contenteditable='true']");
        return {
          hasTitle: !!(titleInput && titleInput.offsetParent !== null),
          hasProseMirror: !!(proseMirror && proseMirror.offsetParent !== null)
        };
      });
      if (ready.hasTitle && ready.hasProseMirror) {
        editorReady = true;
        break;
      }
      await sleep(1000);
    }
    if (!editorReady) {
      return { success: false, status: "draft_saved_no_publish_entry", message: "图片注入后等待编辑器出现超时（需要标题输入框和 ProseMirror）" };
    }
    await page.screenshot(path.join(evidenceDir, "xiaohongshu-after-image-upload.png"));
  }

  const titlePosition = await page.evaluateFunction(() => {
    function pick(selectors) {
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (el) return el;
      }
      return null;
    }
    function visiblePosition(el) {
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      if (rect.width <= 0 || rect.height <= 0 || style.display === "none" || style.visibility === "hidden") return null;
      return { ok: true, x: rect.x + Math.min(24, rect.width / 2), y: rect.y + Math.min(20, rect.height / 2) };
    }
    const titleInput = pick([
      "textarea[placeholder*='输入标题']", "input[placeholder*='添加标题']",
      "input[placeholder*='请输入标题']", "input[placeholder*='标题']",
      "input[placeholder*='填写标题']", "input[name='title']",
      "[data-testid='note-title']", ".note-title input", ".title-input input",
      "input[class*='title']", "[contenteditable='true'][placeholder*='标题']"
    ]);
    return visiblePosition(titleInput) || { ok: false, message: "没有找到标题输入框" };
  });
  if (!titlePosition?.ok) {
    return { success: false, status: "draft_saved_no_publish_entry", message: titlePosition?.message || "没有找到标题输入框" };
  }
  await page.click(titlePosition.x, titlePosition.y);
  await page.pressKey("A", { modifiers: 2 }).catch(() => undefined);
  await page.pressKey("Backspace").catch(() => undefined);
  await page.insertText(title);

  const contentPosition = await page.evaluateFunction(() => {
    function pick(selectors) {
      for (const selector of selectors) {
        const items = Array.from(document.querySelectorAll(selector));
        for (const el of items) {
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          if (rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden") {
            return { ok: true, x: rect.x + Math.min(24, rect.width / 2), y: rect.y + Math.min(24, rect.height / 2), selector };
          }
        }
      }
      return null;
    }
    return pick([
      ".ProseMirror[contenteditable='true']",
      "[contenteditable='true'][data-placeholder*='正文']", "[contenteditable='true'][data-placeholder*='输入正文']",
      "textarea[placeholder*='正文']", "textarea[placeholder*='输入正文']",
      "textarea[name='content']", "[data-testid='note-content']", ".note-content textarea",
      "[contenteditable='true'].editor-content", ".editor-textarea textarea", "textarea[class*='content']"
    ]) || { ok: false, message: "没有找到正文编辑器" };
  });
  if (!contentPosition?.ok) {
    return { success: false, status: "draft_saved_no_publish_entry", message: contentPosition?.message || "没有找到正文编辑器" };
  }
  await page.click(contentPosition.x, contentPosition.y);
  await page.pressKey("A", { modifiers: 2 }).catch(() => undefined);
  await page.pressKey("Backspace").catch(() => undefined);
  await page.insertText(content);

  const publishClickResult = await clickXiaohongshuPublishButton(page);
  if (!publishClickResult.clicked) {
    return { success: false, status: "draft_saved_no_publish_entry", message: publishClickResult.message || "点击发布按钮失败" };
  }

  const waitResult = await waitForXiaohongshuPublishedURL(page, 8000);
  if (!waitResult.success) {
    return pendingSubmissionReceipt("小红书", "8秒内原生页面未返回作品链接或成功状态");
  }

  return {
    success: true,
    status: "submitted",
    publishURL: waitResult.publishURL,
    message: "小红书原生页面已返回提交后的作品入口，公开状态待异步核验"
  };
}

async function saveXiaohongshuDraft(page, noteTitle) {
  const nextResult = await clickVisibleText(page, "下一步", { classPattern: "button|btn", waitMs: 5000 });
  if (nextResult.clicked) {
    await sleep(3000);
    const previewState = await page.evaluateFunction(() => {
      const body = (document.body?.innerText || "").replace(/\s+/g, " ");
      const publishBtn = Array.from(document.querySelectorAll("button, [role='button'], div, span"))
        .find((el) => {
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          const visible = rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
          return visible && /^发[^a-zA-Z]*布$/.test((el.textContent || "").replace(/\s+/g, "").trim());
        });
      return {
        on_preview: /预览|下一步|确认发布/.test(body),
        has_publish_button: Boolean(publishBtn)
      };
    });
    if (previewState?.has_publish_button) {
      return { status: "draft_saved_publish_entry_found", message: "小红书长文已填入并进入预览页，发现发布按钮", next_result: nextResult, preview_state: previewState };
    }
    return { status: "draft_ready", message: "小红书长文已填入并进入预览页，等待手动发布", next_result: nextResult, preview_state: previewState };
  }
  const saveResult = await clickVisibleText(page, "暂存离开", { classPattern: "save|button|btn", waitMs: 5000 });
  if (!saveResult.clicked) {
    return {
      status: "draft_ready",
      message: saveResult.message || "长文编辑器已填充，但没有找到暂存离开入口",
      save_result: saveResult
    };
  }
  const drawerState = await page.evaluateFunction((expectedTitle) => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const body = (document.body?.innerText || "").replace(/\s+/g, " ");
    const draftItems = Array.from(document.querySelectorAll(".draft-item"))
      .filter(isVisible)
      .map((item) => {
        const text = (item.innerText || item.textContent || "").replace(/\s+/g, " ").trim();
        const actions = Array.from(item.querySelectorAll("button, [role='button'], div, span, a"))
          .filter(isVisible)
          .map((el) => (el.textContent || "").replace(/\s+/g, "").trim()).filter(Boolean);
        return { text, actions };
      });
    const matched = draftItems.find((item) => item.text.includes(expectedTitle.slice(0, 20))) || draftItems[0] || null;
    const publishAction = matched?.actions?.find((t) => /^(发布|下一步|继续发布|去发布)$/.test(t)) || "";
    return {
      saved: /保存成功|草稿箱/.test(body),
      draft_count_text: (body.match(/草稿箱\(\d+\)/) || [])[0] || "",
      matched, publish_action: publishAction,
      has_publish_entry: Boolean(publishAction),
      body_preview: body.slice(0, 1200)
    };
  }, noteTitle);
  if (drawerState?.has_publish_entry) {
    return { status: "draft_saved_publish_entry_found", message: "小红书长文草稿已保存，并发现发布入口", save_result: saveResult, drawer_state: drawerState };
  }
  return { status: "draft_saved_no_publish_entry", message: "小红书长文草稿已保存；当前草稿卡片只暴露编辑/删除，没有直接发布入口", save_result: saveResult, drawer_state: drawerState };
}

module.exports = {readXiaohongshuProfile, switchToLongArticleEditor, fillXiaohongshuEditor, detectXiaohongshuImageTextEditor, switchToImageTextMode, uploadXiaohongshuCoverImage, captureXiaohongshuPublishDiagnostic, clickXiaohongshuPublishButton, waitForXiaohongshuPublishedURL, submitXiaohongshuImageText, saveXiaohongshuDraft};
