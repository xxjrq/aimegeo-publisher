const fs = require("fs");
const http = require("http");
const websocket = require("nodejs-websocket");
const easyWebBridge = require("./easy-webbridge-client");

class CdpPage {
  constructor(wsUrl, options) {
    this.wsUrl = wsUrl;
    this.sessionId = options?.sessionId || "";
    this.ownsConnection = options?.ownsConnection !== false;
    this.conn = null;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.closed = false;
    this._networkCaptureEnabled = false;
  }

  connect(timeout) {
    const waitMs = timeout || 10000;
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("连接页面调试通道超时"));
      }, waitMs);

      const conn = websocket.connect(this.wsUrl, () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.conn = conn;
        resolve(this);
      });

      conn.on("text", (text) => this.handleMessage(text));
      conn.on("close", () => {
        this.closed = true;
        this.rejectAll(new Error("页面调试通道已关闭"));
      });
      conn.on("error", (error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(error);
          return;
        }
        this.rejectAll(error);
      });
    });
  }

  handleMessage(text) {
    let message = null;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.id && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message || "CDP 调用失败"));
      } else {
        pending.resolve(message.result || {});
      }
      return;
    }
    if (message.method) {
      this.events.push(message);
      if (this.events.length > 200) this.events.shift();
    }
  }

  send(method, params, timeoutMs) {
    if (!this.conn || this.closed) return Promise.reject(new Error("页面调试通道未连接"));
    const id = this.nextId++;
    const payload = this.sessionId
      ? { id, sessionId: this.sessionId, method, params: params || {} }
      : { id, method, params: params || {} };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`${method} 调用超时`));
      }, timeoutMs || 30000);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      try {
        this.conn.sendText(JSON.stringify(payload));
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  async enable() {
    await this.send("Page.enable").catch(() => undefined);
    await this.send("Runtime.enable").catch(() => undefined);
    await this.send("DOM.enable").catch(() => undefined);
    await this.send("Network.enable")
      .then(() => { this._networkCaptureEnabled = true; })
      .catch(() => undefined);
  }

  /** 按需开启网络事件捕获，幂等；调用方需要读取 Network.* 事件前先 await。 */
  async ensureNetworkCapture() {
    if (this._networkCaptureEnabled) return;
    this._networkCaptureEnabled = true;
    try {
      await this.send("Network.enable");
    } catch (error) {
      this._networkCaptureEnabled = false;
      throw error;
    }
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });
    if (result.exceptionDetails) {
      const message = result.exceptionDetails.exception?.description
        || result.exceptionDetails.text
        || "页面脚本执行失败";
      throw new Error(message);
    }
    return result.result?.value;
  }

  evaluateFunction(fn, ...args) {
    const expression = `(() => {
      const fn = ${fn.toString()};
      return fn.apply(null, ${JSON.stringify(args)});
    })()`;
    return this.evaluate(expression);
  }

  /** 大对象分块注入页面，避免 evaluate 表达式超过 CDP 限制 */
  async setPagePayload(key, value) {
    const storeKey = String(key || "__aigeo_payload");
    const json = JSON.stringify(value);
    const chunkSize = 28000;
    await this.evaluate("window.__aigeo_store = window.__aigeo_store || {}");
    if (json.length <= chunkSize) {
      await this.evaluate(`window.__aigeo_store[${JSON.stringify(storeKey)}] = ${json}`);
      return storeKey;
    }
    await this.evaluate(`window.__aigeo_store[${JSON.stringify(storeKey)}] = { __chunks: [] }`);
    for (let offset = 0; offset < json.length; offset += chunkSize) {
      const chunk = json.slice(offset, offset + chunkSize);
      await this.evaluate(`window.__aigeo_store[${JSON.stringify(storeKey)}].__chunks.push(${JSON.stringify(chunk)})`);
    }
    await this.evaluate(`window.__aigeo_store[${JSON.stringify(storeKey)}] = JSON.parse(window.__aigeo_store[${JSON.stringify(storeKey)}].__chunks.join(""))`);
    return storeKey;
  }

  async evaluateStoredFunction(fn, storeKey) {
    const key = JSON.stringify(String(storeKey || "__aigeo_payload"));
    const expression = `(() => {
      const fn = ${fn.toString()};
      const payload = window.__aigeo_store && window.__aigeo_store[${key}];
      if (window.__aigeo_store) delete window.__aigeo_store[${key}];
      return fn(payload);
    })()`;
    return this.evaluate(expression);
  }

  async click(x, y) {
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none"
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1
    });
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1
    });
  }

  insertText(text) {
    return this.send("Input.insertText", { text: String(text || "") });
  }

  async pressKey(key, options) {
    const params = {
      type: "keyDown",
      key,
      windowsVirtualKeyCode: keyCodeFor(key),
      nativeVirtualKeyCode: keyCodeFor(key),
      modifiers: options?.modifiers || 0
    };
    await this.send("Input.dispatchKeyEvent", params);
    await this.send("Input.dispatchKeyEvent", {
      ...params,
      type: "keyUp"
    });
  }

  async waitForFunction(fn, args, timeout, interval) {
    const waitMs = timeout || 30000;
    const intervalMs = interval || 500;
    const started = Date.now();
    let lastValue = null;
    while (Date.now() - started < waitMs) {
      lastValue = await this.evaluateFunction(fn, ...(args || [])).catch((error) => ({ error: error.message }));
      if (lastValue && (lastValue === true || lastValue.ready || lastValue.done || lastValue.success)) return lastValue;
      await sleep(intervalMs);
    }
    const detail = typeof lastValue === "string" ? lastValue : JSON.stringify(lastValue || {});
    throw new Error(`等待页面状态超时: ${detail.slice(0, 600)}`);
  }

  async screenshot(file, options) {
    const params = {
      format: "png",
      captureBeyondViewport: true,
      ...(options || {})
    };
    const timeoutMs = options?.timeoutMs || 30000;
    const result = await this.send("Page.captureScreenshot", params, timeoutMs);
    if (!result.data) throw new Error("截图失败");
    await fs.promises.writeFile(file, Buffer.from(result.data, "base64"));
    return file;
  }

  async waitForEvent(method, predicate, timeoutMs) {
    const started = Date.now();
    const waitMs = timeoutMs || 10000;
    let index = this.events.length;
    while (Date.now() - started < waitMs) {
      while (index < this.events.length) {
        const event = this.events[index++];
        if (!event || event.method !== method) continue;
        if (!predicate || predicate(event)) return event;
      }
      await sleep(100);
    }
    throw new Error(`等待 CDP 事件超时: ${method}`);
  }

  async uploadFilesViaChooser(files, trigger, options) {
    const chooserTimeout = options?.timeoutMs || 8000;
    await this.send("Page.enable").catch(() => undefined);
    await this.send("DOM.enable").catch(() => undefined);
    await this.send("Page.setInterceptFileChooserDialog", {
      enabled: true
    }).catch(() => undefined);
    const waiter = this.waitForEvent("Page.fileChooserOpened", null, chooserTimeout);
    try {
      if (typeof trigger === "function") {
        await trigger();
      }
      const opened = await waiter;
      const backendNodeId = opened?.params?.backendNodeId;
      const nodeId = opened?.params?.nodeId;
      if (!backendNodeId && !nodeId) {
        throw new Error("文件选择器事件没有节点 ID");
      }
      await this.send("DOM.setFileInputFiles", {
        ...(backendNodeId ? { backendNodeId } : { nodeId }),
        files
      });
      return {
        ok: true,
        mode: opened?.params?.mode || "",
        backendNodeId: backendNodeId || 0,
        nodeId: nodeId || 0
      };
    } finally {
      await this.send("Page.setInterceptFileChooserDialog", {
        enabled: false
      }).catch(() => undefined);
    }
  }

  async uploadFiles(files, selector) {
    await this.send("DOM.enable").catch(() => undefined);
    const documentResult = await this.send("DOM.getDocument", { depth: -1, pierce: true });
    const rootId = documentResult.root?.nodeId;
    if (!rootId) throw new Error("没有拿到页面 DOM");
    const selectors = String(selector || "input[type=\"file\"]")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    let input = {};
    for (const item of selectors) {
      input = await this.send("DOM.querySelector", {
        nodeId: rootId,
        selector: item
      });
      if (input.nodeId) break;
    }
    if (!input.nodeId && selector) {
      const allInputs = await this.send("DOM.querySelectorAll", {
        nodeId: rootId,
        selector: "input[type=\"file\"]"
      });
      input = { nodeId: allInputs.nodeIds?.[0] || 0 };
    }
    if (!input.nodeId) throw new Error("没有找到图片上传入口");
    await this.send("DOM.setFileInputFiles", {
      nodeId: input.nodeId,
      files
    });
  }

  networkRecords() {
    return this.events
      .filter((event) => event.method === "Network.responseReceived")
      .map((event) => ({
        status: event.params?.response?.status,
        url: event.params?.response?.url || ""
      }))
      .filter((item) => /(publish|upload|oss)/i.test(item.url))
      .slice(-40);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.ownsConnection && this.conn) {
      try {
        this.conn.close();
      } catch {}
      this.conn = null;
      this.rejectAll(new Error("页面调试通道已关闭"));
      return;
    }
    this.pending.clear();
  }

  rejectAll(error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}

