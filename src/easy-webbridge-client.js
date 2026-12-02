const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");

const DEFAULT_BASE = "http://127.0.0.1:17777";
const HANDLE_PREFIX = "easy-webbridge://control/";
const controls = new Map();
const CONTROL_CHILD_TTL_MS = 2 * 60 * 60 * 1000;
const CONTROL_MAX = 500;

function isControlUri(value) {
  return typeof value === "string" && value.startsWith(HANDLE_PREFIX);
}

function tokenFromEnvironment() {
  const direct = process.env.EASY_WEBBRIDGE_TOKEN || process.env.EASY_WEBBRIDGE_BRIDGE_TOKEN;
  if (direct) return String(direct).trim();
  try {
    return fs.readFileSync(
      process.env.EASY_WEBBRIDGE_TOKEN_PATH || path.join(os.homedir(), ".easy-webbridge", "bridge-token"),
      "utf8"
    ).trim();
  } catch {
    return "";
  }
}

function baseFromEnvironment() {
  const raw = process.env.EASY_WEBBRIDGE_URL || process.env.EASY_WEBBRIDGE_BASE || DEFAULT_BASE;
  return String(raw).replace(/\/$/, "");
}

function publicBrowserList(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.browsers)) return body.browsers;
  if (Array.isArray(body?.data)) return body.data;
  return [];
}

function browserCandidates(browser) {
  const values = [
    browser?.browserId,
    browser?.browser_id,
    browser?.easy_webbridge_browser_id,
    browser?.webbridge_browser_id,
    browser?.environment_id,
    browser?.browerid,
    browser?.id
  ];
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

function matchesRawEasyBrId(candidate, requested) {
  const left = String(candidate || "").trim();
  const right = String(requested || "").trim();
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.startsWith("easybr-") && left.slice("easybr-".length) === right) return true;
  if (right.startsWith("easybr-") && right.slice("easybr-".length) === left) return true;
  return false;
}

function requestedIds(payload = {}) {
  return [
    payload.easy_webbridge_browser_id,
    payload.webbridge_browser_id,
    payload.browser_id,
    payload.environment_id,
    payload.browerid
  ].map((value) => String(value || "").trim()).filter(Boolean);
}

function requestedNames(payload = {}) {
  return [
    payload.environment_name,
    payload.env_name,
    payload.browser_name,
    payload.browername
  ].map((value) => String(value || "").trim()).filter(Boolean);
}

function selectBrowser(browsers, payload = {}) {
  const online = browsers.filter((browser) => browser && browser.online !== false);
  const ids = requestedIds(payload);
  const names = requestedNames(payload);
  let matches = online;

  if (ids.length) {
    matches = online.filter((browser) => {
      const candidates = browserCandidates(browser);
      return ids.some((requested) => candidates.some((candidate) => matchesRawEasyBrId(candidate, requested)));
    });
  }
  if (names.length) {
    const named = matches.filter((browser) => names.some((name) => [browser.displayName, browser.name, browser.environment_name, browser.browername]
      .map((value) => String(value || "").trim())
      .some((value) => value === name)));
    matches = named;
  }

  if (matches.length === 1) return matches[0];
  if (!matches.length) {
    throw new Error(ids.length || names.length
      ? "没有找到精确匹配的 Easy WebBridge 环境"
      : "没有在线的 Easy WebBridge 环境");
  }
  throw new Error("匹配到多个 Easy WebBridge 环境，请提供明确的 browser_id 或 environment_id");
}

function commandError(body, statusCode) {
  const message = body?.error || body?.message || body?.msg || `Easy WebBridge 请求失败 (${statusCode})`;
  const redacted = String(message).replace(/\b(?:browser|easybr)-[A-Za-z0-9_-]+\b/gi, "<target>");
  const error = new Error(redacted);
  if (Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599) error.httpStatus = statusCode;
  return error;
}

function requestJson(base, pathName, method, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(pathName, base);
    } catch (error) {
      reject(error);
      return;
    }
    const data = body == null ? "" : JSON.stringify(body);
    const headers = {
      Accept: "application/json",
      Authorization: `Bearer ${tokenFromEnvironment()}`,
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(data)
    };
    const req = http.request({
      hostname: url.hostname,
      port: url.port || 80,
      path: url.pathname + url.search,
      method: method || "GET",
      headers,
      timeout: timeoutMs || 15000
    }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { raw += chunk; });
      res.on("end", () => {
        let parsed = {};
        try { parsed = raw ? JSON.parse(raw) : {}; } catch { parsed = { raw }; }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(commandError(parsed, res.statusCode));
          return;
        }
        resolve(parsed);
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("Easy WebBridge 请求超时")));
    if (data) req.write(data);
    req.end();
  });
}

