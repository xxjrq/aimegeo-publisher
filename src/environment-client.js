const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const easyWebBridge = require("./easy-webbridge-client");
const { openPage: openCdpPage } = require("./cdp-client");
const { accountEnvironmentCandidates } = require("./account-browser-id");

// EasyBR 本机管理接口：环境没开时由客户端负责拉起，不要求用户手动点开。
const EASYBR_DEFAULT_API = "http://127.0.0.1:3001";
const EASYBR_DOWNLOAD_URL = "https://ebrower.com/";
const AUTO_LAUNCH_WAIT_MS = Number(process.env.AIGEO_ENVIRONMENT_AUTOLAUNCH_WAIT_MS || 25000);
const AUTO_LAUNCH_POLL_MS = 1000;
const launching = new Map();

function easyBrApi() {
  return String(process.env.EASYBR_API_URL || EASYBR_DEFAULT_API).replace(/\/$/, "");
}

function autoLaunchEnabled() {
  return String(process.env.AIGEO_ENVIRONMENT_AUTOLAUNCH || "1") !== "0";
}

// Electron 主进程的 Node 不保证有全局 fetch（实测直接抛 "fetch is not defined"），
// 所以固定走 node:http，保证装到用户机器上也能连本机 EasyBR。
const http = require("node:http");
const https = require("node:https");

function httpJson(url, { method = "GET", body, timeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const client = target.protocol === "https:" ? https : http;
    const payload = body === undefined ? null : JSON.stringify(body);
    const request = client.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method,
      headers: payload === null ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
        resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, parsed });
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error("EasyBR 响应超时")));
    request.on("error", (error) => reject(error));
    if (payload !== null) request.write(payload);
    request.end();
  });
}

let easyBrTransport = httpJson;

// 仅测试用：替换本机 EasyBR 传输层。
function setEasyBrTransport(transport) {
  easyBrTransport = typeof transport === "function" ? transport : httpJson;
}

async function easyBrRequest(pathname, options = {}) {
  const { ok, status, parsed } = await easyBrTransport(`${easyBrApi()}${pathname}`, options);
  if (!ok) throw new Error(`EasyBR HTTP ${status}`);
  if (parsed && parsed.code !== undefined && Number(parsed.code) !== 0) {
    throw new Error(parsed.msg || parsed.message || `EasyBR 返回 ${parsed.code}`);
  }
  return parsed;
}

async function listEasyBrEnvironments() {
  const payload = await easyBrRequest("/auto/getBrowerList?page=1&limit=200");
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.data?.list) ? payload.data.list : [];
  return rows
    .map((row) => String(row?.browerid || row?.browserid || "").trim())
    .filter(Boolean)
    .map((id) => {
      const row = rows.find((item) => String(item?.browerid || item?.browserid || "").trim() === id) || {};
      return { id, name: String(row.browername || row.name || id).trim() };
    });
}

