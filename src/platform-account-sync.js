const { getEnvironmentControl } = require("./environment-client");
const { connectPage, connectTargetPage, getPages, openPage, closeTarget } = require("./cdp-client");
const easyWebBridge = require("./easy-webbridge-client");
const fs = require("fs");
const path = require("path");
const { rejectRemovedPlatform } = require('./publish-content');
const { extractOverseasAccountProfile, isSameOverseasAccount } = require('./selfmedia/overseas-account-profile');
const { resolveAdapter } = require('./adapter-registry');
const OVERSEAS_ACCOUNT_PLATFORMS = new Set(['youtube', 'facebook', 'x', 'instagram']);

const PLATFORM_TARGETS = {
  xiaohongshu: {
    label: "小红书",
    url: "https://creator.xiaohongshu.com/",
    hosts: ["xiaohongshu.com"]
  },
  bilibili: {
    label: "B站",
    url: "https://member.bilibili.com/platform/home",
    hosts: ["bilibili.com"]
  },
  toutiao: {
    label: "头条",
    url: "https://mp.toutiao.com/profile_v4/graphic/publish?from=toutiao_pc",
    hosts: ["mp.toutiao.com", "toutiao.com"]
  },
  baijiahao: {
    label: "百家号",
    url: "https://baijiahao.baidu.com/builder/rc/home",
    // 不要用泛化的 baidu.com：否则会误选 www.baidu.com / 贴吧 等标签页，接口取号失败并从 DOM 捡到「百家号Logo」之类噪声。
    hosts: ["baijiahao.baidu.com"]
  },
  douyin: {
    label: "抖音",
    url: "https://www.douyin.com/user/self",
    hosts: ["douyin.com"]
  },
  csdn: {
    label: "CSDN",
    url: "https://mp.csdn.net/mp_blog/creation/editor",
    hosts: ["csdn.net", "mp.csdn.net"]
  },
  qiehao: {
    label: "企鹅号",
    url: "https://om.qq.com/main/home",
    hosts: ["om.qq.com", "qq.com"]
  },
  github: {
    label: "GitHub",
    url: "https://github.com/",
    hosts: ["github.com", "gist.github.com"]
  },
  gitee: {
    label: "Gitee",
    url: "https://gitee.com/dashboard",
    hosts: ["gitee.com"]
  },
  zhihu: {
    label: "知乎",
    url: "https://www.zhihu.com/people",
    hosts: ["zhihu.com"]
  },
  juejin: {
    label: "掘金",
    url: "https://juejin.cn/creator/home",
    hosts: ["juejin.cn"]
  },
  youtube: {
    label: "YouTube",
    url: "https://studio.youtube.com/",
    hosts: ["studio.youtube.com"]
  },
  facebook: {
    label: "Facebook",
    url: "https://www.facebook.com/profile.php",
    hosts: ["facebook.com"]
  },
  x: {
    label: "X",
    url: "https://x.com/home",
    hosts: ["x.com"]
  },
  instagram: {
    label: "Instagram",
    url: "https://www.instagram.com/accounts/edit/",
    hosts: ["instagram.com"]
  }
};

/** 百家号首页/工作台常见「下午好，xxx」前缀，同步到业务侧前应去掉，否则账号名称不准 */
function sanitizeBaijiahaoDisplayName(value) {
  let s = String(value || "").trim();
  if (!s) return "";
  s = s.replace(/^(上午|中午|下午|晚上|早上|凌晨)好[，,、：:\s\u3000\uff0c]*/u, "").trim();
  s = s.replace(/^你好[，,、：:\s\u3000\uff0c]*/u, "").trim();
  s = s.replace(/^亲爱的?[，,、：:\s\u3000\uff0c]*/u, "").trim();
  s = s.replace(/^[，,、：:\s\u3000\uff0c]+/, "").trim();
  return s;
}

function refineBaijiahaoProfileFromPage(profile) {
  if (!profile || typeof profile !== "object") return profile;
  return {
    ...profile,
    nickname: sanitizeBaijiahaoDisplayName(profile.nickname),
    username: sanitizeBaijiahaoDisplayName(profile.username),
    platform_user_id: sanitizeBaijiahaoDisplayName(profile.platform_user_id)
  };
}

function extractCsdnIdentity(value, depth = 0) {
  if (!value || depth > 8) return {};
  if (Array.isArray(value)) {
    return value.reduce((result, item) => mergeCsdnIdentity(result, extractCsdnIdentity(item, depth + 1)), {});
  }
  if (typeof value !== "object") return {};
  const first = (...values) => values.map((item) => String(item || "").trim()).find(Boolean) || "";
  const username = first(value.username, value.userName, value.user_name, value.loginName, value.login_name, value.login);
  const explicitUserID = first(value.userId, value.user_id, value.userid);
  const result = {
    // Editor persistence contains layoutSettings/article IDs. A generic `id`
    // alone never proves account identity; only an explicit login field binds it.
    platform_user_id: explicitUserID || (username ? first(value.id) : ""),
    username,
    nickname: first(value.nickName, value.nickname, value.nick_name, (username || explicitUserID) ? value.name : ""),
    avatar_url: first(value.avatar, value.avatarUrl, value.avatar_url, value.headImg, value.head_img)
  };
  for (const child of Object.values(value)) {
    const nested = extractCsdnIdentity(child, depth + 1);
    result.platform_user_id ||= nested.platform_user_id;
    result.username ||= nested.username;
    result.nickname ||= nested.nickname;
    result.avatar_url ||= nested.avatar_url;
  }
  return result;
}

function mergeCsdnIdentity(target, source) {
  return {
    platform_user_id: target.platform_user_id || source.platform_user_id || "",
    username: target.username || source.username || "",
    nickname: target.nickname || source.nickname || "",
    avatar_url: target.avatar_url || source.avatar_url || ""
  };
}

function isCsdnProfilePage(value, username = "") {
  try {
    const url = new URL(String(value || ""));
    const segments = decodeURIComponent(url.pathname).split("/").filter(Boolean);
    const expected = String(username || "").trim().toLowerCase();
    return url.hostname.toLowerCase() === "blog.csdn.net"
      && segments.length === 1
      && (!expected || segments[0].toLowerCase() === expected);
  } catch {
    return false;
  }
}

function findCsdnProfilePage(pages, username = "") {
  return pages.find((page) => isCsdnProfilePage(page.url, username)) || null;
}

function getCsdnProfileNavigationURL(pageURL, username) {
  const expected = String(username || "").trim();
  if (!expected || isCsdnProfilePage(pageURL, expected)) return "";
  return `https://blog.csdn.net/${encodeURIComponent(expected)}`;
}