async function listBrowsers(options = {}) {
  const body = await requestJson(options.base || baseFromEnvironment(), "/v1/browsers", "GET", null, options.timeoutMs);
  return publicBrowserList(body);
}

async function command(browserId, action, args = {}, options = {}) {
  if (!browserId) throw new Error("Easy WebBridge 目标环境为空");
  const encoded = encodeURIComponent(String(browserId));
  try {
    const body = await requestJson(
      options.base || baseFromEnvironment(),
      `/v1/browsers/${encoded}/commands`,
      "POST",
      { action, args, timeoutMs: options.timeoutMs || 15000 },
      options.timeoutMs
    );
    if (body?.ok === false) throw commandError(body, 200);
    return body?.result === undefined ? body : body.result;
  } catch (error) {
    // Preserve the failing operation without persisting expressions, arguments,
    // browser identities or authentication. Never replay a failed command here.
    error.bridgeAction = /^[a-z_]{1,40}$/.test(action) ? action : 'unknown';
    if (action === 'cdp' && /^[A-Za-z]+\.[A-Za-z]+$/.test(args?.method || '')) error.cdpMethod = args.method;
    error.bridgeFailureKind = /Browser connection closed|ECONNRESET|socket hang up|browser.*(?:offline|unknown)/i.test(error.message)
      ? 'browser_disconnected'
      : /Execution context.*destroyed|Cannot find context|Inspected target navigated|Frame.*removed|Target closed|页面调试通道已关闭/i.test(error.message)
        ? 'target_changed' : /timeout|timed out|超时/i.test(error.message) ? 'timeout' : 'command_failed';
    throw error;
  }
}

function newHandle() {
  return `${HANDLE_PREFIX}${crypto.randomBytes(18).toString("base64url")}`;
}

function resolveControlHandle(uri) {
  const control = controls.get(String(uri || ""));
  if (!control) throw new Error("Easy WebBridge 页面控制句柄已失效");
  control.lastUsedAt = Date.now();
  return control;
}

function forgetControlHandle(uri) {
  controls.delete(String(uri || ""));
}

// 回收长期空闲或超出容量的子句柄，避免 pageHandle 每次插入造成 controls 无限增长。
// 根句柄由 closeSession / forgetControlHandle 显式管理，不在此淘汰。
function pruneControls() {
  const now = Date.now();
  const children = [];
  for (const [key, value] of controls) {
    if (value.ownerRoot === value.uri) continue;
    if (value.lastUsedAt && now - value.lastUsedAt > CONTROL_CHILD_TTL_MS) {
      controls.delete(key);
      continue;
    }
    children.push([key, value]);
  }
  if (controls.size > CONTROL_MAX) {
    children.sort((a, b) => (a[1].lastUsedAt || 0) - (b[1].lastUsedAt || 0));
    let excess = controls.size - CONTROL_MAX;
    for (const [key] of children) {
      if (excess <= 0) break;
      if (!controls.has(key)) continue;
      controls.delete(key);
      excess -= 1;
    }
  }
}

async function openPage(uriOrOptions, url, extraOptions = {}) {
  const options = {
    ...(uriOrOptions && typeof uriOrOptions === "object" ? uriOrOptions : { controlUri: uriOrOptions }),
    ...extraOptions
  };
  if (options.active === true || options.focus === true) {
    throw new Error("openPage 仅支持后台打开，不能通过 active/focus 激活浏览器");
  }
  const control = options.control || resolveControlHandle(options.controlUri);
  const session = control.session || `aigeo-${crypto.randomBytes(10).toString("hex")}`;
  const result = await command(control.browserId, "navigate", {
    url: String(url || "about:blank"),
    newTab: options.newTab !== false,
    active: false,
    focus: false,
    session,
    groupTitle: options.groupTitle || "aimeGeo"
  }, { base: control.base, timeoutMs: options.timeoutMs });
  control.session = session;
  if (result?.tabId == null) throw new Error("Easy WebBridge 未返回页面标签");
  control.currentTabId = Number(result.tabId);
  control.ownedTabIds.add(Number(result.tabId));
  if (validGroupId(result.groupId)) control.ownedGroupIds.add(Number(result.groupId));
  const pageUri = pageHandle(control.uri, control.currentTabId);
  return {
    id: String(result.tabId),
    type: "page",
    title: result.title || "",
    url: result.url || url || "about:blank",
    webSocketDebuggerUrl: pageUri,
    easyWebBridge: true
  };
}