function requestedEnvironmentKeys(payload = {}) {
  return [
    payload.easy_webbridge_browser_id,
    payload.webbridge_browser_id,
    payload.browser_id,
    payload.browerid,
    payload.environment_id,
    payload.wb_id,
    payload.env_id,
    ...accountEnvironmentCandidates(payload)
  ]
    .map((value) => String(value || "").trim().replace(/^easybr-/, ""))
    .filter(Boolean);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 串行防重：同一环境并发请求只拉起一次。
async function launchEasyBrEnvironment(environmentId) {
  if (launching.has(environmentId)) return launching.get(environmentId);
  const task = (async () => {
    await easyBrRequest("/auto/openBrower", { method: "POST", body: { browerid: environmentId }, timeoutMs: 60000 });
    const deadline = Date.now() + AUTO_LAUNCH_WAIT_MS;
    while (Date.now() < deadline) {
      const browsers = await easyWebBridge.listBrowsers().catch(() => []);
      const matched = easyWebBridge.selectBrowser(browsers, { browerid: environmentId, browser_id: environmentId });
      if (matched) return matched;
      await sleep(AUTO_LAUNCH_POLL_MS);
    }
    throw new Error(`EasyBR 环境 ${environmentId} 已拉起但 Easy WebBridge 未在 ${Math.round(AUTO_LAUNCH_WAIT_MS / 1000)} 秒内上线`);
  })().finally(() => launching.delete(environmentId));
  launching.set(environmentId, task);
  return task;
}

async function ensureLaunchedEnvironment(payload = {}) {
  const keys = requestedEnvironmentKeys(payload);
  if (!keys.length) throw new Error("需要提供 browser_id 或 environment_id 才能拉起环境");
  let available = [];
  try {
    available = await listEasyBrEnvironments();
  } catch (error) {
    // 不能静默吞掉：环境列表少了 EasyBR 未打开的环境，用户会以为账号没绑定。
    console.warn(`[environments] 读取 EasyBR 环境列表失败，仅返回已打开环境: ${error.message}`);
    available = [];
  }
  const target = available.find((item) => keys.includes(item.id));
  if (!target) {
    const sample = available.slice(0, 6).map((item) => `${item.id}(${item.name})`).join("、");
    const suffix = sample ? `；当前可用环境：${sample}` : "；当前 EasyBR 内无可用环境";
    throw new Error(`EasyBR 中不存在环境 ${keys.join("/")}${suffix}`);
  }
  const browser = await launchEasyBrEnvironment(target.id);
  return normalizeWebBridgeBrowser(browser);
}

async function getEnvironmentStatus() {
  const browsers = await easyWebBridge.listBrowsers();
  const online = browsers.filter((browser) => browser?.online !== false);
  return {
    provider: "easy-webbridge",
    bridge: "online",
    browsers: online.length,
    environments: online.length
  };
}

async function getOpenedEnvironments() {
  return normalizeWebBridgeList(await easyWebBridge.listBrowsers());
}

async function getEnvironmentList(payload) {
  const browsers = await easyWebBridge.listBrowsers();
  const opened = normalizeWebBridgeList(browsers);
  // 未打开的环境也要能看到并可直接拉起，避免用户以为账号没绑定。
  let available = [];
  try {
    available = await listEasyBrEnvironments();
  } catch (error) {
    // 不能静默吞掉：环境列表少了 EasyBR 未打开的环境，用户会以为账号没绑定。
    console.warn(`[environments] 读取 EasyBR 环境列表失败，仅返回已打开环境: ${error.message}`);
    available = [];
  }
  const seen = new Set(opened.map((item) => item.environment_id));
  const closed = available
    .filter((item) => !seen.has(item.id))
    .map((item) => ({
      ...normalizeWebBridgeBrowser({ browserId: item.id, displayName: item.name, online: false }),
      online: false,
      opened: false,
      isopen: false,
      can_auto_launch: true
    }));
  const items = [...opened, ...closed];
  const name = payload?.browername || payload?.browser_name || payload?.environment_name || payload?.env_name || "";
  return name
    ? items.filter((item) => String(item.browername || "").trim().toLowerCase() === String(name).trim().toLowerCase())
    : items;
}

async function ensureEnvironment(payload = {}) {
  const browsers = await easyWebBridge.listBrowsers();
  try {
    const browser = easyWebBridge.selectBrowser(browsers, payload);
    return normalizeWebBridgeBrowser(browser);
  } catch (error) {
    if (!autoLaunchEnabled()) throw error;
    try {
      return await ensureLaunchedEnvironment(payload);
    } catch (launchError) {
      throw new Error(`${error.message}；自动拉起失败：${launchError.message}`);
    }
  }
}

function detectInstalledEasyBr(options = {}) {
  const candidates = [
    options.installedPath,
    process.env.EASYBR_APP_PATH,
    "/Applications/EasyBR.app",
    "/Applications/EasyBrowser.app",
    path.join(os.homedir(), "Applications", "EasyBR.app"),
    "C:\\Program Files\\EasyBR\\EasyBR.exe",
    path.join(os.homedir(), "AppData", "Local", "Programs", "EasyBR", "EasyBR.exe")
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return { installed: true, path: candidate, download_url: EASYBR_DOWNLOAD_URL };
      }
    } catch {
      // ignore
    }
  }
  return { installed: false, path: "", download_url: EASYBR_DOWNLOAD_URL };
}

