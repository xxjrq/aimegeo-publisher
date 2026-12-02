'use strict';

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { captureToutiaoLayout, requireToutiaoLayoutBeforeSubmit } = require('./toutiao-layout');
const { prepareVerifiedToutiaoCover, requireVerifiedToutiaoCover } = require('./toutiao-cover');
const { uploadArticleImages, selectPublicationTaskTab, safeToutiaoUploadError, saveToutiaoUploadEvidence, toutiaoUploadTargets } = require('./image-upload');
const { sleep, markdownToParagraphs, escapeHTML, firstNonEmpty, collectSelfMediaImageSources, uniqueStrings, pendingSubmissionReceipt, reconnectTargetPage, captureEvidenceScreenshot, evaluateFunctionWithTimeout } = require('./shared/publish-utils');

async function setToutiaoOriginalTitle(page, title) {
  return page.evaluateFunction(expected => {
    const input=document.querySelector("textarea[placeholder*='请输入文章标题']");
    if(!input)return {ok:false,message:'没有找到头条标题输入框'};
    input.focus();
    const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value')?.set;
    setter?setter.call(input,expected):(input.value=expected);
    input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:expected}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
    if(input.value!==expected)return {ok:false,message:'头条原生标题回读不匹配，原题不裁剪，未写正文或上传'};
    const limit=input.maxLength;
    if(limit>=0&&expected.length>limit)return {ok:false,title_limit:limit,message:`头条原生标题输入框限制${limit}个字符；原题保持不变，未写正文或上传`};
    if(input.validity?.valid===false)return {ok:false,message:input.validationMessage||'头条原生标题校验未通过，未写正文或上传'};
    return {ok:true,title:input.value,title_limit:limit};
  },title);
}

async function fillToutiaoEditor(page, title, markdown, imagePaths, options = {}) {
  const log = typeof options.log === "function" ? options.log : null;
  let bodyHTML;
  try { bodyHTML = toutiaoMarkdownToRichTextHTML(markdown, title); }
  catch (error) { return { ok: false, formatOk: false, message: error.message }; }
  const fallbackParagraphs = markdownToParagraphs(markdown);
  const formatExpectation = buildToutiaoMarkdownFormatExpectation(markdown, title, bodyHTML);
  await enterToutiaoEditMode(page);
  const nativeTitle=await setToutiaoOriginalTitle(page,title);
  if(!nativeTitle.ok)return {ok:false,formatOk:false,...nativeTitle};
  const payloadKey = await page.setPagePayload("__toutiaoFill", {
    inputTitle: title,
    inputHTML: bodyHTML,
    inputParagraphs: fallbackParagraphs,
    expectation: formatExpectation
  });
  const result = await page.evaluateStoredFunction((data) => {
    if (!data) return { ok: false, message: "头条填充数据缺失" };
    const { inputTitle, inputHTML, inputParagraphs, expectation } = data;
    const dispatchEditorChange = (editor, text) => {
      editor.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, inputType: "insertFromPaste", data: text }));
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertFromPaste", data: text }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const sanitizeForToutiao = (root) => {
      root.querySelectorAll("script, style, iframe, object, embed, form, input, textarea, button").forEach((item) => item.remove());
      root.querySelectorAll("*").forEach((node) => {
        Array.from(node.attributes || []).forEach((attr) => {
          const name = attr.name.toLowerCase();
          const value = String(attr.value || "");
          if (name.startsWith("on") || name === "style" || value.trim().toLowerCase().startsWith("javascript:")) {
            node.removeAttribute(attr.name);
          }
        });
      });
      root.querySelectorAll("a[href]").forEach((link) => {
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noopener noreferrer");
      });
      // Toutiao turns PRE into its native code editor. A synthetic label
      // inside PRE becomes part of the program text (e.g. “代码curl”).
    };
    const buildFallbackHTML = () => inputParagraphs.map((text) => {
      const p = document.createElement("p");
      p.textContent = text;
      return p.outerHTML;
    }).join("");
    const readState = (editor) => {
      const text = String(editor.innerText || editor.textContent || "").trim();
      return {
        contentLength: text.replace(/\s+/g, "").length,
        headingCount: editor.querySelectorAll("h1,h2,h3,h4,h5,h6").length,
        listItemCount: editor.querySelectorAll("li").length,
        codeBlockCount: editor.querySelectorAll("pre, code").length,
        blockquoteCount: editor.querySelectorAll("blockquote").length,
        strongCount: editor.querySelectorAll("strong,b").length,
        tableCount: editor.querySelectorAll("table").length,
        htmlPreview: editor.innerHTML.slice(0, 800),
        textPreview: text.slice(0, 500)
      };
    };
    const validateState = (state) => {
      const expectedLength = Math.max(20, Math.floor(Number(expectation.contentLength || 0) * 0.55));
      const contentOk = state.contentLength >= expectedLength;
      const headingOk = Number(expectation.headingCount || 0) === 0
        || state.headingCount >= Math.min(Number(expectation.headingCount || 0), 3);
      const listOk = Number(expectation.listItemCount || 0) === 0
        || state.listItemCount >= Math.min(Number(expectation.listItemCount || 0), 3);
      const codeOk = Number(expectation.codeFenceCount || 0) === 0
        || state.codeBlockCount > 0;
      const quoteOk = Number(expectation.blockquoteCount || 0) === 0
        || state.blockquoteCount > 0;
      const strongOk = Number(expectation.strongCount || 0) === 0
        || state.strongCount > 0;
      const tableOk = Number(expectation.tableCount || 0) === 0 || state.tableCount === Number(expectation.tableCount);
      return {
        ok: contentOk && headingOk && listOk && codeOk && quoteOk && strongOk && tableOk,
        tableOk,
        contentOk,
        headingOk,
        listOk,
        codeOk,
        quoteOk,
        strongOk,
        expectedLength
      };
    };
    const editor = document.querySelector(".ProseMirror[contenteditable='true']");
    if (!editor) return { ok: false, message: "没有找到头条正文编辑器" };
    editor.focus();
    editor.innerHTML = inputHTML || buildFallbackHTML();
    sanitizeForToutiao(editor);
    dispatchEditorChange(editor, editor.innerText || inputParagraphs.join("\n"));
    let state = readState(editor);
    let validation = validateState(state);

    if (!validation.ok && document.queryCommandSupported?.("insertHTML")) {
      editor.innerHTML = "";
      document.execCommand("insertHTML", false, inputHTML || buildFallbackHTML());
      sanitizeForToutiao(editor);
      dispatchEditorChange(editor, editor.innerText || inputParagraphs.join("\n"));
      state = readState(editor);
      validation = validateState(state);
    }

    if (!validation.ok) {
      return {
        ok: false,
        message: "头条正文富文本格式写入未通过校验",
        validation,
        state,
        expectation
      };
    }
    return { ok: true, validation, state, expectation };
  }, payloadKey);
  if (!result?.ok) return { ok: false, formatOk: false, message: result?.message || "填写头条正文失败", richTextState: result };
  await enterToutiaoEditMode(page);
  await waitToutiaoEditorReady(page);
  let uploadResult = {
    ok: true,
    message: "no_images",
    uploaded: 0,
    requested: Array.isArray(imagePaths) ? imagePaths.length : 0,
    detail: "头条未配置配图"
  };
  if (Array.isArray(imagePaths) && imagePaths.length > 0) {
    uploadResult = await uploadArticleImages(page, imagePaths, "toutiao", {
      nativeUploadFocus: options.nativeUploadFocus, evidenceDir: options.evidenceDir, log
    }).catch((error) => {
      const failure = safeToutiaoUploadError(error);
      if (log) log('body_upload_failed', {phase: error.toutiaoUploadPhase || 'prepare_body_upload', ...failure});
      if (!error.toutiaoUploadEvidenceSaved) saveToutiaoUploadEvidence(options.evidenceDir, {
        phase: error.toutiaoUploadPhase || 'prepare_body_upload', selector_family: 'image_file_input',
        targets: toutiaoUploadTargets(imagePaths), failure, observed_at: new Date().toISOString()
      });
      return {ok: false, message: 'toutiao_image_upload_failed', uploaded: 0, detail: failure.message};
    });
  }
  if (log) {
    log("body_images_inserted", {
      requested: Array.isArray(imagePaths) ? imagePaths.length : 0,
      uploaded: Number(uploadResult?.uploaded || 0),
      ok: uploadResult?.ok !== false,
      message: uploadResult?.message || ""
    });
  }
  const finalFormat = await captureToutiaoRichTextState(page, formatExpectation).catch((error) => ({
    ok: false,
    message: error.message
  }));
  if (!finalFormat?.ok) {
    return {
      ...(uploadResult || {}),
      ok: false,
      formatOk: false,
      message: finalFormat?.message || "头条 Markdown 富文本格式验收失败",
      richTextState: finalFormat
    };
  }
  const layoutInput = { title, bodyHTML };
  const nativeLayout = await captureToutiaoLayout(page, layoutInput, 'editor').catch(error => ({ ok: false, status: 'format_failed', message: error.message }));
  if (!nativeLayout.ok && log) {
    const structure = await page.evaluateFunction(() => {
      const candidates = [...document.querySelectorAll('[contenteditable="true"]')];
      return {
        contenteditable_candidates: candidates.map((el) => ({
          tag: el.tagName, class_name: String(el.className || '').slice(0, 120),
          text_chars: String(el.innerText || el.textContent || '').length,
          child_tags: [...el.children].slice(0, 24).map((child) => child.tagName),
          image_count: el.querySelectorAll('img').length,
          children: [...el.children].slice(0, 24).map((child) => ({
            tag: child.tagName, class_name: String(child.className || '').slice(0, 120),
            text_preview: /图片描述/.test(String(child.innerText || child.textContent || ''))
              ? String(child.innerText || child.textContent || '').trim().slice(0, 80) : '',
            placeholder: child.getAttribute('data-placeholder') || child.getAttribute('placeholder') || '',
            contenteditable: child.getAttribute('contenteditable'),
            image_count: child.querySelectorAll('img').length,
            descendant_tags: [...child.querySelectorAll('*')].slice(0, 12).map((node) => node.tagName),
          })),
          images: [...el.querySelectorAll('img')].slice(0, 12).map((img) => ({
            width: img.naturalWidth || 0, height: img.naturalHeight || 0,
            visible: (() => { const r=img.getBoundingClientRect(), s=getComputedStyle(img); return r.width>0 && r.height>0 && s.display!=='none' && s.visibility!=='hidden'; })(),
            parent_tag: img.parentElement?.tagName || '',
            parent_class: String(img.parentElement?.className || '').slice(0, 100),
            has_src: Boolean(img.getAttribute('src')),
          })),
        })),
      };
    }).catch(() => ({contenteditable_candidates:[]}));
    log('native_layout_rejected', {native_layout:nativeLayout, structure});
  }
  if (!nativeLayout.ok) return { ...uploadResult, ok: false, formatOk: false, message: nativeLayout.message, nativeLayout };
  return {
    ...uploadResult,
    ok: uploadResult?.ok !== false,
    formatOk: true,
    layoutInput,
    nativeLayout,
    richTextState: finalFormat
  };
}

