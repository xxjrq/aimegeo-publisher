const fs = require("fs");
const { clickXhsSubmitOnce } = require("./xhs-submit-button");
const path = require("path");
const { getEnvironmentControl } = require("../../environment-client");
const { connectTargetPage, getPages, openPage } = require("../../cdp-client");
const { markdownToXhsBlocks, truncateXhsTitle, xhsBlocksToPlainText } = require("./xhs-content-normalizer");
const { writeXhsBlocksToEditor, markdownToXhsHtml } = require("./xhs-editor-writer");
const { validateXhsEditorLayout } = require("./xhs-format-validator");

const DEFAULT_ENV_NAME = "aimeGeo";
const DEFAULT_ARTICLE = "";
const DEFAULT_PUBLISH_URL = "https://creator.xiaohongshu.com/publish/publish?from=menu&target=image";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const part = String(argv[i] || "");
    if (!part.startsWith("--")) continue;
    const key = part.slice(2);
    const next = argv[i + 1];
    if (next && !String(next).startsWith("--")) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function buildEnvironmentPayload(args) {
  const environmentId = String(args["env-id"] || args.environment_id || args.browerid || "").trim();
  const environmentName = String(args["env-name"] || args.environment_name || args.browername || DEFAULT_ENV_NAME).trim() || DEFAULT_ENV_NAME;
  return {
    environment_id: environmentId,
    environment_name: environmentName,
    browerid: environmentId,
    browername: environmentName
  };
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function makePlatformArtifactDir(platform, kind) {
  return ensureDir(
    path.join(process.cwd(), ".local", "platform-tests", String(platform || "misc"), String(kind || "misc"), String(Date.now()))
  );
}

function makeArtifactDir(kind) {
  return makePlatformArtifactDir("xiaohongshu", kind);
}

function writeJson(file, data) {
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function safeHostname(value) {
  try {
    return new URL(String(value || "")).hostname;
  } catch {
    return "";
  }
}

function stripQuotes(value) {
  const text = String(value || "").trim();
  if ((text.startsWith("\"") && text.endsWith("\"")) || (text.startsWith("'") && text.endsWith("'"))) {
    return text.slice(1, -1);
  }
  return text;
}

function parseFrontmatter(markdown) {
  const text = String(markdown || "");
  if (!text.startsWith("---\n")) {
    return { attrs: {}, body: text.trim() };
  }
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) {
    return { attrs: {}, body: text.trim() };
  }
  const raw = text.slice(4, end).split(/\r?\n/);
  const attrs = {};
  for (const line of raw) {
    const index = line.indexOf(":");
    if (index < 0) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (key) attrs[key] = stripQuotes(value);
  }
  return {
    attrs,
    body: text.slice(end + 5).trim()
  };
}

function normalizeXhsBody(body, limit = 900) {
  const plain = String(body || "")
    .replace(/\r/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~`>-]+/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (plain.length <= limit) return plain;
  return `${plain.slice(0, limit - 1).trim()}…`;
}

function parseImagesField(value) {
  if (!value) return [];
  return String(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function resolveImagePath(baseDir, value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^https?:\/\//i.test(text)) return text;
  return path.resolve(baseDir, text);
}

function loadArticleFixture(file) {
  const source = String(file || DEFAULT_ARTICLE).trim();
  if (!source) {
    throw new Error("缺少文章路径，请传入 --article 或 --articleFile");
  }
  const fullPath = path.resolve(source);
  const markdown = fs.readFileSync(fullPath, "utf8");
  const parsed = parseFrontmatter(markdown);
  const articleDir = path.dirname(fullPath);
  const title = truncateXhsTitle(parsed.attrs.title || "测试笔记");
  const content = normalizeXhsBody(parsed.body);
  const frontmatterImages = [
    ...parseImagesField(parsed.attrs.images),
    ...parseImagesField(parsed.attrs.content_images),
    ...parseImagesField(parsed.attrs.image),
    ...parseImagesField(parsed.attrs.cover_image)
  ]
    .map((item) => resolveImagePath(articleDir, item))
    .filter(Boolean);
  return {
    filePath: fullPath,
    title,
    content,
    images: Array.from(new Set(frontmatterImages))
  };
}

async function captureScreenshot(page, artifactDir, name) {
  const file = path.join(artifactDir, name);
  await page.screenshot(file).catch(() => undefined);
  return fs.existsSync(file) ? file : "";
}

async function openXiaohongshuPage(control, url = DEFAULT_PUBLISH_URL) {
  const pages = await getPages(control.http).catch(() => []);
  const existing = pages.find((item) => String(item.url || "").startsWith(url))
    || pages.find((item) => /(^|\.)xiaohongshu\.com$/i.test(safeHostname(item.url)));
  const target = existing || await openPage(control.http, url);
  const page = await connectTargetPage(control.http, target, 10000);
  await page.evaluate(`location.href.startsWith(${JSON.stringify(url)}) || location.assign(${JSON.stringify(url)})`).catch(() => undefined);
  await sleep(2500);
  return { page, target };
}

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
      userId,
      username,
      nickname,
      avatar_url: avatarURL
    };
  });
}

async function readXhsEditorMode(page) {
  return page.evaluateFunction(() => {
    const visible = node => {const r = node?.getBoundingClientRect();return !!r && r.width > 0 && r.height > 0 && getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden';};
    const title = [...document.querySelectorAll("textarea[placeholder*='标题'],input[placeholder*='标题']")].find(visible);
    const editor = [...document.querySelectorAll('.tiptap.ProseMirror[contenteditable=true],.ProseMirror[contenteditable=true]')].find(visible);
    const text = document.body?.innerText || '', target = new URL(location.href).searchParams.get('target');
    const titleLimit = title ? Number(title.getAttribute('maxlength')) : 0;
    const counter = /(?:正文|字数)[：:]?\s*\d+\s*[/／]\s*(\d+)/.exec(text);
    const editorLimit = editor ? Number(editor.getAttribute('maxlength') || editor.getAttribute('data-maxlength')) : 0;
    const bodyLimit = editorLimit > 0 ? editorLimit : Number(counter?.[1] || 0);
    const longArticle = target === 'article' && !!title && title.tagName === 'TEXTAREA' && titleLimit === 64
      && !!editor && text.includes('暂存离开') && text.includes('一键排版');
    return {mode: longArticle ? 'long_article' : target === 'image' || text.includes('图片编辑') ? 'image_text' : 'unknown',
      ready: longArticle, url: location.href, target, titleLimit: titleLimit > 0 ? titleLimit : null,
      bodyLimit: bodyLimit > 0 ? bodyLimit : null, hasTitle: !!title, hasEditor: !!editor,
      hasLongArticleControls: text.includes('暂存离开') && text.includes('一键排版')};
  });
}

function selectXhsPublicationRoute({title, content, hasImages, capabilities = {}, stagedLongArticle = false}) {
  const readable = xhsBlocksToPlainText(markdownToXhsBlocks(content)).replace(/\*\*|__|`/g, '');
  const shortBodyLimit = capabilities.mode === 'image_text' && capabilities.bodyLimit || 1000;
  const shortTitleLimit = capabilities.mode === 'image_text' && capabilities.titleLimit || 20;
  const titleLength = [...String(title || '')].length, readableLength = [...readable].length;
  const longArticle = stagedLongArticle || capabilities.mode === 'long_article' || !hasImages || titleLength > shortTitleLimit || readableLength > shortBodyLimit;
  return {mode: longArticle ? 'long_article' : 'image_text', titleLength, readableLength, shortBodyLimit, shortTitleLimit,
    reason: stagedLongArticle ? 'staged_long_article_workflow' : capabilities.mode === 'long_article' ? 'verified_native_long_article' : !hasImages ? 'article_without_gallery'
      : readableLength > shortBodyLimit ? 'complete_body_exceeds_gallery_limit' : titleLength > shortTitleLimit ? 'complete_title_exceeds_gallery_limit' : 'within_native_gallery_limits'};
}

async function ensureImagePublishMode(page) {
  const state = await page.evaluateFunction(() => {
    const body = document.body?.innerText || "";
    const hasEditor = Boolean(document.querySelector(".tiptap.ProseMirror, .ProseMirror, input.d-text, input[placeholder*='标题']"));
    return {
      hasEditor,
      bodyPreview: body.slice(0, 800),
      hasUploadImageText: body.includes("上传图文") || body.includes("上传图片"),
      hasImageEditor: body.includes("图片编辑")
    };
  });
  return {
    ok: Boolean(state.hasEditor || state.hasUploadImageText || state.hasImageEditor),
    mode: "image_text",
    state
  };
}

async function uploadXiaohongshuImages(page, imagePaths) {
  const files = Array.isArray(imagePaths)
    ? imagePaths.filter((item) => typeof item === "string" && item && !/^https?:\/\//i.test(item) && fs.existsSync(item))
    : [];
  if (!files.length) {
    return {
      ok: false,
      uploaded: 0,
      message: "没有可上传的本地图片"
    };
  }

  const before = await page.evaluateFunction(() => document.body?.innerText || "").catch(() => "");
  await page.uploadFiles(files, "input[type=\"file\"][accept*=\"image\"],input[type=\"file\"]");
  await sleep(5000);

  const uploadState = await page.evaluateFunction(() => {
    const body = document.body?.innerText || "";
    const countMatch = body.match(/(\d+)\s*\/\s*(\d+)/);
    return {
      bodyPreview: body.slice(0, 1200),
      countText: countMatch ? countMatch[0] : "",
      hasImageEditor: body.includes("图片编辑"),
      hasUploadPrompt: body.includes("上传图片"),
      imageCount: countMatch ? Number(countMatch[1]) : 0
    };
  });

  const uploaded = Math.max(uploadState.imageCount || 0, files.length);
  return {
    ok: Boolean(uploadState.hasImageEditor || uploaded > 0),
    uploaded,
    beforePreview: before.slice(0, 400),
    ...uploadState
  };
}

async function fillXiaohongshuImagePost(page, note) {
  // Phase 1: Set title via CDP + native value
  const titlePosition = await page.evaluateFunction(() => {
    function isVisible(el) {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    }
    const selectors = [
      "input.d-text[placeholder*='标题']",
      "input[placeholder*='填写标题']",
      "input[placeholder*='标题']",
      "textarea[placeholder*='标题']"
    ];
    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector)).filter(isVisible);
      if (nodes[0]) {
        const rect = nodes[0].getBoundingClientRect();
        return { ok: true, x: rect.x + Math.min(24, rect.width / 2), y: rect.y + Math.min(20, rect.height / 2), selector };
      }
    }
    return { ok: false, message: "没有找到小红书图文标题输入框" };
  }).catch(() => ({ ok: false }));

  if (!titlePosition?.ok) {
    return { ok: false, message: titlePosition?.message || "标题输入框未找到" };
  }

  await page.click(titlePosition.x, titlePosition.y).catch(() => undefined);
  await page.pressKey("A", { modifiers: 2 }).catch(() => undefined);
  await page.pressKey("Backspace").catch(() => undefined);
  await page.insertText(note.title).catch(() => undefined);

  await page.evaluateFunction((inputTitle) => {
    const titleInput = document.querySelector("input.d-text[placeholder*='标题'],input[placeholder*='填写标题'],input[placeholder*='标题'],textarea[placeholder*='标题']");
    if (titleInput) {
      const proto = titleInput.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(titleInput, inputTitle);
      else titleInput.value = inputTitle;
      titleInput.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: inputTitle }));
      titleInput.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }, note.title).catch(() => undefined);

  // Phase 2: Block-level write to ProseMirror editor
  const blocks = note.blocks || markdownToXhsBlocks(note.content || "");
  const writeResult = await writeXhsBlocksToEditor(page, blocks);
  if (!writeResult?.ok) {
    return {
      ok: false,
      message: writeResult?.message || "块级写入编辑器失败",
      writeResult
    };
  }

  await sleep(1200);
  const finalState = await page.evaluateFunction(() => {
    const titleInput = document.querySelector("input.d-text[placeholder*='标题'],input[placeholder*='填写标题'],input[placeholder*='标题'],textarea[placeholder*='标题']");
    const editor = document.querySelector(".tiptap.ProseMirror,.ProseMirror[contenteditable='true'],[contenteditable='true'][class*='ProseMirror'],[contenteditable='true'][data-placeholder*='正文'],[contenteditable='true'][data-placeholder*='输入正文']");
    const title = titleInput ? String(titleInput.value || titleInput.textContent || "").trim() : "";
    const content = editor ? String(editor.innerText || editor.textContent || "").trim() : "";
    const paragraphs = editor ? Array.from(editor.querySelectorAll("p")).filter((p) => p.getBoundingClientRect().width > 0).length : 0;
    return { title, contentExcerpt: content.slice(0, 600), paragraphs, bodyPreview: (document.body?.innerText || "").slice(0, 1600) };
  }).catch(() => ({ title: "", contentExcerpt: "", paragraphs: 0, bodyPreview: "" }));

  return {
    ok: Boolean(
      String(finalState.title || "").trim().length > 0
      && String(finalState.title || "").trim().length <= 20
      && String(finalState.contentExcerpt || "").trim().length > 0
      && finalState.paragraphs >= 3
    ),
    finalState,
    writeResult,
    blocks
  };
}

