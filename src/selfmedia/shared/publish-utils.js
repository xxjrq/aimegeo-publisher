'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { getPages, connectTargetPage } = require('../../cdp-client');

function normalizeSelfMediaPlatform(platform) {
  const text = String(platform || "").trim().toLowerCase();
  if (text === 'weibo' || text === '微博') return 'weibo';
  if (text.includes("博客园") || text === "cnblogs") return "cnblogs";
  if (text.includes("知乎") || text === "zhihu") return "zhihu";
  if (text.includes("掘金") || text === "juejin") return "juejin";
  if (text.includes("bili") || text.includes("b站")) return "bilibili";
  if (text.includes("toutiao") || text.includes("头条")) return "toutiao";
  if (text.includes("baijia") || text.includes("百家")) return "baijiahao";
  if (text.includes("csdn")) return "csdn";
  if (text.includes("github") || text.includes("git hub")) return "github";
  if (text.includes("douyin") || text.includes("抖音")) return "douyin";
  if (text.includes("小红书") || text.includes("xiaohongshu") || text === 'xhs' || text === 'rednote') return "xiaohongshu";
  if (text.includes("企鹅") || text.includes("qiehao") || text.includes("qq")) return "qiehao";
  return text;
}

async function reconnectTargetPage(httpBase, page, hostHint, fallbackTarget) {
  try {
    if (page && !page.closed && page.conn) {
      await page.evaluate("1");
      return page;
    }
  } catch {}
  const pages = await getPages(httpBase);
  const liveTarget = fallbackTarget?.id ? pages.find((item) => String(item.id) === String(fallbackTarget.id) && item.ownedByTask !== false) : null;
  if (!liveTarget) throw new Error("没有可用的浏览器页面");
  const connected = await connectTargetPage(httpBase, liveTarget, 15000);
  connected.abortSignal = page?.abortSignal;
  return connected;
}

async function reconnectOwnedTargetReadOnly(httpBase, target, options = {}) {
  const attempts = Math.max(1, Math.min(4, Number(options.attempts) || 3));
  const delayMs = Math.max(0, Math.min(1500, Number(options.delayMs) || 350));
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const pages = await (options.getPages || getPages)(httpBase);
      const liveTarget = pages.find((item) => String(item.id) === String(target?.id) && item.ownedByTask !== false);
      if (!liveTarget) throw new Error("原任务标签不再存在或不属于本任务");
      return await (options.connectTargetPage || connectTargetPage)(httpBase, liveTarget, 15000);
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts && delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError || new Error("原任务标签只读重连失败");
}

function pendingSubmissionReceipt(platform, reason) {
  return {
    success: false,
    status: "submission_unknown",
    receipt_pending: true,
    submission_uncertain: true,
    no_resubmit: true,
    message: `${platform}已发起最终提交，${reason}；保留提交意图，禁止重投`
  };
}