async function selectToutiaoNoCover(page) {
  await page.evaluateFunction(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => undefined);
  await sleep(1000);
  const clicked = await page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el || typeof el.getBoundingClientRect !== "function") return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const clickElement = (el) => {
      el.scrollIntoView({ block: "center", inline: "center" });
      ["pointerdown", "mousedown", "mouseup", "click"].forEach((type) => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      });
      el.click?.();
    };
    const roots = Array.from(document.querySelectorAll(".article-cover, [class*='article-cover'], section, form, div"))
      .filter(visible);
    const bySmallest = (items) => items.sort((a, b) => a.getBoundingClientRect().height - b.getBoundingClientRect().height)[0];
    const root = bySmallest(roots.filter((el) => /展示封面/.test(el.textContent || "") && /无封面/.test(el.textContent || "")))
      || bySmallest(roots.filter((el) => /无封面/.test(el.textContent || "")))
      || document;
    const option = Array.from(root.querySelectorAll("label, [role='radio'], [class*='radio'], span, div, input"))
      .filter(visible)
      .map((el) => {
        const text = [
          el.textContent,
          el.getAttribute?.("aria-label"),
          el.getAttribute?.("title"),
          el.value
        ].filter(Boolean).join(" ").replace(/\s+/g, "");
        const rect = el.getBoundingClientRect();
        return { el, text, area: rect.width * rect.height };
      })
      .filter((item) => item.text.includes("无封面"))
      .sort((a, b) => {
        const exactDelta = Number(b.text === "无封面") - Number(a.text === "无封面");
        if (exactDelta) return exactDelta;
        return a.area - b.area;
      })[0]?.el;
    if (!option) {
      return {
        ok: false,
        message: "no_no_cover_option",
        coverText: String(root.textContent || "").replace(/\s+/g, " ").slice(0, 300)
      };
    }
    const target = option.closest("label, [role='radio'], [class*='radio']") || option;
    clickElement(target);
    return { ok: true, message: "clicked_no_cover", text: String(target.textContent || option.textContent || "").trim() };
  });
  await sleep(800);
  const state = await page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el || typeof el.getBoundingClientRect !== "function") return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const roots = Array.from(document.querySelectorAll(".article-cover, [class*='article-cover'], section, form, div"))
      .filter(visible);
    const bySmallest = (items) => items.sort((a, b) => a.getBoundingClientRect().height - b.getBoundingClientRect().height)[0];
    const root = bySmallest(roots.filter((el) => /展示封面/.test(el.textContent || "") && /无封面/.test(el.textContent || "")))
      || bySmallest(roots.filter((el) => /无封面/.test(el.textContent || "")))
      || document;
    const labels = Array.from(root.querySelectorAll("label, [role='radio'], [class*='radio']"))
      .filter(visible);
    const option = labels.find((el) => (el.textContent || "").replace(/\s+/g, "").includes("无封面"));
    const className = String(option?.className || "");
    const input = option?.querySelector?.("input[type='radio']") || null;
    const checkedDescendant = option?.querySelector?.("[aria-checked='true'], [class*='checked'], [class*='selected'], [class*='active']") || null;
    const selected = Boolean(
      input?.checked
      || option?.getAttribute?.("aria-checked") === "true"
      || checkedDescendant
      || /checked|selected|active/i.test(className)
    );
    return {
      ok: Boolean(option),
      selected,
      className,
      text: String(option?.textContent || "").trim()
    };
  }).catch((error) => ({ ok: false, selected: false, message: String(error?.message || error) }));
  return { ...(clicked || {}), cover: state, selected: Boolean(state?.selected) };
}

