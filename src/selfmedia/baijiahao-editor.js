'use strict';

const { sleep, markdownToParagraphs } = require('./shared/publish-utils');
const { uploadArticleImages } = require('./image-upload');

async function fillBaijiahaoEditor(page, title, markdown, imagePaths) {
  const paragraphs = markdownToParagraphs(markdown);
  await waitBaijiahaoEditorReady(page).catch(() => null);
  const titlePosition = await page.evaluateFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const findVisible = (selectors) => {
      for (const selector of selectors) {
        const item = Array.from(document.querySelectorAll(selector)).find(isVisible);
        if (item) return item;
      }
      return null;
    };

    const titleInput = findVisible([
      "[data-testid='news-title-input'] [contenteditable='true']",
      "input[placeholder*='标题']",
      "textarea[placeholder*='标题']",
      "[contenteditable='true'][data-placeholder*='标题']",
      "[contenteditable='true'][placeholder*='标题']",
      "[class*='title'] input",
      "[class*='title'] textarea",
      "[class*='title'][contenteditable='true']",
      "[class*='Title'] [contenteditable='true']",
      "[class*='title'] [contenteditable='true']",
      "input[class*='title']",
      "textarea[class*='title']",
      "[data-placeholder*='请输入标题']",
      "[placeholder*='请输入标题']"
    ]);
    if (!titleInput) return { ok: false, message: "没有找到百家号标题输入框" };
    const rect = titleInput.getBoundingClientRect();
    titleInput.focus();
    return { ok: true, x: rect.x + Math.min(20, rect.width / 2), y: rect.y + Math.min(20, rect.height / 2) };
  });
  if (!titlePosition?.ok) throw new Error(titlePosition?.message || "没有找到百家号标题输入框");
  await page.click(titlePosition.x, titlePosition.y);
  await sleep(300);
  await page.evaluateFunction((inputTitle) => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const titleInput = Array.from(document.querySelectorAll([
      "[data-testid='news-title-input'] [contenteditable='true']",
      "[class*='title'][contenteditable='true']",
      "[class*='Title'] [contenteditable='true']",
      "input[placeholder*='标题']",
      "textarea[placeholder*='标题']"
    ].join(","))).find(visible);
    if (!titleInput) return false;
    titleInput.focus();
    if (titleInput.matches("input, textarea")) {
      const proto = titleInput.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      setter ? setter.call(titleInput, inputTitle) : (titleInput.value = inputTitle);
    } else {
      titleInput.replaceChildren();
      titleInput.innerHTML = `<p dir="auto"><span data-lexical-text="true"></span></p>`;
      const span = titleInput.querySelector("[data-lexical-text='true']") || titleInput;
      span.textContent = inputTitle;
      const simulator = titleInput.closest("[data-testid='news-title-input']")?.querySelector("textarea");
      if (simulator) {
        simulator.value = inputTitle;
        simulator.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: inputTitle }));
        simulator.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    titleInput.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: null }));
    titleInput.dispatchEvent(new Event("change", { bubbles: true }));
    titleInput.dispatchEvent(new Event("blur", { bubbles: true }));
    return true;
  }, title).catch(() => undefined);
  await sleep(500);

  const result = await page.evaluateFunction((inputParagraphs, inputImages) => {
    const escapeHTML = (text) => String(text || "").replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[char]));
    const setBodyHTML = (html, text) => {
      const iframe = document.querySelector("iframe#ueditor_0");
      const body = iframe && (iframe.contentDocument || iframe.contentWindow?.document)?.body;
      if (!body) return false;
      body.focus();
      const doc = body.ownerDocument;
      const selection = doc.getSelection();
      const range = doc.createRange();
      range.selectNodeContents(body);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!doc.execCommand('insertHTML', false, html)) return false;
      body.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
      body.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    };
    const bodyHTML = inputParagraphs.concat(inputImages.map((url) => `配图：${url}`))
      .map((text) => `<p>${escapeHTML(text)}</p>`)
      .join("");
    if (!setBodyHTML(bodyHTML, inputParagraphs.join("\n"))) {
      return { ok: false, message: "没有找到百家号正文编辑器" };
    }
    return { ok: true };
  }, paragraphs, []);

  const titleOK = await page.evaluateFunction((expected) => {
    const text = document.querySelector("[data-testid='news-title-input'] [contenteditable='true']")?.innerText || "";
    const normalize = (value) => String(value || "").replace(/\s+/g, "");
    return { ok: normalize(text) === normalize(expected), text };
  }, title);
  if (titleOK && titleOK.ok === false) {
    throw new Error(`百家号标题写入未确认: ${titleOK.text || ""}`);
  }

  if (!result?.ok) throw new Error(result?.message || "填写百家号正文失败");
  await waitBaijiahaoEditorReady(page).catch(() => null);
  const uploadResult = imagePaths.length > 0
    ? await uploadBaijiahaoCover(page, imagePaths[0]).catch((error) => ({ ok: false, message: error.message }))
    : { ok: false, message: "no_images" };
  return uploadResult;
}

