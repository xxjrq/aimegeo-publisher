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
    'Usage:',
    '  aimegeo-publisher version [--json]',
    '  aimegeo-publisher platforms [--json]',
    '  aimegeo-publisher environments [--json]',
    '  aimegeo-publisher doctor [--json]',
    '  aimegeo-publisher inspect-account --platform <name> [--browser-id <id>] [--environment-id <id>] [--json]',
    '  aimegeo-publisher publish [--input-json <file>] --platform <name> --title <text> [--markdown-file <file> | --content <text>] [--video <mp4>] [--cover <file>] [--images <a,b>] [--tags <t1,t2>] [--summary <text>] [--browser-id <id>] [--environment-id <id>] [--delivery-goal publish|save_draft] [--image-root <dir>] [--dry-run] [--json]',
    '',
    'Options:',
    '  --dry-run   Validate parameters & browser preparation without final submission.',
    '  --json      Print structured JSON output.',
    '  --help, -h  Show this help message.'
  ].join('\n');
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

  if (!platform) {
    throw Object.assign(new Error('缺少必填参数 --platform'), { code: 'missing_platform' });
  }
  if (!publisher.PLATFORMS.includes(platform)) {
    throw Object.assign(new Error(`不支持的平台: ${platform}`), { code: 'unsupported_platform' });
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
      delivery_goal: deliveryGoal,
      dry_run: dryRun
    }
  };
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));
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
      platforms_count: publisher.PLATFORMS.length
    }, asJson);
    return;
  }

  if (command === 'platforms') {
    printOutput({
      ok: true,
      version: publisher.version,
      article_platforms: publisher.ARTICLE_PLATFORMS,
      video_platforms: publisher.VIDEO_PLATFORMS,
      platforms: publisher.PLATFORMS
    }, asJson);
    return;
  }

  if (command === 'environments' || command === 'doctor') {
    try {
      const status = await publisher.environmentClient.getEnvironmentStatus();
      const environments = await publisher.environmentClient.getEnvironmentList({});
      printOutput({
        ok: true,
        version: publisher.version,
        status,
        environments
      }, asJson);
    } catch (error) {
      failCli('environment_probe_failed', error.message, null, asJson);
    }
    return;
  }

  if (command === 'inspect-account') {
    const platform = String(flags.platform || '').trim().toLowerCase();
    if (!platform) {
      failCli('missing_platform', '缺少必填参数 --platform', null, asJson);
      return;
    }
    try {
      const result = await publisher.syncPlatformAccount({
        id: `cli-inspect-${Date.now()}`,
        action: 'sync_account',
        module_key: 'publish.self_accounts',
        payload: {
          platform,
          ...(flags['browser-id'] ? { browser_id: String(flags['browser-id']) } : {}),
          ...(flags['environment-id'] ? { environment_id: String(flags['environment-id']) } : {})
        }
      });
      printOutput({ ok: true, result }, asJson);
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

    if (job.payload.dry_run && !job.payload.browser_id && !job.payload.environment_id && flags['validate-only'] !== false) {
      printOutput({
        ok: true,
        dry_run: true,
        validated: true,
        browser_connected: false,
        message: '参数校验通过（--dry-run 未指定浏览器环境，仅执行本地预检，未打开页面）',
        job: { platform: job.payload.platform, content_type: job.payload.content_type, title: job.payload.title }
      }, asJson);
      return;
    }

    try {
      const service = new publisher.PublishService({
        clientId: 'aimegeo-publisher-cli',
        appVersion: publisher.version
      });
      const result = await service.publishToPlatform(job);
      printOutput({ ok: result?.success !== false, result }, asJson);
      if (result?.success === false) process.exitCode = 1;
    } catch (error) {
      failCli(error.code || 'publish_failed', error.message, { stage: error.publicationStage || '' }, asJson);
    }
    return;
  }

  failCli('unknown_command', `未知命令: ${command}，请运行 aimegeo-publisher --help`, null, asJson);
}

main().catch((error) => {
  process.stderr.write(`Fatal error: ${error.stack || error.message}\n`);
  process.exitCode = 1;
});