async function probeCdpEndpoint(cdpUrl, timeoutMs = 1500) {
  const base = String(cdpUrl || "").trim().replace(/\/$/, "");
  if (!/^https?:\/\/\S+$/i.test(base)) {
    return { online: false, url: base, error: "CDP 地址格式不合法" };
  }
  try {
    const { ok, status, parsed } = await easyBrTransport(`${base}/json/version`, {
      method: "GET",
      timeoutMs
    });
    if (!ok) {
      return { online: false, url: base, error: `HTTP ${status}` };
    }
    return {
      online: true,
      url: base,
      browser: parsed?.Browser || "",
      protocol_version: parsed?.["Protocol-Version"] || "",
      websocket_url: parsed?.webSocketDebuggerUrl || ""
    };
  } catch (error) {
    return { online: false, url: base, error: error.message };
  }
}

async function diagnoseEnvironment(payload = {}, options = {}) {
  const installInfo = detectInstalledEasyBr(options);
  const requestedKeys = requestedEnvironmentKeys(payload);
  const explicitCdpUrl = String(payload.cdp_url || payload.cdpUrl || process.env.AIGEO_CDP_URL || "").trim().replace(/\/$/, "");
  const cdpProbe = explicitCdpUrl ? await probeCdpEndpoint(explicitCdpUrl).catch((err) => ({
    online: false, url: explicitCdpUrl, error: err.message
  })) : null;

  let easyBrOnline = false;
  let easyBrError = "";
  let allEnvs = [];
  try {
    allEnvs = await listEasyBrEnvironments();
    easyBrOnline = true;
  } catch (error) {
    easyBrError = error.message;
  }

  let bridgeOnline = false;
  let bridgeError = "";
  let openedBrowsers = [];
  try {
    const raw = await easyWebBridge.listBrowsers();
    openedBrowsers = normalizeWebBridgeList(raw);
    bridgeOnline = true;
  } catch (error) {
    bridgeError = error.message;
  }

  const availableMap = new Map();
  for (const item of openedBrowsers) {
    availableMap.set(item.environment_id, { id: item.environment_id, name: item.name || item.environment_id, online: true });
  }
  for (const item of allEnvs) {
    if (!availableMap.has(item.id)) {
      availableMap.set(item.id, { id: item.id, name: item.name || item.id, online: false });
    }
  }
  const availableCombined = Array.from(availableMap.values());

  const aiAutoActions = [];
  const humanActions = [];

  if (!easyBrOnline && !bridgeOnline && !cdpProbe?.online) {
    if (installInfo.installed) {
      humanActions.push(`本机已检测到首推的 EasyBR 指纹浏览器（${installInfo.path}），请打开它并确认服务已启动；如使用其他浏览器，请开启 Easy WebBridge 或传入 --cdp-url。`);
    } else {
      humanActions.push(`首推下载并安装 EasyBR 指纹浏览器（${EASYBR_DOWNLOAD_URL}，内置 Easy WebBridge，Windows 安装按提示点“下一步”）；如使用其他浏览器，可开启 Easy WebBridge 或通过 --cdp-url 接入。`);
    }
  } else if (easyBrOnline && !bridgeOnline) {
    aiAutoActions.push("EasyBR 已运行，若尚未打开浏览器环境，发布或排查时可由系统自动拉起环境并上线 Easy WebBridge。");
  }

  let bindingCheck = null;
  if (requestedKeys.length) {
    const onlineHit = openedBrowsers.find((item) =>
      requestedKeys.includes(item.environment_id) || requestedKeys.includes(item.id)
    );
    const easyBrHit = allEnvs.find((item) => requestedKeys.includes(item.id));
    if (onlineHit) {
      bindingCheck = {
        requested_ids: requestedKeys,
        status: "online",
        ready: true,
        matched_environment: onlineHit,
        message: `绑定环境 ${onlineHit.name} (${onlineHit.environment_id}) 已在线，发布时会自动打开目标网页`
      };
      aiAutoActions.push(`已就绪：发布时将自动在环境「${onlineHit.name}」中打开目标页面并执行。`);
    } else if (easyBrHit) {
      bindingCheck = {
        requested_ids: requestedKeys,
        status: "closed_can_auto_launch",
        ready: true,
        matched_environment: { environment_id: easyBrHit.id, name: easyBrHit.name, online: false },
        message: `绑定环境 ${easyBrHit.name} (${easyBrHit.id}) 当前未启动，发布时将自动拉起并打开目标网页`
      };
      aiAutoActions.push(`环境「${easyBrHit.name}」存在但未启动，发布时将自动拉起并打开目标网页。`);
    } else if (easyBrOnline || bridgeOnline) {
      bindingCheck = {
        requested_ids: requestedKeys,
        status: "missing",
        code: "bound_environment_missing",
        ready: false,
        available_environments: availableCombined.slice(0, 20),
        message: `账号绑定的浏览器环境（${requestedKeys.join("/")}）在当前 EasyBR / Easy WebBridge 中不存在或已被删除`
      };
      humanActions.push(
        availableCombined.length
          ? `账号绑定的环境 ${requestedKeys.join("/")} 不存在，请在下方可用环境中选择或新建环境重新绑定：${availableCombined.slice(0, 5).map((e) => `${e.name}(${e.id})`).join("、")}`
          : `当前暂无任何可用浏览器环境，请先在 EasyBR 创建一个环境并登录对应平台账号。`
      );
    } else {
      bindingCheck = {
        requested_ids: requestedKeys,
        status: "browser_unavailable",
        ready: false,
        message: `无法校验绑定环境 ${requestedKeys.join("/")}：EasyBR（${easyBrError || "未运行"}）与 Easy WebBridge（${bridgeError || "未上线"}）均不可用`
      };
    }
  } else if (easyBrOnline || bridgeOnline) {
    aiAutoActions.push("未指定 --browser-id 时，可在发布时传入目标环境 ID；未打开的环境与目标网页均会自动拉起与打开。");
  }

  const ready = Boolean((bindingCheck ? bindingCheck.ready : (openedBrowsers.length > 0 || (easyBrOnline && allEnvs.length > 0))) || cdpProbe?.online);

  return {
    ready,
    recommended_browser: "EasyBR",
    easybr: {
      installed: installInfo.installed,
      app_path: installInfo.path,
      download_url: EASYBR_DOWNLOAD_URL,
      online: easyBrOnline,
      api_url: easyBrApi(),
      total_environments: allEnvs.length,
      environments: allEnvs,
      error: easyBrError
    },
    easy_webbridge: {
      online: bridgeOnline,
      opened_count: openedBrowsers.length,
      opened_environments: openedBrowsers,
      error: bridgeError
    },
    ...(cdpProbe ? { cdp_probe: cdpProbe } : {}),
    binding_check: bindingCheck,
    ai_auto_actions: aiAutoActions,
    human_actions: humanActions
  };
}