async function selectToutiaoSingleCover(page) {
  await page.evaluateFunction(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => undefined);
  await sleep(1000);
  const clicked = await page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el || typeof el.getBoundingClientRect !== "function") return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const clickElement = (el) => {
      el.scrollIntoView({ block: "center", inline: "center" });
      ["pointerdown", "mousedown", "mouseup", "click"].forEach((type) => {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
      });
      el.click?.();
    };
    const roots = Array.from(document.querySelectorAll(".article-cover, [class*='article-cover'], section, form, div"))
      .filter(visible);
    const root = roots.find((el) => /单图/.test(el.textContent || "") && /展示封面/.test(el.textContent || ""))
      || roots.find((el) => /单图/.test(el.textContent || ""))
      || document;
    const option = Array.from(root.querySelectorAll("label, [role='radio'], [class*='radio'], span, div, input"))
      .filter(visible)
      .find((el) => {
        const text = [
          el.textContent,
          el.getAttribute?.("aria-label"),
          el.getAttribute?.("title"),
          el.value
        ].filter(Boolean).join(" ").replace(/\s+/g, "");
        return text.includes("单图");
      });
    if (!option) return { ok: false, message: "no_single_cover_option" };
    const target = option.closest("label, [role='radio'], [class*='radio']") || option;
    clickElement(target);
    return { ok: true, message: "clicked_single_cover" };
  });
  await sleep(800);
  const state = await page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el || typeof el.getBoundingClientRect !== "function") return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const roots = Array.from(document.querySelectorAll(".article-cover, [class*='article-cover'], section, form, div"))
      .filter(visible);
    const root = roots.find((el) => /单图/.test(el.textContent || "") && /展示封面/.test(el.textContent || ""))
      || roots.find((el) => /单图/.test(el.textContent || ""))
      || document;
    const labels = Array.from(root.querySelectorAll("label, [role='radio'], [class*='radio']"))
      .filter(visible);
    const option = labels.find((el) => (el.textContent || "").replace(/\s+/g, "").includes("单图"));
    const className = String(option?.className || "");
    const input = option?.querySelector?.("input[type='radio']") || null;
    const checkedDescendant = option?.querySelector?.("[aria-checked='true'], [class*='checked'], [class*='selected'], [class*='active']") || null;
    return {
      ok: Boolean(option),
      selected: Boolean(
        input?.checked
        || option?.getAttribute?.("aria-checked") === "true"
        || checkedDescendant
        || /checked|selected|active/i.test(className)
      )
    };
  }).catch((error) => ({ ok: false, selected: false, message: String(error?.message || error) }));
  return { ...(clicked || {}), selected: Boolean(state?.selected) };
}

async function prepareToutiaoSingleCover(page, coverImagePath, options = {}) {
  return prepareVerifiedToutiaoCover(page, coverImagePath, {
    ...options,
    selectSingleCover: () => selectToutiaoSingleCover(page)
  });
}

async function selectToutiaoCoverFromBodyImages(page) {
  const selected = await page.evaluateFunction(() => {
    const root = document.querySelector(".article-cover");
    if (!root) return { ok: false, message: "no_cover_root" };
    const seed = root.querySelector(".article-cover-add") || root;
    const fiberKey = Object.keys(seed).find((key) => key.startsWith("__reactInternalInstance$"));
    if (!fiberKey || !seed[fiberKey]) return { ok: false, message: "cover_react_fiber_missing" };
    const dedupe = (items) => {
      const seen = new Set();
      const output = [];
      for (const item of items) {
        const key = String(item?.uri || item?.web_uri || item?.url || "").trim();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        output.push(item);
      }
      return output;
    };
    let cursor = seed[fiberKey];
    let picked = null;
    while (cursor) {
      const props = cursor.memoizedProps || {};
      if (
        Array.isArray(props.bodyImages)
        && typeof props.onChange === "function"
        && Array.isArray(props.value)
      ) {
        picked = props;
        break;
      }
      cursor = cursor.return;
    }
    if (!picked) return { ok: false, message: "cover_react_state_not_found" };
    const bodyImages = dedupe((picked.bodyImages || []).filter((item) => item && (item.url || item.web_uri || item.uri)))
      .sort((a, b) => Number(a?.pos || 0) - Number(b?.pos || 0));
    if (!bodyImages.length) {
      return { ok: false, message: "cover_body_images_empty" };
    }
    if (typeof picked.onTypeChange === "function") picked.onTypeChange(2);
    picked.onChange([bodyImages[0]]);
    return {
      ok: true,
      bodyImageCount: bodyImages.length,
      candidate: {
        url: String(bodyImages[0].url || ""),
        uri: String(bodyImages[0].uri || ""),
        web_uri: String(bodyImages[0].web_uri || ""),
        pos: Number(bodyImages[0].pos || 0),
        width: Number(bodyImages[0].width || 0),
        height: Number(bodyImages[0].height || 0)
      }
    };
  });
  if (!selected?.ok) return selected || { ok: false, message: "cover_body_images_unknown" };
  await sleep(1500);
  const verified = await page.evaluateFunction(() => {
    const root = document.querySelector(".article-cover");
    if (!root) return { ok: false, count: 0 };
    const count = Array.from(root.querySelectorAll("img, [style*='background-image']")).filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 40 && rect.height > 40;
    }).length;
    const text = String(root.innerText || "").replace(/\s+/g, "");
    return {
      ok: count > 0 || /编辑|替换/.test(text),
      count
    };
  }).catch(() => ({ ok: false, count: 0 }));
  return {
    ...selected,
    ok: Boolean(verified?.ok),
    count: Number(verified?.count || 0),
    message: verified?.ok ? "cover_ready_from_body_images" : "cover_body_images_not_applied"
  };
}

