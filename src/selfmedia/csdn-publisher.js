'use strict';

const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { selectCsdnTags } = require('./csdn-tags');
const { readCsdnPublicationOutcome, csdnDailyLimitResult } = require('./csdn-publication-outcome');
const { preflightCsdnBodyLogoFiles, uploadCsdnBodyLogoOnce, renderCsdnMappedMarkdown, buildCsdnArticleMediaExpectation, preflightCsdnArticleMediaFiles, uploadCsdnArticleMediaOnce, renderCsdnArticleMediaMarkdown, buildCsdnImportedImageExpectation } = require('./csdn-body-images');
const { closeTarget, connectTargetPage, openPage } = require('../cdp-client');
const { sleep, reconnectTargetPage, normalizeSelfMediaPlatform } = require('./shared/publish-utils');
const { assertPublisherIdentity } = require('./shared/publisher-identity');

async function assertCsdnNativeEditorIdentity(page,expected) {
  const inspect=()=>{const user=document.cookie.split(';').map(x=>x.trim()).find(x=>x.startsWith('UserName='))?.slice(9)||'';
    return{origin:location.origin,username:user,profile:[...document.querySelectorAll('a[href]')].some(a=>a.href==='https://blog.csdn.net/'+user),avatar:[...document.images].some(i=>i.complete&&i.naturalWidth>0&&i.alt===user&&new URL(i.currentSrc||i.src,location.href).hostname==='i-avatar.csdnimg.cn')};};
  const r=typeof page.bridgeCommand==='function'?await page.bridgeCommand('evaluate',{world:'MAIN',code:'('+inspect.toString()+')()'}):await page.evaluateFunction(inspect);
  if(!expected||r?.origin!=='https://editor.csdn.net'||r.username!==expected||r.profile!==true||r.avatar!==true)throw Error('CSDN当前编辑器账号与绑定账号不符');
  return{platform_user_id:r.username,username:r.username,identity_source:'native_editor_cookie_profile_avatar'};
}

async function fillCsdnEditor(page, title, markdown, imagePaths, options = {}) {
  if (options.bodyImageExpectation?.contract_version === 'article-media-v1') preflightCsdnArticleMediaFiles(imagePaths, options.bodyImageExpectation);
  else if (options.bodyImageExpectation) preflightCsdnBodyLogoFiles(imagePaths, options.bodyImageExpectation);
  let content = options.bodyImageExpectation?.contract_version === 'imported-article-image-v1' ? String(markdown) : normalizeCsdnMarkdown(markdown);
  let bodyImageExpectation = options.bodyImageExpectation;
  const markdownFile = path.join(os.tmpdir(), `aigeo-csdn-${Date.now()}-${Math.random().toString(16).slice(2)}.md`);
  
  // 等待编辑器加载，最多尝试 3 次
  let editorReady = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ready = await waitCsdnEditorReady(page).catch(() => null);
    if (ready?.ready) {
      editorReady = true;
      break;
    }
    // 如果编辑器没准备好，等待后重试
    await sleep(3000);
  }
  
  if (!editorReady && options.allowNewPageFallback !== false) {
    // 尝试刷新页面
    await page.evaluateFunction(() => {
      location.href = "https://editor.csdn.net/md/";
    }).catch(() => undefined);
    await sleep(5000);
    await waitCsdnEditorReady(page).catch(() => null);
  }
  if (!editorReady && options.allowNewPageFallback === false) {
    throw new Error("CSDN 原文编辑页未就绪，拒绝跳转到新建页");
  }

  // CSDN editor: click title display first to reveal input
  await page.evaluateFunction(() => {
    const titleDisplay = document.querySelector('.article-bar__title-display');
    if (titleDisplay) titleDisplay.click();
  }).catch(() => undefined);
  await sleep(800);

  const titleResult = await page.evaluateFunction((inputTitle) => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const findVisible = (selectors) => {
      for (const selector of selectors) {
        const items = Array.from(document.querySelectorAll(selector));
        const found = items.find(isVisible);
        if (found) return found;
      }
      return null;
    };

    const titleInput = findVisible([
      ".article-bar__title--input",
      "input[placeholder*='标题']",
      "input[placeholder*='请输入']",
      "#txtTitle",
      "#articleTitle",
      "[class*='title'] input",
      "[class*='Title'] input",
      "textarea[placeholder*='标题']",
      "textarea[placeholder*='请输入']",
      "[class*='title'] textarea",
      "[class*='Title'] textarea"
    ]);
    if (!titleInput) return { ok: false, message: "csdn_title_input_not_found" };

    titleInput.focus();
    titleInput.scrollIntoView({ block: "center", inline: "center" });
    titleInput.value = inputTitle;
    titleInput.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: inputTitle }));
    titleInput.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, tagName: titleInput.tagName };
  }, title);
  if (!titleResult?.ok) throw new Error(titleResult?.message || "填写 CSDN 标题失败");
  await sleep(500);

  let bodyResult = { ok: false };
  await ensureCsdnMarkdownMode(page).catch(() => undefined);
  if (bodyImageExpectation?.contract_version === 'article-media-v1') {
    const mappings = await uploadCsdnArticleMediaOnce(page,imagePaths,bodyImageExpectation,{sleep,
      onImageEvent:options.bodyImageEventsPath ? event => fs.appendFileSync(options.bodyImageEventsPath,JSON.stringify(event)+'\n',{mode:0o600}) : undefined});
    content = renderCsdnArticleMediaMarkdown(markdown, bodyImageExpectation, mappings);
    bodyImageExpectation = {...bodyImageExpectation, upload_mappings: mappings,
      rendered_body_sha256: crypto.createHash('sha256').update(content).digest('hex')};
  } else if (bodyImageExpectation) {
    const mapping = await uploadCsdnBodyLogoOnce(page, imagePaths, bodyImageExpectation, {sleep,retainedMapping:options.retainedBodyImageMapping});
    const rendered = renderCsdnMappedMarkdown(markdown, bodyImageExpectation, mapping);
    content = bodyImageExpectation.contract_version === 'imported-article-image-v1' ? rendered : normalizeCsdnMarkdown(rendered);
    bodyImageExpectation = {...bodyImageExpectation, upload_mapping: mapping,
      rendered_body_sha256: crypto.createHash('sha256').update(content).digest('hex')};
  }
  fs.writeFileSync(markdownFile, ['article-media-v1','imported-article-image-v1'].includes(bodyImageExpectation?.contract_version) ? content : `${content}\n`, "utf8");
  const importReady = await page.evaluateFunction(() => {
    const input = document.querySelector("#import-markdown-file-input")
      || document.querySelector("input[type='file'][accept='.md']")
      || document.querySelector("input[type='file'][accept*='md']");
    return Boolean(input);
  }).catch(() => false);

  if (importReady) {
    bodyResult = await importCsdnMarkdownOnce(page, markdownFile, content, bodyImageExpectation);
  }

  await sleep(800);
  await page.evaluateFunction((inputTitle) => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const display = document.querySelector(".article-bar__title-display");
    if (display) display.click();
    const titleInput = Array.from(document.querySelectorAll(".article-bar__title--input, input[placeholder*='标题']"))
      .find((el) => el.matches(".article-bar__title--input") || isVisible(el));
    if (!titleInput) return false;
    titleInput.focus();
    titleInput.value = inputTitle;
    titleInput.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: inputTitle }));
    titleInput.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }, title).catch(() => undefined);

  if (!bodyResult?.ok) {
    return {ok: false, formatOk: false,
      message: bodyResult?.message || 'CSDN Markdown 导入未验收通过，已停止发布', markdownState: bodyResult};
  }

  await waitCsdnEditorReady(page).catch(() => null);
  const finalState = await captureCsdnMarkdownState(page, content, title, bodyImageExpectation).catch((error) => ({ ok: false, message: error.message }));
  if (!finalState?.ok) {
    return { ok: false, formatOk: false, message: finalState?.message || "CSDN 发布前格式复检失败", markdownState: finalState };
  }
  return {
    ok: true,
    formatOk: true,
    message: "CSDN Markdown 已保真导入，封面将在发布弹窗设置",
    uploaded: 0,
    markdownState: finalState,
    ...(bodyImageExpectation ? {bodyImageExpectation, renderedMarkdown: content} : {}),
    coverImagePath: imagePaths[0] || ""
  };
}

async function importCsdnMarkdownOnce(page, markdownFile, content, bodyImageExpectation = null) {
  let consumedInputError;
  try {
    await page.uploadFiles([markdownFile], "#import-markdown-file-input,input[type='file'][accept='.md'],input[type='file'][accept*='md']");
  } catch (error) {
    // CSDN consumes the file synchronously and resets its real input. Only this
    // exact selection diagnostic can defer to a full native body readback.
    if (!/File selection changed: expected 1 files, selected 0$/.test(error.message || "")) throw error;
    consumedInputError = error;
  }
  await sleep(4000);
  const state = await captureCsdnMarkdownState(page, content, '', bodyImageExpectation).catch(error => ({ok: false, message: error.message}));
  if (consumedInputError && (!state?.ok || state.bodyMatched !== true)) throw consumedInputError;
  return {...state, ...(state?.ok ? {via: "markdown_import", fileInputReset: Boolean(consumedInputError)} : {})};
}