async function getEnvironmentControl(payload = {}) {
  const cdpUrl = String(payload.cdp_url || payload.cdpUrl || process.env.AIGEO_CDP_URL || "").trim().replace(/\/$/, "");
  if (cdpUrl) {
    if (!/^https?:\/\/\S+$/i.test(cdpUrl)) {
      throw new Error(`非法的 CDP 地址: ${cdpUrl}`);
    }
    return {
      env: {
        id: "browser-cdp",
        browser_id: "browser-cdp",
        environment_id: "browser-cdp",
        name: "Browser CDP",
        online: true,
        opened: true,
        isopen: true,
        browser_provider: "cdp",
        cdp_url: cdpUrl
      },
      http: cdpUrl,
      ws: cdpUrl,
      provider: "cdp",
      control: {
        provider: "cdp",
        http: cdpUrl,
        ws: cdpUrl,
        uri: cdpUrl,
        source: "cdp"
      }
    };
  }
  const provider = normalizeBrowserProvider(
    payload.browser_provider
    || payload.browserProvider
    || process.env.AIGEO_BROWSER_PROVIDER
  );
  if (provider && provider !== "easy-webbridge") {
    throw new Error(`浏览器提供方 ${provider} 已停用，请使用 Easy WebBridge`);
  }
  try {
    await ensureEnvironment(payload);
    const web = await easyWebBridge.createControl(payload);
    const env = normalizeWebBridgeBrowser(web.browser);
    const publicControl = {
      provider: "easy-webbridge",
      http: web.uri,
      ws: web.uri,
      uri: web.uri,
      source: "easy-webbridge"
    };
    return {
      env,
      http: web.uri,
      ws: web.uri,
      provider: "easy-webbridge",
      control: publicControl
    };
  } catch (error) {
    throw new Error(`Easy WebBridge 不可用：${error.message}`);
  }
}

