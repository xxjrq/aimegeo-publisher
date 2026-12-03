'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const pkgRoot = path.resolve(__dirname, '..');
const cliPath = path.join(pkgRoot, 'bin', 'aimegeo-publisher.js');
const {
  scaffoldAdapter,
  discoverAdapters,
  resolveAdapter
} = require('../src/adapter-registry');
const {
  readPlatformLearning,
  recordLesson,
  recordRunOutcome,
  buildSelfHealingDiagnosis
} = require('../src/learning-store');
const { describePublicationStatus } = require('../src/selfmedia-publication-policy');

test('scaffoldAdapter 与 discoverAdapters 支持自定义平台生成、发现与热重载', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimegeo-adapter-reg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const created = scaffoldAdapter('devto', {
    entryUrl: 'https://dev.to/new',
    name: 'DEV Community',
    dir
  });
  assert.equal(created.id, 'devto');
  assert.ok(fs.existsSync(created.filePath));

  const discovered = discoverAdapters({ adapterDirs: [dir] });
  assert.equal(discovered.adapters.length, 1);
  assert.equal(discovered.adapters[0].name, 'DEV Community');

  // 覆写适配器文件后无需重启进程，resolveAdapter 自动清缓存热加载新版
  fs.writeFileSync(
    created.filePath,
    `'use strict';\nmodule.exports = {\n  id: 'devto',\n  name: 'DEV v2',\n  version: '2.0.0',\n  entryUrl: 'https://dev.to/new',\n  async publish() { return { success: true, status: 'submitted' }; }\n};\n`,
    'utf8'
  );
  const reloaded = resolveAdapter('devto', { adapterDirs: [dir] });
  assert.equal(reloaded.version, '2.0.0');
  assert.equal(reloaded.name, 'DEV v2');
});

test('learningStore 记录成功/失败统计、去重经验并生成中文自愈诊断', (t) => {
  const learnDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimegeo-learn-'));
  const evidenceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimegeo-evi-'));
  t.after(() => {
    fs.rmSync(learnDir, { recursive: true, force: true });
    fs.rmSync(evidenceDir, { recursive: true, force: true });
  });

  const shotPath = path.join(evidenceDir, 'adapter-failure.png');
  fs.writeFileSync(shotPath, 'fake-png', 'utf8');

  recordLesson('custom_blog', { lesson: '标题输入框为 input[name="title"]', selectorKey: 'title', selector: 'input[name="title"]' }, { dir: learnDir });
  recordLesson('custom_blog', { lesson: '标题输入框为 input[name="title"]' }, { dir: learnDir });
  recordRunOutcome('custom_blog', { success: false, status: 'failed', message: '未找到发布按钮', evidenceDir }, { dir: learnDir });
  recordRunOutcome('custom_blog', { success: true, status: 'submitted', duration_ms: 1200 }, { dir: learnDir });

  const record = readPlatformLearning('custom_blog', { dir: learnDir });
  assert.equal(record.lessons.length, 1);
  assert.equal(record.selectors.title, 'input[name="title"]');
  assert.equal(record.stats.total_runs, 2);
  assert.equal(record.stats.success_count, 1);
  assert.equal(record.stats.failure_count, 1);

  const diagnosis = buildSelfHealingDiagnosis(
    { platform: 'custom_blog', result: { status: 'failed', message: '按钮缺失', entry_url: 'https://example.com/new' }, evidenceDir },
    { dir: learnDir }
  );
  assert.deepEqual(diagnosis.screenshots, [shotPath]);
  assert.ok(diagnosis.next_steps.some((step) => step.includes('inspect-page')));
});

test('describePublicationStatus 为关键状态返回清晰中文人话说明', () => {
  const unknown = describePublicationStatus('submission_unknown');
  assert.match(unknown.label, /防重投已锁定/);
  assert.match(unknown.action_hint, /切勿直接重投/);

  const limit = describePublicationStatus('daily_limit_reached');
  assert.match(limit.label, /今日发文已达上限/);

  const manual = describePublicationStatus('needs_user_action');
  assert.match(manual.label, /需本人操作/);

  const unsupported = describePublicationStatus('unsupported');
  assert.match(unsupported.action_hint, /init-adapter/);
});