class EasyWebBridgePage extends CdpPage {
  constructor(controlUri, options = {}) {
    super(controlUri, { ownsConnection: true });
    this.controlUri = controlUri;
    this.control = easyWebBridge.resolveControlHandle(controlUri);
    this.tabId = Number(options.tabId ?? this.control.currentTabId);
    if (!Number.isFinite(this.tabId)) throw new Error("Easy WebBridge 页面标签为空");
    this.conn = { provider: "easy-webbridge" };
    this.closed = false;
    this._networkPollTimer = null;
    this._networkPollMs = Number.isFinite(options.networkPollMs) && options.networkPollMs > 0 ? options.networkPollMs : 1000;
    this._networkSeen = new Map();
    this._networkPolling = false;
  }

  async enable() {
    await this.send("Page.enable").catch(() => undefined);
    await this.send("Runtime.enable").catch(() => undefined);
    await this.send("DOM.enable").catch(() => undefined);
  }

  async bridgeCommand(action, args, timeoutMs) {
    if (this.abortSignal?.aborted) throw this.abortSignal.reason || new Error("任务已取消");
    return easyWebBridge.command(this.control.browserId, action, {
      ...(args || {}),
      tabId: this.tabId
    }, { base: this.control.base, timeoutMs });
  }

  async send(method, params, timeoutMs) {
    if (this.closed) return Promise.reject(new Error("页面调试通道已关闭"));
    const args = params || {};
    if (method === "Network.enable") {
      const result = await this.bridgeCommand("network", { cmd: "start" }, timeoutMs);
      this._networkCaptureEnabled = true;
      this.startNetworkPolling();
      return result || {};
    }
    if (method === "Network.disable") {
      this._networkCaptureEnabled = false;
      this.stopNetworkPolling();
      return this.bridgeCommand("network", { cmd: "stop" }, timeoutMs).catch(() => ({}));
    }
    if (method === "Network.getResponseBody") {
      const detail = await this.bridgeCommand("network", {
        cmd: "detail",
        requestId: args.requestId,
        includeBody: true
      }, timeoutMs);
      return {
        body: detail?.responseBody || "",
        base64Encoded: Boolean(detail?.base64Encoded)
      };
    }
    return this.bridgeCommand("cdp", { method, params: args }, timeoutMs);
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression: String(expression || ""),
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });
    if (result?.exceptionDetails) {
      const message = result.exceptionDetails.exception?.description
        || result.exceptionDetails.text
        || "页面脚本执行失败";
      throw new Error(message);
    }
    return result?.result?.value;
  }

  async screenshot(file, options) {
    const result = await this.bridgeCommand("screenshot", {
      format: options?.format === "jpeg" ? "jpeg" : "png",
      fullPage: Boolean(options?.captureBeyondViewport || options?.fullPage),
      path: file,
      ...(options?.quality != null ? { quality: options.quality } : {})
    }, options?.timeoutMs);
    if (result?.path && result.path !== file) {
      try {
        await fs.promises.stat(result.path);
        await fs.promises.copyFile(result.path, file);
      } catch {
        // 源文件不存在则跳过复制
      }
    }
    return file;
  }

  async uploadFiles(files, selector) {
    return uploadFilesThroughEasyWebBridge(this, files, selector);
  }

  async uploadFilesViaChooser(files, trigger, options) {
    if (typeof trigger === "function") await trigger();
    return this.uploadFiles(files, options?.selector || "input[type=\"file\"]");
  }

  async waitForEvent(method, predicate, timeoutMs) {
    if (typeof method === "string" && method.startsWith("Network.")) {
      await this.ensureNetworkCapture().catch(() => undefined);
    }
    return super.waitForEvent(method, predicate, timeoutMs);
  }

  startNetworkPolling() {
    if (this._networkPolling) return;
    this._networkPolling = true;
    const poll = async () => {
      if (!this._networkPolling || this.closed) return;
      try {
        const result = await this.bridgeCommand("network", { cmd: "list", limit: 200 }, 5000);
        for (const request of result?.requests || []) {
          const key = String(request.requestId || `${request.url}:${request.startedAt || ""}`);
          const previous = this._networkSeen.get(key);
          const signature = `${request.status}|${request.finishedAt || ""}|${request.failed ? 1 : 0}`;
          if (previous === signature) continue;
          this._networkSeen.set(key, signature);
          if (this._networkSeen.size > 2000) {
            const oldestKey = this._networkSeen.keys().next().value;
            if (oldestKey !== undefined) this._networkSeen.delete(oldestKey);
          }
          if (!previous || request.status != null || request.finishedAt) {
            this.events.push({
              method: "Network.responseReceived",
              params: {
                requestId: request.requestId,
                type: request.type,
                response: {
                  url: request.url || "",
                  status: request.status == null ? 0 : request.status,
                  statusText: request.statusText || "",
                  mimeType: request.mimeType || ""
                }
              }
            });
            if (this.events.length > 200) this.events.shift();
          }
        }
      } catch {}
      if (this._networkPolling && !this.closed) {
        this._networkPollTimer = setTimeout(poll, this._networkPollMs);
        this._networkPollTimer.unref?.();
      }
    };
    this._networkPollTimer = setTimeout(poll, 0);
    this._networkPollTimer.unref?.();
  }

  stopNetworkPolling() {
    this._networkPolling = false;
    if (this._networkPollTimer) clearTimeout(this._networkPollTimer);
    this._networkPollTimer = null;
  }

  close() {
    this.stopNetworkPolling();
    this.closed = true;
    this._networkSeen.clear();
    this.conn = null;
    this.rejectAll(new Error("页面调试通道已关闭"));
  }
}