async function ensureCsdnMarkdownMode(page) {
  return page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const controls = Array.from(document.querySelectorAll("button, [role='button'], div, span, a"))
      .filter(visible)
      .filter((el) => /Markdown|MD|编辑器/.test((el.textContent || "").replace(/\s+/g, "")));
    const markdown = controls.find((el) => /Markdown|MD/.test((el.textContent || "").replace(/\s+/g, "")));
    if (markdown) {
      markdown.scrollIntoView({ block: "center", inline: "center" });
      markdown.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      markdown.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
      markdown.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      markdown.click?.();
    }
    return { ok: true, clicked: Boolean(markdown) };
  });
}

async function captureCsdnMarkdownState(page, expectedContent = "", expectedTitle = "", bodyImageExpectation = null) {
  const renderedHashMatched = !['article-media-v1','imported-article-image-v1'].includes(bodyImageExpectation?.contract_version)
    || bodyImageExpectation.rendered_body_sha256 === crypto.createHash('sha256').update(expectedContent).digest('hex');
  const expected = {...buildCsdnMarkdownExpectation(expectedContent), title: expectedTitle, bodyImageExpectation, renderedHashMatched};
  return page.evaluateFunction((expectation) => {
    const editor = document.querySelector(".editor__inner.markdown-highlighting")
      || document.querySelector(".editor__inner")
      || document.querySelector("[contenteditable='true'].editor__inner")
      || Array.from(document.querySelectorAll("[contenteditable='true']")).find((el) => {
        const rect = el.getBoundingClientRect();
        return rect.height > 100;
      });
    const text = String(editor?.innerText || editor?.textContent || "");
    // innerText inserts a third newline between CSDN's paragraph elements.
    // Keep all actual Markdown/text intact; normalize only line endings,
    // non-breaking display spaces and redundant blank lines.
    const canonical = value => String(value || "").replace(/\r\n?/g, "\n")
      .replace(/\u00a0/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    const bodyMatched = Boolean(expectation.content) && [text, editor?.textContent]
      .some(value => canonical(value) === canonical(expectation.content));
    const nativeTitle = document.querySelector('.article-bar__title--input')?.value
      || document.querySelector("input[placeholder*='标题']")?.value
      || document.querySelector('.article-bar__title-display')?.textContent || "";
    const titleMatched = Boolean(expectation.title) && nativeTitle.trim() === expectation.title.trim();
    const lineCount = text.split(/\n/).length;
    const headingCount = (text.match(/^#{1,6}\s+/gm) || []).length;
    const codeFenceCount = (text.match(/```/g) || []).length;
    const hasTocMarker = /^\s*(?:@?\[TOC\]|@TOC)\s*$/gmi.test(text) || /@\s*\[TOC\]/i.test(text);
    const expectedLineMin = Math.max(8, Math.floor(Number(expectation.lineCount || 0) * 0.55));
    const lineOk = lineCount >= expectedLineMin;
    const headingOk = Number(expectation.headingCount || 0) < 2 || headingCount >= Math.min(Number(expectation.headingCount || 0), 3);
    const codeFenceOk = Number(expectation.codeFenceCount || 0) < 2 || codeFenceCount >= 2;
    let bodyImageEvidence;
    if (expectation.bodyImageExpectation?.contract_version === 'article-media-v1') {
      const imageExpectation = expectation.bodyImageExpectation;
      const normalizeUploaded = value => {
        try {
          const url = new URL(value);
          if (url.protocol !== 'https:' || url.hostname !== 'i-blog.csdnimg.cn' || url.username || url.password || url.port || url.search
            || !/^\/direct\/[a-f0-9]{32}\.png$/i.test(url.pathname) || !['', '#pic_center'].includes(url.hash)) return '';
          url.hash = '';return url.href;
        } catch {return '';}
      };
      const expectedImages = imageExpectation.images || [], mappings = imageExpectation.upload_mappings || [];
      const validMappings = expectedImages.length === 2 && mappings.length === 2 && mappings[0]?.native_url !== mappings[1]?.native_url
        && expectedImages.every((image, index) => {
          const upload = mappings[index], role = index === 0 ? 'cover' : 'body_card';
          return image.role === role && image.insert_at === (index === 0 ? 'start' : 'end')
            && /^[a-f0-9]{64}$/.test(image.sha256 || '')
            && [image.width, image.height].every(value => Number.isSafeInteger(value) && value > 0 && value <= 4096)
            && upload?.source === 'csdn_native_upload' && upload.verified === true && upload.file_count === 1 && upload.role === role
            && upload.source_sha256 === image.sha256 && upload.source_article_id === imageExpectation.source_article_id
            && upload.body_sha256 === imageExpectation.body_sha256 && upload.manifest_sha256 === imageExpectation.manifest_sha256
            && upload.complete === true && upload.natural_width === image.width && upload.natural_height === image.height
            && Boolean(upload.native_url) && normalizeUploaded(upload.native_url) === upload.native_url
            && Number.isFinite(Date.parse(upload.observed_at));
        });
      const roots = document.querySelectorAll('.layout__panel--preview .preview__inner-2.markdown_views');
      const images = roots.length === 1 ? [...roots[0].querySelectorAll('img')].slice(0, 20).map((img, index) => {
        const source = img.getAttribute('src') || '', selected = img.currentSrc || '';
        const src = normalizeUploaded(source), currentSrc = normalizeUploaded(selected);
        const actual = selected ? currentSrc : src, expectedImage = expectedImages[index], upload = mappings[index];
        const match = validMappings && actual === upload?.native_url ? 'native_upload' : 'none';
        const complete = img.complete === true, width = Number(img.naturalWidth) || 0, height = Number(img.naturalHeight) || 0;
        return {role: expectedImage?.role || '', src, current_src: currentSrc, match, complete, natural_width: width, natural_height: height,
          verified: match === 'native_upload' && complete && width === expectedImage?.width && height === expectedImage?.height};
      }) : [];
      const verified = expectation.renderedHashMatched && bodyMatched && validMappings && images.length === 2 && images.every(image => image.verified);
      const reason = roots.length !== 1 ? 'preview_missing' : images.length !== 2 ? 'image_count_mismatch'
        : !expectation.renderedHashMatched ? 'rendered_hash_mismatch' : !bodyMatched ? 'body_mismatch' : !validMappings ? 'upload_mapping_mismatch'
          : verified ? 'verified' : images.some(image => image.match === 'none') ? 'image_source_mismatch'
            : images.some(image => !image.complete || !image.natural_width || !image.natural_height) ? 'image_not_loaded' : 'image_dimensions_mismatch';
      bodyImageEvidence = {version: 1, source: 'csdn_native_preview', observed_at: new Date().toISOString(), verified, reason,
        preview_found: roots.length === 1, contract_version: 'article-media-v1', source_article_id: imageExpectation.source_article_id,
        body_sha256: imageExpectation.body_sha256, manifest_sha256: imageExpectation.manifest_sha256,
        rendered_body_sha256: imageExpectation.rendered_body_sha256, expected: expectedImages, upload_mappings: mappings, images};
    } else if (expectation.bodyImageExpectation) {
      const imageExpectation = expectation.bodyImageExpectation;
      const importedImage = imageExpectation.contract_version === 'imported-article-image-v1';
      const genericLogo = imageExpectation.contract_version === 'official-logo-v1' || importedImage;
      const expectedWidth = genericLogo ? imageExpectation.logo_width : 512;
      const expectedHeight = genericLogo ? imageExpectation.logo_height : 512;
      const dimensionsValid = [expectedWidth, expectedHeight].every(value => Number.isSafeInteger(value) && value > 0 && value <= 4096);
      const normalizeUploaded = value => {
        try {
          const url = new URL(value);
          if (url.protocol !== 'https:' || url.hostname !== 'i-blog.csdnimg.cn' || url.username || url.password || url.port || url.search
            || !/^\/direct\/[a-f0-9]{32}\.png$/i.test(url.pathname) || !['', '#pic_center'].includes(url.hash)) return '';
          url.hash = '';return url.href;
        } catch {return '';}
      };
      const upload = imageExpectation.upload_mapping;
      const uploadValid = dimensionsValid && upload?.source === 'csdn_native_upload' && upload.verified === true && upload.file_count === 1
        && upload.source_url === imageExpectation.source_url && upload.source_sha256 === imageExpectation.sha256
        && (!importedImage || (upload.role === 'inline' && upload.source_article_id === imageExpectation.source_article_id && upload.body_sha256 === imageExpectation.body_sha256 && expectation.renderedHashMatched))
        && upload.complete === true && upload.natural_width === expectedWidth && upload.natural_height === expectedHeight
        && normalizeUploaded(upload.native_url) === upload.native_url && Boolean(upload.native_url);
      // This is the real Markdown body preview, never the modal cover, toolbar
      // icons or account avatar. A modal may obscure it without unloading it.
      const roots = document.querySelectorAll('.layout__panel--preview .preview__inner-2.markdown_views');
      const safeURL = value => {
        if (!value) return '';
        try {
          const normalizedUpload = uploadValid && normalizeUploaded(value);
          if (normalizedUpload) return normalizedUpload;
          const url = new URL(String(value || ''), location.href);
          return url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.port && url.href.length <= 2048
            && ![...url.searchParams.keys()].some(key => /token|cookie|session|sign|auth|key/i.test(key)) ? url.href : '';
        } catch {return '';}
      };
      const images = roots.length === 1 ? Array.from(roots[0].querySelectorAll('img')).slice(0, 20).map(img => {
        const src = safeURL(img.getAttribute('src')), currentSrc = safeURL(img.currentSrc);
        // A rejected selected source (for example a data: placeholder selected
        // by srcset) must not fall back to an otherwise correct src attribute.
        const actual = img.currentSrc ? currentSrc : src;
        const originals = ['data-original-src', 'original-src', 'data-origin-src'].map(attribute => ({
          attribute, url: safeURL(img.getAttribute(attribute))
        })).filter(item => item.url);
        const original = originals.find(item => item.url === imageExpectation.source_url);
        const nativeTransfer = actual && /(^|\.)csdnimg\.cn$/i.test(new URL(actual).hostname)
          && !/avatar|placeholder|loading|default/i.test(new URL(actual).pathname);
        const match = uploadValid && actual === upload.native_url ? 'native_upload'
          : actual === imageExpectation.source_url ? 'original_url'
          : original && nativeTransfer ? 'explicit_original_source' : 'none';
        const complete = img.complete === true;
        const naturalWidth = Number(img.naturalWidth) || 0, naturalHeight = Number(img.naturalHeight) || 0;
        return {src, current_src: currentSrc, original_source_url: original?.url || '',
          original_source_attribute: original?.attribute || '', match, complete,
          natural_width: naturalWidth, natural_height: naturalHeight,
          verified: dimensionsValid && (upload ? match === 'native_upload' : match !== 'none') && complete && naturalWidth === expectedWidth && naturalHeight === expectedHeight};
      }) : [];
      const verified = images.some(img => img.verified) && (!upload || images.length === 1);
      const reason = roots.length !== 1 ? 'preview_missing' : !images.length ? 'image_missing'
        : upload && images.length !== 1 ? 'image_count_mismatch'
        : verified ? 'verified' : images.some(img => img.match !== 'none' && img.complete && img.natural_width > 0 && img.natural_height > 0)
          ? 'image_dimensions_mismatch' : images.some(img => img.match !== 'none') ? 'image_not_loaded' : 'image_source_mismatch';
      bodyImageEvidence = {version: 1, source: 'csdn_native_preview', observed_at: new Date().toISOString(),
        verified, reason, preview_found: roots.length === 1, project_slug: imageExpectation.project_slug,
        source_article_id: imageExpectation.source_article_id, body_sha256: imageExpectation.body_sha256,
        ...(genericLogo ? {contract_version: imageExpectation.contract_version, logo_width: expectedWidth, logo_height: expectedHeight} : {}),
        ...(uploadValid ? {upload_mapping: upload, rendered_body_sha256: imageExpectation.rendered_body_sha256} : {}),
        expected: [{role: importedImage ? 'inline' : 'official_project_logo', source_url: imageExpectation.source_url,
          // This hash identifies the already validated source asset. DOM load
          // evidence is not a second download/hash of the platform image.
          sha256: imageExpectation.sha256, width: expectedWidth, height: expectedHeight}], images};
    }
    const ok = Boolean(text.trim()) && lineOk && headingOk && codeFenceOk && !hasTocMarker
      && (!expectation.content || bodyMatched) && (!expectation.title || titleMatched)
      && (!bodyImageEvidence || bodyImageEvidence.verified);
    return {
      ok,
      lineCount,
      headingCount,
      codeFenceCount,
      contentLength: text.trim().length,
      hasTocMarker,
      bodyMatched,
      ...(!bodyMatched && expectation.content ? {body_comparison: {
        expected_length: canonical(expectation.content).length, native_length: canonical(text).length,
        first_difference: (() => {const a = canonical(expectation.content), b = canonical(text);let i = 0;
          while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;return i;})()
      }} : {}),
      titleMatched,
      ...(bodyImageEvidence ? {body_image_evidence: bodyImageEvidence} : {}),
      preview: text.slice(0, 500),
      message: !text.trim()
        ? "CSDN 正文为空"
        : hasTocMarker
          ? "CSDN 正文仍包含 TOC 标记，停止发布"
          : !lineOk
            ? `CSDN Markdown 行数异常: ${lineCount}/${expectedLineMin}`
            : !headingOk
              ? `CSDN Markdown 标题层级异常: ${headingCount}/${expectation.headingCount}`
              : !codeFenceOk
                ? `CSDN Markdown 代码块异常: ${codeFenceCount}/${expectation.codeFenceCount}`
                : expectation.content && !bodyMatched
                  ? "CSDN 原生编辑器正文与本次原稿不一致，停止发布"
                  : expectation.title && !titleMatched
                    ? "CSDN 原生编辑器标题与本次原稿不一致，停止发布"
                    : bodyImageEvidence && !bodyImageEvidence.verified
                      ? `CSDN 正文官方图未通过原生回读，停止发布：${bodyImageEvidence.reason}`
                      : ""
    };
  }, expected);
}

function buildCsdnArticleURL(articleId, accountUsername = "") {
  const id = String(articleId || "").trim();
  const username = String(accountUsername || "").trim();
  if (!id) return "https://mp.csdn.net/mp_blog/creation/editor";
  return username
    ? `https://blog.csdn.net/${encodeURIComponent(username)}/article/details/${encodeURIComponent(id)}`
    : `https://blog.csdn.net/article/details/${encodeURIComponent(id)}`;
}

function resolveCsdnUpdateTarget(payload, platform) {
  if (payload.publish_mode !== "update") return null;
  if (platform !== "csdn") throw new Error("当前仅支持 CSDN 原文更新；拒绝将更新任务转为新建发布");
  return validateCsdnUpdateRequest(payload, platform);
}

function validateCsdnUpdateRequest(payload, platform) {
  const publication = payload?.existing_publication;
  if (platform !== "csdn" || !publication || typeof publication !== "object") {
    throw new Error("CSDN 原文更新缺少已绑定的 existing_publication");
  }
  if (publication.platform && normalizeSelfMediaPlatform(publication.platform) !== "csdn") {
    throw new Error("CSDN 原文更新目标平台不匹配");
  }
  const recordId = payload.existing_publication_record_id;
  if (!["number", "string"].includes(typeof recordId)
      || (typeof recordId === "string" && !/^\d+$/.test(recordId))
      || !Number.isSafeInteger(Number(recordId)) || Number(recordId) <= 0) {
    throw new Error("CSDN 原文更新缺少有效 existing_publication_record_id");
  }
  const articleId = String(publication.platform_article_id || "").trim();
  if (!/^\d+$/.test(articleId)) throw new Error("CSDN 原文更新缺少有效 platform_article_id");
  const rawPublicURL = String(publication.publish_url || "");
  let publicURL;
  try { publicURL = new URL(rawPublicURL); } catch {
    throw new Error("CSDN 原文更新缺少有效公开链接");
  }
  const parts = publicURL.pathname.split("/").filter(Boolean);
  if (publicURL.protocol !== "https:" || publicURL.hostname !== "blog.csdn.net"
      || publicURL.username || publicURL.password || publicURL.port || hasExplicitHttpsPort(rawPublicURL)
      || publicURL.search || publicURL.hash || /[?#\s]/.test(rawPublicURL)
      || parts.length !== 4 || publicURL.pathname !== `/${parts.join("/")}`
      || parts[1] !== "article" || parts[2] !== "details" || parts[3] !== articleId) {
    throw new Error("CSDN 原文更新公开链接与文章 ID 不匹配");
  }
  const expectedUsername = String(payload.username || payload.platform_user_key || "").trim();
  if (!expectedUsername) throw new Error("CSDN 原文更新缺少绑定账号用户名");
  let urlUsername;
  try { urlUsername = decodeURIComponent(parts[0]); } catch {
    throw new Error("CSDN 原文更新公开链接与绑定账号不匹配");
  }
  if (urlUsername.toLowerCase() !== expectedUsername.toLowerCase()) {
    throw new Error("CSDN 原文更新公开链接与绑定账号不匹配");
  }
  return { articleId, publishURL: publicURL.href, username: urlUsername };
}

function buildCsdnEditURL(articleId) {
  const id = String(articleId || "").trim();
  if (!/^\d+$/.test(id)) throw new Error("拒绝构造缺少有效文章 ID 的 CSDN 编辑链接");
  return `https://mp.csdn.net/mp_blog/creation/editor/${encodeURIComponent(id)}`;
}

function isCsdnEditorTarget(value, articleId) {
  try {
    const rawURL = String(value || "");
    const url = new URL(rawURL);
    return url.protocol === "https:"
      && url.hostname === "mp.csdn.net"
      && !url.username && !url.password && !url.port && !hasExplicitHttpsPort(rawURL)
      && !url.search && !url.hash && !/[?#\s]/.test(rawURL)
      && url.pathname === `/mp_blog/creation/editor/${String(articleId || "")}`;
  } catch {
    return false;
  }
}

function hasExplicitHttpsPort(value) {
  return /^https:\/\/[^/?#]*:\d+(?:[/?#]|$)/i.test(String(value || ""));
}

async function assertCsdnEditorTarget(page, articleId) {
  const url = await page.evaluateFunction(() => location.href);
  if (!isCsdnEditorTarget(url, articleId)) throw new Error("CSDN 原文编辑页文章 ID 已变化，已停止写入和提交");
}

async function assertCsdnUpdateAccount(page, payload, update) {
  const profile = await assertPublisherIdentity(page, "csdn", payload);
  const expected = String(update.username || "").trim().toLowerCase();
  const actual = [profile.username, profile.platform_user_key, profile.account_name]
    .map((value) => String(value || "").trim().toLowerCase())
    .filter(Boolean);
  if (!expected || !actual.includes(expected)) throw new Error("当前 CSDN 账号与原文所属账号不匹配，已停止写入和提交");
  return profile;
}

function compareCsdnPublicReadback(state, expected) {
  const clean = (value) => String(value || "").replace(/\s+/g, "").toLowerCase();
  const titleMatched = clean(state?.title) === clean(expected?.title);
  const body = clean(state?.body);
  const expectedBody = clean(expected?.body);
  const bodyMatched = Boolean(expectedBody) && body.includes(expectedBody);
  const idMatched = String(state?.articleId || "") === String(expected?.articleId || "");
  const urlMatched = String(state?.url || "") === String(expected?.publishURL || "");
  return { verified: titleMatched && bodyMatched && idMatched && urlMatched, titleMatched, bodyMatched, idMatched, urlMatched };
}

function csdnMarkdownToPlainText(markdown) {
  const code = [];
  const protectCode = (text) => `\u0000CODE${code.push(text) - 1}\u0000`;
  let text = normalizeCsdnMarkdown(markdown)
    .replace(/```[^\n]*\n([\s\S]*?)\n```/g, (_match, value) => protectCode(value))
    .replace(/`([^`\n]+)`/g, (_match, value) => protectCode(value))
    .replace(/<!--([\s\S]*?)-->/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/!\[[^\]]*\]\[[^\]]*\]/g, "")
    .replace(/<img\b[^>]*\/?>/gi, "")
    .replace(/<((?:https?:\/\/|mailto:)[^>]+)>/gi, "$1")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li|h[1-6]|tr|td|th|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*>+\s?/gm, "")
    .replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/^\s*\[[ xX]\]\s+/gm, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/(?<![\p{L}\p{N}])_([^_\n]+)_(?![\p{L}\p{N}])/gu, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/gm, "")
    .replace(/\|/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_match, value) => String.fromCodePoint(Number(value)))
    .replace(/&#x([\da-f]+);/gi, (_match, value) => String.fromCodePoint(parseInt(value, 16)));
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_match, index) => code[Number(index)] || "");
  return text;
}

function csdnMarkdownBodyText(markdown, title) {
  const text = csdnMarkdownToPlainText(markdown);
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex((line) => line.trim());
  if (first >= 0 && String(lines[first]).replace(/\s+/g, "").toLowerCase() === String(title || "").replace(/\s+/g, "").toLowerCase()) {
    lines.splice(first, 1);
  }
  return lines.join("\n").trim();
}

async function completeCsdnUpdateSubmission(publishResult, update, { readback, evidenceDir, title, imagePaths }) {
  const base = {
    platform: "CSDN",
    publishURL: update.publishURL,
    publishUrl: update.publishURL,
    platform_article_id: update.articleId,
    evidenceDir,
    publishedAt: ""
  };
  if (!publishResult.success || String(publishResult.articleId || "") !== update.articleId) {
    return {
      ...base,
      success: false,
      status: "needs_user_action",
      submission_uncertain: true,
      no_resubmit: true,
      message: "CSDN 原文更新未能确认原文章 ID，已停止并保留原回执"
    };
  }
  let state;
  try {
    state = await readback();
  } catch (error) {
    state = { verified: false, titleMatched: false, bodyMatched: false, idMatched: false, urlMatched: false, error: error.message };
  }
  return {
    ...base,
    success: state.verified,
    status: state.verified ? "submitted" : "needs_user_action",
    ...(!state.verified ? { submission_uncertain: true, no_resubmit: true } : {}),
    public_url: update.publishURL,
    public_readback_verified: false,
    anonymous_public_readback: false,
    body_matched: state.bodyMatched,
    title_matched: state.titleMatched,
    account_matched: true,
    evidence: {
      ...state,
      public_readback_verified: false,
      anonymous_public_readback: false,
      authenticated_readback_verified: state.verified,
      accountMatched: true,
      managementSeen: true
    },
    product: { title },
    message: state.verified
      ? "CSDN 原文已提交；登录态页面回读原文章 ID、标题和正文通过，匿名公开状态仍待核验"
      : "CSDN 原文已提交，但登录态页面正文回读未通过；匿名公开状态仍待核验",
    imagePaths
  };
}

async function readbackCsdnUpdatedArticle(httpBase, update, title, markdown, evidenceDir) {
  let publicTarget;
  let publicPage;
  try {
    publicTarget = await openPage(httpBase, update.publishURL);
    publicPage = await connectTargetPage(httpBase, publicTarget, 15000);
    await sleep(5000);
    await publicPage.screenshot(path.join(evidenceDir, "csdn-update-public-readback.png")).catch(() => undefined);
    const state = await publicPage.evaluateFunction(() => {
      const canonical = document.querySelector('link[rel="canonical"]')?.href || location.href;
      const body = document.querySelector("#content_views, .blog-content-box, .htmledit_views, article")?.innerText || "";
      const match = canonical.match(/\/article\/details\/(\d+)/);
      return { url: canonical, articleId: match?.[1] || "", title: document.querySelector("h1")?.innerText || document.title, body };
    });
    const expectedBody = csdnMarkdownBodyText(markdown, title);
    const comparison = compareCsdnPublicReadback(state, { ...update, title, body: expectedBody });
    return {
      ...comparison,
      url: state.url,
      articleId: state.articleId,
      title: state.title,
      bodyLength: String(state.body || "").length,
      expectedBodyLength: expectedBody.length
    };
  } catch (error) {
    return { verified: false, titleMatched: false, bodyMatched: false, idMatched: false, urlMatched: false, error: error.message };
  } finally {
    try { publicPage?.close(); } catch {}
    try { if (publicTarget) await closeTarget(httpBase, publicTarget); } catch {}
  }
}

async function restoreCsdnImportedTitle(page, expectedTitle) {
  const restored=await page.evaluateFunction(title=>{
    const input=document.querySelector('.article-bar__title--input');
    if(!input||!/^aigeo-csdn-\d+-[0-9a-f]+$/.test(input.value))return {changed:false};
    document.querySelector('.article-bar__title-display')?.click();
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
    if(!setter||input.disabled||input.readOnly)throw Error('CSDN导入后原标题控件不可用');
    setter.call(input,title);
    input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:title}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
    return {changed:true,title:input.value};
  },expectedTitle);
  if(restored?.changed&&restored.title!==expectedTitle)throw Error('CSDN导入后原标题恢复失败');
  return restored;
}

async function submitCsdn(page, expectedTitle, evidenceDir, coverImagePath = "", httpBase = "", fallbackTarget = null, accountUsername = "", requestedTags = [], beforeSubmit, forceCoverUpload = false, bodyImageGate = null, options = {}) {
  const observed=(name,action)=>options.observer?.run?options.observer.run('publication.csdn.'+name,action):action();
  let stage = 'csdn_editor_ready';
  let bodyImageEvidence;
  try {
  await waitCsdnEditorReady(page).catch(() => null);
  
  const preparedModal=options.reusePreparedModal===true&&await page.evaluateFunction(()=>[...document.querySelectorAll('.modal')].some(n=>n.getBoundingClientRect().width>0&&/发布文章/.test(n.innerText)));
  if(!preparedModal){
  // 点击编辑器上的发布按钮打开发布对话框
  stage = 'csdn_locate_publish_button';
  const buttonPosition = await page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };

    const exact = document.querySelector(".btn-publish");
    if (exact && visible(exact)) {
      exact.scrollIntoView({ block: "center", inline: "center" });
      const rect = exact.getBoundingClientRect();
      return { ok: true, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, text: exact.textContent?.trim() };
    }

    const controls = Array.from(document.querySelectorAll("button, [role='button'], a, div, span"));
    const button = controls.find((item) => {
      const text = (item.textContent || "").replace(/\s+/g, "");
      const disabled = item.disabled || item.getAttribute("aria-disabled") === "true" || /disabled/.test(String(item.className || ""));
      if (disabled || /草稿|预览|取消|存为草稿/.test(text)) return false;
      return /^(发布博客|发布文章|立即发布|发布)$/.test(text)
        || (/发布/.test(text) && /publish|submit|button|btn/i.test(String(item.className || "")));
    });
    if (!button || !visible(button)) return { ok: false };
    button.scrollIntoView({ block: "center", inline: "center" });
    const rect = button.getBoundingClientRect();
    return { ok: true, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, text: (button.textContent || "").trim() };
  });
  if (!buttonPosition?.ok) throw new Error("没有找到 CSDN 发布按钮");
  // 只点击一次发布按钮，避免重复打开对话框
  stage = 'csdn_open_publish_modal';
  await observed('open_publish_modal',async()=>{
    // Coordinates can hit a different surface in a background tab. Invoke the
    // unique observed editor button once; this opens settings, never submits.
    const opened=await page.evaluateFunction(()=>{
      const buttons=[...document.querySelectorAll('.btn-publish')].filter(b=>{
        const r=b.getBoundingClientRect();return r.width>0&&r.height>0&&!b.disabled;
      });
      if(buttons.length!==1)return false;buttons[0].click();return true;
    });
    if(!opened)throw new Error('csdn_unique_editor_publish_button_unavailable');
    // Stop waiting when the actual native modal is ready, instead of always
    // paying four seconds and two diagnostic captures for every article.
    const deadline=Date.now()+4000;
    for(let attempt=0;attempt<20&&Date.now()<deadline;attempt++){
      const ready=await page.evaluateFunction(()=>[...document.querySelectorAll('.modal,[class*="modal"],.el-dialog,[class*="dialog"]')].some(e=>{
        const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&/发布文章/.test(e.textContent||'');
      }));
      if(ready===true)break;
      await sleep(200);
    }
  });
  }
  if(options.diagnosticScreenshots)await page.screenshot(path.join(evidenceDir, "csdn-after-publish-click.png")).catch(() => undefined);
  stage = 'csdn_prepare_publish_modal';
  const coverPreparation = await observed('prepare_cover_tags_statement',()=>prepareCsdnPublishModal(page, expectedTitle, coverImagePath, requestedTags, forceCoverUpload, options.aiStatement, options.summary,options.existingCoverURL,evidenceDir));
  const nativeCoverEvidence = {native_cover_verified: coverPreparation.cover?.ok === true,
    native_cover_verification: {verified: coverPreparation.cover?.ok === true,
      native_url: coverPreparation.cover?.src || '', observed_at: new Date().toISOString(),
      sha256: coverImagePath && fs.existsSync(coverImagePath) ? crypto.createHash('sha256').update(fs.readFileSync(coverImagePath)).digest('hex') : ''},
    native_tags_verified: coverPreparation.tags?.ok === true,
    native_tags_verification: {verified: coverPreparation.tags?.ok === true,
      tags: coverPreparation.tags?.tags || [], observed_at: new Date().toISOString()}};
  if(options.diagnosticScreenshots)await page.screenshot(path.join(evidenceDir, "csdn-after-modal-prepare.png")).catch(() => undefined);

  if (bodyImageGate) {
    stage = 'csdn_verify_body_images';
    const bodyState = await observed('verify_body_images',()=>captureCsdnMarkdownState(page, bodyImageGate.content, expectedTitle, bodyImageGate.expectation));
    bodyImageEvidence = bodyState?.body_image_evidence;
    if (!bodyState?.ok || bodyImageEvidence?.verified !== true) return {
      success: false, ...nativeCoverEvidence, body_image_evidence: bodyImageEvidence,
      publishURL: '', submit_count: 0,
      message: bodyState?.message || 'CSDN 正文官方图未通过原生回读，已停止投稿'
    };
    nativeCoverEvidence.body_image_evidence = bodyImageEvidence;
  }

  // 检查发布对话框
  stage = 'csdn_locate_confirm_button';
  const restoredTitle=await restoreCsdnImportedTitle(page,expectedTitle);
  if(restoredTitle?.changed)fs.writeFileSync(path.join(evidenceDir,'csdn-imported-title-restored.json'),JSON.stringify({title:expectedTitle,restored_from_owned_import_filename:true},null,2),{mode:0o600});
  const confirmDialog = await observed('verify_publish_fields',()=>locateCsdnPublishConfirm(page, expectedTitle, requestedTags, nativeCoverEvidence.native_cover_verification.native_url,
    coverPreparation.statement?.required ? coverPreparation.statement.label : '', coverPreparation.summary?.value));
  if (!confirmDialog?.found || !confirmDialog?.button) {
    throw new Error(`CSDN最终投稿按钮未通过原生门禁：${confirmDialog?.reason || '按钮不可达'}`);
  }

  if (confirmDialog?.found && confirmDialog?.button) {
    const beforeClickState = await page.evaluateFunction(readCsdnPublicationOutcome);
    const beforeClickLimit = csdnDailyLimitResult(beforeClickState, expectedTitle, {submitCount: 0});
    if (beforeClickLimit) return {...nativeCoverEvidence, ...beforeClickLimit};
    console.log("[CSDN] 发现发布确认对话框，准备发布...");
    stage = 'csdn_verify_submission_gate';
    await observed('formal_submission_intent',()=>beforeSubmit?.());
    stage = 'csdn_final_click';
    let finalClickError;
    try { await observed('final_click',async()=>{
      if(typeof page.bridgeCommand==='function'){
        const clicked=await clickCsdnNativePublish(page);
        if(!clicked)throw Error('CSDN原生最终按钮不可用，未调用点击');
      }else await page.click(confirmDialog.x,confirmDialog.y);
    }); }
    catch (error) {
      if (page.abortSignal?.aborted || !/Browser connection closed|Execution context.*destroyed|Cannot find context|Inspected target navigated|Frame.*removed|Target closed|页面调试通道已关闭|ECONNRESET|socket hang up/i.test(error.message)) throw error;
      // Navigation may destroy the command's context after accepting the click.
      // Only observe its result below; never click or upload a second time.
      error.publicationStage = stage;
      finalClickError = error;
    }
    stage = 'csdn_post_submit_readback';
    await sleep(8000);
    
    // 检查发布结果 — URL 或页面内容确认
    let postPublishInfo = null;
    let pageReconnected = false;
    
    try {
      postPublishInfo = await page.evaluateFunction(readCsdnPublicationOutcome);
    } catch (evalError) {
      console.log("[CSDN] 发布后页面读取中断，尝试只读重连...");
    }
    
    // 如果 evaluate 失败（CDP 断连），尝试重连页面
    if (!postPublishInfo && httpBase) {
      try {
        page = await reconnectTargetPage(httpBase, page, "blog.csdn.net", fallbackTarget);
        pageReconnected = true;
        console.log("[CSDN] 页面重连成功");
        postPublishInfo = await page.evaluateFunction(readCsdnPublicationOutcome).catch(() => null);
      } catch (reconnectError) {
        console.log("[CSDN] 页面重连失败:", reconnectError.message);
      }
    }
    
    console.log("[CSDN] 发布后页面状态:", JSON.stringify(postPublishInfo));
    
    const successURL = /^https:\/\/mp\.csdn\.net\/mp_blog\/creation\/success\/(\d+)\/?(?:[?#]|$)/;
    const nativeSubmission = String(postPublishInfo?.url || '').match(successURL);
    if (nativeSubmission) {
      const articleId = nativeSubmission[1];
      const publishURL = articleId ? buildCsdnArticleURL(articleId, accountUsername) : '';
      return { 
        success: true, 
        ...nativeCoverEvidence,
        publishURL, 
        message: "CSDN 已发布成功",
        articleId
      };
    }
    const afterClickLimit = csdnDailyLimitResult(postPublishInfo, expectedTitle, {submitCount: 1});
    if (afterClickLimit) return {...nativeCoverEvidence, ...afterClickLimit};
    
    // 如果 URL 没有 articleId，尝试通过页面内容确认发布成功
    let contentCheck = null;
    let contentPage = pageReconnected ? page : null;
    if (!contentPage && httpBase) {
      try {
        contentPage = await reconnectTargetPage(httpBase, page, "blog.csdn.net", fallbackTarget);
      } catch {}
    }
    if (contentPage) {
      try {
        contentCheck = await contentPage.evaluateFunction(() => {
          const text = document.body?.textContent || "";
          const html = document.documentElement?.innerHTML || "";
          const url = location.href;
          const articleLink = html.match(/\/article\/details\/(\d+)/);
          return {
            containsSuccess: /发布成功/.test(text),
            containsViewArticle: /查看文章/.test(text),
            navigatedFromEditor: !/editor\.csdn\.net/.test(url),
            articleId: articleLink ? articleLink[1] : "",
            url
          };
        });
      } catch {}
    }
    
    const nativeContentSubmission = String(contentCheck?.url || '').match(successURL);
    if (nativeContentSubmission && (contentCheck?.containsSuccess || contentCheck?.containsViewArticle)) {
      const articleId = nativeContentSubmission[1];
      const publishURL = buildCsdnArticleURL(articleId, accountUsername);
      console.log("[CSDN] 页面内容确认发布成功:", JSON.stringify(contentCheck));
      return {
        success: true,
        ...nativeCoverEvidence,
        publishURL,
        message: articleId ? "CSDN 已发布成功（页面内容确认）" : "CSDN 已发布成功（页面跳转确认）",
        articleId
      };
    }
    
    // Authoritative management/body verification runs in the separate readback
    // dispatch. Do not call the obsolete unauthenticated biz-api endpoint here.
    // A screenshot is a diagnostic fallback, never a prerequisite for reading
    // this submission's native success or rejection above.
    await page.screenshot(path.join(evidenceDir, 'csdn-outcome-unconfirmed.png')).catch(() => undefined);
    if (finalClickError) throw finalClickError;
    return { success: false, status: 'submission_unknown', submit_count: 1,
      submission_uncertain: true, no_resubmit: true, requires_user_action: false,
      ...nativeCoverEvidence, publishURL: "", message: "CSDN 已调用一次投稿，回执待独立核验" };
  }

  return { success: false, publishURL: "", message: "CSDN 未找到发布确认对话框" };
  } catch (error) {
    error.publicationStage ||= stage;
    if (bodyImageEvidence) error.body_image_evidence = bodyImageEvidence;
    throw error;
  }
}

async function locateCsdnPublishConfirm(page, expectedTitle, expectedTags, expectedCoverURL, expectedStatement = '', expectedSummary = '') {
  return page.evaluateFunction((title, tags, coverURL, statement, summary) => {
    const visible = el => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const footers = [...document.querySelectorAll('.modal .publish-article-modal__footer')].filter(visible);
    if (footers.length !== 1) return {found: false, reason: '发布弹窗不唯一'};
    const footer = footers[0];
    const modal = footer.closest('.modal');
    if (summary) {
      const rows = [...modal.querySelectorAll('.form-entry')].filter(row =>
        [...row.querySelectorAll('.form-entry__label')].some(label => label.textContent.replace(/\s+/g, '') === '文章摘要'));
      const inputs = rows.length === 1 ? [...rows[0].querySelectorAll('textarea')].filter(visible) : [];
      if (inputs.length !== 1 || inputs[0].disabled || inputs[0].value !== summary) {
        return {found: true, button: false, reason: '原生文章摘要与任务不一致'};
      }
    }
    if (statement) {
      const rows = [...modal.querySelectorAll('.form-entry')].filter(row =>
        [...row.querySelectorAll('label.form-entry__label')].some(label => label.textContent.replace(/\s+/g, '') === '创作声明'));
      const input = rows.length === 1 ? rows[0].querySelector('.el-select input[readonly]') : null;
      if (!input || input.value.trim() !== statement) return {found: true, button: false, reason: '原生创作声明与任务不一致'};
    }
    if ([...modal.querySelectorAll('.mark_selection_box')].some(visible)) return {found: true, button: false, reason: '标签浮层仍然打开'};
    const selectedTags = [...modal.querySelectorAll('.mark_selection[typename="tags"] .mark_selection_title_el_tag .mark_selection_box_el_tag')]
      .filter(visible).map(el => el.textContent.trim());
    if (!Array.isArray(tags) || selectedTags.length !== tags.length || tags.some(tag => !selectedTags.includes(tag))) {
      return {found: true, button: false, reason: '原生标签与任务不一致'};
    }
    const nativeTitle = document.querySelector('.article-bar__title--input')?.value || '';
    if (nativeTitle.trim() !== String(title || '').trim()) return {found: true, button: false, reason: '原生标题与任务不一致'};
    const cover = [...modal.querySelectorAll('img.preview, img.select-cover, .container-coverimage-box img')]
      .find(img => visible(img) && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0 && img.getAttribute('src') === coverURL);
    if (!coverURL || !cover) return {found: true, button: false, reason: '原生封面未加载或已变化'};
    const buttons = [...footer.querySelectorAll('button.btn-b-red')]
      .filter(el => visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true'
        && !/disabled/.test(el.className) && el.textContent.replace(/\s+/g, '') === '发布文章');
    if (buttons.length !== 1) return {found: true, button: false, reason: '原生投稿按钮不唯一或禁用'};
    const button = buttons[0];
    button.scrollIntoView({block: 'center', inline: 'center'});
    const rect = button.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || (hit !== button && !button.contains(hit)) || getComputedStyle(button).pointerEvents === 'none') {
      return {found: true, button: false, reason: '原生投稿按钮被遮挡'};
    }
    return {found: true, button: true, x, y, text: button.textContent.trim(), nativeButton: true};
  }, expectedTitle, expectedTags, expectedCoverURL, expectedStatement, expectedSummary);
}

async function ensureCsdnCreationStatement(page, requested = '') {
  if (!['auto', 'ai_assisted', true].includes(requested)) return {ok: true, required: false};
  const label = '部分内容由AI辅助生成';
  const evaluate = (fn, ...args) => typeof page.bridgeCommand === 'function'
    ? page.bridgeCommand('evaluate', {world: 'MAIN', code: `(${fn.toString()})(...${JSON.stringify(args)})`})
    : page.evaluateFunction(fn, ...args);
  const control = action => evaluate((action, label) => {
    const visible = el => {const r = el.getBoundingClientRect(), s = getComputedStyle(el);return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';};
    const modals = [...document.querySelectorAll('.modal')].filter(el => visible(el) && el.querySelector('.publish-article-modal__header'));
    if (modals.length !== 1) return {ok: false};
    const rows = [...modals[0].querySelectorAll('.form-entry')].filter(row =>
      [...row.querySelectorAll('label.form-entry__label')].some(el => el.textContent.replace(/\s+/g, '') === '创作声明'));
    const inputs = rows.length === 1 ? [...rows[0].querySelectorAll('.el-select input[readonly]')].filter(visible) : [];
    if (inputs.length !== 1 || inputs[0].disabled) return {ok: false};
    const input = inputs[0];
    const choices = [...document.querySelectorAll('.el-select-dropdown .el-select-dropdown__item')]
      .filter(el => visible(el) && el.textContent.trim() === label && !el.classList.contains('is-disabled') && el.getAttribute('aria-disabled') !== 'true');
    if (action === 'read') return {ok: true, selected: input.value.trim(), choices: choices.length};
    if (action === 'open') {if (!choices.length) input.click();return {ok: true};}
    if (action === 'select' && choices.length === 1) {choices[0].click();return {ok: true};}
    return {ok: false};
  }, action, label);
  let state = await control('read');
  if (!state.ok) throw new Error('CSDN原生创作声明控件不可达');
  if (state.selected === label) return {ok: true, required: true, label};
  if (!(await control('open')).ok) throw new Error('CSDN创作声明无法展开');
  for (let i = 0; i < 10; i++) {state = await control('read');if (state.choices === 1) break;await sleep(150);}
  if (state.choices !== 1 || !(await control('select')).ok) throw new Error('CSDN原生AI辅助声明选项不唯一或不可达');
  for (let i = 0; i < 10; i++) {state = await control('read');if (state.selected === label) return {ok: true, required: true, label};await sleep(150);}
  throw new Error('CSDN创作声明选择后未回读确认');
}

async function clickCsdnNativePublish(page){
  const click=()=>{const visible=e=>e&&e.getBoundingClientRect().width>0&&getComputedStyle(e).visibility!=='hidden';
    const modals=[...document.querySelectorAll('.modal')].filter(m=>visible(m)&&[...m.querySelectorAll('.publish-article-modal__header')].some(h=>/发布文章/.test(h.textContent)));
    if(modals.length!==1)return false;const buttons=[...modals[0].querySelectorAll('.publish-article-modal__footer button')].filter(b=>visible(b)&&!b.disabled&&b.getAttribute('aria-disabled')!=='true'&&b.textContent.trim()==='发布文章');
    if(buttons.length!==1)return false;buttons[0].click();return true;};
  return typeof page.bridgeCommand==='function'?page.bridgeCommand('evaluate',{world:'MAIN',code:'('+click.toString()+')()'}):page.evaluateFunction(click);
}

async function prepareCsdnPublishModal(page, expectedTitle, coverImagePath = "", requestedTags = [], forceCoverUpload = false, aiStatement = '', requestedSummary = '',existingCoverURL='',evidenceDir='') {
  if (requestedSummary != null && typeof requestedSummary !== 'string') throw new Error('CSDN文章摘要必须为文本，停止投稿');
  const explicitSummary = typeof requestedSummary === 'string' && requestedSummary.trim() ? requestedSummary : '';
  if (explicitSummary.length > 256) throw new Error('CSDN文章摘要超过平台256字限制，保留原摘要并停止投稿');
  const prepared = await page.evaluateFunction((title, frozenSummary) => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const modal = Array.from(document.querySelectorAll(".modal, [class*='modal'], .el-dialog, [class*='dialog']"))
      .find((el) => visible(el) && /发布文章/.test(el.textContent || ""));
    if (!modal) return { ok: false, message: "csdn_publish_modal_not_found" };

    const rows = [...modal.querySelectorAll('.form-entry')].filter(row =>
      [...row.querySelectorAll('.form-entry__label')].some(label => label.textContent.replace(/\s+/g, '') === '文章摘要'));
    const inputs = rows.length === 1 ? [...rows[0].querySelectorAll('textarea')].filter(visible) : [];
    if (inputs.length !== 1 || inputs[0].disabled || inputs[0].readOnly) return {ok: false, message: 'CSDN原生文章摘要控件不唯一或不可达'};
    const textarea = inputs[0];
    const summary = frozenSummary || (String(textarea.value || '').trim() ? String(textarea.value) : String(title || '').slice(0, 256));
    if (!summary || summary.length > 256 || (textarea.maxLength >= 0 && summary.length > textarea.maxLength)) {
      return {ok: false, message: 'CSDN文章摘要为空或超过原生控件限制，保留原摘要并停止投稿'};
    }
    if (textarea.value !== summary) {
      textarea.focus();
      textarea.value = summary;
      textarea.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertText', data: summary}));
      textarea.dispatchEvent(new Event('change', {bubbles: true}));
    }
    if (textarea.value !== summary) return {ok: false, message: 'CSDN原生文章摘要写入后回读不一致'};

    return {
      ok: true,
      summary: {ok: true, value: summary},
      body: (modal.textContent || "").replace(/\s+/g, " ").slice(0, 1200)
    };
  }, expectedTitle, explicitSummary);

  if (!prepared?.ok) throw new Error(prepared?.message || 'CSDN原生发布弹窗未确认，停止投稿');
  const cover = existingCoverURL?await page.evaluateFunction(url=>{const i=[...document.querySelectorAll('.modal img.preview')].find(n=>n.getAttribute('src')===url&&n.complete&&n.naturalWidth>0);return{ok:!!i,src:i?.getAttribute('src')||'',reused_original:true};},existingCoverURL):await ensureCsdnPublishModalCover(page, coverImagePath, forceCoverUpload,evidenceDir);
  if (!cover?.ok) throw new Error("CSDN原生封面未回读确认，停止投稿");
  // Cover preparation can repopulate CSDN's suggested tags. Set the requested
  // tags after that native update, rather than validating a stale earlier set.
  const tags = await selectCsdnTags(page, requestedTags);
  const statement = await ensureCsdnCreationStatement(page, aiStatement);
  return { ...prepared, cover, tags, statement };
}

async function ensureCsdnPublishModalCover(page, coverImagePath, forceUpload = false,evidenceDir='') {
  if (!coverImagePath || !fs.existsSync(coverImagePath)) return { ok: false, message: "no_cover_image" };
  const coverState = await page.evaluateFunction((token, force) => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const modal = Array.from(document.querySelectorAll(".modal, [class*='modal'], .el-dialog, [class*='dialog']"))
      .find((el) => visible(el) && /发布文章/.test(el.textContent || ""));
    if (!modal) return { selector: "", hasSelectableCover: false };
    const selectableCover = Array.from(modal.querySelectorAll("img.preview"))
      .find((img) => {
        const rect = img.getBoundingClientRect();
        const src = img.getAttribute("src") || "";
        return visible(img) && rect.width > 40 && rect.height > 20 && /^(https?:\/\/|data:image\/)/i.test(src);
      });
    // Body-image candidates are not a selected cover. Only an explicitly
    // bound existingCoverURL may skip the original local file selection.
    // The page also contains a hidden feedback attachment input. Never select
    // an image input outside this exact native publication dialog.
    const inputs = Array.from(modal.querySelectorAll("input[type='file']"))
      .filter(el => /png|jpg|jpeg|gif|image/i.test(el.getAttribute("accept") || ""));
    if (inputs.length !== 1) return { selector: "", hasSelectableCover: false };
    const input = inputs[0];
    input.setAttribute("data-aigeo-cover-token", token);
    const uploadButtons=[...modal.querySelectorAll('button.upload-img-box')].filter(visible);
    if(uploadButtons.length===1){uploadButtons[0].scrollIntoView({block:'center',inline:'center'});uploadButtons[0].setAttribute('data-aigeo-cover-trigger',token);}
    return { selector: `input[type="file"][data-aigeo-cover-token="${token}"]`, hasSelectableCover: false,
      triggerSelector:uploadButtons.length===1?`button[data-aigeo-cover-trigger="${token}"]`:'',
      previousCropSrc:document.querySelector('.vue-image-crop-upload .vicp-img')?.src||'',
      previousSrc: selectableCover?.getAttribute("src") || "" };
  }, `csdn-cover-${Date.now()}`, forceUpload);
  if (!coverState?.selector) return { ok: false, message: "cover_input_not_found" };
  let consumedInputError;
  if (coverState.selector !== "__already__") {
    if(evidenceDir){const file=path.join(evidenceDir,'csdn-cover-file-intent.json');if(fs.existsSync(file))throw Error('CSDN本作业封面已尝试选择，先回读原图');fs.writeFileSync(file,JSON.stringify({at:new Date().toISOString(),path:coverImagePath,sha256:crypto.createHash('sha256').update(fs.readFileSync(coverImagePath)).digest('hex'),selection_count:1}),{flag:'wx',mode:0o600});}
    try {
      // The native local-upload button also switches CSDN's cover mode. A
      // direct hidden-input assignment leaves its crop surface hidden.
      if(coverState.triggerSelector&&typeof page.bridgeCommand==='function')
        await page.bridgeCommand('upload',{triggerSelector:coverState.triggerSelector,files:[coverImagePath],timeoutMs:10000},15000);
      else await page.uploadFiles([coverImagePath], coverState.selector);
    } catch (error) {
      if(error.message==='Upload button did not open a file chooser'){
        // The native button may switch cover mode without invoking a chooser.
        // Only that explicit no-chooser outcome permits the untouched bound
        // input's first file assignment. Timeouts and ambiguous uploads stop.
        const untouched=await page.evaluateFunction(selector=>{
          const input=document.querySelector(selector),visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=='none';
          return !!input&&input.files.length===0&&![...document.querySelectorAll('.vue-image-crop-upload')].some(visible)
            &&![...document.querySelectorAll('.modal img.preview')].some(i=>i.getAttribute('src')&&i.complete&&i.naturalWidth>0);
        },coverState.selector);
        if(!untouched)throw error;
        try{await page.uploadFiles([coverImagePath],coverState.selector)}catch(selectionError){
          if(!/File selection changed: expected 1 files, selected 0$/.test(selectionError.message||''))throw selectionError;
          consumedInputError=selectionError;
        }
      }else{
        if (!/File selection changed: expected 1 files, selected 0$/.test(error.message || "")) throw error;
        consumedInputError = error;
      }
    }
    if(evidenceDir)fs.writeFileSync(path.join(evidenceDir,'csdn-cover-file-received.json'),JSON.stringify({at:new Date().toISOString(),file_input_reset:!!consumedInputError}),{mode:0o600});
  }
  let finalState,confirmed=false;
  for(let attempt=0;attempt<25;attempt++){
    finalState=await page.evaluateFunction(()=>{
      const visible=e=>e&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
      const modal=[...document.querySelectorAll('.modal')].find(e=>visible(e)&&/发布文章/.test(e.textContent));
      const covers=[...modal?.querySelectorAll('img.preview')||[]].filter(i=>visible(i)&&i.complete&&i.naturalWidth>0&&i.naturalHeight>0&&/^(https?:\/\/|data:image\/)/.test(i.getAttribute('src')||''));
      const crops=[...document.querySelectorAll('.vue-image-crop-upload')].filter(visible),crop=crops.length>0,cropImage=crops.length===1?crops[0].querySelector('.vicp-img'):null,image=covers.length===1?covers[0]:null;
      return{ok:!!image&&!crop,src:image?.getAttribute('src')||'',width:image?.naturalWidth||0,height:image?.naturalHeight||0,crop_visible:crop,crop_source:cropImage?.src||'',crop_source_loaded:!!cropImage?.complete&&cropImage.naturalWidth>0};
    });
    if(finalState.ok&&finalState.src!==coverState.previousSrc)break;
    if(finalState.crop_visible&&finalState.crop_source_loaded&&finalState.crop_source!==coverState.previousCropSrc&&!confirmed)confirmed=await confirmCsdnCoverCrop(page);
    await sleep(200);
  }
  if (consumedInputError && (!finalState?.ok || !finalState.src || finalState.src === coverState.previousSrc)) throw consumedInputError;
  if(coverState.selector!=="__already__"&&(!finalState?.ok||!finalState.src||finalState.src===coverState.previousSrc))
    throw new Error('CSDN新选封面未完成原生确认，原稿保留且未重复上传');
  if(evidenceDir)fs.writeFileSync(path.join(evidenceDir,'csdn-cover-selected.json'),JSON.stringify({...finalState,crop_confirmed:confirmed}),{mode:0o600});
  return { ...finalState, selected: false, crop_confirmed:confirmed,fileInputReset: Boolean(consumedInputError) };
}

async function selectCsdnUploadedCoverThumbnail(page) {
  const position = await page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const modal = Array.from(document.querySelectorAll(".modal, [class*='modal'], .el-dialog, [class*='dialog']"))
      .find((el) => visible(el) && /发布文章/.test(el.textContent || ""));
    if (!modal) return { ok: false, message: "publish_modal_not_found" };
    const thumbnails = Array.from(modal.querySelectorAll("img.select-cover"))
      .filter((img) => {
        const rect = img.getBoundingClientRect();
        const src = img.getAttribute("src") || "";
        return visible(img) && rect.width > 40 && rect.height > 20 && /^(https?:\/\/|data:image\/)/i.test(src);
      });
    const target = thumbnails[0]
      || Array.from(modal.querySelectorAll(".container-coverimage-box img"))
        .find((img) => {
          const rect = img.getBoundingClientRect();
          const src = img.getAttribute("src") || "";
          return visible(img) && rect.width > 40 && rect.height > 20 && /^(https?:\/\/|data:image\/)/i.test(src);
        });
    if (!target) return { ok: false, message: "cover_thumbnail_not_found" };
    target.scrollIntoView({ block: "center", inline: "center" });
    const rect = target.getBoundingClientRect();
    return {
      ok: true,
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
      src: target.getAttribute("src") || ""
    };
  });
  if (!position?.ok) return false;
  await page.click(position.x, position.y);
  await sleep(800);
  await page.evaluateFunction((src) => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const modal = Array.from(document.querySelectorAll(".modal, [class*='modal'], .el-dialog, [class*='dialog']"))
      .find((el) => visible(el) && /发布文章/.test(el.textContent || ""));
    const target = Array.from(modal?.querySelectorAll("img.preview, img.select-cover, .container-coverimage-box img") || [])
      .find((img) => (img.getAttribute("src") || "") === src);
    if (!target) return false;
    ["mousedown", "mouseup", "click"].forEach((type) => {
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    });
    target.click?.();
    const clickableParent = target.closest(".el-popover__reference, .container-coverimage-box, div, button");
    clickableParent?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    clickableParent?.click?.();
    return true;
  }, position.src).catch(() => undefined);
  return true;
}

async function confirmCsdnCoverCrop(page) {
  return page.evaluateFunction(()=>{
    const visible=n=>{const r=n.getBoundingClientRect(),style=getComputedStyle(n);return r.width>0&&r.height>0&&style.display!=='none'&&style.visibility!=='hidden';};
    const roots=[...document.querySelectorAll('.vue-image-crop-upload')].filter(root=>visible(root)
      &&root.querySelector('.vicp-img')?.complete&&root.querySelector('.vicp-img')?.naturalWidth>0
      &&((root.querySelector('canvas')?.width>0&&root.querySelector('canvas')?.height>0)||[...root.querySelectorAll('.vicp-preview-item img')].some(i=>i.complete&&i.naturalWidth>0&&i.naturalHeight>0)));
    const buttons=roots.flatMap(root=>[...root.querySelectorAll('.vicp-operate-btn,button,[role=button]')])
      .filter(n=>!n.disabled&&n.getAttribute('aria-disabled')!=='true'&&getComputedStyle(n).display!=='none'
        &&getComputedStyle(n).visibility!=='hidden'&&/^(确认上传|确定|完成)$/.test(n.textContent.trim()));
    if(buttons.length!==1)return false;
    buttons[0].click();return true;
  });
}

async function closeCsdnCoverCropIfOpen(page,expectedImageURL) {
  return page.evaluateFunction(expected=>{
    const visible=e=>e&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).display!=='none'&&getComputedStyle(e).visibility!=='hidden';
    const roots=[...document.querySelectorAll('.vue-image-crop-upload')].filter(visible);
    if(!roots.length)return{closed:false,absent:true};
    if(!expected||roots.length!==1||roots[0].querySelector('.vicp-img')?.src!==expected)throw Error('CSDN待取消裁剪与原正文图不匹配');
    const close=roots[0].querySelector('.vicp-close');if(!close)throw Error('CSDN原生取消裁剪入口缺失');close.click();return{closed:true};
  },expectedImageURL);
}

async function waitCsdnEditorReady(page) {
  return page.waitForFunction(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const titleInput = document.querySelector(".article-bar__title--input")
      || document.querySelector("input[placeholder*='标题']")
      || document.querySelector("#txtTitle")
      || document.querySelector("#articleTitle")
      || Array.from(document.querySelectorAll("input")).find((i) => i.type === "text" && isVisible(i));
    const editor = document.querySelector(".editor__inner.markdown-highlighting")
      || document.querySelector(".editor__inner")
      || document.querySelector("[contenteditable='true']")
      || document.querySelector(".CodeMirror");
    const titleValue = titleInput?.value || "";
    return {
      ready: Boolean(titleInput && editor) || /标题|正文|发布文章/.test(document.body?.innerText || ""),
      titleLength: titleValue.trim().length,
      body: (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 500)
    };
  }, [], 15000, 800).catch(() => null);
}

function normalizeCsdnMarkdown(markdown) {
  const text = String(markdown || "").replace(/\r\n/g, "\n").trim();
  const withoutFrontmatter = text.startsWith("---\n")
    ? text.replace(/^---\n[\s\S]*?\n---\n+/, "")
    : text;
  return withoutFrontmatter
    .replace(/^\s*(?:@?\[TOC\]|@TOC)\s*$/gmi, "")
    .replace(/@\s*\[TOC\]/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function buildCsdnMarkdownExpectation(markdown) {
  const text = String(markdown || "");
  return {
    content: text,
    lineCount: text.split(/\n/).length,
    headingCount: (text.match(/^#{1,6}\s+/gm) || []).length,
    codeFenceCount: (text.match(/```/g) || []).length
  };
}

function buildCsdnBodyImageExpectation(payload, markdown) {
  const contract = payload.production_contract;
  if (contract?.version === 'article-media-v1') return buildCsdnArticleMediaExpectation(payload, markdown);
  const generic = contract?.version === 'official-logo-v1';
  if (contract?.version !== 'geo100-v1' && !generic) return buildCsdnImportedImageExpectation(payload, markdown);
  const officialAssets = generic && Array.isArray(payload.image_assets)
    ? payload.image_assets.filter(asset => asset?.role === 'official_project_logo') : [];
  const asset = generic ? officialAssets[0] : payload.image_assets?.[1];
  const source = asset?.source;
  let url;
  try {url = new URL(source);} catch {throw new Error('正文官方图缺少已冻结公开来源');}
  const prefix = `/xxjrq/${contract.project_slug}/${contract.source_head}/`;
  const sourceValid = generic
    ? officialAssets.length === 1 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(contract.project_slug || '')
      && typeof source === 'string' && source === contract.logo_source
      && url.href === source && source.length <= 2048 && !/[\s\\]/.test(source)
      && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(url.hostname)
      && !/(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(url.hostname)
      && !url.hostname.endsWith('.')
    : /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(contract.project_slug || '') && /^[a-f0-9]{40}$/.test(contract.source_head || '')
      && url.host === 'raw.githubusercontent.com' && url.pathname.startsWith(prefix) && Boolean(url.pathname.slice(prefix.length));
  if ((generic && ![contract.logo_width, contract.logo_height].every(value => Number.isSafeInteger(value) && value > 0 && value <= 4096))
    || !sourceValid || !/^[a-f0-9]{64}$/.test(contract.logo_sha256 || '') || asset?.role !== 'official_project_logo'
    || asset.sha256 !== contract.logo_sha256 || url.protocol !== 'https:'
    || url.port || url.username || url.password || url.search || url.hash || decodeURIComponent(url.pathname).includes('..')
    || (payload.production_logo_source && payload.production_logo_source !== source)
    || !Number.isSafeInteger(Number(contract.source_article_id)) || Number(contract.source_article_id) <= 0
    || Number(payload.source_article_id) !== Number(contract.source_article_id)
    || !/^[a-f0-9]{64}$/.test(contract.body_sha256 || '')
    || crypto.createHash('sha256').update(String(markdown)).digest('hex') !== contract.body_sha256) {
    throw new Error('正文官方图来源、文章或资产哈希与生产合同不一致');
  }
  let fence = '', hasImageMarkup = false;
  const imageURLs = [];
  for (const line of String(markdown).split(/\r?\n/)) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (marker) {if (!fence) fence = marker[1][0];else if (marker[1][0] === fence) fence = '';continue;}
    if (fence) continue;
    if (/!\[|<img\b/i.test(line)) hasImageMarkup = true;
    for (const image of line.matchAll(/!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:[ \t]+["'][^\n]*?["'])?[ \t]*\)/g)) imageURLs.push(image[1] || image[2]);
  }
  const insertAtStart = generic && contract.insert_at_start === true;
  if (insertAtStart ? hasImageMarkup : generic ? imageURLs.length !== 1 || imageURLs[0] !== source : !imageURLs.includes(source)) {
    throw new Error(insertAtStart ? '官方Logo前置仅允许原稿无图片，已停止投稿' : 'Markdown 正文未引用唯一的本项目官方图，已停止投稿');
  }
  return {project_slug: contract.project_slug, source_article_id: Number(contract.source_article_id),
    body_sha256: contract.body_sha256, source_url: source, sha256: contract.logo_sha256,
    ...(generic ? {contract_version: 'official-logo-v1', logo_width: contract.logo_width, logo_height: contract.logo_height, insert_at_start: insertAtStart} : {})};
}

module.exports = {assertCsdnNativeEditorIdentity, fillCsdnEditor, importCsdnMarkdownOnce, ensureCsdnMarkdownMode, captureCsdnMarkdownState, buildCsdnArticleURL, resolveCsdnUpdateTarget, validateCsdnUpdateRequest, buildCsdnEditURL, isCsdnEditorTarget, hasExplicitHttpsPort, assertCsdnEditorTarget, assertCsdnUpdateAccount, compareCsdnPublicReadback, csdnMarkdownToPlainText, csdnMarkdownBodyText, completeCsdnUpdateSubmission, readbackCsdnUpdatedArticle, restoreCsdnImportedTitle, submitCsdn, locateCsdnPublishConfirm, ensureCsdnCreationStatement, clickCsdnNativePublish, prepareCsdnPublishModal, ensureCsdnPublishModalCover, selectCsdnUploadedCoverThumbnail, confirmCsdnCoverCrop, closeCsdnCoverCropIfOpen, waitCsdnEditorReady, normalizeCsdnMarkdown, buildCsdnMarkdownExpectation, buildCsdnBodyImageExpectation};