function validTabId(value) {
  return value != null && Number.isSafeInteger(Number(value)) && Number(value) >= 0;
}

function validGroupId(value) {
  return value != null && Number.isSafeInteger(Number(value)) && Number(value) >= 0;
}

function belongsToAnotherControl(control, id) {
  for (const other of controls.values()) {
    if (controls.has(other.ownerRoot) && other.browserId === control.browserId && other.ownerRoot !== control.ownerRoot
      && other.ownedTabIds.has(Number(id))) return true;
  }
  return false;
}

function tabList(result) {
  return Array.isArray(result) ? result : (result?.tabs || []);
}

async function getPages(uri) {
  const control = resolveControlHandle(uri);
  // Browser-wide discovery is read-only. A Chrome group (including -1, the
  // shared ungrouped sentinel) is not proof that another tab belongs to us.
  const tabs = tabList(await command(control.browserId, "list_tabs", {}, { base: control.base }));
  if (control.session) {
    const sessionTabs = tabList(await command(control.browserId, "list_tabs", { session: control.session }, { base: control.base }));
    const liveIds = new Set(tabs.map(tab => Number(tab.id)));
    for (const tab of sessionTabs) {
      if (validTabId(tab.id) && liveIds.has(Number(tab.id)) && !belongsToAnotherControl(control, tab.id)) {
        control.ownedTabIds.add(Number(tab.id));
        if (validGroupId(tab.groupId)) control.ownedGroupIds.add(Number(tab.groupId));
      }
    }
  }
  // Some bridges expose openerTabId for native result popups. Adopt only a
  // real descendant, never an explicitly owned tab or a positive foreign group.
  for (let pass = 0; pass < tabs.length; pass++) {
    const previous = control.ownedTabIds.size;
    for (const tab of tabs) {
      if (validTabId(tab.id) && validTabId(tab.openerTabId)
        && control.ownedTabIds.has(Number(tab.openerTabId))
        && (!validGroupId(tab.groupId) || control.ownedGroupIds.has(Number(tab.groupId)))
        && !belongsToAnotherControl(control, tab.id)) {
        control.ownedTabIds.add(Number(tab.id));
      }
    }
    if (previous === control.ownedTabIds.size) break;
  }
  const createdHandles = [];
  try {
    return tabs.map((tab) => {
      const childUri = pageHandle(control.uri, Number(tab.id));
      createdHandles.push(childUri);
      return {
        id: String(tab.id),
        groupId: tab.groupId,
        type: "page",
        title: tab.title || "",
        url: tab.url || "",
        webSocketDebuggerUrl: childUri,
        easyWebBridge: true,
        ownedByTask: control.ownedTabIds.has(Number(tab.id))
      };
    });
  } catch (error) {
    for (const handle of createdHandles) controls.delete(handle);
    throw error;
  }
}

function pageHandle(uri, tabId) {
  const control = resolveControlHandle(uri);
  pruneControls();
  const childUri = newHandle();
  const now = Date.now();
  controls.set(childUri, { ...control, uri: childUri, currentTabId: Number(tabId), createdAt: now, lastUsedAt: now });
  return childUri;
}

async function closeTarget(uri, id) {
  const control = resolveControlHandle(uri);
  if (id != null) {
    if (!control.ownedTabIds.has(Number(id))) throw new Error("不能关闭用户原有标签页");
    await command(control.browserId, "close_tab", { tabId: Number(id) }, { base: control.base });
    control.ownedTabIds.delete(Number(id));
  }
  if (control.currentTabId === Number(id)) control.currentTabId = null;
}