test('diagnoseEnvironment 首推 EasyBR 并兼容其他浏览器：覆盖自动拉起、绑定环境缺失与 WebBridge/CDP 接入', async (t) => {
  const bridgePath = require.resolve('../src/easy-webbridge-client');
  const envClientPath = require.resolve('../src/environment-client');
  const prevBridge = require.cache[bridgePath];
  let openedBrowsers = [];
  require.cache[bridgePath] = {
    id: bridgePath,
    filename: bridgePath,
    loaded: true,
    exports: {
      listBrowsers: async () => openedBrowsers,
      selectBrowser: () => { throw new Error('not used'); },
      createControl: async () => ({ uri: 'ws://127.0.0.1:1/test', browser: {} })
    }
  };
  delete require.cache[envClientPath];
  const envClient = require(envClientPath);
  envClient.setEasyBrTransport(async (url) => {
    if (String(url).includes('/auto/getBrowerList')) {
      return {
        ok: true,
        status: 200,
        parsed: { code: 0, data: [{ browerid: 'env-ready', browername: '主号环境' }] }
      };
    }
    if (String(url).endsWith('/json/version')) {
      return { ok: true, status: 200, parsed: { Browser: 'Chrome/131.0', 'Protocol-Version': '1.3' } };
    }
    return { ok: false, status: 404, parsed: null };
  });
  t.after(() => {
    envClient.setEasyBrTransport(null);
    if (prevBridge) require.cache[bridgePath] = prevBridge;
    else delete require.cache[bridgePath];
    delete require.cache[envClientPath];
  });

  // 1. EasyBR 环境未启动时：判为就绪且可自动拉起
  const closedDiag = await envClient.diagnoseEnvironment({ browser_id: 'env-ready' });
  assert.equal(closedDiag.ready, true);
  assert.equal(closedDiag.recommended_browser, 'EasyBR');
  assert.equal(closedDiag.binding_check.status, 'closed_can_auto_launch');

  // 2. 账号绑定的环境不存在时：精确报错并列出可用环境
  const missingDiag = await envClient.diagnoseEnvironment({ browser_id: 'env-deleted' });
  assert.equal(missingDiag.ready, false);
  assert.equal(missingDiag.binding_check.code, 'bound_environment_missing');
  assert.equal(missingDiag.binding_check.available_environments[0].id, 'env-ready');

  // 3. 其他浏览器通过 Easy WebBridge 上线时：同样判为就绪
  openedBrowsers = [{ browserId: 'chrome-profile-1', displayName: '外部Chrome', online: true }];
  const otherBridgeDiag = await envClient.diagnoseEnvironment({ browser_id: 'chrome-profile-1' });
  assert.equal(otherBridgeDiag.ready, true);
  assert.equal(otherBridgeDiag.binding_check.status, 'online');

  // 4. 显式传入 cdp_url 兼容其他浏览器
  const cdpControl = await envClient.getEnvironmentControl({ cdp_url: 'http://127.0.0.1:9222/' });
  assert.equal(cdpControl.provider, 'cdp');
  assert.equal(cdpControl.http, 'http://127.0.0.1:9222');
});

test('PublishService 调度自定义适配器：支持正式发布、markSubmitIntent 防重投保护与 saveLesson 沉淀', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimegeo-custom-pub-'));
  const learnDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimegeo-custom-learn-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(learnDir, { recursive: true, force: true });
  });

  const prevLearnDir = process.env.AIGEO_LEARNINGS_DIR;
  process.env.AIGEO_LEARNINGS_DIR = learnDir;
  t.after(() => {
    if (prevLearnDir === undefined) delete process.env.AIGEO_LEARNINGS_DIR;
    else process.env.AIGEO_LEARNINGS_DIR = prevLearnDir;
  });

  const okAdapterPath = path.join(dir, 'custom_ok.js');
  fs.writeFileSync(
    okAdapterPath,
    `'use strict';
module.exports = {
  id: 'custom_ok',
  name: '测试自建站',
  entryUrl: 'https://example.com/editor',
  async publish(ctx) {
    if (ctx.dryRun) return { success: true, status: 'draft_ready', dry_run: true };
    await ctx.markSubmitIntent();
    ctx.saveLesson('测试自建站通过适配器沉淀成功', { category: 'verified', selector: '#publish-btn' });
    return { success: true, status: 'submitted', submit_count: 1, publishUrl: 'https://example.com/p/123' };
  }
};
`,
    'utf8'
  );

  const crashAfterIntentPath = path.join(dir, 'custom_crash.js');
  fs.writeFileSync(
    crashAfterIntentPath,
    `'use strict';
module.exports = {
  id: 'custom_crash',
  name: '测试断网站点',
  entryUrl: 'https://example.com/editor',
  async publish(ctx) {
    await ctx.markSubmitIntent();
    throw new Error('页面跳转超时');
  }
};
`,
    'utf8'
  );

  const cdpPath = require.resolve('../src/cdp-client');
  const envPath = require.resolve('../src/environment-client');
  const svcPath = require.resolve('../src/publish-service');
  const prevCdp = require.cache[cdpPath];
  const prevEnv = require.cache[envPath];
  const prevSvc = require.cache[svcPath];

  const fakePage = {
    tabId: 'tab-1',
    closed: false,
    evaluateFunction: async () => ({}),
    screenshot: async () => {},
    close: async () => {}
  };
  require.cache[cdpPath] = {
    id: cdpPath,
    filename: cdpPath,
    loaded: true,
    exports: {
      ...prevCdp?.exports,
      openPage: async () => ({ id: 'tab-1', url: 'https://example.com/editor' }),
      connectTargetPage: async () => fakePage,
      getPages: async () => [],
      closeTarget: async () => {},
      selectTaskTabForNativeUpload: async () => null
    }
  };
  require.cache[envPath] = {
    id: envPath,
    filename: envPath,
    loaded: true,
    exports: {
      ...(prevEnv?.exports || require('../src/environment-client')),
      getEnvironmentControl: async () => ({
        env: { id: 'chrome-cdp', browser_provider: 'cdp' },
        http: 'http://127.0.0.1:9222',
        provider: 'cdp'
      })
    }
  };
  delete require.cache[svcPath];
  t.after(() => {
    if (prevCdp) require.cache[cdpPath] = prevCdp; else delete require.cache[cdpPath];
    if (prevEnv) require.cache[envPath] = prevEnv; else delete require.cache[envPath];
    if (prevSvc) require.cache[svcPath] = prevSvc; else delete require.cache[svcPath];
  });

  const { PublishService } = require('../src/publish-service');
  const service = new PublishService({});

  let beforeSubmitCalls = 0;
  const okResult = await service.publishToPlatform({
    id: 'job-ok',
    action: 'publish',
    beforeSubmit: async () => { beforeSubmitCalls += 1; },
    payload: {
      platform: 'custom_ok',
      adapter_dirs: [dir],
      title: '自建站标题',
      content_markdown: '# 正文'
    }
  });
  assert.equal(okResult.success, true);
  assert.equal(okResult.status, 'submitted');
  assert.equal(okResult.adapter_id, 'custom_ok');
  assert.equal(beforeSubmitCalls, 1);

  const learned = readPlatformLearning('custom_ok', { dir: learnDir });
  assert.equal(learned.lessons.length, 1);

  // 点击提交后抛异常必须自动锁定为 submission_unknown + no_resubmit
  const crashResult = await service.publishToPlatform({
    id: 'job-crash',
    action: 'publish',
    payload: {
      platform: 'custom_crash',
      adapter_dirs: [dir],
      title: '断网标题',
      content_markdown: '# 正文'
    }
  });
  assert.equal(crashResult.success, false);
  assert.equal(crashResult.status, 'submission_unknown');
  assert.equal(crashResult.no_resubmit, true);
  assert.match(crashResult.status_label_zh, /防重投已锁定/);
});