async function uploadFilesThroughEasyWebBridge(page, files, selector) {
  const inspectEmptyUploadDialog = async () => page.evaluateFunction(() => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const dialogs = Array.from(document.querySelectorAll("[role='dialog'], [class*='modal'], [class*='dialog'], [class*='upload']"))
      .filter(visible)
      .filter((el) => !/发布文章/.test((el.innerText || "").replace(/\s+/g, "")));
    const uploadDialog = dialogs.find((el) => /上传图片|选择图片/.test((el.innerText || "").replace(/\s+/g, "")));
    const dialogText = (uploadDialog?.innerText || "").replace(/\s+/g, "");
    const cropVisible = Array.from(document.querySelectorAll("[class*='cropper'], [class*='crop'], [class*='裁剪'], [class*='裁切']"))
      .some(visible) || dialogs.some((el) => /裁剪|裁切/.test((el.innerText || "").replace(/\s+/g, "")));
    const progressVisible = Boolean(uploadDialog && Array.from(uploadDialog.querySelectorAll(
      "[aria-busy='true'], [role='progressbar'], progress, [class*='loading'], [class*='progress']"
    )).some(visible));
    const editor = document.querySelector(".ProseMirror[contenteditable='true']");
    const editorImageCount = editor ? editor.querySelectorAll("img").length : -1;
    return {
      uploadDialogVisible: Boolean(uploadDialog),
      exactZeroCount: /已上传0张图片/.test(dialogText),
      cropVisible,
      progressVisible,
      editorImageCount,
      dialogText: dialogText.slice(0, 500)
    };
  });
  const control = page?.control;
  const ownedTab = Boolean(control?.ownedTabIds instanceof Set && control.ownedTabIds.has(Number(page?.tabId)));
  const before = ownedTab ? await inspectEmptyUploadDialog().catch(() => null) : null;
  try {
    return await page.bridgeCommand("upload", {
      selector: selector || "input[type=\"file\"]",
      files
    });
  } catch (error) {
    if (!/^File selection changed: expected \d+ files, selected 0$/i.test(String(error?.message || ""))) throw error;
    // Compensate only while this task-owned tab still has the native image
    // dialog, its explicit zero count, no crop/progress state, and an untouched editor.
    const after = ownedTab ? await inspectEmptyUploadDialog().catch(() => null) : null;
    const safeToRetry = ownedTab && before?.uploadDialogVisible && before.exactZeroCount
      && !before.cropVisible && !before.progressVisible && before.editorImageCount === 0
      && after?.uploadDialogVisible && after.exactZeroCount && !after.cropVisible
      && !after.progressVisible && after.editorImageCount === 0;
    if (!safeToRetry) {
      error.uploadRetryEvidence = {
        owned_task_tab: ownedTab,
        before: before ? { ...before, dialogText: undefined } : null,
        after: after ? { ...after, dialogText: undefined } : null
      };
      throw error;
    }
    return CdpPage.prototype.uploadFiles.call(page, files, selector);
  }
}