async function captureToutiaoRichTextState(page, expectation = {}) {
  return page.evaluateFunction((expected) => {
    const editor = document.querySelector(".ProseMirror[contenteditable='true']");
    if (!editor) return { ok: false, message: "没有找到头条正文编辑器" };
    const text = String(editor.innerText || editor.textContent || "").trim();
    const state = {
      contentLength: text.replace(/\s+/g, "").length,
      headingCount: editor.querySelectorAll("h1,h2,h3,h4,h5,h6").length,
      listItemCount: editor.querySelectorAll("li").length,
      codeBlockCount: editor.querySelectorAll("pre, code").length,
      blockquoteCount: editor.querySelectorAll("blockquote").length,
      strongCount: editor.querySelectorAll("strong,b").length,
      tableCount: editor.querySelectorAll("table").length,
      placeholderCount: editor.querySelectorAll("[data-aigeo-image-placeholder='true']").length,
      textPreview: text.slice(0, 500),
      htmlPreview: editor.innerHTML.slice(0, 800)
    };
    const expectedLength = Math.max(20, Math.floor(Number(expected.contentLength || 0) * 0.55));
    const contentOk = state.contentLength >= expectedLength;
    const headingOk = Number(expected.headingCount || 0) === 0
      || state.headingCount >= Math.min(Number(expected.headingCount || 0), 3);
    const listOk = Number(expected.listItemCount || 0) === 0
      || state.listItemCount >= Math.min(Number(expected.listItemCount || 0), 3);
    const codeOk = Number(expected.codeFenceCount || 0) === 0
      || state.codeBlockCount > 0;
    const quoteOk = Number(expected.blockquoteCount || 0) === 0
      || state.blockquoteCount > 0;
    const strongOk = Number(expected.strongCount || 0) === 0
      || state.strongCount > 0;
    const tableOk = Number(expected.tableCount || 0) === 0 || state.tableCount === Number(expected.tableCount);
    const ok = contentOk && headingOk && listOk && codeOk && quoteOk && strongOk && tableOk;
    return {
      ok,
      ...state,
      checks: { contentOk, headingOk, listOk, codeOk, quoteOk, strongOk, tableOk, expectedLength },
      expectation: expected,
      message: ok
        ? ""
        : !contentOk
          ? `头条正文长度异常: ${state.contentLength}/${expectedLength}`
          : !headingOk
            ? `头条标题结构丢失: ${state.headingCount}/${expected.headingCount}`
            : !listOk
              ? `头条列表结构丢失: ${state.listItemCount}/${expected.listItemCount}`
              : !tableOk
              ? "头条表格结构丢失"
            : !codeOk
                ? "头条代码块结构丢失"
                : !quoteOk
                  ? "头条引用结构丢失"
                  : "头条加粗结构丢失"
    };
  }, expectation);
}

async function submitToutiao(page, expectedTitle, evidenceDir, options = {}) {
  if (options.layoutInput?.title !== expectedTitle) return { success: false, status: 'format_failed', message: '头条排版计划与投稿标题不一致', submit_count: 0 };
  // Missing plans are blocked, including callers that bypass the normal fill path.
  const initialLayout = await captureToutiaoLayout(page, options.layoutInput, 'editor').catch(error => ({ ok: false, status: 'format_failed', message: error.message }));
  if (!initialLayout.ok) return { success: false, status: 'format_failed', message: initialLayout.message, layout: initialLayout, submit_count: 0 };
  const coverImagePath = String(options.coverImagePath || "").trim();
  const expectedImages = options.expectedImages || {};
  const log = typeof options.log === "function" ? options.log : null;
  const httpBase = options.httpBase;
  const target = options.target;
  const reconnectToutiaoPage = async (stage) => {
    if (!httpBase) return page;
    try {
      page = await reconnectTargetPage(httpBase, page, "mp.toutiao.com", target);
    } catch (error) {
      if (log) log(stage || "reconnect_failed", { message: String(error?.message || error) });
    }
    return page;
  };
  const clickPreviewPublish = async () => page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const controls = Array.from(document.querySelectorAll("button.publish-btn-last, button.publish-btn, button, [role='button']"))
      .filter(visible);
    const candidates = controls.filter((item) => {
      const text = (item.textContent || "").replace(/\s+/g, "");
      const className = String(item.className || "");
      const disabled = item.disabled || item.getAttribute("aria-disabled") === "true" || /disabled/.test(className);
      return !disabled && text === "预览并发布";
    });
    const button = candidates.length === 1 ? candidates[0] : null;
    if (!button) return false;
    button.scrollIntoView({ block: "center", inline: "center" });
    button.click?.();
    return true;
  });
  await enterToutiaoEditMode(page);
  await waitToutiaoEditorReady(page);
  await reconnectToutiaoPage("reconnect_before_cover_failed");
  const selectCover = async () => {
    if (expectedImages.coverRequired) {
      if(options.retainedCoverProof){
        const proof=await requireVerifiedToutiaoCover(page,coverImagePath,options.retainedCoverProof);
        return {ok:true,selected:true,proof,reused_original:true};
      }
      return prepareToutiaoSingleCover(page, coverImagePath, { log, evidenceDir, nativeUploadFocus: options.nativeUploadFocus }).catch((error) => ({
        ok: false,
        message: String(error?.message || error)
      }));
    }
    return selectToutiaoNoCover(page).catch((error) => ({
      ok: false,
      message: String(error?.message || error)
    }));
  };
  const coverState = await selectCover();
  if (!coverState?.ok || coverState?.selected === false) {
    if(options.diagnosticScreenshots===true) await captureEvidenceScreenshot(page, path.join(evidenceDir, "toutiao-no-cover-failed.png"), { log, stage: "cover_failed" });
    return { success:false,status:"needs_user_action",message:coverState?.message || "封面未确认，已停止发布",submit_count:0 };
  }
  if(options.diagnosticScreenshots===true) await captureEvidenceScreenshot(page, path.join(evidenceDir, "toutiao-cover-selected.png"), { log, stage: "cover_selected" });

  await reconnectToutiaoPage("reconnect_failed");

  let previewSelection;
  try {
    if (typeof page.bridgeCommand === 'function') {
      previewSelection = await selectPublicationTaskTab(page, options);
    }
    const editorLayout = await captureToutiaoLayout(page, options.layoutInput, 'editor').catch(error => ({ ok: false, status: 'format_failed', message: error.message }));
    if (!editorLayout.ok) return { success: false, status: 'format_failed', message: editorLayout.message, layout: editorLayout, submit_count: 0 };
    let clicked;
    if (typeof page.bridgeCommand === 'function') {
      const preview = await enterToutiaoNativePreview(page, expectedTitle);
      fs.writeFileSync(path.join(evidenceDir, 'toutiao-preview-preparation.json'), JSON.stringify(preview, null, 2), {mode: 0o600});
      if (!preview.ok) return {success: false, status: 'format_failed', message: preview.message, submit_count: 0};
      clicked = true;
    } else clicked = await clickPreviewPublish();
    if (!clicked) {
      if (log) log("publish_button_not_found", { message: "未找到头条发布按钮，未重复点击" });
      if(options.diagnosticScreenshots===true) await captureEvidenceScreenshot(page, path.join(evidenceDir, "toutiao-publish-btn-missing.png"), { log, stage: "btn_missing" });
      throw new Error("没有找到头条发布按钮");
    }
    // Preview rendering happens before final confirmation; this is still pre-submit.
    if (typeof page.bridgeCommand !== 'function') await sleep(10000);
    if(options.diagnosticScreenshots===true) await page.screenshot(path.join(evidenceDir, "toutiao-after-preview-click.png")).catch(() => undefined);
    let previewLayout;
    try {
      if (!await confirmToutiaoPublish(page, async () => {
        // Re-read immediately before the only final click; intent/hold checks run after layout.
        if (expectedImages.coverRequired) await requireVerifiedToutiaoCover(page, coverImagePath, coverState.proof);
        previewLayout = await requireToutiaoLayoutBeforeSubmit(page, options.layoutInput, options.beforeSubmit);
        fs.writeFileSync(path.join(evidenceDir, 'toutiao-native-layout.json'), JSON.stringify({ editor: editorLayout, mobile_preview: previewLayout }, null, 2));
      })) throw new Error("未确认最终提交，保留原稿等待核验");
    } catch (error) {
      if (!error.layout) throw error;
      fs.writeFileSync(path.join(evidenceDir, 'toutiao-native-layout-failed.json'), JSON.stringify(error.layout, null, 2));
      return { success: false, status: 'format_failed', message: error.message, layout: error.layout, submit_count: 0 };
    }
    if (log) log("publish_submitted", { title: expectedTitle });
    // Keep the synchronous receipt read on the native page and within a short
    // budget. Public-page verification is deferred to the asynchronous readback.
    const result = await queryToutiaoStatus(page, expectedTitle, { retries: 2, interval: 250, pages: 1, pageSize: 20, fetchTimeoutMs: 1800 });
    if (result?.success) {
      return {
        success: true,
        status: "submitted",
        ...(result.id ? { platform_article_id: result.id } : {}),
        message: `头条原生列表已确认接收，状态：${result.status || "已提交"}；公开页核验待异步执行`
      };
    }
    return pendingSubmissionReceipt("头条", result?.title
      ? `原生列表显示${result.status || "未知"}，尚无可确认回执`
      : "10秒内原生列表未匹配目标标题");
  } finally {
    if (previewSelection) {
      const restored = await previewSelection.restore().catch(() => ({restored: false}));
      if (log) log('native_preview_focus_restored', {focus_requested: false, restored: restored?.restored === true});
    }
  }
}