async function closeSession(uri) {
  const control = resolveControlHandle(uri);
  const errors = [];
  const uncertain = new Set();
  try { await getPages(uri); } catch (error) {
    const detail = `发现任务页面失败：${error.message}`;
    errors.push(detail); uncertain.add(detail);
  }
  const expected = new Set(control.ownedTabIds);
  // Explicit tab closure is required: a bridge can acknowledge close_session while
  // native editor/result tabs remain. A failed child must not prevent other cleanup.
  for (const tabId of expected) {
    try { await command(control.browserId, 'close_tab', { tabId }, { base: control.base }); }
    catch (error) { errors.push(`关闭任务页面失败：${error.message}`); }
  }
  if (control.session) {
    try {
      // Do not let a stale/shared bridge session close a tab that was never
      // proven to belong to this control. Explicit tab cleanup remains safe.
      const sessionTabs = tabList(await command(control.browserId, 'list_tabs', { session: control.session }, { base: control.base }));
      if (sessionTabs.some(tab => !control.ownedTabIds.has(Number(tab.id)) || belongsToAnotherControl(control, tab.id))) {
        throw new Error('任务会话包含未确认归属页面，已保留');
      }
      await command(control.browserId, 'close_session', { session: control.session }, { base: control.base });
    }
    catch (error) {
      const detail = `关闭任务标签组失败：${error.message}`;
      errors.push(detail);
      if (!/Browser connection closed|No tab with id|Target closed/i.test(error.message)) uncertain.add(detail);
    }
  }
  try {
    let remaining = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      const live = await getPages(uri);
      remaining = live.filter(tab => control.ownedTabIds.has(Number(tab.id)));
      if (!remaining.length) break;
      // Chrome tab-removal events can lag the command acknowledgement briefly.
      if (attempt < 3) {
        for (const tab of remaining) {
          try { await command(control.browserId, 'close_tab', { tabId: Number(tab.id) }, { base: control.base }); }
          catch (error) { errors.push(`关闭任务页面失败：${error.message}`); }
        }
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }
    if (remaining.length) errors.push(`仍有 ${remaining.length} 个任务页面未关闭`);
    // Retain only real remaining targets for a later cleanup recovery, never re-close user tabs.
    control.ownedTabIds.clear();
    for (const tab of remaining) control.ownedTabIds.add(Number(tab.id));
    // Verified empty ownership is stronger evidence than a transport disconnect
    // emitted while Chrome closes that same target. Never turn it into a retry.
    if (!remaining.length) errors.splice(0, errors.length, ...[...uncertain]);
  } catch (error) { errors.push(`页面清理回读失败：${error.message}`); }
  if (errors.length) throw new Error([...new Set(errors)].join('；'));
  for (const [key, value] of controls) if (value.ownerRoot === control.ownerRoot) controls.delete(key);
}

async function createControl(payload = {}, options = {}) {
  const base = options.base || baseFromEnvironment();
  const browsers = await listBrowsers({ base, timeoutMs: options.timeoutMs });
  const configuredId = String(process.env.AIGEO_WEBBRIDGE_BROWSER_ID || "").trim();
  const explicitEasyId = requestedIds(payload)[0] || '';
  const selectionPayload = explicitEasyId
    ? { easy_webbridge_browser_id: explicitEasyId }
    : (configuredId ? { easy_webbridge_browser_id: configuredId } : payload);
  const browser = selectBrowser(browsers, selectionPayload);
  const browserId = browser.browserId || browser.browser_id || browser.easy_webbridge_browser_id;
  if (!browserId) throw new Error("Easy WebBridge 环境缺少 browserId");
  const uri = newHandle();
  const now = Date.now();
  const control = {
    uri,
    browserId: String(browserId),
    base,
    session: "",
    currentTabId: null,
    ownerRoot: uri,
    ownedTabIds: new Set(),
    ownedGroupIds: new Set(),
    provider: "easy-webbridge",
    createdAt: now,
    lastUsedAt: now,
    env: {
      browserId: undefined,
      browername: browser.displayName || browser.name || "",
      browser: browser.browser || "",
      online: browser.online !== false
    }
  };
  controls.set(uri, control);
  return { uri, control, browser };
}

module.exports = {
  DEFAULT_BASE,
  HANDLE_PREFIX,
  isControlUri,
  listBrowsers,
  selectBrowser,
  command,
  createControl,
  resolveControlHandle,
  forgetControlHandle,
  openPage,
  getPages,
  closeTarget,
  closeSession,
  pageHandle,
  requestJson
};
