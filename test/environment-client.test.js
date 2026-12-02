const test = require('node:test');
const assert = require('node:assert/strict');

const bridgePath = require.resolve('../src/easy-webbridge-client');

// Electron 主进程没有全局 fetch，环境访问固定走本模块的 http 传输层，测试注入该传输层。
function loadEnvironmentClient(bridge, transportImpl) {
  const previousBridge = require.cache[bridgePath];
  require.cache[bridgePath] = { id: bridgePath, filename: bridgePath, loaded: true, exports: bridge };
  const modulePath = require.resolve('../src/environment-client');
  delete require.cache[modulePath];
  const client = require(modulePath);
  client.setEasyBrTransport(transportImpl);
  return {
    client,
    restore() {
      client.setEasyBrTransport(null);
      if (previousBridge) require.cache[bridgePath] = previousBridge;
      else delete require.cache[bridgePath];
      delete require.cache[modulePath];
    },
  };
}

function bridgeStub({ online = [], afterLaunch = null } = {}) {
  const state = { online: [...online], launches: 0, listCalls: 0 };
  const stub = {
    state,
    listBrowsers: async () => {
      state.listCalls += 1;
      return state.online.map(id => ({ browserId: `easybr-${id}`, displayName: id, online: true }));
    },
    selectBrowser: (browsers, payload = {}) => {
      const wanted = String(payload.browser_id || payload.environment_id || payload.browerid || '').replace(/^easybr-/, '');
      const hit = browsers.find(browser => String(browser.browserId || '').replace(/^easybr-/, '') === wanted);
      if (hit) return hit;
      throw new Error('没有在线的 Easy WebBridge 环境');
    },
    createControl: async payload => ({
      uri: `ws://127.0.0.1:1/${payload.browser_id}`,
      browser: { browserId: `easybr-${payload.browser_id}`, displayName: payload.browser_id, online: true },
    }),
    markLaunched: () => { state.launches += 1; if (afterLaunch) state.online = [...afterLaunch]; },
  };
  return stub;
}

test('ensureEnvironment 直接复用在线的 EasyBR 环境，不发起拉起', async t => {
  const bridge = bridgeStub({ online: ['env-a'] });
  const calls = [];
  const { client, restore } = loadEnvironmentClient(bridge, async () => {
    calls.push('request');
    return { ok: true, status: 200, parsed: { code: 0, data: [] } };
  });
  t.after(restore);

  const env = await client.ensureEnvironment({ browser_id: 'env-a' });
  assert.equal(env.environment_id, 'env-a');
  assert.equal(calls.length, 0);
});

test('环境未上线时按 browser_id 自动拉起并等待 WebBridge 上线，并发只拉起一次', async t => {
  const bridge = bridgeStub({ online: [], afterLaunch: ['env-b'] });
  const calls = [];
  const { client, restore } = loadEnvironmentClient(bridge, async (url, options) => {
    const target = String(url);
    calls.push([target, options?.method || 'GET']);
    if (target.includes('/auto/getBrowerList')) {
      return { ok: true, status: 200, parsed: { code: 0, data: [{ browerid: 'env-b', browername: '自媒体' }] } };
    }
    if (target.includes('/auto/openBrower')) {
      bridge.markLaunched();
      return { ok: true, status: 200, parsed: { code: 0, data: { http: 'http://127.0.0.1:30232' } } };
    }
    return { ok: false, status: 404, parsed: null };
  });
  t.after(restore);

  const [first, second] = await Promise.all([
    client.ensureEnvironment({ browser_id: 'env-b' }),
    client.ensureEnvironment({ browser_id: 'env-b' }),
  ]);
  assert.equal(first.environment_id, 'env-b');
  assert.equal(second.environment_id, 'env-b');
  assert.equal(bridge.state.launches, 1, '同一环境只调用一次 openBrower');
  assert.equal(calls.filter(([, method]) => method === 'POST').length, 1);
});

test('EasyBR 里不存在该环境时给出明确错误', async t => {
  const bridge = bridgeStub({ online: [] });
  const { client, restore } = loadEnvironmentClient(bridge, async () => ({ ok: true, status: 200, parsed: { code: 0, data: [] } }));
  t.after(restore);
  await assert.rejects(client.ensureEnvironment({ environment_id: 'missing' }), /EasyBR 中不存在环境/);
});

test('getEnvironmentList 合并未打开的环境并标记可自动拉起', async t => {
  const bridge = bridgeStub({ online: ['env-open'] });
  const { client, restore } = loadEnvironmentClient(bridge, async () => ({
    ok: true, status: 200,
    parsed: { code: 0, data: [{ browerid: 'env-open', browername: '已开' }, { browerid: 'env-closed', browername: '未开' }] },
  }));
  t.after(restore);

  const items = await client.getEnvironmentList({});
  assert.equal(items.length, 2);
  const closed = items.find(item => item.environment_id === 'env-closed');
  assert.equal(closed.online, false);
  assert.equal(closed.can_auto_launch, true);
});

test('AIGEO_ENVIRONMENT_AUTOLAUNCH=0 时保持原有报错不变', async t => {
  const bridge = bridgeStub({ online: [] });
  const { client, restore } = loadEnvironmentClient(bridge, async () => {
    throw new Error('不应发起 EasyBR 请求');
  });
  const previous = process.env.AIGEO_ENVIRONMENT_AUTOLAUNCH;
  process.env.AIGEO_ENVIRONMENT_AUTOLAUNCH = '0';
  t.after(() => {
    if (previous === undefined) delete process.env.AIGEO_ENVIRONMENT_AUTOLAUNCH;
    else process.env.AIGEO_ENVIRONMENT_AUTOLAUNCH = previous;
    restore();
  });
  await assert.rejects(client.ensureEnvironment({ browser_id: 'env-x' }), /没有在线的 Easy WebBridge 环境/);
});