async function selectTaskTabForNativeUpload(page, options = {}) {
  const control = page?.control;
  const tabId = Number(page?.tabId);
  if (!easyWebBridge.isControlUri(page?.controlUri) || !Number.isSafeInteger(tabId)
      || !(control?.ownedTabIds instanceof Set) || !control.ownedTabIds.has(tabId)) {
    throw new Error("原生上传只能选中本任务创建的 Easy WebBridge 标签");
  }
  const browserId = String(control.browserId || "");
  if (!browserId) throw new Error("原生上传缺少精确浏览器绑定");
  // Selecting a background tab still changes the user's current page.
  // Publishing must stay in the background; only a current, explicit request
  // to show the page may opt into selection.
  if (options.userRequestedForeground !== true) {
    return {selected: false, reason: "background_publication_required",
      restore: async () => ({restored: false, reason: "background_publication_required"})};
  }
  const tabsResult = await easyWebBridge.command(browserId, "list_tabs", {}, { base: control.base });
  const tabs = Array.isArray(tabsResult) ? tabsResult : (tabsResult?.tabs || []);
  const target = tabs.find((tab) => Number(tab.id) === tabId);
  if (!target || (target.groupId != null && Number(target.groupId) >= 0
      && !control.ownedGroupIds.has(Number(target.groupId)))) {
    throw new Error("原生上传标签不属于本任务标签组");
  }
  const previous = options.priorActiveTabId != null
    ? tabs.find((tab) => Number(tab.id) === Number(options.priorActiveTabId)
      && Number(tab.windowId) === Number(target.windowId))
    : tabs.find((tab) => Number(tab.windowId) === Number(target.windowId) && tab.active === true);
  await easyWebBridge.command(browserId, "activate_tab", {
    tabId,
    focus: options.focus === true,
    ...(control.session ? { session: control.session } : {})
  }, { base: control.base });
  const afterResult = await easyWebBridge.command(browserId, "list_tabs", {}, { base: control.base });
  const afterTabs = Array.isArray(afterResult) ? afterResult : (afterResult?.tabs || []);
  const selected = afterTabs.find((tab) => Number(tab.id) === tabId);
  if (!selected?.active) throw new Error("未能确认本任务标签已选中");
  let restored = false;
  return {
    tab_id: tabId,
    window_id: Number(target.windowId),
    prior_active_tab_id: Number.isSafeInteger(Number(previous?.id)) ? Number(previous.id) : null,
    focus_requested: options.focus === true,
    selected: true,
    restore: async () => {
      if (restored || !previous || Number(previous.id) === tabId) return { restored };
      const liveResult = await easyWebBridge.command(browserId, "list_tabs", {}, { base: control.base });
      const liveTabs = Array.isArray(liveResult) ? liveResult : (liveResult?.tabs || []);
      const livePrevious = liveTabs.find((tab) => Number(tab.id) === Number(previous.id)
        && Number(tab.windowId) === Number(target.windowId));
      if (!livePrevious) return { restored: false, reason: "prior_active_tab_missing" };
      await easyWebBridge.command(browserId, "activate_tab", {
        tabId: Number(previous.id), focus: false,
        ...(control.session ? { session: control.session } : {})
      }, { base: control.base });
      const confirmResult = await easyWebBridge.command(browserId, "list_tabs", {}, { base: control.base });
      const confirmTabs = Array.isArray(confirmResult) ? confirmResult : (confirmResult?.tabs || []);
      restored = confirmTabs.some((tab) => Number(tab.id) === Number(previous.id) && tab.active === true);
      return { restored, tab_id: Number(previous.id), focus_requested: false };
    }
  };
}