// Native UI only. The title stays frozen; multi-title fields are never invented.
// A preview click is one-shot, followed by bounded reads of the first-party frame.
async function enterToutiaoNativePreview(page, expectedTitle, options = {}) {
  const wait = options.wait || sleep, now = options.now || Date.now;
  const timeoutMs = options.timeoutMs ?? 10000, deadline = now() + timeoutMs;
  const proof = {ok: false, phase: 'single_title', preview_clicks: 0, focus_requested: false};
  const readMode = () => page.evaluateFunction(title => {
    const titles = [...document.querySelectorAll('textarea[placeholder*="请输入文章标题"]')];
    const modes = [...document.querySelectorAll('label.byte-radio')].filter(node => /^(单标题|多标题)$/.test(node.innerText.trim()));
    const labels = modes.filter(node => node.innerText.trim() === '单标题');
    const selector = 'label.byte-radio:has(input[value="0"]) .byte-radio-inner';
    const label = labels.length === 1 ? labels[0] : null;
    if (label) label.scrollIntoView({block: 'center'});
    return {page_ready: document.readyState === 'complete', title_matches: titles.length === 1 && titles[0].value === title,
      mode_control_count: modes.length, single_control_count: labels.length,
      selector_unique: document.querySelectorAll(selector).length === 1, selected: Boolean(label?.querySelector('.byte-radio-inner.checked')),
      multi_title_active: modes.some(node => node.innerText.trim() === '多标题' && node.querySelector('.byte-radio-inner.checked')),
      extra_title_fields: document.querySelectorAll('input[placeholder="请输入标题"]').length};
  }, expectedTitle);
  proof.title_before = await readMode();
  while (!proof.title_before.page_ready && now() < deadline) {
    await wait(Math.min(250, Math.max(1, deadline - now())));proof.title_before = await readMode();
  }
  const singleTitleWithoutModeControl = value => value.page_ready && value.title_matches && value.mode_control_count === 0
    && value.extra_title_fields === 0 && value.multi_title_active === false;
  if (!proof.title_before.page_ready || !proof.title_before.title_matches || (!singleTitleWithoutModeControl(proof.title_before)
    && (proof.title_before.single_control_count !== 1 || !proof.title_before.selector_unique))) {
    return {...proof, message: '头条单标题控件或冻结标题未确认，已停止提交'};
  }
  if (!singleTitleWithoutModeControl(proof.title_before) && !proof.title_before.selected) await page.bridgeCommand('click', {
    selector: 'label.byte-radio:has(input[value="0"]) .byte-radio-inner', mode: 'dom'});
  for (;;) {
    proof.title_after = await readMode();
    if (proof.title_after.page_ready && proof.title_after.title_matches && proof.title_after.extra_title_fields === 0
      && !proof.title_after.multi_title_active && (proof.title_after.selected || singleTitleWithoutModeControl(proof.title_after))) break;
    if (now() >= deadline) return {...proof, message: '头条单标题状态未生效，已停止提交'};
    await wait(Math.min(250, Math.max(1, deadline - now())));
  }
  proof.phase = 'preview_control';
  proof.control = await page.evaluateFunction(() => {
    const candidates = [...document.querySelectorAll('button')].filter(node => node.textContent.trim() === '预览并发布');
    if (candidates.length !== 1) return {allowed: false, count: candidates.length};
    const node = candidates[0];node.scrollIntoView({block: 'center'});
    const rect = node.getBoundingClientRect(), hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    const disabled = node.disabled === true || node.getAttribute('aria-disabled') === 'true';
    const inViewport = rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
    const hitTest = Boolean(hit && (hit === node || node.contains(hit)));
    return {allowed: !disabled && inViewport && hitTest && getComputedStyle(node).pointerEvents !== 'none',
      count: 1, disabled, in_viewport: inViewport, hit_test: hitTest};
  });
  if (!proof.control.allowed || page.__toutiaoNativePreviewAttempted) return {...proof, message: '头条预览按钮未确认或已点击，已停止提交'};
  const snapshot = await page.bridgeCommand('snapshot', {compact: true, maxElements: 120, textMode: 'none'});
  const candidates = snapshot?.interactive?.filter(item => item.tag === 'button' && item.text?.trim() === '预览并发布' && item.disabled !== true) || [];
  if (candidates.length !== 1 || !candidates[0].ref) return {...proof, message: '头条预览按钮不唯一，已停止提交'};
  page.__toutiaoNativePreviewAttempted = true;proof.preview_clicks = 1;
  await page.bridgeCommand('click', {selector: candidates[0].ref, mode: 'dom'});
  proof.phase = 'await_preview';
  for (;;) {
    if (page.abortSignal?.aborted) throw page.abortSignal.reason || new Error('任务已取消');
    proof.preview = await page.evaluateFunction(() => {
      const docs = [];
      for (const frame of document.querySelectorAll('iframe')) {
        try {
          const url = new URL(frame.getAttribute('src') || '', location.href), rect = frame.getBoundingClientRect();
          if (url.origin === 'https://mp.toutiao.com' && url.pathname === '/feoffline/mp-article-preview/graphic'
            && rect.width > 0 && rect.height > 0 && frame.contentDocument) docs.push(frame.contentDocument);
        } catch {}
      }
      const bodies = docs.flatMap(doc => [...doc.querySelectorAll('.article-content')]);
      const titles = docs.flatMap(doc => [...doc.querySelectorAll('h1')].filter(node => !bodies.some(body => body.contains(node))));
      return {frame_count: docs.length, body_count: bodies.length, title_count: titles.length,
        body_ready: bodies.length === 1 && Boolean(bodies[0].textContent.trim()),
        title_ready: titles.length === 1 && Boolean(titles[0].textContent.trim())};
    });
    if (proof.preview.frame_count === 1 && proof.preview.body_ready && proof.preview.title_ready) return {...proof, ok: true, phase: 'preview_ready'};
    if (now() >= deadline) return {...proof, message: '头条原生预览未在限定时间内就绪，已停止提交'};
    await wait(Math.min(250, Math.max(1, deadline - now())));
  }
}