function markdownToParagraphs(markdown) {
  return String(markdown || "")
    .split(/\n+/)
    .map((line) => line.replace(/^#{1,6}\s+/, "").replace(/^\s*>\s?/, "").replace(/^\s*[-*+]\s+/, "").replace(/^\s*\d+[.)]\s+/, "")
      .replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim())
    .filter(Boolean);
}

function escapeHTML(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function firstNonEmpty(...values) {
  for (const value of values) {
    const text = String(value || "").trim();
    if (text) return text;
  }
  return "";
}

function collectSelfMediaImageSources(payload) {
  return uniqueStrings(normalizeImageList([
    ...(Array.isArray(payload?.content_images) ? payload.content_images : []),
    ...(Array.isArray(payload?.images) ? payload.images : []),
    payload?.cover_image
  ]));
}

function normalizeImageList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item || "").trim()).filter(Boolean);
  if (typeof value === "string" && value.trim()) {
    return value.split(/\n|,/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function uniqueStrings(values) {
  const seen = new Set();
  const list = [];
  for (const value of values || []) {
    const text = String(value || "").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    list.push(text);
  }
  return list;
}

function safeJsonParse(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

async function captureEvidenceScreenshot(page, output, options) {
  try {
    await page.screenshot(output, options?.screenshotOptions);
    return true;
  } catch (error) {
    if (typeof options?.log === "function") {
      options.log("evidence_screenshot_failed", {
        stage: String(options?.stage || path.basename(String(output || "")) || "unknown"),
        message: String(error?.message || error || "截图失败")
      });
    }
    return false;
  }
}

function ensureEvidenceDir(platform, jobId) {
  const rootDir = process.platform === "win32"
    ? path.join(path.parse(process.execPath || process.cwd()).root, "aigeo-client")
    : path.join(os.homedir(), "aigeo-client");
  const dir = path.join(rootDir, "evidence", "self-media", `${platform}-${jobId}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function clickVisibleText(page, text, options = {}) {
  const wait = options.wait || sleep, now = options.now || Date.now;
  const deadline = now() + (options.waitForControlMs ?? 0);
  const readPosition = () => page.evaluateFunction((label, classPattern, domSelector) => {
    const matcher = classPattern ? new RegExp(classPattern, "i") : null;
    const allElements = Array.from(document.querySelectorAll(domSelector || "button, div, span, a, [role='tab'], [class*='tab']"))
      .map((el) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return {
          el,
          text: String(el.textContent || el.innerText || "").trim(),
          className: String(el.className || ""),
          rect,
          visible: rect.width > 0 && rect.height > 0 && rect.x >= 0 && rect.y >= 0
            && style.display !== "none" && style.visibility !== "hidden"
        };
      });
    let candidates = allElements.filter((item) => item.visible && item.text === label && (!matcher || matcher.test(item.className)));
    if (!domSelector && candidates.length === 0 && matcher) {
      candidates = allElements.filter((item) => item.visible && item.text === label);
    }
    if (domSelector && candidates.length !== 1) return {ok: false, count: candidates.length, message: `原生入口控件不唯一：${label}`};
    const target = candidates.sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height))[0];
    if (!target) return { ok: false, message: `没有找到可见元素：${label}` };
    return {
      ok: true, text: target.text, className: target.className,
      ...(domSelector ? (() => {target.el.setAttribute('data-geo-xhs-entry-control', label);return {selector: `${domSelector}[data-geo-xhs-entry-control="${label}"]`};})() : {}),
      x: target.rect.x + target.rect.width / 2,
      y: target.rect.y + target.rect.height / 2
    };
  }, text, options?.classPattern || "", options.domSelector || "");
  let position;
  for (;;) {
    if (page.abortSignal?.aborted) throw page.abortSignal.reason || new Error('任务已取消');
    position = await readPosition();
    if (position?.ok || now() >= deadline) break;
    await wait(Math.min(250, Math.max(1, deadline - now())));
  }
  if (!position?.ok) return position;
  if (options.domSelector) {
    if (typeof page.bridgeCommand !== 'function') throw new Error('小红书原生入口需要 Easy WebBridge');
    await page.bridgeCommand('click', {selector: position.selector});
  } else await page.click(position.x, position.y);
  await wait(options.waitMs ?? 3000);
  return { clicked: true, ...position };
}

async function evaluateFunctionWithTimeout(page, fn, args = [], timeoutMs) {
  const boundedTimeout = Math.max(1, Math.floor(Number(timeoutMs) || 1));
  if (typeof page?.send !== 'function') throw new Error('页面不支持带预算的只读Runtime.evaluate');
  const expression = `(() => { const fn = ${fn.toString()}; return fn.apply(null, ${JSON.stringify(args)}); })()`;
  const result = await page.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: false
  }, boundedTimeout);
  if (result?.exceptionDetails) {
    const message = result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面只读检查失败';
    throw new Error(message);
  }
  return result?.result?.value;
}

async function captureEditorState(page, platform) {
  return page.evaluateFunction((name) => {
    const text = (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 1200);
    if (name === "baijiahao") {
      const titleValue = document.querySelector("[data-testid='news-title-input'] [contenteditable='true']")?.innerText
        || document.querySelector("input[placeholder*='标题'], textarea[placeholder*='标题']")?.value
        || "";
      const editor = window.UE_V2?.instants?.ueditorInstant0;
      const bodyValue = editor && typeof editor.getContentTxt === "function"
        ? editor.getContentTxt()
        : ((document.querySelector("iframe#ueditor_0")?.contentDocument?.body?.innerText) || "");
      return {
        title: String(titleValue || "").trim(),
        content_length: String(bodyValue || "").trim().length,
        body_preview: String(bodyValue || "").trim().slice(0, 300),
        page_preview: text
      };
    }
    if (name === "toutiao") {
      const titleValue = document.querySelector("textarea[placeholder*='请输入文章标题']")?.value || "";
      const bodyValue = document.querySelector(".ProseMirror[contenteditable='true']")?.innerText || "";
      return {
        title: String(titleValue || "").trim(),
        content_length: String(bodyValue || "").trim().length,
        body_preview: String(bodyValue || "").trim().slice(0, 300),
        page_preview: text
      };
    }
    if (name === "csdn") {
      const titleValue = document.querySelector(".article-bar__title--input")?.value
        || document.querySelector("input[placeholder*='标题']")?.value
        || "";
      const editor = document.querySelector(".editor__inner.markdown-highlighting")
        || document.querySelector(".editor__inner")
        || document.querySelector("[contenteditable='true']");
      const bodyValue = editor?.innerText || editor?.value || "";
      return {
        title: String(titleValue || "").trim(),
        content_length: String(bodyValue || "").trim().length,
        body_preview: String(bodyValue || "").trim().slice(0, 300),
        page_preview: text
      };
    }
    if (name === "bilibili") {
      const iframe = document.querySelector("iframe[src*='/york/read-editor']");
      const doc = iframe?.contentDocument || iframe?.contentWindow?.document || document;
      const pageText = (doc.body?.innerText || text).replace(/\s+/g, " ").slice(0, 1200);
      const titleValue = doc.querySelector("textarea.title-input__inner, textarea[placeholder*='请输入标题']")?.value
        || doc.querySelector("input.editor-title-input, input[placeholder*='请输入标题']")?.value
        || "";
      const bodyValue = doc.querySelector(".tiptap.ProseMirror.eva3-editor[contenteditable='true'], .ProseMirror[contenteditable='true'], .ql-editor[contenteditable='true'], [contenteditable='true'].ql-editor")?.innerText || "";
      const coverItem = Array.from(doc.querySelectorAll(".form-item"))
        .find((el) => /自定义封面/.test(el.textContent || ""));
      const coverImageCount = Array.from(coverItem?.querySelectorAll("img") || []).filter((img) => {
        const rect = img.getBoundingClientRect();
        return rect.width > 40 && rect.height > 30;
      }).length;
      return {
        title: String(titleValue || "").trim(),
        content_length: String(bodyValue || "").trim().length,
        body_preview: String(bodyValue || "").trim().slice(0, 300),
        cover_image_count: coverImageCount,
        page_preview: pageText
      };
    }
    if (name === "xiaohongshu") {
      const titleValue = document.querySelector("input.d-text[placeholder*='标题'], input[placeholder*='填写标题'], input[placeholder*='标题'], textarea[placeholder*='标题']")?.value || "";
      const editor = document.querySelector(".tiptap.ProseMirror, .ProseMirror[contenteditable='true'], [contenteditable='true'][class*='ProseMirror']");
      const bodyValue = editor?.innerText || "";
      return {
        title: String(titleValue || "").trim(),
        content_length: String(bodyValue || "").trim().length,
        body_preview: String(bodyValue || "").trim().slice(0, 300),
        page_preview: text
      };
    }
    return { page_preview: text };
  }, platform);
}

async function captureUrls(page) {
  await sleep(1000);
  return page.evaluate(`Array.from(document.querySelectorAll('a[href]')).map((item) => item.href).filter(Boolean).slice(0, 100)`).catch(() => []);
}

function normalizePlatformTitle(title, platform) {
  const text = String(title || "").replace(/\s+/g, " ").trim();
  // Preserve the saved Toutiao title. Its native input, validation messages and
  // final readiness checks decide platform limits; a local code-point count
  // must neither reject a mixed-language title nor silently trim a clause.

  if (platform === "baijiahao" && text.length > 64) return text.slice(0, 64);
  return text;
}

function isDryRunPayload(payload = {}) {
  return payload.dry_run === true || payload.dry_run === "true" || payload.dry_run === 1 || payload.dry_run === "1"
    || payload.dryRun === true || payload.dryRun === "true" || payload.dryRun === 1 || payload.dryRun === "1";
}

function summarizeImageUpload(result) {
  if (!result || result.message === "no_images") return "";
  if (result.message === "toutiao_images_disabled") return "头条已跳过配图上传";
  if (result.ok) return `配图已上传 ${result.uploaded || 0} 张`;
  return `配图上传未确认: ${result.message || "unknown"}`;
}

module.exports = {normalizeSelfMediaPlatform, reconnectTargetPage, reconnectOwnedTargetReadOnly, pendingSubmissionReceipt, markdownToParagraphs, escapeHTML, firstNonEmpty, collectSelfMediaImageSources, normalizeImageList, uniqueStrings, safeJsonParse, captureEvidenceScreenshot, ensureEvidenceDir, sleep, clickVisibleText, evaluateFunctionWithTimeout, captureEditorState, captureUrls, normalizePlatformTitle, isDryRunPayload, summarizeImageUpload};