async function syncPlatformAccount(job, options = {}) {
  const payload = job.payload || {};
  rejectRemovedPlatform(payload.platform);
  const platform = normalizePlatform(payload.platform);
  if (!PLATFORM_TARGETS[platform]) {
    const customAdapter = resolveAdapter(payload.platform || platform, {
      adapterPath: payload.adapter_path || payload.adapterPath,
      adapterDirs: payload.adapter_dirs
    });
    if (!customAdapter) {
      throw new Error(`暂不支持同步平台: ${payload.platform || ""}`);
    }
    const control = await withTimeout(
      getEnvironmentControl(payload),
      Number(options.environmentControlTimeoutMs || 30000),
      "读取浏览器调试地址超时，请确认浏览器环境已打开"
    );
    if (!customAdapter.hasInspectAccount) {
      return {
        success: true,
        status: "manual_check_supported",
        action: job.action || "sync_account",
        module_key: job.module_key || "publish.self_accounts",
        platform: customAdapter.id,
        platform_label: customAdapter.name,
        message: `${customAdapter.name} 为自定义适配器，暂未实现 inspectAccount(ctx)，可直接运行 publish --dry-run 验证登录态`
      };
    }
    const target = await openPage(control.http, customAdapter.entryUrl);
    let page;
    try {
      page = await connectTargetPage(control.http, target, 10000);
      const inspected = await customAdapter.module.inspectAccount({ page, control, target, payload, adapter: customAdapter });
      const loggedIn = inspected?.logged_in !== false;
      return {
        success: loggedIn,
        status: loggedIn ? "connected" : "login_required",
        action: job.action || "sync_account",
        module_key: job.module_key || "publish.self_accounts",
        account_profile: {
          platform: customAdapter.id,
          platform_label: customAdapter.name,
          ...(inspected && typeof inspected === "object" ? inspected : {})
        },
        message: loggedIn ? `${customAdapter.name} 账号已就绪` : `${customAdapter.name} 未登录，请在浏览器登录后重试`
      };
    } finally {
      if (target?.id) await closeTarget(control.http, target.id).catch(() => {});
    }
  }

  const control = await withTimeout(
    getEnvironmentControl(payload),
    Number(options.environmentControlTimeoutMs || 30000),
    "读取 EasyBR 环境调试地址超时，请确认环境已打开并可被客户端控制"
  );
  if (!control.http) {
    throw new Error("环境已打开，但没有拿到 CDP 调试地址，无法识别账号信息");
  }

  const inspectOptions = platform === "csdn"
    ? { ...options, csdnUsername: payload.username || payload.platform_user_id || "" }
    : options;
  const profile = await inspectPlatform(control.http, platform, inspectOptions);
  const accountProfile = {
    ...profile,
    platform,
    platform_label: PLATFORM_TARGETS[platform].label,
    environment_id: control.env?.browerid || control.env?.id || payload.environment_id || payload.browerid || "",
    environment_name: control.env?.browername || control.env?.name || payload.environment_name || payload.browername || ""
  };
  if (!hasReliableAccountIdentity(accountProfile, platform)) {
    return {
      success: false,
      status: "login_required",
      action: job.action || "sync_account",
      module_key: job.module_key || "publish.self_accounts",
      account_profile: accountProfile,
      message: platform === "douyin"
          ? "未能从抖音个人页识别账号资料；如已登录，请确认所选 EasyBR 环境可以访问抖音个人页后重试"
        : `${PLATFORM_TARGETS[platform].label}未登录或未识别到真实账号，请在所选 EasyBR 环境登录后重试`,
      checked_at: new Date().toISOString(),
      test_artifacts: profile.test_artifacts || null
    };
  }
  if (platform === "csdn") {
    const expectedUsername = String(payload.username || payload.platform_user_id || "").trim();
    const detectedUsername = String(accountProfile.username || accountProfile.platform_user_id || "").trim();
    if (expectedUsername && detectedUsername && detectedUsername.toLowerCase() !== expectedUsername.toLowerCase()) {
      return {
        success: false,
        status: "identity_mismatch",
        action: job.action || "sync_account",
        module_key: job.module_key || "publish.self_accounts",
        account_profile: accountProfile,
        message: `当前 CSDN 浏览器账号与目标账号不匹配（检测到 ${detectedUsername}，目标为 ${expectedUsername}），账号资料未更新`,
        checked_at: new Date().toISOString(),
        test_artifacts: profile.test_artifacts || null
      };
    }
  }
  if (OVERSEAS_ACCOUNT_PLATFORMS.has(platform) && !isSameOverseasAccount(payload, accountProfile)) {
    return {
      success: false,
      status: "identity_mismatch",
      action: job.action || "sync_account",
      module_key: job.module_key || "publish.self_accounts",
      account_profile: accountProfile,
      message: `当前 ${PLATFORM_TARGETS[platform].label} 浏览器账号与已绑定账号不匹配，账号资料未更新`,
      checked_at: new Date().toISOString(),
      test_artifacts: profile.test_artifacts || null
    };
  }
  return {
    success: true,
    action: job.action || "sync_account",
    module_key: job.module_key || "publish.self_accounts",
    account_profile: accountProfile,
    message: "已识别平台账号信息",
    checked_at: new Date().toISOString(),
    test_artifacts: profile.test_artifacts || null
  };
}

async function inspectPlatform(httpBase, platform, options = {}) {
  const target = PLATFORM_TARGETS[platform];
  const overseas = OVERSEAS_ACCOUNT_PLATFORMS.has(platform);
  let pageTarget = overseas ? null : await findExistingPage(httpBase, target.hosts, platform, options.csdnUsername);
  const openedBySync = !pageTarget;
  if (!pageTarget) {
    const csdnUsername = String(options.csdnUsername || "").trim();
    const startURL = platform === "csdn" && csdnUsername
      ? getCsdnProfileNavigationURL("", csdnUsername)
      : target.url;
    pageTarget = await openPage(httpBase, startURL);
  }

  const page = await connectTargetPage(httpBase, pageTarget, 10000);
  try {
    if (platform === "douyin") {
      if (!isDouyinProfilePage(pageTarget.url)) {
        await page.evaluate(`location.assign(${JSON.stringify(target.url)})`).catch(() => undefined);
      }
    } else if (platform === "csdn") {
      const profileURL = getCsdnProfileNavigationURL(pageTarget.url, options.csdnUsername);
      if (profileURL) {
        await page.evaluate(`location.assign(${JSON.stringify(profileURL)})`).catch(() => undefined);
      }
    } else if (platform !== "toutiao" || !/www\.toutiao\.com\/c\/user\//.test(String(pageTarget.url || ""))) {
      await page.evaluate(`location.href.includes(${JSON.stringify(target.hosts[0])}) || location.assign(${JSON.stringify(target.url)})`).catch(() => undefined);
    }
    if (platform === "toutiao") {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      try {
        await page.evaluate(`location.assign("https://mp.toutiao.com/profile_v4/account_manage/account_info")`).catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 3000));
      } catch {}
    }
    if (platform === "baijiahao") {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      try {
        await page.evaluate(`location.assign("https://baijiahao.baidu.com/builder/rc/content")`).catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 8000));
      } catch {}
      // Try account page if content page doesn't show nickname
      try {
        await page.evaluate(`location.assign("https://baijiahao.baidu.com/builder/rc/account")`).catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 5000));
      } catch {}
    }
    if (platform === "gitee") {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      try {
        const alreadyDashboard = await page.evaluate(`location.hostname.includes("gitee.com") && location.pathname.startsWith("/dashboard")`).catch(() => false);
        if (!alreadyDashboard) {
          await page.evaluate(`location.assign("https://gitee.com/dashboard")`).catch(() => undefined);
          await new Promise((resolve) => setTimeout(resolve, 5000));
        }
        await page.waitForFunction(() => {
          const text = document.body?.innerText || "";
          if (/登录|注册/.test(text) && !/我的工作台|仓库/.test(text)) return { done: true, loginRequired: true };
          const projectLink = Array.from(document.querySelectorAll("a[href^='/']")).find((link) => {
            const href = String(link.getAttribute("href") || "");
            const label = String(link.textContent || "").replace(/\s+/g, " ").trim();
            const className = String(link.className || "");
            return /^\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+/.test(href)
              && (/cursor-pointer/.test(className) || label.includes("/"));
          });
          return projectLink ? { done: true } : false;
        }, [], 20000, 500).catch(() => undefined);
      } catch {}
    }
    if (!overseas) await new Promise((resolve) => setTimeout(resolve, platform === "baijiahao" ? 4000 : 2500));
    const rawProfile = await withTimeout(
      overseas ? readOverseasAccount(page, platform) : page.evaluateFunction(extractProfileFromPage, platform),
      Number(options.accountInspectTimeoutMs || 25000),
      `${target.label}账号识别超时，请确认页面已正常打开后重试`
    );
    const profile =
      platform === "baijiahao" ? refineBaijiahaoProfileFromPage(rawProfile) : rawProfile;
    const normalized = normalizeProfile(profile, platform, pageTarget.url || target.url);
    const screenshotPath = await maybeCaptureTestScreenshot(page, platform, options).catch(() => "");
    if (screenshotPath) {
      normalized.test_artifacts = {
        screenshot_path: screenshotPath,
        screenshot_url: options.baseAssetUrl
          ? `${String(options.baseAssetUrl).replace(/\/$/, "")}/${path.basename(screenshotPath)}`
          : ""
      };
    }
    return normalized;
  } finally {
    page.close();
    if (openedBySync && pageTarget?.id) {
      if (easyWebBridge.isControlUri(httpBase)) {
        await closeTarget(httpBase, pageTarget.id).catch(() => undefined);
        if (pageTarget.webSocketDebuggerUrl) easyWebBridge.forgetControlHandle(pageTarget.webSocketDebuggerUrl);
        await easyWebBridge.closeSession(httpBase).catch(() => undefined);
      } else {
        await closeTarget(httpBase, pageTarget.id).catch(() => undefined);
      }
    }
  }
}