async function queryToutiaoStatus(page, expectedTitle, options) {
  const { retries = 3, interval = 3000, pages = 1, pageSize = 10, fetchTimeoutMs = 1800 } = options || {};
  const now = typeof options?.now === 'function' ? options.now : Date.now;
  const wait = typeof options?.wait === 'function' ? options.wait : sleep;
  const read = typeof options?.read === 'function' ? options.read : evaluateFunctionWithTimeout;
  const totalTimeoutMs = Math.max(1, Number(options?.totalTimeoutMs) || 9000);
  const deadline = now() + totalTimeoutMs;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      const remaining = deadline - now();
      if (remaining <= 0) break;
      await wait(Math.min(interval, remaining));
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    const result = await read(page, async (input) => {
      const { title, maxPages, size, requestTimeoutMs } = input || {};
      const normalize = (value) => String(value || "").replace(/\s+/g, "").toLowerCase();
      const parseJson = (value, fallback) => {
        if (value === null || value === undefined || value === "") return fallback;
        if (typeof value === "object") return value;
        try {
          return JSON.parse(value);
        } catch {
          return fallback;
        }
      };
      try {
        const expected = normalize(title);
        for (let pageIndex = 1; pageIndex <= Math.max(1, Number(maxPages || 1)); pageIndex += 1) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), Math.max(250, Number(requestTimeoutMs || 1800)));
          let data;
          try {
            const response = await fetch(`https://mp.toutiao.com/mp/agw/article/list?type=all&page=${pageIndex}&page_size=${Math.max(10, Number(size || 10))}`, { credentials: "include", signal: controller.signal });
            data = await response.json();
          } finally { clearTimeout(timer); }
          const articles = data?.data?.articles || [];
          const matches = articles.filter((item) => normalize(item.title) === expected);
          if (matches.length > 1) return { success: false, title: "", status: "duplicate_title", id: "" };
          const matched = matches[0] || null;
          if (!matched) continue;
          const statusText = String(matched.status_desc || matched.status || matched.status_name || "");
          const isDraft = matched.is_draft === true || /草稿/.test(statusText);
          const isRejected = /失败|未通过|拒绝|撤回|删除/.test(statusText);
          const isAccepted = /审核中|审核通过|审核已通过|已发布|发布成功|已提交|待审核/.test(statusText);
          const articleId = String(matched.item_id || matched.group_id || matched.id || "");
          const copyInfo = parseJson(matched.copy_info, {});
          const covers = parseJson(matched.pgc_feed_covers, []);
          return {
            success: !isDraft && !isRejected && isAccepted && Boolean(articleId),
            url: matched.article_url || matched.share_url || matched.url || "",
            publicUrl: matched.article_url || matched.share_url || matched.url || "",
            id: articleId,
            title: matched.title || "",
            status: statusText,
            isDraft,
            largeImageUrl: matched.large_image_url || "",
            coverPresent: Boolean(matched.large_image_url || (Array.isArray(covers) && covers.length > 0)),
            coverCount: Array.isArray(covers) ? covers.length : 0,
            bodyImageCount: Number(copyInfo?.image_count || 0),
            copyInfo,
            covers
          };
        }
      } catch {}
      return { success: false, url: "", publicUrl: "", id: "", title: "", status: "unknown", isDraft: false, coverPresent: false, coverCount: 0, bodyImageCount: 0 };
    }, [{ title: expectedTitle, maxPages: pages, size: pageSize,
      requestTimeoutMs: Math.max(1, Math.min(fetchTimeoutMs, remaining - 100)) }], remaining).catch(() => null);
    if (result?.success) return result;
  }
  return { success: false, url: "", publicUrl: "", id: "", title: "", status: "unknown", isDraft: false, coverPresent: false, coverCount: 0, bodyImageCount: 0 };
}

async function postcheckToutiaoArticle(page, statusResult, expectedImages, evidenceDir) {
  const listCoverPresent = Boolean(statusResult?.coverPresent);
  const listBodyImageCount = Number(statusResult?.bodyImageCount || 0);
  let publicState = {
    ok: false,
    bodyImageCount: 0,
    checked: false,
    pageTitle: "",
    url: ""
  };
  const publicUrl = String(statusResult?.publicUrl || statusResult?.url || "").trim();
  if (publicUrl) {
    publicState = await inspectToutiaoPublicArticle(page, publicUrl).catch((error) => ({
      ok: false,
      checked: true,
      bodyImageCount: 0,
      pageTitle: "",
      url: publicUrl,
      message: String(error?.message || error)
    }));
    if (publicState?.checked) {
      await page.screenshot(path.join(evidenceDir, "toutiao-postcheck.png")).catch(() => undefined);
    }
  }
  return {
    success: true,
    coverPresent: listCoverPresent,
    coverCount: Number(statusResult?.coverCount || 0),
    bodyImageCount: publicState?.ok ? Number(publicState.bodyImageCount || 0) : listBodyImageCount,
    bodyImageCountFromList: listBodyImageCount,
    publicChecked: Boolean(publicState?.checked),
    publicOk: Boolean(publicState?.ok),
    publicState,
    expectedImages
  };
}

async function inspectToutiaoPublicArticle(page, publicUrl) {
  await page.evaluateFunction((url) => {
    location.href = url;
    return true;
  }, publicUrl).catch(() => undefined);
  await sleep(8000);
  return page.evaluateFunction(() => {
    const articleRoot = document.querySelector(".article-content")
      || document.querySelector("article.syl-page-article")
      || document.querySelector(".article-detail-container .main");
    const images = articleRoot
      ? Array.from(articleRoot.querySelectorAll("img")).filter((img) => {
        const rect = img.getBoundingClientRect();
        const src = img.currentSrc || img.src || "";
        return rect.width > 40 && rect.height > 40 && !/avatar|user-avatar/i.test(src);
      })
      : [];
    return {
      checked: true,
      ok: Boolean(articleRoot),
      url: location.href,
      pageTitle: document.title,
      bodyImageCount: images.length,
      imageSamples: images.slice(0, 5).map((img) => ({
        src: img.currentSrc || img.src || "",
        className: String(img.className || "")
      }))
    };
  });
}

async function enterToutiaoEditMode(page) {
  await page.evaluateFunction(() => {
    const button = Array.from(document.querySelectorAll("button, [role='button'], span, div"))
      .find((item) => (item.textContent || "").trim() === "继续编辑");
    if (button) {
      button.scrollIntoView({ block: "center", inline: "center" });
      button.click();
      return true;
    }
    return false;
  }).catch(() => false);
  await sleep(1200);
}

async function waitToutiaoEditorReady(page) {
  return page.waitForFunction(() => {
    const text = document.body?.innerText || "";
    const editorText = document.querySelector(".ProseMirror[contenteditable='true']")?.innerText || "";
    const titleValue = document.querySelector("textarea[placeholder*='请输入文章标题']")?.value || "";
    return {
      ready: titleValue.trim().length >= 2 && editorText.trim().length >= 20 && /共\s*\d+\s*字/.test(text),
      titleLength: titleValue.trim().length,
      editorLength: editorText.trim().length,
      body: text.replace(/\s+/g, " ").slice(0, 500)
    };
  }, [], 15000, 800).catch(() => null);
}