async function inspectXiaohongshuDraftReady(page, note, uploadResult) {
  const expectedHTML = markdownToXhsHtml(xhsBlocksToPlainText(note.blocks || markdownToXhsBlocks(note.content || '')));
  const readyState = await page.evaluateFunction((expected) => {
    const norm = text => String(text || '').replace(/\s+/g, '');
    const body = document.body?.innerText || '';
    const titleInput = document.querySelector("input.d-text[placeholder*='标题'],input[placeholder*='填写标题'],input[placeholder*='标题'],textarea[placeholder*='标题']");
    const editor = document.querySelector('.tiptap.ProseMirror,.ProseMirror[contenteditable=true]');
    const title = String(titleInput?.value ?? titleInput?.textContent ?? '').trim();
    const expectedRoot = document.createElement('div');expectedRoot.innerHTML = expected.html;
    const content = String(editor?.innerText || editor?.textContent || '').trim();
    const titleVisible = title === expected.title, contentVisible = !!editor && norm(content) === norm(expectedRoot.textContent);
    const hasImageEditor = body.includes('图片编辑');
    const maxlength = Number(titleInput?.getAttribute('maxlength')) || 20;
    const bodyCounter = /(?:正文|字数)[：:]?\s*\d+\s*[/／]\s*(\d+)/.exec(body), bodyLimit = Number(bodyCounter?.[1]) || 1000;
    const bodyLength = [...content].length, bodyLengthOk = bodyLength <= bodyLimit;
    const predicates = {title_matched: titleVisible, complete_body_matched: contentVisible,
      title_within_native_limit: [...title].length <= maxlength, body_within_native_limit: bodyLengthOk, native_image_editor: hasImageEditor};
    return {ready: Object.values(predicates).every(Boolean), predicates, failed_predicates: Object.entries(predicates).filter(([, ok]) => !ok).map(([key]) => key),
      titleVisible, contentVisible, hasImageEditor, title, titleLimit: maxlength, bodyLength, bodyLimit,
      imageCount: editor?.querySelectorAll('img').length || 0, buttons: [...document.querySelectorAll('button')].map(item => item.textContent.trim()).filter(Boolean).slice(0, 20)};
  }, {title: note.title, html: expectedHTML});
  return {...readyState, ready: Boolean(readyState.ready && (uploadResult?.uploaded || 0) > 0), uploaded: uploadResult?.uploaded || 0};
}

