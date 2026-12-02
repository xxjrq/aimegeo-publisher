#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const publisher = require('../src');

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      if (token === '-v') { flags.version = true; continue; }
      if (token === '-h') { flags.help = true; continue; }
      positionals.push(token);
      continue;
    }
    const raw = token.slice(2);
    const eqIndex = raw.indexOf('=');
    if (eqIndex >= 0) {
      flags[raw.slice(0, eqIndex)] = raw.slice(eqIndex + 1);
      continue;
    }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[raw] = next;
      i += 1;
    } else {
      flags[raw] = true;
    }
  }
  return { command: positionals[0] || '', positionals: positionals.slice(1), flags };
}

function splitList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item || '').trim()).filter(Boolean);
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function printOutput(data, asJson) {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  if (typeof data === 'string') {
    process.stdout.write(`${data}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
}

function failCli(code, message, details, asJson) {
  const payload = { ok: false, code, message, ...(details ? { details } : {}) };
  if (asJson) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stderr.write(`Error [${code}]: ${message}\n`);
  }
  process.exitCode = 1;
}

function helpText() {
  return [
    `aimegeo-publisher v${publisher.version}`,
    '',
    '基础与环境命令:',
    '  aimegeo-publisher version [--json]',
    '  aimegeo-publisher platforms [--adapters-dir <dir>] [--json]',
    '  aimegeo-publisher environments [--json]',
    '  aimegeo-publisher doctor [--cdp-url <url>] [--adapters-dir <dir>] [--json]',
    '  aimegeo-publisher inspect-account --platform <name> [--browser-id <id>] [--cdp-url <url>] [--json]',
    '',
    '发布命令:',
    '  aimegeo-publisher publish [--input-json <file>] --platform <name> --title <text>',
    '    [--markdown-file <file> | --content <text>] [--video <mp4>] [--cover <file>]',
    '    [--images <a,b>] [--tags <t1,t2>] [--summary <text>]',
    '    [--browser-id <id>] [--environment-id <id>] [--cdp-url <url>]',
    '    [--adapter <file>] [--adapters-dir <dir>] [--entry-url <url>]',
    '    [--delivery-goal publish|save_draft] [--image-root <dir>] [--dry-run] [--json]',
    '',
    '任意平台扩展与经验沉淀（AI 自愈核心）:',
    '  aimegeo-publisher adapters [--adapters-dir <dir>] [--json]',
    '  aimegeo-publisher init-adapter <platform> --url <entryUrl> [--name <label>] [--content-types article,video] [--dir <dir>] [--force] [--json]',
    '  aimegeo-publisher inspect-page --url <url> [--browser-id <id>] [--cdp-url <url>] [--wait-ms <ms>] [--json]',
    '  aimegeo-publisher learn --platform <name> --lesson <text> [--category <cat>] [--selector <css>] [--selector-key <key>] [--json]',
    '  aimegeo-publisher lessons [--platform <name>] [--json]',
    '',
    '常用参数:',
    '  --cdp-url <url>   直接连接本机 Chrome CDP（如 http://127.0.0.1:9222），无需 EasyBR 即可跑通单账号',
    '  --adapter <file>  显式指定自定义平台适配器单文件',
    '  --dry-run         仅执行参数与编辑器填充预检，绝不触发真实对外投稿',
    '  --json            输出结构化 JSON',
    '  --help, -h        显示帮助'
  ].join('\n');
}

function adapterOptionsFromFlags(flags) {
  return {
    ...(typeof flags['adapters-dir'] === 'string' && flags['adapters-dir'].trim()
      ? { adapterDirs: splitList(flags['adapters-dir']) }
      : {}),
    ...(typeof flags.adapter === 'string' && flags.adapter.trim()
      ? { adapterPath: flags.adapter.trim() }
      : {})
  };
}

function isPlatformSupported(platform, adapterOpts) {
  if (publisher.PLATFORMS.includes(platform)) return true;
  if (adapterOpts.adapterPath) return true;
  return Boolean(publisher.adapterRegistry.resolveAdapter(platform, adapterOpts));
}

function buildPublishPayload(flags) {
  let base = {};
  if (typeof flags['input-json'] === 'string' && flags['input-json'].trim()) {
    const filePath = path.resolve(flags['input-json'].trim());
    if (!fs.existsSync(filePath)) {
      throw Object.assign(new Error(`输入文件不存在: ${filePath}`), { code: 'input_json_missing' });
    }
    base = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }

  let content = typeof flags.content === 'string' ? flags.content : (base.content_markdown || base.content || '');
  if (typeof flags['markdown-file'] === 'string' && flags['markdown-file'].trim()) {
    const mdPath = path.resolve(flags['markdown-file'].trim());
    if (!fs.existsSync(mdPath)) {
      throw Object.assign(new Error(`Markdown 文件不存在: ${mdPath}`), { code: 'markdown_file_missing' });
    }
    content = fs.readFileSync(mdPath, 'utf8');
  }

  const platform = String(flags.platform || base.platform || '').trim().toLowerCase();
  const title = String(flags.title || base.article_title || base.title || '').trim();
  const videoPath = typeof flags.video === 'string' ? path.resolve(flags.video) : (base.video_path || base.videoPath || '');
  const contentType = String(flags['content-type'] || base.content_type || (videoPath ? 'video' : 'article')).trim().toLowerCase();
  const adapterOpts = adapterOptionsFromFlags(flags);

  if (!platform) {
    throw Object.assign(new Error('缺少必填参数 --platform'), { code: 'missing_platform' });
  }
  if (!isPlatformSupported(platform, adapterOpts)) {
    throw Object.assign(
      new Error(`暂未接入平台 "${platform}"：可运行 aimegeo-publisher init-adapter ${platform} --url <编辑页URL> 快速生成并沉淀适配器`),
      { code: 'unsupported_platform' }
    );
  }
  if (!title) {
    throw Object.assign(new Error('缺少必填参数 --title'), { code: 'missing_title' });
  }
  if (contentType === 'video') {
    if (!videoPath || !fs.existsSync(videoPath)) {
      throw Object.assign(new Error(`视频文件不存在: ${videoPath || '(empty)'}`), { code: 'video_file_missing' });
    }
  } else if (!String(content || '').trim()) {
    throw Object.assign(new Error('缺少文章正文，请传入 --markdown-file 或 --content'), { code: 'missing_content' });
  }

  const images = flags.images ? splitList(flags.images) : (Array.isArray(base.content_images) ? base.content_images : []);
  const tags = flags.tags ? splitList(flags.tags) : (Array.isArray(base.tags) ? base.tags : []);
  const cover = typeof flags.cover === 'string' && flags.cover.trim()
    ? flags.cover.trim()
    : (base.cover_image || '');
  const browserId = String(flags['browser-id'] || base.browser_id || base.easy_webbridge_browser_id || '').trim();
  const environmentId = String(flags['environment-id'] || base.environment_id || '').trim();
  const cdpUrl = String(flags['cdp-url'] || base.cdp_url || base.cdpUrl || '').trim();
  const entryUrl = String(flags['entry-url'] || base.entry_url || '').trim();
  const deliveryGoal = String(flags['delivery-goal'] || base.delivery_goal || 'publish').trim();
  const dryRun = flags['dry-run'] === true || flags['dry-run'] === 'true' || base.dry_run === true;

  if (typeof flags['image-root'] === 'string' && flags['image-root'].trim()) {
    process.env.AIGEO_IMAGE_ROOT = path.resolve(flags['image-root'].trim());
  }

  return {
    id: `cli-${Date.now()}`,
    action: 'publish',
    module_key: 'publish.self_tasks',
    payload: {
      ...base,
      platform,
      content_type: contentType,
      title,
      article_title: title,
      content,
      content_markdown: content,
      summary: String(flags.summary || base.summary || '').trim(),
      cover_image: cover,
      content_images: images,
      tags,
      ...(videoPath ? { video_path: videoPath } : {}),
      ...(browserId ? { browser_id: browserId } : {}),
      ...(environmentId ? { environment_id: environmentId } : {}),
      ...(cdpUrl ? { cdp_url: cdpUrl } : {}),
      ...(entryUrl ? { entry_url: entryUrl } : {}),
      ...(adapterOpts.adapterPath ? { adapter_path: adapterOpts.adapterPath } : {}),
      ...(adapterOpts.adapterDirs ? { adapter_dirs: adapterOpts.adapterDirs } : {}),
      delivery_goal: deliveryGoal,
      dry_run: dryRun
    }
  };
}

async function handleDoctor(flags, asJson) {
  const adapterOpts = adapterOptionsFromFlags(flags);
  const discovered = publisher.adapterRegistry.discoverAdapters(adapterOpts);
  const cdpUrl = String(flags['cdp-url'] || process.env.AIGEO_CDP_URL || 'http://127.0.0.1:9222').trim();
  const cdpProbe = await publisher.environmentClient.probeCdpEndpoint(cdpUrl).catch((err) => ({
    online: false, url: cdpUrl, error: err.message
  }));

  let webbridge = { online: false, browsers: 0, error: '' };
  let environments = [];
  try {
    const status = await publisher.environmentClient.getEnvironmentStatus();
    environments = await publisher.environmentClient.getEnvironmentList({});
    webbridge = { online: true, ...status };
  } catch (error) {
    webbridge = { online: false, browsers: 0, error: error.message };
  }

  const ready = webbridge.online || cdpProbe.online;
  const hints = [];
  if (!ready) {
    hints.push('未检测到在线浏览器：多账号推荐使用 EasyBR（开启 Easy WebBridge）；单账号零配置可直接用 --remote-debugging-port=9222 启动 Chrome 并传入 --cdp-url http://127.0.0.1:9222。');
  }
  if (!discovered.adapters.length) {
    hints.push('尚未沉淀自定义平台适配器，可用 aimegeo-publisher init-adapter <平台> --url <编辑页URL> 快速新增。');
  }

  printOutput({
    ok: true,
    ready,
    version: publisher.version,
    node_version: process.version,
    easy_webbridge: webbridge,
    environments,
    chrome_cdp: cdpProbe,
    custom_adapters: {
      count: discovered.adapters.length,
      dirs: discovered.dirs,
      errors: discovered.errors
    },
    learnings_dir: publisher.learningStore.getLearningsDir(),
    hints
  }, asJson);
}

async function main() {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2));
  const asJson = Boolean(flags.json);

  if (flags.help || command === 'help' || (!command && !flags.version)) {
    printOutput(helpText(), false);
    return;
  }

  if (flags.version || command === 'version') {
    printOutput({
      ok: true,
      name: publisher.name,
      version: publisher.version,
      package_dir: path.resolve(__dirname, '..'),
      platforms_count: publisher.listAllPlatforms(adapterOptionsFromFlags(flags)).all.length
    }, asJson);
    return;
  }

  if (command === 'platforms') {
    const info = publisher.listAllPlatforms(adapterOptionsFromFlags(flags));
    printOutput({
      ok: true,
      version: publisher.version,
      article_platforms: info.builtin_article,
      video_platforms: info.builtin_video,
      custom_platforms: info.custom,
      platforms: info.all
    }, asJson);
    return;
  }

  if (command === 'adapters') {
    const discovered = publisher.adapterRegistry.discoverAdapters(adapterOptionsFromFlags(flags));
    const adapters = discovered.adapters.map((item) => {
      const learning = publisher.learningStore.readPlatformLearning(item.id);
      return {
        id: item.id,
        name: item.name,
        version: item.version,
        content_types: item.contentTypes,
        entry_url: item.entryUrl,
        aliases: item.aliases,
        file_path: item.filePath,
        stats: learning.stats,
        lessons_count: learning.lessons.length
      };
    });
    printOutput({
      ok: true,
      count: adapters.length,
      dirs: discovered.dirs,
      adapters,
      errors: discovered.errors
    }, asJson);
    return;
  }

  if (command === 'init-adapter') {
    const platform = String(positionals[0] || flags.platform || '').trim();
    if (!platform) {
      failCli('missing_platform', '缺少平台标识，用法: aimegeo-publisher init-adapter <platform> --url <entryUrl>', null, asJson);
      return;
    }
    try {
      const created = publisher.adapterRegistry.scaffoldAdapter(platform, {
        entryUrl: flags.url || flags['entry-url'],
        name: flags.name,
        contentTypes: flags['content-types'] ? splitList(flags['content-types']) : undefined,
        dir: flags.dir,
        force: Boolean(flags.force)
      });
      printOutput({
        ok: true,
        ...created,
        next_steps: [
          `1. 如需探查页面 DOM：aimegeo-publisher inspect-page --url "${created.entryUrl}" --json`,
          `2. 编辑适配器选择器：${created.filePath}`,
          `3. 本地预检填充：aimegeo-publisher publish --platform ${created.id} --title "测试标题" --markdown-file ./article.md --dry-run --json`
        ]
      }, asJson);
    } catch (error) {
      failCli('init_adapter_failed', error.message, null, asJson);
    }
    return;
  }

  if (command === 'inspect-page') {
    const url = String(flags.url || positionals[0] || '').trim();
    if (!url) {
      failCli('missing_url', '缺少页面地址 --url https://...', null, asJson);
      return;
    }
    try {
      const result = await publisher.inspectTargetPage({
        url,
        browser_id: flags['browser-id'],
        environment_id: flags['environment-id'],
        cdp_url: flags['cdp-url'],
        waitMs: flags['wait-ms']
      });
      printOutput(result, asJson);
    } catch (error) {
      failCli('inspect_page_failed', error.message, null, asJson);
    }
    return;
  }

  if (command === 'learn') {
    const platform = String(flags.platform || positionals[0] || '').trim().toLowerCase();
    if (!platform) {
      failCli('missing_platform', '缺少必填参数 --platform', null, asJson);
      return;
    }
    try {
      const updated = publisher.learningStore.recordLesson(platform, {
        lesson: flags.lesson || flags.text,
        category: flags.category,
        selector: flags.selector,
        selectorKey: flags['selector-key']
      });
      printOutput({
        ok: true,
        platform: updated.platform,
        lessons_count: updated.lessons.length,
        selectors: updated.selectors,
        latest_lesson: updated.lessons[0] || null
      }, asJson);
    } catch (error) {
      failCli('learn_failed', error.message, null, asJson);
    }
    return;
  }

  if (command === 'lessons') {
    const platform = String(flags.platform || positionals[0] || '').trim().toLowerCase();
    if (platform) {
      const record = publisher.learningStore.readPlatformLearning(platform);
      printOutput({ ok: true, ...record }, asJson);
    } else {
      const items = publisher.learningStore.listPlatformLearnings();
      printOutput({ ok: true, count: items.length, learnings_dir: publisher.learningStore.getLearningsDir(), items }, asJson);
    }
    return;
  }

  if (command === 'environments') {
    try {
      const status = await publisher.environmentClient.getEnvironmentStatus();
      const environments = await publisher.environmentClient.getEnvironmentList({});
      printOutput({ ok: true, version: publisher.version, status, environments }, asJson);
    } catch (error) {
      failCli('environment_probe_failed', error.message, null, asJson);
    }
    return;
  }

  if (command === 'doctor') {
    await handleDoctor(flags, asJson);
    return;
  }

  if (command === 'inspect-account') {
    const platform = String(flags.platform || '').trim().toLowerCase();
    if (!platform) {
      failCli('missing_platform', '缺少必填参数 --platform', null, asJson);
      return;
    }
    try {
      const adapterOpts = adapterOptionsFromFlags(flags);
      const result = await publisher.syncPlatformAccount({
        id: `cli-inspect-${Date.now()}`,
        action: 'sync_account',
        module_key: 'publish.self_accounts',
        payload: {
          platform,
          ...(flags['browser-id'] ? { browser_id: String(flags['browser-id']) } : {}),
          ...(flags['environment-id'] ? { environment_id: String(flags['environment-id']) } : {}),
          ...(flags['cdp-url'] ? { cdp_url: String(flags['cdp-url']) } : {}),
          ...(adapterOpts.adapterPath ? { adapter_path: adapterOpts.adapterPath } : {}),
          ...(adapterOpts.adapterDirs ? { adapter_dirs: adapterOpts.adapterDirs } : {})
        }
      });
      printOutput({ ok: result?.success !== false, result }, asJson);
    } catch (error) {
      failCli('inspect_account_failed', error.message, null, asJson);
    }
    return;
  }

  if (command === 'publish') {
    let job;
    try {
      job = buildPublishPayload(flags);
    } catch (error) {
      failCli(error.code || 'invalid_publish_args', error.message, null, asJson);
      return;
    }

    if (job.payload.dry_run && !job.payload.browser_id && !job.payload.environment_id && !job.payload.cdp_url && flags['validate-only'] !== false) {
      const statusInfo = publisher.describePublicationStatus('draft_ready');
      printOutput({
        ok: true,
        dry_run: true,
        validated: true,
        browser_connected: false,
        status_label_zh: statusInfo.label,
        status_summary_zh: statusInfo.summary,
        message: '参数与适配器校验通过（--dry-run 未指定浏览器环境，仅执行本地预检，未打开页面）',
        job: { platform: job.payload.platform, content_type: job.payload.content_type, title: job.payload.title }
      }, asJson);
      return;
    }

    const startedAt = Date.now();
    try {
      const service = new publisher.PublishService({
        clientId: 'aimegeo-publisher-cli',
        appVersion: publisher.version
      });
      const result = await service.publishToPlatform(job);
      const durationMs = Date.now() - startedAt;
      const status = result?.status || (result?.success === false ? 'failed' : 'submitted');
      const statusInfo = publisher.describePublicationStatus(status, result);

      publisher.learningStore.recordRunOutcome(job.payload.platform, {
        ...result,
        status,
        duration_ms: durationMs
      });

      const ok = result?.success !== false;
      const diagnosis = !ok || status === 'submission_unknown'
        ? publisher.learningStore.buildSelfHealingDiagnosis({
            platform: job.payload.platform,
            result,
            adapterFile: result?.adapter_file
          })
        : undefined;

      printOutput({
        ok,
        status_label_zh: result?.status_label_zh || statusInfo.label,
        status_summary_zh: statusInfo.summary,
        action_hint_zh: statusInfo.action_hint,
        result,
        ...(diagnosis ? { diagnosis } : {})
      }, asJson);
      if (!ok) process.exitCode = 1;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      publisher.learningStore.recordRunOutcome(job.payload.platform, {
        success: false,
        status: 'failed',
        code: error.code || 'publish_failed',
        stage: error.publicationStage || '',
        message: error.message,
        evidenceDir: error.evidenceDir || '',
        adapterFile: error.adapterFile || '',
        duration_ms: durationMs
      });
      const diagnosis = publisher.learningStore.buildSelfHealingDiagnosis({
        platform: job.payload.platform,
        error,
        adapterFile: error.adapterFile,
        evidenceDir: error.evidenceDir,
        stage: error.publicationStage
      });
      failCli(error.code || 'publish_failed', error.message, {
        stage: error.publicationStage || '',
        diagnosis
      }, asJson);
    }
    return;
  }

  failCli('unknown_command', `未知命令: ${command}，请运行 aimegeo-publisher --help`, null, asJson);
}

main().catch((error) => {
  process.stderr.write(`Fatal error: ${error.stack || error.message}\n`);
  process.exitCode = 1;
});