async function connectPage(wsUrl, timeout) {
  if (easyWebBridge.isControlUri(wsUrl)) {
    const page = new EasyWebBridgePage(wsUrl);
    await page.enable();
    return page;
  }
  const page = new CdpPage(wsUrl, { ownsConnection: true });
  await page.connect(timeout);
  await page.enable();
  return page;
}

async function connectTargetPage(httpBase, target, timeout) {
  if (easyWebBridge.isControlUri(target?.webSocketDebuggerUrl || httpBase)) {
    const uri = target?.webSocketDebuggerUrl || httpBase;
    const page = new EasyWebBridgePage(uri, { tabId: target?.id });
    await page.enable();
    return page;
  }
  const targetUrl = String(target?.url || "");
  // 头条/百家号等 SPA 在加载后会导航，直连 target WS 容易在后续操作时断开
  const forceBrowserSession = /baijiahao\.baidu\.com\/builder|mp\.toutiao\.com|toutiao\.com\/profile_v4|member\.bilibili\.com/i.test(targetUrl);
  if (target?.webSocketDebuggerUrl && !forceBrowserSession) {
    try {
      const direct = await connectPage(target.webSocketDebuggerUrl, timeout);
      await sleep(300);
      if (!direct.closed) {
        await direct.evaluate("1");
        return direct;
      }
      direct.close();
    } catch {}
  }

  const version = await requestJson(httpBase, "/json/version", "GET", null, 10000);
  const browserWsUrl = version?.webSocketDebuggerUrl;
  if (!browserWsUrl || !target?.id) throw new Error("没有拿到环境页面调试地址");

  const browser = new CdpPage(browserWsUrl);
  await browser.connect(timeout || 10000);
  const attached = await browser.send("Target.attachToTarget", {
    targetId: target.id,
    flatten: true
  });
  const sessionId = attached?.sessionId || attached?.result?.sessionId;
  if (!sessionId) {
    browser.close();
    throw new Error("没有拿到页面调试会话");
  }

  const page = new CdpPage(browserWsUrl, { sessionId, ownsConnection: false });
  page.conn = browser.conn;
  page.nextId = browser.nextId;
  page.pending = browser.pending;
  page.events = browser.events;
  page.closed = false;
  page._browserPage = browser;
  return page;
}