async function maybePublishXiaohongshu(page, options) {
  if (!options?.publish) {
    return {
      attempted: false,
      submitted: false,
      message: "按标准流程停在发布前，未自动点击发布"
    };
  }

  let button;
  try {
    button = await clickXhsSubmitOnce(page, options);
  } catch (error) {
    if (!error?.xhsFinalClickAttempted) throw error;
    const receiptBudgetMs = Math.min(9000, Math.max(1, Number(options?.publishTimeoutMs) || 9000));
    const reconciled = await reconcileXhsAfterFinalClickError(page, receiptBudgetMs);
    if (reconciled.success) {
      return {attempted: true, submitted: true, submission_uncertain: false,
        status: "submitted",
        button_text: error.xhsButtonText || "", submit_count: 1, publishURL: reconciled.publishURL || "",
        pageTitle: reconciled.pageTitle || "", readback: reconciled.source,
        final_click_evidence: error.xhsFinalClickEvidence,
        message: "原生发布调用发生导航错误，但只读成功状态已确认发布"};
    }
    return {attempted: true, submitted: false, submission_uncertain: true, no_resubmit: true,
      receipt_pending: true, status: "submission_unknown",
      button_text: error.xhsButtonText || "", submit_count: 1, readback: reconciled,
      final_click_evidence: error.xhsFinalClickEvidence,
      message: "最终按钮调用结果未知；未重试，需人工只读核验"};
  }
  if (!button.clicked) return {attempted: Boolean(button.attempted), submitted: false,
    submission_uncertain: Boolean(button.attempted), no_resubmit: Boolean(button.attempted), message: button.message};
  const receiptBudgetMs = Math.min(9000, Math.max(1, Number(options?.publishTimeoutMs) || 9000));
  const publishedState = await waitForXiaohongshuPublished(page, receiptBudgetMs);
  return {
    attempted: true,
    submitted: Boolean(publishedState.success),
    ...(!publishedState.success ? {submission_uncertain: true, no_resubmit: true, receipt_pending: true, status: "submission_unknown"} : {}),
    button_text: button.buttonText,
    publishURL: publishedState.publishURL || "",
    pageTitle: publishedState.pageTitle || "",
    message: publishedState.success ? "已点击发布按钮并检测到发布完成" : (publishedState.message || "点击发布后未确认发布成功")
  };
}

