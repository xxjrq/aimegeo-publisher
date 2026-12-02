const fs = require("fs");
const path = require("path");
const { connectTargetPage, getPages, openPage } = require("./cdp-client");

function buildGithubGistArticle(job, payload) {
  const title = firstNonEmpty(payload.article_title, payload.title, job.title, "未命名文章");
  const content = stripFrontmatter(firstNonEmpty(payload.content_markdown, payload.content, ""));
  const fileName = firstNonEmpty(
    payload.github_file_name,
    payload.file_name,
    payload.filename,
    `aigeo-article-${job.id || Date.now()}.md`
  );
  const visibility = String(payload.visibility || payload.github_visibility || "secret").toLowerCase() === "public"
    ? "public"
    : "secret";
  return {
    title,
    description: firstNonEmpty(payload.description, payload.summary, title),
    fileName: ensureMarkdownFileName(fileName),
    content,
    visibility
  };
}

async function publishGithubGist(job, payload, control, evidenceDir) {
  if (!control?.http) throw new Error("没有拿到环境调试地址，无法执行 GitHub 发布");
  const article = buildGithubGistArticle(job, payload || {});
  if (!article.content.trim()) throw new Error("文章内容为空，无法发布 GitHub Gist");
  writeJson(path.join(evidenceDir, "github-stage.json"), { stage: "start", at: new Date().toISOString(), article: { title: article.title, fileName: article.fileName } });

  const { page } = await openGithubPage(control.http);
  page.abortSignal = job.signal;
  try {
    writeJson(path.join(evidenceDir, "github-stage.json"), { stage: "page_opened", at: new Date().toISOString() });
    const expected = buildBoundGithubProfile(payload);
    const profile = await readGithubProfile(page);
    if (!profile.success || !expected.username || profile.username.toLowerCase()!==expected.username.toLowerCase()) throw new Error('GitHub当前登录身份与绑定账号不匹配，已停止写入');
    writeJson(path.join(evidenceDir, "github-stage.json"), { stage: "profile_bound", at: new Date().toISOString(), profile });

    await page.send("Page.navigate", { url: "https://gist.github.com/" }, 10000).catch(() => undefined);
    await sleep(5000);
    const gistReady = await waitForGistComposerReady(page).catch((error) => ({ ok: false, message: String(error?.message || error) }));
    if (!gistReady?.ok) {
      await captureScreenshot(page, evidenceDir, "github-gist-not-ready.png");
      throw new Error(gistReady?.message || "GitHub Gist 页面未打开");
    }
    await captureScreenshot(page, evidenceDir, "github-before-fill.png");
    writeJson(path.join(evidenceDir, "github-stage.json"), { stage: "before_fill", at: new Date().toISOString(), profile, gistReady });

    const fillResult = await fillGistComposer(page, article);
    writeJson(path.join(evidenceDir, "github-stage.json"), { stage: "after_fill", at: new Date().toISOString(), fillResult });
    if (!fillResult?.ok) throw new Error(fillResult?.message || "GitHub Gist 编辑器填充失败");

    await job.beforeSubmit?.();
    const current = await readGithubProfile(page);
    if (!current.success || current.username.toLowerCase()!==expected.username.toLowerCase()) throw new Error('GitHub登录身份变化，已停止提交');
    const clicked = await page.evaluateFunction((text) => {
      const buttons = [...document.querySelectorAll('button,input[type=submit]')].filter(el=>String(el.textContent || el.value || '').trim()===text && !el.disabled && el.getBoundingClientRect().width>0);
      if (buttons.length!==1) return false;
      buttons[0].click(); return true;
    }, fillResult.buttonText);
    if (!clicked) throw new Error('未找到唯一可用的原生 Create gist 控件');

    const publishResult = await waitForGistPublished(page, 25000);
    await sleep(1200);
    await captureScreenshot(page, evidenceDir, "github-after-submit.png");

    const output = {
      success: true,
      status: "published",
      platform: "GitHub",
      publishURL: publishResult.target_url,
      publishUrl: publishResult.target_url,
      management_url: publishResult.target_url,
      platform_article_id: publishResult.target_url.split('/').pop(),
      publishedAt: new Date().toISOString(),
      product: { title: article.title },
      message: "GitHub Gist 发布成功",
      evidenceDir,
      target_type: "gist",
      operator_account: profile.username || profile.account_name || "",
      profile,
      fill: fillResult
    };
    writeJson(path.join(evidenceDir, "github-result.json"), output);
    return output;
  } finally {
    page.close();
  }
}