async function fillBaijiahaoEditorLegacyUnused(page, title, markdown, imagePaths) {
  const paragraphs = markdownToParagraphs(markdown);
  await waitBaijiahaoEditorReady(page).catch(() => null);
  const result = await page.evaluateFunction((inputTitle, inputParagraphs, inputImages) => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const findVisible = (selectors) => {
      for (const selector of selectors) {
        const item = Array.from(document.querySelectorAll(selector)).find(isVisible);
        if (item) return item;
      }
      return null;
    };
    const setControlText = (el, value) => {
      el.focus();
      const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      setter ? setter.call(el, value) : (el.value = value);
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };

    const titleInput = findVisible([
      "input[placeholder*='标题']",
      "textarea[placeholder*='标题']",
      "[contenteditable='true'][data-placeholder*='标题']",
      "[contenteditable='true'][placeholder*='标题']",
      "[class*='title'] input",
      "[class*='title'] textarea",
      "[class*='title'][contenteditable='true']"
    ]);
    if (!titleInput) return { ok: false, message: "没有找到百家号标题输入框" };
    if (titleInput.matches("input, textarea")) {
      setControlText(titleInput, inputTitle);
    } else {
      titleInput.focus();
      titleInput.textContent = inputTitle;
      titleInput.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: inputTitle }));
      titleInput.dispatchEvent(new Event("change", { bubbles: true }));
    }

    const editor = findVisible([
      ".ProseMirror[contenteditable='true']",
      ".ql-editor[contenteditable='true']",
      "[class*='editor'][contenteditable='true']",
      "[class*='content'][contenteditable='true']",
      "[contenteditable='true'][data-placeholder*='正文']",
      "[contenteditable='true']",
      "textarea[placeholder*='正文']"
    ]);
    if (!editor || editor === titleInput) return { ok: false, message: "没有找到百家号正文编辑器" };
    if (editor.matches("textarea")) {
      setControlText(editor, inputParagraphs.concat(inputImages.map((url) => `配图：${url}`)).join("\n\n"));
      return { ok: true };
    }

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
    editor.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, inputType: "insertParagraph", data: inputParagraphs.join("\n") }));
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertParagraph", data: inputParagraphs.join("\n") }));
    editor.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  }, title, paragraphs, imagePaths);
  if (!result?.ok) throw new Error(result?.message || "填写百家号正文失败");
  await waitBaijiahaoEditorReady(page).catch(() => null);
  const uploadResult = imagePaths.length > 0
    ? await uploadArticleImages(page, imagePaths, "baijiahao").catch((error) => ({ ok: false, message: error.message }))
    : { ok: false, message: "no_images" };
  if (uploadResult?.ok) {
    await page.evaluateFunction(() => {
      Array.from(document.querySelectorAll("[contenteditable='true'] p, textarea")).forEach((el) => {
        if (/^配图：/.test((el.textContent || el.value || "").trim())) el.remove();
      });
    }).catch(() => undefined);
  }
  return uploadResult;
}