async function reconcileXhsAfterFinalClickError(page, timeoutMs = 9000) {
  const native = await evaluateXhsReadonlyWithinBudget(page, () => {
    const href = location.href;
    const pageTitle = document.title || "";
    const body = document.body?.innerText || "";
    const notice = /(?:发布成功|笔记发布成功)/.test(body) || /发布成功/.test(pageTitle);
    return {success: notice, href, pageTitle, evidence: notice ? body.match(/.{0,30}(?:笔记发布成功|发布成功).{0,50}/)?.[0] || pageTitle : ""};
  }, [], timeoutMs).catch(() => ({success: false, href: "", pageTitle: "", evidence: ""}));
  if (native?.success) return {...native, source: "native_success_notice"};
  return {success: false, source: "unconfirmed"};
}

async function runXiaohongshuImagePublishFlow(page, article, options) {
  const evidenceDir = options?.evidenceDir || "";

  // Phase 0: Content normalization
  const blocks = markdownToXhsBlocks(article?.content || "");
  const normalizedArticle = {
    ...article,
    title: String(article?.title || '').trim(),
    content: xhsBlocksToPlainText(blocks),
    blocks
  };

  if (evidenceDir) {
    writeJson(path.join(evidenceDir, "xhs-blocks.json"), blocks);
  }
  const route = selectXhsPublicationRoute({title: normalizedArticle.title, content: article?.content || '', hasImages: !!normalizedArticle.images?.length, capabilities: await readXhsEditorMode(page)});
  if (route.mode !== 'image_text') return {success: false, status: 'long_article_required', submit_count: 0, message: '完整标题或正文需要写长文入口，未截断或上传', route};

  const modeResult = await ensureImagePublishMode(page);
  if (!modeResult.ok) {
    return {
      success: false,
      status: "editor_mode_missing",
      message: "没有进入小红书图文发布页面",
      mode_result: modeResult
    };
  }

  const uploadResult = await uploadXiaohongshuImages(page, normalizedArticle.images);
  if (!uploadResult.ok) {
    return {
      success: false,
      status: "image_upload_failed",
      message: uploadResult.message || "小红书图片上传失败",
      mode_result: modeResult,
      upload_result: uploadResult
    };
  }

  const fillResult = await fillXiaohongshuImagePost(page, normalizedArticle);
  if (!fillResult.ok) {
    return {
      success: false,
      status: "editor_fill_failed",
      message: fillResult.message || "小红书图文填充失败",
      mode_result: modeResult,
      upload_result: uploadResult,
      fill_result: fillResult
    };
  }

  // Phase 3: Format validation
  const validation = await validateXhsEditorLayout(page, blocks);
  if (evidenceDir) {
    writeJson(path.join(evidenceDir, "xhs-layout-validation.json"), validation);
  }

  const readyState = await inspectXiaohongshuDraftReady(page, normalizedArticle, uploadResult);
  if (evidenceDir) writeJson(path.join(evidenceDir, 'xhs-draft-ready.json'), readyState);
  if (!readyState.ready) {
    return {
      success: false,
      status: "draft_not_ready",
      message: "小红书草稿未达到发布前就绪状态",
      mode_result: modeResult,
      upload_result: uploadResult,
      fill_result: fillResult,
      ready_state: readyState,
      validation
    };
  }

  // Phase 4: Publish only if requested AND validation passed
  const publishResult = await maybePublishXiaohongshu(page, {
    ...options,
    title: normalizedArticle.title,
    publish: Boolean(options?.publish && validation?.passed)
  });

  return {
    success: Boolean(options?.publish ? (publishResult.submitted && validation?.passed) : true),
    status: options?.publish
      ? (publishResult.receipt_pending ? "submission_unknown" : validation?.passed ? (publishResult.submitted ? "submitted" : "publish_failed") : "format_failed")
      : "draft_ready",
    message: validation?.passed
      ? publishResult.message
      : `格式验收未通过: ${(validation?.issues || []).join("；")}`,
    mode_result: modeResult,
    upload_result: uploadResult,
    fill_result: fillResult,
    ready_state: readyState,
    publish_result: publishResult,
    validation
  };
}