async function openUrlInEnvironment(job) {
  const payload = job.payload || job.data || job || {};
  const defaultWebsite = String(process.env.AIGEO_WEBSITE || "").trim();
  const targetUrl = payload.url || payload.target_url || payload.targetUrl || defaultWebsite;
  const control = await getEnvironmentControl(payload);
  if (!control.http) {
    return {
      success: true,
      action: job.action || "open_environment",
      module_key: job.module_key || "client.environment",
      env: control.env,
      url: targetUrl,
      status: "environment_ready",
      message: "环境已打开，但未拿到调试地址；任务会等待环境插件/接口执行。",
      checked_at: new Date().toISOString()
    };
  }

  const opened = await openCdpPage(control.http, targetUrl);
  const title = opened?.title || "";
  return {
    success: true,
    action: job.action || "open_environment",
    module_key: job.module_key || "client.environment",
    env: control.env,
    control,
    url: targetUrl,
    title,
    checked_at: new Date().toISOString()
  };
}

function normalizeWebBridgeList(browsers) {
  return (Array.isArray(browsers) ? browsers : [])
    .filter((browser) => browser && browser.online !== false)
    .map(normalizeWebBridgeBrowser)
    .filter((item) => item.id);
}

function normalizeWebBridgeBrowser(browser = {}) {
  const browserId = String(browser.browserId || browser.browser_id || browser.id || "").trim();
  const environmentId = browserId.startsWith("easybr-") ? browserId.slice("easybr-".length) : browserId;
  const name = String(browser.displayName || browser.name || environmentId).trim();
  return {
    id: environmentId,
    browser_id: environmentId,
    environment_id: environmentId,
    easy_webbridge_browser_id: browserId,
    browerid: environmentId,
    name,
    browser_name: name,
    environment_name: name,
    browername: name,
    online: browser.online !== false,
    opened: browser.online !== false,
    isopen: browser.online !== false,
    browser: browser.browser || "",
    platform: browser.platform || "",
    color: browser.color || "",
    extension_version: browser.extensionVersion || "",
    browser_provider: "easy-webbridge"
  };
}

function normalizeBrowserProvider(value) {
  const text = String(value || "").trim().toLowerCase();
  if (["easy-webbridge", "webbridge"].includes(text)) return "easy-webbridge";
  if (["cdp", "easybr"].includes(text)) return text;
  return "";
}

module.exports = {
  setEasyBrTransport,
  probeCdpEndpoint,
  detectInstalledEasyBr,
  diagnoseEnvironment,
  getEnvironmentStatus,
  getOpenedEnvironments,
  getEnvironmentList,
  ensureEnvironment,
  getEnvironmentControl,
  openUrlInEnvironment
};