async function confirmToutiaoPublish(page, beforeSubmit) {
  if (typeof page?.bridgeCommand === "function") {
    // One native WebBridge click; the caller performs a bounded native-only
    // receipt read and defers public verification to asynchronous readback.
    await beforeSubmit?.();
    const snapshot = await page.bridgeCommand("snapshot", {compact: true, maxElements: 100, textMode: "none"});
    const buttons = snapshot?.interactive?.filter((item) => {
      const text = String(item?.text || "").replace(/\s+/g, "");
      const button = item?.tag === "button" || item?.role === "button";
      return button && item?.disabled !== true && /^(确认发布|发布|立即发布)$/.test(text);
    }) || [];
    if (buttons.length !== 1 || !buttons[0]?.ref) return false;
    page.__toutiaoNativeFinalConfirmationAttempted = true;
    await page.bridgeCommand("click", {selector: buttons[0].ref, mode: "dom"});
    return true;
  }
  // 增加重试次数和等待时间，提高时序容差（Mac/Windows 表现不一致）
  for (let i = 0; i < 6; i += 1) {
    if (i > 0) await sleep(3000);
    const position = await page.evaluateFunction(() => {
      const visible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
      };
      const controls = Array.from(document.querySelectorAll("button, [role='button']"));
      const candidates = controls.filter((item) => {
        const text = (item.textContent || "").replace(/\s+/g, "");
        const disabled = item.disabled || item.getAttribute("aria-disabled") === "true" || /disabled/.test(String(item.className || ""));
        if (disabled || !visible(item)) return false;
        return /^(确认发布|发布|立即发布|确定)$/.test(text) && !/预览并发布/.test(text);
      });
      const button = candidates.length === 1 ? candidates[0] : null;
      if (button) {
        button.scrollIntoView({ block: "center", inline: "center" });
        const rect = button.getBoundingClientRect();
        return { ok: true, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, text: button.textContent?.trim() };
      }
      return { ok: false };
    });
    if (position?.ok) {
      await beforeSubmit?.();
      await page.click(position.x, position.y);
      // 增加点击后等待时间，让弹窗/跳转有时间完成
      await sleep(5000);
      return true;
    }
  }
  return false;
}