async function openGithubPage(cdpHttp) {
  const url = "https://github.com/";
  const target = await openPage(cdpHttp, url);
  const page = await connectTargetPage(cdpHttp, target, 10000);
  await sleep(2500);
  return { page, target };
}

async function waitForGistComposerReady(page) {
  const result = await page.waitForFunction(() => {
    const href = location.href;
    const text = document.body?.innerText || "";
    const hasEditor = Boolean(
      document.querySelector("input[name='gist[description]']")
      || document.querySelector("input[placeholder*='Gist description']")
    );
    const isChromeError = location.href.startsWith("chrome-error://");
    return {
      ready: !isChromeError && /gist\.github\.com/i.test(href) && hasEditor,
      href,
      title: document.title,
      hasEditor,
      isChromeError,
      blocked: /This site can.t be reached|无法访问此网站|ERR_/i.test(text)
    };
  }, [], 15000, 1000);
  if (result?.ready) return { ok: true, ...result };
  return {
    ok: false,
    message: result?.isChromeError || result?.blocked
      ? `GitHub Gist 页面打不开: ${result.href || ""}`
      : `GitHub Gist 编辑器未就绪: ${result?.href || ""}`,
    ...result
  };
}

function buildBoundGithubProfile(payload) {
  return {
    success: true,
    username: firstNonEmpty(payload.publish_account_name, payload.account_name, payload.username),
    account_name: firstNonEmpty(payload.publish_account_name, payload.account_name, payload.username),
    nickname: firstNonEmpty(payload.publish_account_name, payload.account_name, payload.username),
    platform_user_id: firstNonEmpty(payload.publish_account_platform_user_id, payload.platform_user_id),
    platform_user_key: firstNonEmpty(payload.publish_account_platform_user_key, payload.platform_user_key, payload.publish_account_name),
    avatar_url: firstNonEmpty(payload.publish_account_avatar, payload.avatar_url),
    homepage_url: firstNonEmpty(payload.publish_account_homepage_url, payload.homepage_url)
  };
}

async function readGithubProfile(page) {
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

    let api = null;
    let apiStatus = 0;
    try {
      const response = await fetch("https://api.github.com/user", {
        credentials: "include",
        headers: { accept: "application/vnd.github+json" }
      });
      apiStatus = response.status;
      if (response.ok) api = await response.json();
    } catch {}

    const login = String(
      api?.login
      || pick(["meta[name='octolytics-actor-login']", "meta[name='user-login']"])
      || pick(["a[data-testid='AppHeader-user-item']", "button[data-login]", "a[href^='/'][data-login]"], (el) => el.getAttribute("data-login") || el.textContent)
    ).trim();
    const actorId = String(api?.id || pick(["meta[name='octolytics-actor-id']", "meta[name='user-id']"])).trim();
    const avatarURL = absoluteURL(
      api?.avatar_url
      || pick(["meta[property='og:image']", "img.avatar", "img[data-testid='github-avatar']"], (el) => el.currentSrc || el.getAttribute("src"))
    );
    let homepageURL = absoluteURL(api?.html_url || (login ? `https://github.com/${login}` : ""));
    if (!homepageURL && login) homepageURL = `https://github.com/${login}`;
    return {
      success: Boolean(login || actorId),
      username: login,
      account_name: login,
      nickname: login,
      platform_user_id: actorId,
      platform_user_key: login || actorId,
      avatar_url: avatarURL,
      homepage_url: homepageURL,
      api_status: apiStatus,
      current_url: location.href,
      page_title: document.title
    };
  });
}

