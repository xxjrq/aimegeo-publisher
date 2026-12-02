const assert = require("node:assert/strict");
const http = require("node:http");
const test = require("node:test");
const websocket = require("nodejs-websocket");

const { openPage } = require("../src/cdp-client");

async function startMockBrowser(options = {}) {
  const requests = [];
  const commands = [];
  let pageListCalls = 0;
  let resolveClosed;
  const closedConnection = new Promise((resolve) => { resolveClosed = resolve; });
  const browserServer = websocket.createServer((conn) => {
    conn.on("error", () => undefined);
    conn.on("close", resolveClosed);
    conn.on("text", (raw) => {
      const message = JSON.parse(raw);
      commands.push(message);
      if (message.method === "Target.createTarget" && options.createError) {
        conn.sendText(JSON.stringify({ id: message.id, error: { message: options.createError } }));
        return;
      }
      const result = message.method === "Target.createTarget" ? { targetId: "created-target" } : {};
      conn.sendText(JSON.stringify({ id: message.id, result }));
    });
  });
  await new Promise((resolve) => browserServer.listen(0, "127.0.0.1", resolve));
  const browserWs = `ws://127.0.0.1:${browserServer.socket.address().port}/devtools/browser/test`;
  const oldTarget = {
    id: "user-target", type: "page", url: "https://example.test/work", title: "User page",
    webSocketDebuggerUrl: "ws://127.0.0.1/user-target"
  };
  const createdTarget = {
    ...oldTarget, id: "created-target", title: "Task page", webSocketDebuggerUrl: "ws://127.0.0.1/created-target"
  };
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/json/version") {
      res.end(JSON.stringify(options.noBrowserEndpoint ? {} : { webSocketDebuggerUrl: browserWs }));
      return;
    }
    if (req.url === "/json") {
      pageListCalls++;
      const visible = !options.hideCreated && pageListCalls >= (options.visibleAfter || 1);
      res.end(JSON.stringify(visible ? [oldTarget, createdTarget] : [oldTarget]));
      return;
    }
    res.writeHead(404);
    res.end(JSON.stringify({ error: "Unexpected HTTP operation" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    requests, commands, createdTarget, closedConnection,
    get pageListCalls() { return pageListCalls; },
    close: async () => {
      for (const conn of browserServer.connections) conn.socket.destroy();
      await Promise.all([
        new Promise((resolve) => server.close(resolve)),
        new Promise((resolve) => browserServer.close(resolve))
      ]);
    }
  };
}

test("CDP opens a background target and only returns its exact ID after discovery", async (t) => {
  const mock = await startMockBrowser({ visibleAfter: 3 });
  t.after(mock.close);
  const target = await openPage(mock.base, "https://example.test/work");
  assert.deepEqual(target, mock.createdTarget);
  assert.equal(mock.pageListCalls, 3);
  assert.deepEqual(mock.commands.map(({ method, params }) => ({ method, params })), [{
    method: "Target.createTarget", params: { url: "https://example.test/work", background: true }
  }]);
  assert.equal(mock.requests.some(({ url }) => /\/json\/(?:new|activate)/.test(url)), false);
  await mock.closedConnection;
});

test("CDP requires a browser endpoint and never falls back to foreground HTTP creation", async (t) => {
  const mock = await startMockBrowser({ noBrowserEndpoint: true });
  t.after(mock.close);
  await assert.rejects(openPage(mock.base, "https://example.test/work"), /浏览器级调试地址.*后台/);
  assert.deepEqual(mock.requests, [{ method: "GET", url: "/json/version" }]);
  assert.equal(mock.commands.length, 0);
});

test("CDP rejects foreground options before connecting or creating a target", async (t) => {
  const mock = await startMockBrowser();
  t.after(mock.close);
  for (const options of [{ active: true }, { focus: true }]) {
    await assert.rejects(openPage(mock.base, "https://example.test/work", options), /仅支持后台打开/);
  }
  assert.equal(mock.requests.length, 0);
  assert.equal(mock.commands.length, 0);
});

test("CDP reports create failures and does not reuse a user tab with the same URL", async (t) => {
  const mock = await startMockBrowser({ createError: "Creation rejected" });
  t.after(mock.close);
  await assert.rejects(openPage(mock.base, "https://example.test/work"), /Creation rejected/);
  assert.equal(mock.pageListCalls, 0);
  assert.deepEqual(mock.commands.map(({ method }) => method), ["Target.createTarget"]);
  await mock.closedConnection;
});

test("CDP removes only its created target when that target has no page debugging endpoint", async (t) => {
  const mock = await startMockBrowser({ hideCreated: true });
  t.after(mock.close);
  await assert.rejects(openPage(mock.base, "https://example.test/work", { timeoutMs: 40 }), /created-target.*调试地址/);
  assert.deepEqual(mock.commands.map(({ method, params }) => ({ method, params })), [
    { method: "Target.createTarget", params: { url: "https://example.test/work", background: true } },
    { method: "Target.closeTarget", params: { targetId: "created-target" } }
  ]);
  await mock.closedConnection;
});