async function saveBaijiahaoDraft(page, expectedTitle, expectedBody, upload = {}) {
  const stop = (message, extra = {}) => ({success:false,status:'needs_user_action',message,submit_count:0,manual_publish:true,...extra});
  const readState = () => page.evaluateFunction(() => {
    const titleElement = document.querySelector("[data-testid='news-title-input'] [contenteditable='true'], [data-lexical-editor], input[placeholder*='标题'], textarea[placeholder*='标题']");
    const body = document.querySelector('#ueditor_0')?.contentDocument?.body;
    return {url:location.href,title:(titleElement?.value || titleElement?.innerText || '').trim(),body:body?.innerText || ''};
  });
  const normalize = value => String(value || '').replace(/\s+/g, '');
  const before = await readState();
  if (!expectedBody || normalize(before.title)!==normalize(expectedTitle) || normalize(before.body)!==normalize(expectedBody)) return stop('草稿标题或完整正文未匹配，未点击保存');
  const saved = await page.evaluateFunction(() => {
    if (/百度安全验证|拖动左侧滑块|验证码/.test(document.body?.innerText || '')) return {ok:false,reason:'平台安全验证需要本人处理'};
    const buttons = [...document.querySelectorAll('button,[role=button]')].filter(el => el.textContent?.trim()==='存草稿' && !el.disabled && el.getAttribute('aria-disabled')!=='true' && el.getBoundingClientRect().width>0);
    if (buttons.length!==1) return {ok:false,reason:'未找到唯一可用的原生存草稿控件'};
    buttons[0].click(); return {ok:true};
  });
  if (!saved?.ok) return stop(saved?.reason || '存草稿控件不可用');
  await sleep(1000);
  const observed = await readState();
  let url;
  try { url = new URL(observed.url); } catch { return stop('保存后没有取得草稿地址'); }
  const id = url.searchParams.get('article_id');
  if (url.origin!=='https://baijiahao.baidu.com' || !/^\d+$/.test(id || '') || !url.pathname.startsWith('/builder/')) return stop('保存后没有取得同稿ID，请人工核验');
  await page.send('Page.navigate',{url:url.href});
  await sleep(1000);
  const reopened = await readState();
  if (normalize(reopened.title)!==normalize(expectedTitle) || normalize(reopened.body)!==normalize(expectedBody)) return stop('同一草稿重开后标题或完整正文不匹配',{platform_article_id:id,management_url:url.href});
  return {success:true,status:'draft_saved',message:'百家号同稿标题正文已重开核验，最终发布由用户完成',platform_article_id:id,management_url:url.href,draft_reopened:true,submit_count:0,manual_publish:true,quality_warnings:upload.ok ? ['封面、话题、声明与可见范围仍需在草稿中核验'] : ['封面未验收通过；话题、声明与可见范围仍需核验']};
}

async function waitBaijiahaoEditorReady(page) {
  return page.waitForFunction(() => {
    const text = document.body?.innerText || "";
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const titleInput = Array.from(document.querySelectorAll("input[placeholder*='标题'], textarea[placeholder*='标题'], [class*='title'] input, [class*='title'] textarea, [class*='title'][contenteditable='true']"))
      .find(visible);
    const editor = Array.from(document.querySelectorAll(".ProseMirror[contenteditable='true'], .ql-editor[contenteditable='true'], [class*='editor'][contenteditable='true'], [class*='content'][contenteditable='true'], [contenteditable='true'], textarea[placeholder*='正文']"))
      .find((item) => visible(item) && item !== titleInput);
    const titleValue = titleInput?.value || titleInput?.textContent || "";
    const editorText = editor?.value || editor?.innerText || editor?.textContent || "";
    return {
      ready: Boolean(titleInput && editor) && (titleValue.trim().length > 0 || editorText.trim().length > 0 || /标题|正文|发布/.test(text)),
      titleLength: titleValue.trim().length,
      editorLength: editorText.trim().length,
      body: text.replace(/\s+/g, " ").slice(0, 500)
    };
  }, [], 15000, 800).catch(() => null);
}