function normalizeToutiaoMarkdown(markdown) {
  const text = String(markdown || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  const withoutFrontmatter = text.startsWith("---\n")
    ? text.replace(/^---\n[\s\S]*?\n---\n+/, "")
    : text;
  return withoutFrontmatter
    .replace(/^\s*(?:@?\[TOC\]|@TOC)\s*$/gmi, "")
    .replace(/@\s*\[TOC\]/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function stripToutiaoMarkdownImages(markdown) {
  return String(markdown || "")
    .split("\n")
    .map((line) => {
      const withoutImages = line.replace(/!\[[^\]]*]\([^)]*\)/g, "").trimEnd();
      return withoutImages.trim() ? withoutImages : "";
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function inlineMarkdownTextToHTML(value) {
  return escapeHTML(value)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>");
}

function toutiaoBodyMarkdown(markdown, title = '') {
  const source = stripToutiaoMarkdownImages(normalizeToutiaoMarkdown(markdown));
  const lines = source.split("\n");
  const firstHeading = lines[0]?.match(/^#\s+(.+)$/);
  if (title && firstHeading && markdownToParagraphs(firstHeading[0])[0] === title) lines.shift();
  let inCode = false;
  return lines.map((line, index) => {
    if (/^```/.test(line.trim())) { inCode = !inCode; return line; }
    // Chinese numbered section titles are often saved as plain-text paragraphs.
    // Map only a short, isolated title; preserve its exact text and source bytes.
    const isolated = (index === 0 || !lines[index - 1].trim())
      && (index === lines.length - 1 || !lines[index + 1].trim());
    if (inCode || !isolated) return line;
    if (/^[一二三四五六七八九十]{1,3}、[^。；;！!，,：:]{1,32}$/.test(line)) return `## ${line}`;
    // The writing contract also accepts short standalone bold subheadings.
    // Map that source notation to an actual native heading, keeping the source
    // record untouched. Inline emphasis, list/quote content and code stay prose.
    const boldHeading = line.match(/^(?:\*\*([^*]+)\*\*|__([^_]+)__)$/);
    const headingText = (boldHeading?.[1] || boldHeading?.[2] || '').trim();
    return headingText && [...headingText].length <= 64 ? `## ${headingText}` : line;
  }).join('\n');
}

function toutiaoMarkdownToRichTextHTML(markdown, title = '') {
  const lines = toutiaoBodyMarkdown(markdown, title).split('\n');
  const html = [];
  let paragraph = [];
  let listItems = [];
  let listTag = 'ul';
  let listStart = 1;
  let quoteLines = [];
  let codeLines = [];
  let inCode = false;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    html.push(`<p>${inlineMarkdownTextToHTML(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (!listItems.length) return;
    html.push(`<${listTag}${listTag === 'ol' && listStart !== 1 ? ` start="${listStart}"` : ''}>${listItems.map((item) => `<li>${inlineMarkdownTextToHTML(item)}</li>`).join("")}</${listTag}>`);
    listItems = [];
  };
  const flushQuote = () => {
    if (!quoteLines.length) return;
    html.push(`<blockquote>${quoteLines.map((item) => `<p>${inlineMarkdownTextToHTML(item)}</p>`).join("")}</blockquote>`);
    quoteLines = [];
  };
  const flushCode = () => {
    html.push(`<pre><code>${escapeHTML(codeLines.join("\n"))}</code></pre>`);
    codeLines = [];
  };

  // Split actual Markdown cell boundaries while preserving escaped/code pipes.
  const tableRow = value => {
    const text = value.trim(), cells = [];let cell = '', codeTicks = 0, separators = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '\\' && text[i + 1] === '|' && !codeTicks) {cell += '|';i++;continue;}
      if (text[i] === '`') {
        let end = i + 1;while (text[end] === '`') end++;
        const length = end - i;codeTicks = codeTicks === length ? 0 : codeTicks || length;
        cell += text.slice(i, end);i = end - 1;continue;
      }
      if (text[i] === '|' && !codeTicks) {cells.push(cell.trim());cell = '';separators++;}
      else cell += text[i];
    }
    if (!separators) return null;
    cells.push(cell.trim());
    if (text.startsWith('|') && cells[0] === '') cells.shift();
    if (text.endsWith('|') && cells.at(-1) === '') cells.pop();
    return cells;
  };

  for (let index = 0; index < lines.length; index++) {
    const rawLine = lines[index], line = rawLine.trimEnd();
    if (/^```/.test(line.trim())) {
      if (inCode) {
        flushCode();
        inCode = false;
      } else {
        flushParagraph();
        flushList();
        flushQuote();
        inCode = true;
        codeLines = [];
      }
      continue;
    }
    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }
    const headers = tableRow(line), delimiter = tableRow(lines[index + 1] || '');
    if (headers?.length && delimiter?.length && delimiter.every(cell => /^:?-{3,}:?$/.test(cell))) {
      if (headers.length !== delimiter.length) throw new Error('头条表格表头与分隔行列数不一致');
      flushParagraph();flushList();flushQuote();
      const rows = [];index++;
      while (index + 1 < lines.length) {
        const row = tableRow(lines[index + 1]);
        if (!row) break;
        if (row.length !== headers.length) throw new Error('头条表格数据行列数与表头不一致');
        rows.push(row);index++;
      }
      const renderRow = (cells, tag) => `<tr>${cells.map(cell => `<${tag}><p>${inlineMarkdownTextToHTML(cell)}</p></${tag}>`).join('')}</tr>`;
      html.push(`<table><tbody>${renderRow(headers, 'th')}${rows.map(row => renderRow(row, 'td')).join('')}</tbody></table>`);
      continue;
    }
    if (/^\s*\|?\s*:?-{3,}:?\s*\|/.test(line) || /^\s*<\/?[A-Za-z][^>]*>/.test(line)
        || /^\s{2,}(?:[-*+]\s+|\d+[.)]\s+)/.test(line)
        || /^(?:~~~|={3,}\s*$)/.test(line)) {
      throw new Error('头条来源包含尚未映射的表格、HTML或复杂块，先完善平台稿');
    }
    if (!line.trim()) {
      flushParagraph();
      flushList();
      flushQuote();
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushParagraph();
      flushList();
      flushQuote();
      const level = Math.min(6, heading[1].length);
      html.push(`<h${level}>${inlineMarkdownTextToHTML(heading[2].trim())}</h${level}>`);
      continue;
    }
    const list = line.match(/^\s*(?:([-*+])\s+|(\d+)[.)]\s+)(.+)$/);
    if (list) {
      flushParagraph();
      flushQuote();
      const nextTag = list[2] ? 'ol' : 'ul';
      if (listItems.length && listTag !== nextTag) flushList();
      if (!listItems.length) listStart = list[2] ? Number(list[2]) : 1;
      listTag = nextTag;
      listItems.push(list[3].trim());
      continue;
    }
    const quote = line.match(/^\s*>\s?(.+)$/);
    if (quote) {
      flushParagraph();
      flushList();
      quoteLines.push(quote[1].trim());
      continue;
    }
    flushList();
    flushQuote();
    paragraph.push(line.trim());
  }
  if (inCode) throw new Error('头条来源代码块未闭合，先完善平台稿');
  flushParagraph();
  flushList();
  flushQuote();
  return html.join("\n");
}

function buildToutiaoMarkdownFormatExpectation(markdown, title = '', bodyHTML = toutiaoMarkdownToRichTextHTML(markdown, title)) {
  const source = toutiaoBodyMarkdown(markdown, title);
  return {
    contentLength: source.replace(/\s+/g, "").length,
    headingCount: (bodyHTML.match(/<h[1-6]>/g) || []).length,
    listItemCount: (source.match(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/gm) || []).length,
    codeFenceCount: (source.match(/^```/gm) || []).length,
    blockquoteCount: (source.match(/^\s*>\s+/gm) || []).length,
    strongCount: (source.match(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g) || []).length,
    tableCount: (bodyHTML.match(/<table>/g) || []).length
  };
}

function createToutiaoFlowLogger(taskId) {
  return (status, detail) => {
    const suffix = detail === undefined ? "" : ` ${JSON.stringify(detail)}`;
    console.log(`[toutiao][task:${taskId}] ${status}${suffix}`);
  };
}

function buildToutiaoImagePlan(payload, imageAssets) {
  const assets = Array.isArray(imageAssets) ? imageAssets.filter((item) => item?.path) : [];
  const requestedSources = collectSelfMediaImageSources(payload);
  const coverSource = String(firstNonEmpty(payload?.cover_image, payload?.coverImage, "") || "").trim();
  const coverAsset = coverSource
    ? assets.find((item) => String(item.source || "").trim() === coverSource)
    : null;
  const allPaths = uniqueStrings(assets.map((item) => item.path));
  const coverPath = coverAsset?.path || "";
  const bodyPaths = coverPath ? allPaths.filter((item) => item !== coverPath) : allPaths.slice();
  return {
    requestedSources,
    resolvedSources: uniqueStrings(assets.map((item) => item.source)),
    allPaths,
    coverPath,
    bodyPaths
  };
}

function validateToutiaoImageAssets(plan) {
  const requestedSources = Array.isArray(plan?.requestedSources) ? plan.requestedSources : [];
  const resolvedSources = new Set(Array.isArray(plan?.resolvedSources) ? plan.resolvedSources : []);
  const missingSources = requestedSources.filter((item) => !resolvedSources.has(item));
  if (requestedSources.length === 0) {
    return {
      ok: true,
      status: "no_requested_images",
      missingSources: [],
      message: ""
    };
  }
  if (missingSources.length === 0) {
    return {
      ok: true,
      status: "image_assets_ready",
      missingSources: [],
      message: ""
    };
  }
  return {
    ok: false,
    status: missingSources.length === requestedSources.length ? "image_assets_missing" : "image_assets_incomplete",
    missingSources,
    message: `缺少 ${missingSources.length} 个图片资源`
  };
}

function buildToutiaoExpectedImageState(plan) {
  const allPaths = Array.isArray(plan?.allPaths) ? plan.allPaths : [];
  const bodyPaths = Array.isArray(plan?.bodyPaths) ? plan.bodyPaths : [];
  return {
    imageRequired: allPaths.length > 0,
    coverRequired: Boolean(plan?.coverPath),
    bodyImageRequired: bodyPaths.length > 0,
    expectedBodyImageCount: bodyPaths.length
  };
}

function describeToutiaoMissingType(missingType) {
  if (missingType === "cover_missing") return "封面缺失";
  if (missingType === "body_missing") return "正文图缺失";
  if (missingType === "both_missing") return "封面和正文图都缺失";
  return "图片校验通过";
}

function evaluateToutiaoPostcheckResult(postcheck, expected) {
  const coverPresent = Boolean(postcheck?.coverPresent);
  const bodyImageCount = Number(postcheck?.bodyImageCount || 0);
  const coverMissing = Boolean(expected?.coverRequired) && !coverPresent;
  const bodyMissing = Boolean(expected?.bodyImageRequired) && bodyImageCount <= 0;
  const missingType = coverMissing && bodyMissing
    ? "both_missing"
    : coverMissing
      ? "cover_missing"
      : bodyMissing
        ? "body_missing"
        : "ok";
  return {
    success: missingType === "ok",
    missingType,
    coverMissing,
    bodyMissing,
    message: describeToutiaoMissingType(missingType)
  };
}

module.exports = {setToutiaoOriginalTitle, fillToutiaoEditor, selectToutiaoNoCover, selectToutiaoSingleCover, prepareToutiaoSingleCover, selectToutiaoCoverFromBodyImages, captureToutiaoRichTextState, submitToutiao, enterToutiaoNativePreview, queryToutiaoStatus, postcheckToutiaoArticle, inspectToutiaoPublicArticle, enterToutiaoEditMode, waitToutiaoEditorReady, confirmToutiaoPublish, normalizeToutiaoMarkdown, stripToutiaoMarkdownImages, inlineMarkdownTextToHTML, toutiaoBodyMarkdown, toutiaoMarkdownToRichTextHTML, buildToutiaoMarkdownFormatExpectation, createToutiaoFlowLogger, buildToutiaoImagePlan, validateToutiaoImageAssets, buildToutiaoExpectedImageState, describeToutiaoMissingType, evaluateToutiaoPostcheckResult};