function buildSystemAccountProfile(profile, env) {
  return {
    platform: "xiaohongshu",
    platform_label: "小红书",
    account_name: String(profile.account_name || profile.nickname || profile.username || ""),
    platform_user_id: String(profile.platform_user_id || profile.userId || ""),
    platform_user_key: String(profile.platform_user_key || profile.username || ""),
    username: String(profile.username || ""),
    nickname: String(profile.nickname || profile.account_name || ""),
    avatar_url: String(profile.avatar_url || ""),
    homepage_url: String(profile.homepage_url || profile.profile_url || ""),
    environment_id: String(env.browerid || env.id || ""),
    environment_name: String(env.browername || env.name || "")
  };
}

async function waitForXiaohongshuPublished(page, timeoutMs = 30000) {
  const totalTimeoutMs = Math.min(9000, Math.max(1, Number(timeoutMs) || 9000));
  const started = Date.now();
  while (Date.now() - started < totalTimeoutMs) {
    const remaining = Math.max(1, totalTimeoutMs - (Date.now() - started));
    const state = await evaluateXhsReadonlyWithinBudget(page, () => {
      const href = location.href;
      const title = document.title || "";
      const body = document.body?.innerText || "";
      const success = /xiaohongshu\.com\/(explore|user)/i.test(href)
        || title.includes("发布成功")
        || body.includes("发布成功")
        || body.includes("笔记发布成功");
      return {
        success,
        href,
        title,
        bodyPreview: body.slice(0, 600)
      };
    }, [], remaining).catch(() => ({ success: false, href: "", title: "", bodyPreview: "" }));
    if (state.success) {
      return {
        success: true,
        publishURL: state.href,
        pageTitle: state.title
      };
    }
    await sleep(Math.min(1000, Math.max(1, totalTimeoutMs - (Date.now() - started))));
  }
  return {
    success: false,
    receipt_pending: true,
    publishURL: "",
    pageTitle: "",
    message: "等待小红书发布完成超时"
  };
}