async function uploadBaijiahaoCover(page, imagePath) {
  if (!imagePath) return { ok: false, message: "no_image" };
  const prepared = await page.evaluateFunction((selectText, editText, changeText) => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const coverRoot = document.querySelector("#bjhNewsCover") || Array.from(document.querySelectorAll("div, section"))
      .find((el) => (el.innerText || "").replace(/\s+/g, "").includes(selectText));
    if (!coverRoot) return { ok: false, message: "no_cover_root" };
    const rootText = (coverRoot.innerText || "").replace(/\s+/g, "");
    const hasCoverImage = Array.from(coverRoot.querySelectorAll("img")).some((img) => {
      const rect = img.getBoundingClientRect();
      return rect.width > 40 && rect.height > 40;
    });
    if (hasCoverImage && (rootText.includes(editText) || rootText.includes(changeText))) {
      return { ok: true, already: true };
    }
    const candidates = Array.from(coverRoot.querySelectorAll("div, span, button, [role='button'], img"))
      .filter(visible)
      .map((el) => ({ el, text: (el.textContent || el.getAttribute("alt") || "").replace(/\s+/g, ""), rect: el.getBoundingClientRect() }))
      .filter((item) => item.text.includes(selectText) || (item.rect.width > 80 && item.rect.height > 60));
    const target = candidates.find((item) => item.text.includes(selectText) && item.rect.width <= 260)
      || candidates.find((item) => item.rect.width > 80 && item.rect.height > 60)
      || candidates[0];
    if (!target) return { ok: false, message: "no_cover_trigger" };
    target.el.scrollIntoView({ block: "center", inline: "center" });
    const rect = target.el.getBoundingClientRect();
    return { ok: true, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }, "\u9009\u62e9\u5c01\u9762", "\u7f16\u8f91", "\u66f4\u6362");

  if (!prepared?.ok) return prepared || { ok: false, message: "cover_prepare_failed" };
  if (!prepared.already) {
    await page.click(prepared.x, prepared.y);
    await sleep(2500);
    await page.uploadFiles([imagePath], "input[type=\"file\"][accept*=\"image\"], input[type=\"file\"]");
    await sleep(8000);
    const confirm = await page.evaluateFunction((confirmText) => {
      const visible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
      };
      const buttons = Array.from(document.querySelectorAll(".cheetah-modal-wrap button, .cheetah-modal button, button, [role='button']"))
        .filter((el) => visible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true");
      const button = buttons.find((el) => (el.textContent || "").replace(/\s+/g, "").startsWith(confirmText));
      if (!button) return { ok: false, message: "no_cover_confirm" };
      button.scrollIntoView({ block: "center", inline: "center" });
      const rect = button.getBoundingClientRect();
      return { ok: true, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }, "\u786e\u5b9a");
    if (!confirm?.ok) return confirm || { ok: false, message: "cover_confirm_failed" };
    await page.click(confirm.x, confirm.y);
    await sleep(5000);
  }

  const state = await page.evaluateFunction((editText, changeText, missingText) => {
    const coverRoot = document.querySelector("#bjhNewsCover") || Array.from(document.querySelectorAll("div, section"))
      .find((el) => (el.innerText || "").replace(/\s+/g, "").includes(missingText));
    const rootText = (coverRoot?.innerText || "").replace(/\s+/g, "");
    const imageCount = coverRoot
      ? Array.from(coverRoot.querySelectorAll("img")).filter((img) => {
          const rect = img.getBoundingClientRect();
          return rect.width > 40 && rect.height > 40;
        }).length
      : 0;
    return {
      ok: imageCount > 0 && !rootText.includes(missingText) && (rootText.includes(editText) || rootText.includes(changeText)),
      imageCount,
      coverText: rootText.slice(0, 200)
    };
  }, "\u7f16\u8f91", "\u66f4\u6362", "\u8bf7\u6dfb\u52a0\u5c01\u9762");
  return { ...state, uploaded: state?.ok ? 1 : 0 };
}

module.exports = {fillBaijiahaoEditor, fillBaijiahaoEditorLegacyUnused, saveBaijiahaoDraft, waitBaijiahaoEditorReady, uploadBaijiahaoCover};