test('CLI 支持 init-adapter、adapters、learn、lessons 与自定义平台 --dry-run 端到端流程', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aimegeo-cli-ext-'));
  const adaptersDir = path.join(root, 'adapters');
  const learningsDir = path.join(root, 'learnings');
  const mdFile = path.join(root, 'post.md');
  fs.writeFileSync(mdFile, '# 扩展测试\n\n内容。', 'utf8');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const env = {
    ...process.env,
    AIGEO_ADAPTERS_DIR: adaptersDir,
    AIGEO_LEARNINGS_DIR: learningsDir
  };

  const initRes = spawnSync(
    process.execPath,
    [cliPath, 'init-adapter', 'my_cms', '--url', 'https://cms.example.com/new', '--name', '内部CMS', '--dir', adaptersDir, '--json'],
    { encoding: 'utf8', env }
  );
  assert.equal(initRes.status, 0, initRes.stderr);
  const initJson = JSON.parse(initRes.stdout);
  assert.equal(initJson.ok, true);
  assert.equal(initJson.id, 'my_cms');

  const adaptersRes = spawnSync(
    process.execPath,
    [cliPath, 'adapters', '--json'],
    { encoding: 'utf8', env }
  );
  assert.equal(adaptersRes.status, 0, adaptersRes.stderr);
  const adaptersJson = JSON.parse(adaptersRes.stdout);
  assert.equal(adaptersJson.count, 1);
  assert.equal(adaptersJson.adapters[0].id, 'my_cms');

  const learnRes = spawnSync(
    process.execPath,
    [cliPath, 'learn', '--platform', 'my_cms', '--lesson', '正文使用 textarea[name=body]', '--selector', 'textarea[name=body]', '--json'],
    { encoding: 'utf8', env }
  );
  assert.equal(learnRes.status, 0, learnRes.stderr);
  const learnJson = JSON.parse(learnRes.stdout);
  assert.equal(learnJson.lessons_count, 1);

  const lessonsRes = spawnSync(
    process.execPath,
    [cliPath, 'lessons', '--platform', 'my_cms', '--json'],
    { encoding: 'utf8', env }
  );
  assert.equal(lessonsRes.status, 0, lessonsRes.stderr);
  assert.equal(JSON.parse(lessonsRes.stdout).lessons.length, 1);

  const dryRes = spawnSync(
    process.execPath,
    [cliPath, 'publish', '--platform', 'my_cms', '--title', '测试自定义平台', '--markdown-file', mdFile, '--dry-run', '--json'],
    { encoding: 'utf8', env }
  );
  assert.equal(dryRes.status, 0, dryRes.stderr);
  const dryJson = JSON.parse(dryRes.stdout);
  assert.equal(dryJson.ok, true);
  assert.equal(dryJson.dry_run, true);
  assert.match(dryJson.status_label_zh, /预检填充成功/);
});