async function evaluateXhsReadonlyWithinBudget(page, fn, args = [], timeoutMs) {
  if (typeof page?.send !== "function") throw new Error("页面不支持带时限的只读原生回执检查");
  const remaining = Math.max(1, Math.floor(Number(timeoutMs) || 1));
  const expression = `(() => { const fn = ${fn.toString()}; return fn.apply(null, ${JSON.stringify(args)}); })()`;
  const result = await page.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: false
  }, remaining);
  if (result?.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "小红书只读回执读取失败");
  }
  return result?.result?.value;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  DEFAULT_ARTICLE,
  DEFAULT_ENV_NAME,
  DEFAULT_PUBLISH_URL,
  buildEnvironmentPayload,
  buildSystemAccountProfile,
  captureScreenshot,
  ensureImagePublishMode,
  readXhsEditorMode,
  selectXhsPublicationRoute,
  fillXiaohongshuImagePost,
  getEnvironmentControl,
  inspectXiaohongshuDraftReady,
  loadArticleFixture,
  makeArtifactDir,
  makePlatformArtifactDir,
  maybePublishXiaohongshu,
  normalizeXhsBody,
  openXiaohongshuPage,
  parseArgs,
  readXiaohongshuProfile,
  runXiaohongshuImagePublishFlow,
  truncateXhsTitle,
  uploadXiaohongshuImages,
  waitForXiaohongshuPublished,
  writeJson,
  connectTargetPage,
  getPages,
  openPage,
  sleep,
  markdownToXhsBlocks,
  xhsBlocksToPlainText
};