async function openPage(httpBase, url, options = {}) {
  const controlUri = typeof httpBase === "object"
    ? httpBase?.controlUri || httpBase?.control?.uri
    : httpBase;
  if (easyWebBridge.isControlUri(controlUri)) {
    return easyWebBridge.openPage(httpBase, url, options);
  }
  if (options.active === true || options.focus === true) {
    throw new Error("openPage 仅支持后台打开，不能通过 active/focus 激活浏览器");
  }
  const timeoutMs = options.timeoutMs || 15000;
  const version = await requestJson(httpBase, "/json/version", "GET", null, timeoutMs);
  const browserWsUrl = version?.webSocketDebuggerUrl;
  if (!browserWsUrl) throw new Error("环境未提供浏览器级调试地址，无法在后台创建页面");

  const browser = new CdpPage(browserWsUrl);
  let targetId;
  try {
    await browser.connect(timeoutMs);
    const created = await browser.send("Target.createTarget", {
      url: String(url || "about:blank"),
      background: true
    }, timeoutMs);
    targetId = created?.targetId;
    if (!targetId) throw new Error("浏览器未返回新建页面的标签 ID");

    // Only the target we created belongs to this task, even if another tab has the same URL.
    const deadline = Date.now() + timeoutMs;
    let target;
    do {
      const pages = await getPages(httpBase);
      target = pages.find((item) => String(item.id) === String(targetId) && item.webSocketDebuggerUrl);
      if (target) break;
      if (Date.now() >= deadline) throw new Error(`未获取到新建页面 ${targetId} 的调试地址`);
      await sleep(Math.min(100, deadline - Date.now()));
    } while (!target);

    return target;
  } catch (error) {
    if (targetId) await browser.send("Target.closeTarget", { targetId }, timeoutMs).catch(() => undefined);
    throw error;
  } finally {
    browser.close();
  }
}