async function fillGistComposer(page, article) {
  const result = await page.evaluateFunction((input) => {
    function pick(selectors) {
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (el) return el;
      }
      return null;
    }

    function setNativeValue(el, value) {
      if (!el) return false;
      const tag = String(el.tagName || "").toLowerCase();
      const proto = tag === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }

    function setEditable(el, value) {
      if (!el) return false;
      el.focus();
      el.textContent = value;
      el.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, inputType: "insertText", data: value }));
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }

    const description = pick([
      "input[name='gist[description]']",
      "input[placeholder*='Gist description']",
      "input[aria-label*='Gist description']"
    ]);
    const fileName = pick([
      "input[name='gist[contents][][name]']",
      "input[placeholder*='Filename']",
      "input[aria-label*='Filename']"
    ]);
    const textarea = pick([
      "textarea[name='gist[contents][][value]']",
      "textarea.js-gist-contents",
      ".gist-content textarea"
    ]);
    const editor = pick([
      ".cm-content[contenteditable='true']",
      ".CodeMirror-code[contenteditable='true']",
      "[role='textbox'][contenteditable='true']"
    ]);

    const changed = {
      description: setNativeValue(description, input.description),
      fileName: setNativeValue(fileName, input.fileName),
      content: textarea ? setNativeValue(textarea, input.content) : setEditable(editor, input.content)
    };

    const buttons = Array.from(document.querySelectorAll("button, input[type='submit']"));
    const button = buttons.find((item) => {
      const text = String(item.textContent || item.value || "").replace(/\s+/g, " ").trim();
      if (!text) return false;
      if (input.visibility === "public") return /Create public gist|Create gist/i.test(text);
      return /Create secret gist|Create gist/i.test(text);
    });
    if (!button) {
      return {
        ok: false,
        changed,
        message: changed.description && changed.fileName && changed.content
          ? "没有找到 Create gist 按钮"
          : "没有找到 GitHub Gist 编辑器"
      };
    }
    button.scrollIntoView({ block: "center", inline: "center" });
    return {
      ok: Boolean(changed.description && changed.fileName && changed.content),
      changed,
      buttonText: String(button.textContent || button.value || "").trim(),
      message: ""
    };
  }, article);

  await sleep(1000);
  return result;
}

async function waitForGistPublished(page, timeoutMs) {
  const result = await page.waitForFunction(() => {
    const href = location.href;
    const ready = /^https:\/\/gist\.github\.com\/(?:[^/]+\/)?[a-f0-9]{20,}$/i.test(href);
    const text = document.body?.innerText || "";
    return {
      ready,
      href,
      title: document.title,
      blocked: /There was an error creating your gist|Something went wrong|Unable to create/i.test(text)
    };
  }, [], timeoutMs || 25000, 1000);
  if (result?.blocked && !result?.ready) throw new Error("GitHub 返回创建 Gist 失败");
  if (!result?.ready) throw new Error("GitHub Gist 发布后未拿到目标链接");
  return {
    target_url: result.href,
    page_title: result.title
  };
}

async function captureScreenshot(page, evidenceDir, name) {
  if (!evidenceDir) return "";
  const file = path.join(evidenceDir, name);
  await page.screenshot(file).catch(() => undefined);
  return fs.existsSync(file) ? file : "";
}

function stripFrontmatter(markdown) {
  const text = String(markdown || "").replace(/\r\n/g, "\n").trim();
  if (!text.startsWith("---\n")) return text;
  return text.replace(/^---\n[\s\S]*?\n---\n+/, "").trim();
}

function ensureMarkdownFileName(value) {
  const text = String(value || "").trim() || `aigeo-article-${Date.now()}.md`;
  return /\.md$/i.test(text) ? text : `${text}.md`;
}

function safeHostname(value) {
  try {
    return new URL(String(value || "")).hostname;
  } catch {
    return "";
  }
}

function firstNonEmpty(...values) {
  for (const value of values) {
    const text = String(value || "").trim();
    if (text) return text;
  }
  return "";
}

function writeJson(file, data) {
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  publishGithubGist
};