async function readOverseasAccount(page, platform) {
  const deadline = Date.now() + 14000;
  let profile = null;
  do {
    try {
      profile = await page.evaluateFunction(extractOverseasAccountProfile, platform);
      if (profile?.identity_verified) return profile;
    } catch (error) {
      if (!/context|frame|navigat/i.test(error.message)) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  } while (Date.now() < deadline);
  return profile;
}

function withTimeout(promise, timeoutMs, message) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message || "操作超时")), timeoutMs);
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function maybeCaptureTestScreenshot(page, platform, options) {
  const dir = String(options.evidenceDir || "").trim();
  if (!dir) return "";
  fs.mkdirSync(dir, { recursive: true });
  const output = path.join(dir, `${platform}-account-${Date.now()}.png`);
  await page.screenshot(output).catch(() => undefined);
  return fs.existsSync(output) ? output : "";
}

async function findExistingPage(httpBase, hosts, platform, csdnUsername = "") {
  const pages = await getPages(httpBase).catch(() => []);
  if (platform === "douyin") {
    const profilePage = pages.find((item) => isDouyinProfilePage(item.url));
    if (profilePage) return profilePage;
  }
  if (platform === "toutiao") {
    const preferred = pages.find((item) => /www\.toutiao\.com\/c\/user\//.test(String(item.url || "")));
    if (preferred) return preferred;
  }
  if (platform === "baijiahao") {
    const preferred = pages.find((item) => /baijiahao\.baidu\.com/i.test(String(item.url || "")));
    if (preferred) return preferred;
  }
  if (platform === "zhihu") {
    const profile = pages.find((item) => isZhihuProfilePage(item.url));
    if (profile) return profile;
  }
  if (platform === "csdn") {
    // The creator center often exposes only the login slug (and its user-info
    // API may be blocked by cross-origin policy). Prefer the account's public
    // profile for its verified display name; if it isn't open, inspectPlatform
    // opens a temporary profile tab instead of repurposing the creator center.
    return findCsdnProfilePage(pages, csdnUsername);
  }
  return pages.find((item) => hosts.some((host) => String(item.url || "").includes(host))) || null;
}

function isZhihuProfilePage(value) {
  try {
    const url = new URL(String(value || ""));
    return url.hostname === "www.zhihu.com" && /^\/people\/[^/]+\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

function isDouyinProfilePage(value) {
  try {
    const url = new URL(String(value || ""));
    return url.hostname === "www.douyin.com" && /^\/user\/(?:self|[^/]+)\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

async function extractProfileFromPage(platform) {
  const text = (document.body && document.body.innerText || "").replace(/\s+/g, " ").slice(0, 3000);
  // This function is serialized and executed inside the page by Easy WebBridge,
  // so it cannot close over helpers declared in this Node module.
  const extractCsdnIdentity = (value, depth = 0) => {
    if (!value || depth > 8) return {};
    if (Array.isArray(value)) {
      return value.reduce((result, item) => {
        const nested = extractCsdnIdentity(item, depth + 1);
        for (const key of ["platform_user_id", "username", "nickname", "avatar_url"]) {
          result[key] ||= nested[key] || "";
        }
        return result;
      }, {});
    }
    if (typeof value !== "object") return {};
    const first = (...values) => values.map((item) => String(item || "").trim()).find(Boolean) || "";
    const username = first(value.username, value.userName, value.user_name, value.loginName, value.login_name, value.login);
    const explicitUserID = first(value.userId, value.user_id, value.userid);
    const result = {
      platform_user_id: explicitUserID || (username ? first(value.id) : ""),
      username,
      nickname: first(value.nickName, value.nickname, value.nick_name, (username || explicitUserID) ? value.name : ""),
      avatar_url: first(value.avatar, value.avatarUrl, value.avatar_url, value.headImg, value.head_img)
    };
    for (const child of Object.values(value)) {
      const nested = extractCsdnIdentity(child, depth + 1);
      for (const key of ["platform_user_id", "username", "nickname", "avatar_url"]) {
        result[key] ||= nested[key] || "";
      }
    }
    return result;
  };
  const meta = (name) =>
    document.querySelector(`meta[name="${name}"]`)?.getAttribute("content")
    || document.querySelector(`meta[property="${name}"]`)?.getAttribute("content")
    || "";
  const pickText = (selectors) => {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      const value = (el?.textContent || el?.getAttribute?.("title") || el?.getAttribute?.("alt") || "").trim();
      if (value) return value;
    }
    return "";
  };
  const pickImage = (selectors) => {
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      const value = el?.getAttribute?.("src") || el?.getAttribute?.("data-src") || "";
      if (value && !value.startsWith("data:")) return value;
    }
    return "";
  };
  const fetchJsonWithTimeout = async (url, options = {}, timeoutMs = 5000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const pickVisibleImage = (predicate) => {
    const images = Array.from(document.images || [])
      .map((img) => {
        const rect = img.getBoundingClientRect();
        return {
          src: img.currentSrc || img.getAttribute("src") || img.getAttribute("data-src") || "",
          className: String(img.className || ""),
          alt: img.alt || "",
          width: img.naturalWidth || img.width || rect.width,
          height: img.naturalHeight || img.height || rect.height,
          rect: {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height
          }
        };
      })
      .filter((item) => item.src && !item.src.startsWith("data:") && item.rect.width > 0 && item.rect.height > 0);
    const matched = images.find(predicate);
    return matched?.src || "";
  };

  // Toutiao's publishing page has a broad `.name` greeting container whose
  // text is not an account identity. Prefer the same-origin public profile
  // link, whose numeric path is the stable account ID.
  let toutiaoProfile = { userId: "", displayName: "" };
  if (platform === "toutiao") {
    try {
      const links = Array.from(document.querySelectorAll("a[href*='/c/user/']"));
      for (const link of links) {
        const href = String(link.getAttribute("href") || "").trim();
        const url = new URL(href, location.href);
        const match = url.pathname.match(/^\/c\/user\/(\d+)\/?$/);
        const trustedProfileOrigin = url.origin === location.origin
          || location.hostname === "mp.toutiao.com" && url.origin === "https://www.toutiao.com";
        if (!trustedProfileOrigin || !match) continue;
        const title = String(link.getAttribute("title") || "").trim();
        const text = String(link.textContent || "").trim();
        const displayName = (title || text).replace(/的个人主页\s*$/u, "").trim();
        toutiaoProfile = { userId: match[1], displayName };
        break;
      }
    } catch {}
  }
  const commonName = platform === "toutiao" ? toutiaoProfile.displayName : pickText([
    "[class*='nickname']",
    "[class*='user-name']",
    "[class*='username']",
    "[class*='userName']",
    "[class*='name']",
    "header img[alt]"
  ]);
  const commonAvatar = pickImage([
    "img[class*='avatar']",
    "[class*='avatar'] img",
    "header img"
  ]);

  let userId = "";
  let username = "";
  let nickname = commonName;
  let avatarURL = commonAvatar;
  let xhsIdentitySource = '';

  if (platform === "zhihu") {
    const profilePath = (location.pathname.match(/^\/people\/([^/?#]+)/) || [])[1] || "";
    const profileLinks = Array.from(document.querySelectorAll('a[href*="/people/"]'));
    const identityLink = profileLinks.find((link) => {
      const href = String(link.href || link.getAttribute("href") || "");
      return /\/people\/[^/?#]+\/?(?:[?#].*)?$/.test(href)
        && Boolean(link.querySelector?.("img[class*='profileAvatar'], img[alt*='的主页']"));
    }) || profileLinks.find((link) => {
      const href = String(link.href || link.getAttribute("href") || "");
      return /\/people\/[^/?#]+\/?(?:[?#].*)?$/.test(href);
    });
    const linkedPath = String(identityLink?.href || identityLink?.getAttribute?.("href") || "");
    const linkedSlug = (linkedPath.match(/\/people\/([^/?#]+)/) || [])[1] || "";
    userId = decodeURIComponent(profilePath || linkedSlug);
    username = userId;
    const headerAvatarAlt = pickText([
      ".AppHeader-profileAvatar[alt]",
      "img[alt*='点击打开'][alt*='主页']"
    ]);
    const cleanedHeaderName = headerAvatarAlt
      .replace(/^点击打开/u, "")
      .replace(/的主页$/u, "")
      .trim();
    nickname = pickText([
      ".ProfileHeader-name",
      ".ProfileHeader-mainColumn .ProfileHeader-name",
      "[class*='ProfileHeader-name']"
    ]) || cleanedHeaderName || commonName;
    avatarURL = pickImage([
      "img.Avatar--large",
      "img.AppHeader-profileAvatar",
      ".ProfileHeader img[class*='Avatar']",
      "img[class*='AppHeader-profileAvatar']"
    ]) || commonAvatar;
  }

  if (platform === "juejin") {
    const profileLinks = Array.from(document.querySelectorAll('a[href*="/user/"]')).filter((link) => {
      const href = String(link.href || link.getAttribute("href") || "");
      return /\/user\/\d+\/?(?:[?#].*)?$/.test(href);
    });
    // Creator home renders the avatar and nickname in separate links. Prefer
    // the named link so the image's generic alt="avatar" never becomes a name.
    const identityLink = profileLinks.find((link) => String(link.textContent || "").trim())
      || profileLinks.find((link) => link.querySelector?.("img"));
    const linkedURL = String(identityLink?.href || identityLink?.getAttribute?.("href") || "");
    const linkedID = (linkedURL.match(/\/user\/(\d+)/) || [])[1] || "";
    const pathID = (location.pathname.match(/^\/user\/(\d+)/) || [])[1] || "";
    userId = pathID || linkedID;
    const avatarLink = profileLinks.find((link) => String(link.href || link.getAttribute("href") || "").includes(`/user/${userId}`)
      && link.querySelector?.("img"));
    const linkedAvatar = avatarLink?.querySelector?.("img");
    const linkedAvatarAlt = String(linkedAvatar?.alt || "").trim();
    const cleanLinkedName = linkedAvatarAlt.replace(/的头像$/u, "").trim();
    nickname = String(identityLink?.textContent || "").trim()
      || pickText([".user-info .username", ".user-info .name", "[class*='user-name']"])
      || (/^(avatar|头像|user avatar)$/i.test(cleanLinkedName) ? "" : cleanLinkedName)
      || commonName;
    username = userId;
    avatarURL = String(linkedAvatar?.currentSrc
      || linkedAvatar?.getAttribute?.("src")
      || "").trim() || pickImage([
      "img[alt$='的头像']",
      "img.avatar-img.immediate",
      "img.avatar-img"
    ]) || commonAvatar;
  }

  if (platform === "xiaohongshu") {
    const creator = await fetchJsonWithTimeout("https://creator.xiaohongshu.com/api/galaxy/user/info", { credentials: "include" });
    if (creator && creator.success && creator.data) {
      userId = creator.data.userId || "";
      username = creator.data.redId || "";
      nickname = creator.data.userName || "";
      avatarURL = creator.data.userAvatar || "";
      if(userId)xhsIdentitySource='creator_api';
    }
    if (!userId) {
      try {
        const stored = JSON.parse(localStorage.getItem("USER_INFO_FOR_BIZ") || "{}");
        userId = stored.userId || "";
        username = stored.redId || "";
        nickname = stored.userName || nickname;
        avatarURL = stored.userAvatar || avatarURL;
        if(userId)xhsIdentitySource='creator_saved_state';
      } catch {}
    }
    nickname = nickname || pickText([".user-name", ".name", "[class*='userName']", "[class*='nickname']"]);
    avatarURL = avatarURL || pickImage([".avatar img", "img[class*='avatar']", "[class*='avatar'] img"]);
    userId = userId || (location.pathname.match(/user\/profile\/([^/?#]+)/) || [])[1] || "";
  }

  if (platform === "bilibili") {
    let nav = null;
    try {
      const response = await fetch("https://api.bilibili.com/x/web-interface/nav", { credentials: "include" });
      nav = await response.json();
    } catch {}
    if (nav && nav.code === 0 && nav.data && nav.data.isLogin) {
      userId = String(nav.data.mid || "");
      nickname = nav.data.uname || "";
      avatarURL = nav.data.face || "";
    }
    nickname = nickname || pickText([".user-name", ".nickname", ".name", "[class*='user-name']", "[class*='nickname']"]);
    avatarURL = avatarURL || pickImage([".user-avatar img", ".avatar img", "img[class*='avatar']"]);
    userId = userId || (document.cookie.match(/(?:^|;\s*)DedeUserID=([^;]+)/) || [])[1] || (text.match(/UID[:：\s]+(\d+)/i) || [])[1] || "";
  }


  if (platform === "toutiao") {
    userId = toutiaoProfile.userId || userId;
    username = toutiaoProfile.displayName || username;
    nickname = toutiaoProfile.displayName || nickname;
    let creator = null;
    try {
      const response = await fetch("https://mp.toutiao.com/mp/agw/article_material/account/v1/info", { credentials: "include" });
      creator = await response.json();
    } catch {}
    const userInfo = creator?.data || creator?.user_info || creator?.data?.user_info || {};
    userId = toutiaoProfile.userId || String(userInfo.user_id || userInfo.uid || userInfo.id || userId || "");
    username = String(userInfo.screen_name || userInfo.name || userInfo.media_name || userInfo.nickname || userInfo.user_name || username || "");
    nickname = String(userInfo.screen_name || userInfo.name || userInfo.media_name || userInfo.nickname || userInfo.user_name || nickname || "");
    avatarURL = String(userInfo.avatar_url || userInfo.avatar || userInfo.head_url || userInfo.avatar_uri || avatarURL || "");

    if (!nickname || !avatarURL || !userId) {
      try {
        const response = await fetch("https://mp.toutiao.com/mp/agw/base_pc/account/info", { credentials: "include" });
        const detail = await response.json();
        const account = detail?.data || detail?.data?.account_info || detail?.user_info || {};
        userId = userId || String(account.user_id || account.uid || account.id || "");
        username = username || String(account.screen_name || account.name || account.media_name || account.nickname || account.user_name || "");
        nickname = nickname || String(account.screen_name || account.name || account.media_name || account.nickname || account.user_name || "");
        avatarURL = avatarURL || String(account.avatar_url || account.avatar || account.head_url || account.avatar_uri || "");
      } catch {}
    }

    if (!nickname || !userId) {
      try {
        const response = await fetch("https://mp.toutiao.com/mp/agw/user/info", { credentials: "include" });
        const userDetail = await response.json();
        const uInfo = userDetail?.data || userDetail?.user_info || {};
        userId = userId || String(uInfo.user_id || uInfo.uid || uInfo.id || "");
        username = username || String(uInfo.screen_name || uInfo.name || uInfo.media_name || uInfo.nickname || uInfo.user_name || "");
        nickname = nickname || String(uInfo.screen_name || uInfo.name || uInfo.media_name || uInfo.nickname || uInfo.user_name || "");
        avatarURL = avatarURL || String(uInfo.avatar_url || uInfo.avatar || uInfo.head_url || uInfo.avatar_uri || "");
      } catch {}
    }

    if (!nickname || !avatarURL || !userId) {
      try {
        const ss = sessionStorage;
        const keys = Object.keys(ss || {});
        for (const key of keys) {
          const raw = ss.getItem(key);
          if (!raw || !/avatar|screen_name|media_name|user_id|nickname/i.test(raw)) continue;
          const parsed = JSON.parse(raw);
          userId = userId || String(parsed.user_id || parsed.uid || parsed.id || "");
          username = username || String(parsed.screen_name || parsed.name || parsed.media_name || parsed.nickname || "");
          nickname = nickname || String(parsed.screen_name || parsed.name || parsed.media_name || parsed.nickname || "");
          avatarURL = avatarURL || String(parsed.avatar_url || parsed.avatar || parsed.head_url || parsed.avatar_uri || "");
        }
      } catch {}
    }

    if (!nickname || !avatarURL || !userId) {
      try {
        const ls = localStorage;
        const keys = Object.keys(ls || {});
        for (const key of keys) {
          const raw = ls.getItem(key);
          if (!raw || !/avatar|screen_name|media_name|user_id|nickname|account/i.test(raw)) continue;
          let parsed = null;
          try {
            parsed = JSON.parse(raw);
          } catch {
            continue;
          }
          userId = userId || String(parsed.user_id || parsed.uid || parsed.id || "");
          username = username || String(parsed.screen_name || parsed.name || parsed.media_name || parsed.nickname || parsed.account_name || "");
          nickname = nickname || String(parsed.screen_name || parsed.name || parsed.media_name || parsed.nickname || parsed.account_name || "");
          avatarURL = avatarURL || String(parsed.avatar_url || parsed.avatar || parsed.head_url || parsed.avatar_uri || "");
        }
      } catch {}
    }

    const homeAccountName = (text.match(/在头条创作的第\s*\d+\s*天\s+(.+?)\s+主页/) || [])[1] || "";
    if (homeAccountName && !/^(上午|中午|下午|晚上|早上)好/.test(homeAccountName)) {
      nickname = nickname || homeAccountName;
      username = username || homeAccountName;
    }

    const accountNameFromPage = (text.match(/账号名[\s：:]+([^\s]+)/) || [])[1] || "";
    if (accountNameFromPage) {
      username = username || accountNameFromPage;
      nickname = nickname || accountNameFromPage;
    }

    const pageAccountName = pickText([
      ".user-name", "[class*='user-name']", "[class*='nick-name']", "[class*='screen-name']", 
      "[class*='account-name']", ".name", "h3", "h4", ".profile-name", ".media-name",
      "[data-e2e='user-name']", "[data-e2e='profile-name']", ".account-info-name"
    ]);
    if (pageAccountName && !/^(上午|中午|下午|晚上|早上)好|欢迎|你好|亲爱的/.test(pageAccountName)) {
      nickname = nickname || pageAccountName;
      username = username || pageAccountName;
    }

    nickname = nickname || pickText([
      ".source-info", "[class*='source-name']", "[class*='user-name']", "[class*='screen-name']", 
      "[class*='account-name']", ".user-name", ".profile-title", ".account-title"
    ]);
    if (/^(上午|中午|下午|晚上|早上)好/.test(nickname)) {
      nickname = homeAccountName || username || "";
    }

    if (!userId) {
      const userIdFromUrl = (location.pathname.match(/\/user\/(\d+)/) || location.pathname.match(/\/c\/user\/token\/([^/]+)/) || [])[1] || "";
      userId = userIdFromUrl;
    }

    if (!userId) {
      const userIdFromMeta = document.querySelector("meta[name='user-id']")?.getAttribute("content") || "";
      userId = userId || userIdFromMeta;
    }

    if (!/^\d+$/.test(String(userId || ""))) userId = "";

    // A visible name can identify the account for review, but must never be
    // persisted as the Toutiao numeric platform_user_id.

    avatarURL = avatarURL || pickImage([
      "img.auth-avator-img", "img[class*='avatar']", "[class*='avatar'] img", 
      "header img", "img.profile-avatar", ".user-avatar img"
    ]);
    avatarURL = avatarURL || pickVisibleImage((item) => {
      const text = `${item.className} ${item.alt} ${item.src}`;
      return item.rect.y <= 220
        && item.rect.width >= 40
        && item.rect.height >= 40
        && /avatar|head|user|source/i.test(text)
        && !/logo|icon|cover|qrcode|code/i.test(text);
    });
    if (nickname && nickname.length > 24) {
      const parts = nickname.split(/\s+/).filter(Boolean);
      nickname = parts.find((item) => item.length >= 2 && item.length <= 12) || nickname.slice(0, 12);
    }
  }

  if (platform === "baijiahao") {
    const isLikelyBogusBaijiaName = (value) => {
      const s = String(value || "").trim();
      if (!s) return true;
      if (/百家号|baijiahao/i.test(s) && s.length <= 16) return true;
      if (/\blogo\b/i.test(s) && /百家|百度|baijia/i.test(s)) return true;
      return false;
    };

    const unwrapBaijiaAccountPayload = (raw) => {
      if (!raw || typeof raw !== "object") return {};
      const code = raw.errno ?? raw.code;
      if (code !== undefined && Number(code) !== 0) return {};
      let block = raw.data ?? raw.result ?? raw.ret;
      if (block == null) return raw.data === undefined && !("errno" in raw) ? raw : {};
      if (Array.isArray(block)) block = block[0];
      if (!block || typeof block !== "object") return {};
      const merged = { ...block };
      for (const key of ["account", "user", "user_info", "userInfo", "author", "current"]) {
        const nest = block[key];
        if (nest && typeof nest === "object" && !Array.isArray(nest)) Object.assign(merged, nest);
      }
      return merged;
    };

    let info = {};
    try {
      const response = await fetch(
        "https://baijiahao.baidu.com/builderinner/open/resource/query/current/account",
        { credentials: "include" }
      );
      const account = await response.json();
      info = unwrapBaijiaAccountPayload(account);
    } catch {}

    userId = String(info.app_id || info.appId || info.account_id || info.accountId || info.user_id || info.uid || info.id || "");
    const bjhDisplay =
      info.media_name ||
      info.mediaName ||
      info.display_name ||
      info.displayName ||
      info.author_name ||
      info.authorName ||
      info.account_name ||
      info.accountName ||
      info.nickname ||
      info.name ||
      info.username ||
      info.screen_name ||
      "";
    username = String(bjhDisplay || username || "");
    nickname = String(bjhDisplay || nickname || "");
    avatarURL = String(
      info.avatar ||
        info.avatar_url ||
        info.avatarUrl ||
        info.logo ||
        info.head_url ||
        info.headUrl ||
        avatarURL ||
        ""
    );

    if (isLikelyBogusBaijiaName(nickname)) nickname = "";
    if (isLikelyBogusBaijiaName(username)) username = "";

    if (!nickname || !avatarURL || !userId) {
      try {
        const stores = [localStorage, sessionStorage];
        for (const store of stores) {
          for (const key of Object.keys(store || {})) {
            const raw = store.getItem(key);
            if (!raw || !/baijia|account|avatar|app_id|account_name|user_id/i.test(`${key} ${raw}`)) continue;
            let parsed = null;
            try {
              parsed = JSON.parse(raw);
            } catch {
              continue;
            }
            const findAccount = (value, depth = 0) => {
              if (!value || depth > 6) return null;
              if (Array.isArray(value)) {
                for (const item of value) {
                  const found = findAccount(item, depth + 1);
                  if (found) return found;
                }
                return null;
              }
              if (typeof value === "object") {
                const maybeName = value.account_name || value.accountName || value.nickname || value.name;
                const maybeAvatar = value.avatar || value.avatar_url || value.avatarUrl || value.logo;
                if (maybeName || maybeAvatar || value.app_id || value.account_id || value.user_id) return value;
                for (const item of Object.values(value)) {
                  const found = findAccount(item, depth + 1);
                  if (found) return found;
                }
              }
              return null;
            };
            const found = findAccount(parsed);
            if (!found) continue;
            userId = userId || String(found.app_id || found.appId || found.account_id || found.accountId || found.user_id || found.uid || found.id || "");
            const candUser = String(found.account_name || found.accountName || found.name || found.username || "");
            const candNick = String(found.account_name || found.accountName || found.name || found.nickname || "");
            if (candUser && !isLikelyBogusBaijiaName(candUser)) username = username || candUser;
            if (candNick && !isLikelyBogusBaijiaName(candNick)) nickname = nickname || candNick;
            avatarURL = avatarURL || String(found.avatar || found.avatar_url || found.avatarUrl || found.logo || found.head_url || "");
          }
        }
      } catch {}
    }

    const pickTextFiltered = (selectors) => {
      const v = pickText(selectors);
      return v && !isLikelyBogusBaijiaName(v) ? v : "";
    };

    nickname = nickname || pickTextFiltered(["[class*='account-name']", "[class*='user-name']", "[class*='nickname']", "header [title]"]);
    avatarURL = avatarURL || pickImage(["img[class*='avatar']", "[class*='avatar'] img", "header img"]);
    avatarURL = avatarURL || pickVisibleImage((item) => {
      const t = `${item.className} ${item.alt} ${item.src}`;
      if (/百家号|baijiahao/i.test(t) && /logo|brand|icon/i.test(t)) return false;
      return item.rect.y <= 260
        && item.rect.width >= 36
        && item.rect.height >= 36
        && /avatar|head|user|portrait/i.test(t)
        && !/qrcode|code|watermark|navbar|header-logo|site-logo/i.test(t);
    });
    if (isLikelyBogusBaijiaName(nickname)) nickname = "";
    if (isLikelyBogusBaijiaName(username)) username = "";
    if (isLikelyBogusBaijiaName(userId)) userId = "";
    
    // Fallback: if we have avatar but no name, the page may not be showing greeting
    // Use window.user_id as last resort for platform_user_id
    if (!userId && !nickname && !username) {
      try {
        const winUserId = window.user_id;
        if (winUserId) userId = String(winUserId);
      } catch {}
    }
    
    userId = userId || username || nickname;
  }

  if (platform === "csdn") {
    let userInfo = null;
    try {
      const response = await fetch("https://biz-api.csdn.net/blog/phoenix/console/v1/user/info", { credentials: "include" });
      userInfo = await response.json();
    } catch {}
    const info = extractCsdnIdentity(userInfo);
    userId = info.platform_user_id || userId;
    username = info.username || username;
    nickname = info.nickname || nickname;
    avatarURL = info.avatar_url || avatarURL;

    if (!username || !nickname || !avatarURL) {
      try {
        const stores = [localStorage, sessionStorage];
        for (const store of stores) {
          for (const key of Object.keys(store || {})) {
            const raw = store.getItem(key);
            if (!raw || !/csdn|user|avatar|nick|userName/i.test(`${key} ${raw}`)) continue;
            let parsed = null;
            try {
              parsed = JSON.parse(raw);
            } catch {
              continue;
            }
            const found = extractCsdnIdentity(parsed);
            userId = userId || found.platform_user_id;
            username = username || found.username;
            nickname = nickname || found.nickname;
            avatarURL = avatarURL || found.avatar_url;
          }
        }
      } catch {}
    }

    // Prefer CSDN's first-party profile avatar; the profile page can include a
    // generic default image before the account's actual i-avatar image.
    const csdnAvatars = Array.from(document.images || [])
      .map((img) => img.currentSrc || img.getAttribute("src") || img.getAttribute("data-src") || "")
      .filter((src) => {
        try {
          const host = new URL(src, location.href).hostname.toLowerCase();
          return ["profile-avatar.csdnimg.cn", "i-avatar.csdnimg.cn"].includes(host)
            && !/(?:^|\/)default(?:\.|!|$)/i.test(src);
        } catch {
          return false;
        }
      });
    if (csdnAvatars.length > 0) {
      avatarURL = csdnAvatars[0];
    }

    if (!username && avatarURL) {
      const match = avatarURL.match(/\/([a-f0-9]+)_([^.]+)\.jpg/);
      if (match && match[2]) {
        username = match[2];
        nickname = match[2];
      }
    }

    if (!username) {
      try {
        const cookieUsername = (document.cookie.match(/(?:^|;\s*)UserName=([^;]+)/) || [])[1];
        if (cookieUsername) {
          username = decodeURIComponent(cookieUsername);
          nickname = nickname || username;
        }
      } catch {}
    }

    // The creator center may expose only the login slug. On the account's own
    // one-segment blog page, the title carries the first-party display name.
    try {
      const hostname = String(location.hostname || "").toLowerCase();
      const slug = decodeURIComponent(String(location.pathname || "").split("/").filter(Boolean)[0] || "");
      const identity = String(username || userId || "").trim();
      if (hostname === "blog.csdn.net" && slug && identity && slug.toLowerCase() === identity.toLowerCase()) {
        const pageName = String(document.title || meta("og:title") || "")
          .replace(/\s*[-|｜]\s*CSDN博客.*$/i, "")
          .replace(/\s+CSDN博客.*$/i, "")
          .trim();
        if (pageName && pageName.toLowerCase() !== identity.toLowerCase()) nickname = pageName;
      }
    } catch {}

    nickname = nickname || pickText(["[class*='user-name']", "[class*='nickname']", "[class*='name']", "[class*='userInfo']", "header [title]"]);
    username = username || pickText(["[class*='username']", "[class*='user-name']", "[data-testid*='username']", "header [title]"]);
    avatarURL = avatarURL || pickImage(["img[class*='avatar']", "[class*='avatar'] img", "header img"]);
    avatarURL = avatarURL || pickVisibleImage((item) => {
      const text = `${item.className} ${item.alt} ${item.src}`;
      return item.rect.y <= 260
        && item.rect.width >= 36
        && item.rect.height >= 36
        && /avatar|head|user|profile/i.test(text)
        && !/qrcode|code|icon|logo/i.test(text);
    });
    if (/(?:^|\/)default(?:\.|!|$)/i.test(avatarURL)) avatarURL = "";
    userId = userId || username || nickname;
    // CSDN's account slug is its stable, user-visible username when the profile
    // endpoint exposes only the ID/slug field.
    username = username || userId;
  }

  if (platform === "qiehao") {
    // 企鹅号（腾讯内容开放平台）
    // 从 Cookie 获取用户 ID
    try {
      const cookieUserId = (document.cookie.match(/(?:^|;\s*)userid=([^;]+)/) || [])[1];
      if (cookieUserId) {
        userId = String(cookieUserId).trim();
      }
    } catch {}

    // 从 DOM 获取用户名
    const qiehaoName = pickText([".username-clsZmCvY", ".usernameText-cls2j9OE", "[class*='username']", "[class*='user-name']", "[class*='nickname']"]);
    if (qiehaoName) {
      nickname = String(qiehaoName).trim();
      username = String(qiehaoName).trim();
    }

    // 从 document.images 获取头像（inews.gtimg.com 域名）
    const qiehaoAvatars = Array.from(document.images || [])
      .map((img) => img.currentSrc || img.getAttribute("src") || img.getAttribute("data-src") || "")
      .filter((src) => src.includes("inews.gtimg.com") && !src.includes("default") && !src.includes("logo"));
    if (qiehaoAvatars.length > 0) {
      avatarURL = qiehaoAvatars[0];
    }

    // Fallback to visible image
    avatarURL = avatarURL || pickVisibleImage((item) => {
      const text = `${item.className} ${item.alt} ${item.src}`;
      return item.rect.y <= 260
        && item.rect.width >= 32
        && item.rect.height >= 32
        && /avatar|head|user|portrait/i.test(text)
        && !/qrcode|code|icon|logo|default/i.test(text);
    });

    // 去除问候语前缀（类似百家号）
    const sanitizeQiehaoName = (value) => {
      let s = String(value || "").trim();
      if (!s) return "";
      s = s.replace(/^(上午|中午|下午|晚上|早上|凌晨)好[，,、：:\s\u3000\uff0c]*/u, "").trim();
      s = s.replace(/^你好[，,、：:\s\u3000\uff0c]*/u, "").trim();
      s = s.replace(/^亲爱的?[，,、：:\s\u3000\uff0c]*/u, "").trim();
      return s;
    };
    nickname = sanitizeQiehaoName(nickname);
    username = sanitizeQiehaoName(username);

    if (!userId) userId = username || nickname;
  }

  if (platform === "douyin") {
    let storedUser = null;
    try {
      storedUser = JSON.parse(localStorage.getItem("user_info") || "{}");
    } catch {}
    if (!storedUser || !storedUser.uid) {
      try {
        const users = JSON.parse(localStorage.getItem("user_info_passport_new") || "[]");
        storedUser = Array.isArray(users) ? users[0] : storedUser;
      } catch {}
    }
    if (!storedUser || (!storedUser.uid && !storedUser.nickname)) {
      try {
        storedUser = JSON.parse(localStorage.getItem("user_info_passport") || "{}");
      } catch {}
    }

    let routeUserID = "";
    try {
      const url = new URL(location.href);
      routeUserID = (url.pathname.match(/\/user\/([^/?#]+)/) || [])[1] || "";
      if (routeUserID === "self") routeUserID = "";
    } catch {}

    let renderData = null;
    try {
      renderData = JSON.parse(document.getElementById("RENDER_DATA")?.textContent || "{}");
    } catch {}
    const findUser = (value, depth = 0) => {
      if (!value || depth > 8) return null;
      if (Array.isArray(value)) {
        for (const item of value) {
          const found = findUser(item, depth + 1);
          if (found) return found;
        }
        return null;
      }
      if (typeof value === "object") {
        const maybeID = value.secUid || value.sec_uid || value.uid || value.user_id || value.uniqueId || value.unique_id;
        const maybeName = value.nickname || value.nickName || value.name || value.uniqueId || value.unique_id;
        if (maybeID && maybeName) return value;
        for (const item of Object.values(value)) {
          const found = findUser(item, depth + 1);
          if (found) return found;
        }
      }
      return null;
    };
    const user = findUser(renderData) || {};
    userId = String(storedUser?.uid || user.secUid || user.sec_uid || user.uid || user.user_id || routeUserID || userId || "");
    username = String(user.uniqueId || user.unique_id || user.shortId || user.short_id || username || "");
    nickname = String(storedUser?.nickname || user.nickname || user.nickName || user.name || nickname || "");
    const avatar = user.avatarLarger || user.avatar_larger || user.avatarMedium || user.avatar_medium || user.avatarThumb || user.avatar_thumb || "";
    const avatarFromRender = Array.isArray(avatar?.urlList) ? avatar.urlList[0] : avatar?.url_list?.[0] || avatar;
    avatarURL = String(storedUser?.avatarUrl || avatarFromRender || avatarURL || "");

    nickname = nickname || pickText([
      "[data-e2e='user-title']",
      "[data-e2e='user-info'] h1",
      "h1",
      "[class*='user'] [class*='name']",
      "[class*='nickname']"
    ]);
    username = username || (text.match(/抖音号[:：\s]+([A-Za-z0-9_.-]+)/) || [])[1] || "";
    avatarURL = avatarURL || pickImage([
      "[data-e2e='user-avatar'] img",
      "img[class*='avatar']",
      "[class*='avatar'] img",
      "header img"
    ]);
    userId = userId || username || nickname;
  }

  if (platform === "github") {
    function absoluteGitHubURL(value) {
      const t = String(value || "").trim();
      if (!t) return "";
      if (/^https?:\/\//i.test(t)) return t;
      if (t.startsWith("/")) return `${location.origin}${t}`;
      return t;
    }
    function pickGitHubViewerFromPage(preferredUserID = "") {
      const preferred = String(preferredUserID || "").trim();
      if (preferred) {
        const fromMatchingProfileImage = Array.from(document.querySelectorAll("img[alt]"))
          .map((img) => ({
            alt: String(img.getAttribute("alt") || "").trim(),
            src: String(img.currentSrc || img.getAttribute("src") || "")
          }))
          .filter((item) => item.src.includes(`/u/${preferred}`))
          .map((item) => (item.alt.match(/^@([A-Za-z0-9-]+)\s+profile$/i) || [])[1] || "")
          .find(Boolean);
        if (fromMatchingProfileImage) return fromMatchingProfileImage;
      }
      const fromProfileImage = Array.from(document.querySelectorAll("img[alt]"))
        .map((img) => String(img.getAttribute("alt") || "").trim())
        .map((alt) => (alt.match(/^@([A-Za-z0-9-]+)\s+profile$/i) || [])[1] || "")
        .find(Boolean);
      if (fromProfileImage) return fromProfileImage;
      const fromOwnProfileLink = Array.from(document.querySelectorAll("a[href^='/']"))
        .map((link) => String(link.getAttribute("href") || "").trim())
        .map((href) => (href.match(/^\/([A-Za-z0-9-]+)\/?$/) || [])[1] || "")
        .find((value) => value && !/^(new|repos|issues|pulls|notifications|copilot|settings|features|marketplace|explore)$/i.test(value));
      return fromOwnProfileLink || "";
    }
    function pickGitHubUserIDFromAvatar(value) {
      const text = String(value || "");
      return (text.match(/avatars\.githubusercontent\.com\/u\/(\d+)/i) || [])[1] || "";
    }
    let api = null;
    try {
      api = await fetchJsonWithTimeout("https://api.github.com/user", {
        credentials: "include",
        headers: { accept: "application/vnd.github+json" }
      }, 5000);
    } catch {}
    const ghAvatar = absoluteGitHubURL(
      api?.avatar_url
      || pickImage(["meta[property='og:image']", "img.avatar", "img[data-testid='github-avatar']"])
    );
    const ghAvatarUserID = pickGitHubUserIDFromAvatar(ghAvatar);
    const ghLogin = String(
      api?.login
      || pickText(["meta[name='octolytics-actor-login']"])
      || pickText(["a[data-testid='AppHeader-user-item']"], (el) => el.getAttribute("data-login") || el.textContent)
      || pickGitHubViewerFromPage(ghAvatarUserID)
    ).trim();
    const ghName = String(
      api?.name
      || pickText(["meta[property='profile:first_name']", "span.p-name"])
    ).trim();
    const ghActorId = String(
      api?.id
      || pickText(["meta[name='octolytics-actor-id']", "meta[name='user-id']"])
      || ghAvatarUserID
    ).trim();
    let ghProfileURL = absoluteGitHubURL(
      api?.html_url
      || pickText(["link[rel='canonical']", "meta[property='og:url']"])
      || (ghLogin ? `/${ghLogin}` : "")
    );
    if ((ghProfileURL === location.origin || ghProfileURL === `${location.origin}/`) && ghLogin) {
      ghProfileURL = `${location.origin}/${ghLogin}`;
    }
    if (ghLogin) {
      username = ghLogin;
      nickname = ghName || ghLogin;
      avatarURL = ghAvatar || avatarURL;
      userId = ghActorId || ghLogin;
    }
  }

  if (platform === "gitee") {
    function absoluteGiteeURL(value) {
      const t = String(value || "").trim();
      if (!t) return "";
      if (/^https?:\/\//i.test(t)) return t;
      if (t.startsWith("//")) return `https:${t}`;
      if (t.startsWith("/")) return `${location.origin}${t}`;
      return t;
    }
    const nextData = typeof window !== "undefined" && window.__NEXT_DATA__ ? window.__NEXT_DATA__ : null;
    const giteeCurrentUser = nextData?.props?.pageProps?.current_user || null;
    const pickGiteeDashboardOwner = () => {
      const reserved = /^(dashboard|explore|enterprises|education|notifications|login|signup|settings|projects|codes|pull-requests|issues|collections|api|help|appclient|gvp)$/i;
      const projectLinks = Array.from(document.querySelectorAll("a[href^='/']"))
        .map((link) => {
          const href = String(link.getAttribute("href") || "").trim();
          const textValue = String(link.textContent || "").replace(/\s+/g, " ").trim();
          const className = String(link.className || "");
          const pathMatch = href.match(/^\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)/);
          const textMatch = textValue.match(/^([A-Za-z0-9_-]+)\s*\/\s*.+/);
          const owner = pathMatch?.[1] || textMatch?.[1] || "";
          const looksLikeDashboardProject = /cursor-pointer/i.test(className)
            || (/\/[A-Za-z0-9_.-]+$/.test(href) && textValue.includes("/") && !/text-desc|footer/i.test(className));
          return owner && looksLikeDashboardProject && !reserved.test(owner) ? owner : "";
        })
        .filter(Boolean);
      if (projectLinks[0]) return projectLinks[0];
      const bodyLines = String(document.body?.innerText || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      for (let i = 0; i < Math.min(bodyLines.length - 2, 80); i += 1) {
        if (/^[A-Za-z0-9_-]+$/.test(bodyLines[i]) && bodyLines[i + 1] === "/" && bodyLines[i + 2] && !reserved.test(bodyLines[i])) {
          return bodyLines[i];
        }
      }
      const owners = Array.from(document.querySelectorAll("a[href^='/']"))
        .map((link) => {
          const href = String(link.getAttribute("href") || "").trim();
          const owner = (href.match(/^\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_.-]+)/) || [])[1] || "";
          return owner && !reserved.test(owner) ? owner : "";
        })
        .filter(Boolean);
      const counts = new Map();
      for (const owner of owners) counts.set(owner, (counts.get(owner) || 0) + 1);
      return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
    };
    let giteeLogin = "";
    let giteeName = "";
    let giteeAvatar = "";
    let giteeUid = "";
    try {
      const giteeApi = await fetchJsonWithTimeout("https://gitee.com/api/v5/user", {
        credentials: "include",
        headers: { Accept: "application/json" }
      }, 5000);
      if (giteeApi) {
        giteeLogin = String(giteeApi.login || giteeApi.login_name || "").trim();
        giteeName = String(giteeApi.name || "").trim();
        giteeAvatar = absoluteGiteeURL(giteeApi.avatar_url || "");
        giteeUid = giteeApi.id != null ? String(giteeApi.id) : "";
      }
    } catch {}
    giteeUid = giteeUid || (giteeCurrentUser?.id != null ? String(giteeCurrentUser.id) : "");
    const dashboardOwner = pickGiteeDashboardOwner();
    if (dashboardOwner && (!giteeLogin || /^(oschina|gitee)$/i.test(giteeLogin))) {
      giteeLogin = dashboardOwner;
      if (/^(oschina|gitee)$/i.test(giteeName)) giteeName = "";
    }
    if (!giteeLogin) {
      giteeLogin = String(dashboardOwner || pickText(["meta[name='user-login']"])).trim();
    }
    if (/^(oschina|gitee)$/i.test(giteeLogin) && /\/dashboard/.test(location.pathname)) {
      giteeLogin = "";
      giteeName = "";
    }
    const giteeDisplayName = giteeName || pickText([".user-bar__name", ".user-profile-name"]) || giteeLogin;
    let giteeAvatarURL = giteeAvatar || absoluteGiteeURL(pickImage([
      "meta[property='og:image']",
      "img.avatar",
      ".user-bar__avatar img",
      "a.user-bar img",
      "header img[alt]",
      "header img[src*='avatar']"
    ]));
    const isGiteeBogusAvatar = /logo-black|logo\.svg|^data:image\/svg\+xml|^data:image\/gif;base64/i.test(String(giteeAvatarURL || ""));
    if (giteeLogin && (giteeLogin || giteeDisplayName || giteeUid)) {
      username = giteeLogin;
      nickname = giteeDisplayName || giteeLogin;
      avatarURL = (!isGiteeBogusAvatar && giteeAvatarURL) || avatarURL;
      userId = giteeUid || giteeLogin;
    }
  }

  return {
    platform,
    ...(platform==='xiaohongshu'?{identity_source:xhsIdentitySource}:{}),
    platform_user_id: decodeURIComponent(userId || ""),
    username: decodeURIComponent(username || ""),
    nickname: nickname || (platform === "gitee" ? "" : meta("og:title").replace(/[-|].*$/, "").trim()),
    avatar_url: avatarURL,
    homepage_url: location.href,
    login_detected: platform === "toutiao"
      ? /^\d+$/.test(String(userId || ""))
      : platform === "zhihu" || platform === "juejin"
        ? Boolean(userId && nickname)
        : Boolean(userId || username || nickname || avatarURL),
    page_title: document.title,
    page_url: location.href
  };
}

function normalizeProfile(profile, platform, fallbackURL) {
  const nickname = String(profile?.nickname || "").trim();
  let username = String(profile?.username || "").trim();
  let platformUserID = String(profile?.platform_user_id || "").trim();
  let platformUserKey = platformUserID || username || nickname || "";
  if (platform === "douyin") {
    // Douyin secUid is stable but too long for the account table. Keep the
    // visible ID human-sized and fall back to nickname when no short ID exists.
    const looksLikeSecUID = /^MS4wLjAB/i.test(platformUserID) || platformUserID.length > 40;
    platformUserKey = username || nickname || platformUserID;
    platformUserID = looksLikeSecUID ? username : platformUserID;
  }
  if (platform === "csdn" && !username) username = platformUserID;
  return {
    platform,
    platform_user_id: platformUserID,
    username,
    nickname,
    account_name: nickname || username || platformUserID || "",
    platform_user_key: platformUserKey,
    avatar_url: normalizeAvatarURL(profile?.avatar_url),
    homepage_url: String(profile?.homepage_url || fallbackURL || ""),
    login_detected: Boolean(profile?.login_detected),
    identity_verified: Boolean(profile?.identity_verified),
    page_title: String(profile?.page_title || ""),
    page_url: String(profile?.page_url || fallbackURL || "")
  };
}

function hasReliableAccountIdentity(profile, platform) {
  if (!profile?.login_detected) return false;
  const platformUserID = String(profile.platform_user_id || "").trim();
  if (OVERSEAS_ACCOUNT_PLATFORMS.has(platform)) return profile.identity_verified === true && Boolean(platformUserID);
  const username = String(profile.username || "").trim();
  const platformUserKey = String(profile.platform_user_key || "").trim();
  const accountName = String(profile.account_name || profile.nickname || "").trim();
  const genericNames = new Set([
    String(platform || "").toLowerCase(),
    "github",
    "gitee",
    "gitcode",
    "码云",
    "工作台",
    "dashboard"
  ]);
  const hasSpecificKey = Boolean(platformUserKey && !genericNames.has(platformUserKey.toLowerCase()));
  const hasSpecificName = Boolean(accountName && !genericNames.has(accountName.toLowerCase()));
  if (platform === "github" || platform === "gitee") {
    return Boolean(platformUserID || username || hasSpecificKey || hasSpecificName);
  }
  return Boolean(platformUserID || username || hasSpecificKey || hasSpecificName);
}

function normalizeAvatarURL(value) {
  const url = String(value || "").trim();
  if (!url || url.startsWith("data:")) return "";
  if (url.startsWith("//")) return `https:${url}`;
  if (url.startsWith("http://i") && url.includes(".hdslb.com/")) {
    return url.replace(/^http:\/\//, "https://");
  }
  if (url.startsWith("http://")) return url.replace(/^http:\/\//, "https://");
  return url;
}

function normalizePlatform(value) {
  const text = String(value || "").toLowerCase();
  if (text.includes("知乎") || text.includes("zhihu")) return "zhihu";
  if (text.includes("掘金") || text.includes("juejin")) return "juejin";
  if (text.includes("小红书") || text.includes("xiaohongshu") || text.includes("xhs")) return "xiaohongshu";
  if (text.includes("b站") || text.includes("bili")) return "bilibili";
  if (text.includes("头条") || text.includes("toutiao")) return "toutiao";
  if (text.includes("百家") || text.includes("baijia")) return "baijiahao";
  if (text.includes("抖音") || text.includes("douyin")) return "douyin";
  if (text.includes("tiktok")) return "tiktok";
  if (text.includes("csdn")) return "csdn";
  if (text.includes("企鹅") || text.includes("qiehao") || text.includes("qq") || text.includes("om.qq")) return "qiehao";
  if (text.includes("github") || text.includes("gist")) return "github";
  if (text.includes("gitee") || text.includes("码云")) return "gitee";
  if (text.includes("youtube") || text.includes("油管")) return "youtube";
  if (text.includes("facebook") || text === "fb") return "facebook";
  if (text === "x" || text === "twitter" || text.includes("推特")) return "x";
  if (text.includes("instagram") || text === "ig" || text.includes("照片墙")) return "instagram";
  return text;
}

module.exports = {
  syncPlatformAccount,
  extractProfileFromPage,
  extractCsdnIdentity,
  normalizePlatform,
  sanitizeBaijiahaoDisplayName,
  isDouyinProfilePage,
  isCsdnProfilePage,
  findCsdnProfilePage,
  getCsdnProfileNavigationURL,
  normalizeProfile,
  hasReliableAccountIdentity
};