async function getPages(httpBase) {
  if (easyWebBridge.isControlUri(httpBase)) {
    return easyWebBridge.getPages(httpBase);
  }
  const data = await requestJson(httpBase, "/json", "GET", null, 10000);
  return Array.isArray(data) ? data.filter((item) => item.type === "page") : [];
}

async function closeTarget(httpBase, id) {
  if (!id) return;
  if (easyWebBridge.isControlUri(httpBase)) {
    await easyWebBridge.closeTarget(httpBase, id);
    return;
  }
  await requestJson(httpBase, `/json/close/${id}`, "PUT", null, 5000).catch(() => undefined);
}

function requestJson(base, pathName, method, body, timeout) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathName, base);
    const data = body ? JSON.stringify(body) : "";
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: method || "GET",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data)
      },
      timeout: timeout || 10000
    }, (res) => {
      let raw = "";
      res.on("data", (chunk) => {
        raw += chunk;
      });
      res.on("end", () => {
        if (!raw) {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch {
          resolve(raw);
        }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("环境接口请求超时")));
    if (data) req.write(data);
    req.end();
  });
}

function keyCodeFor(key) {
  if (key === "A") return 65;
  if (key === "V") return 86;
  if (key === "Backspace") return 8;
  if (key === "Delete") return 46;
  if (key === "Enter") return 13;
  return 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  CdpPage,
  uploadFilesThroughEasyWebBridge,
  EasyWebBridgePage,
  selectTaskTabForNativeUpload,
  connectPage,
  connectTargetPage,
  openPage,
  getPages,
  closeTarget,
  requestJson,
  sleep
};
