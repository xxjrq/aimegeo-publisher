'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const pkgRoot = path.resolve(__dirname, '..');
const cliPath = path.join(pkgRoot, 'bin', 'aimegeo-publisher.js');

test('aimegeo-publisher loads cleanly in pure Node without Electron', () => {
  const res = spawnSync(
    process.execPath,
    [
      '-e',
      'const Module=require("node:module");const load=Module._load;Module._load=function(id,...rest){if(id==="electron")throw new Error("electron must not be required");return load.call(this,id,...rest)};const pub=require("./src");if(typeof pub.PublishService!=="function")process.exit(1);'
    ],
    { cwd: pkgRoot, encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr);
});

test('CLI version --json and platforms --json return structured metadata', () => {
  const v = spawnSync(process.execPath, [cliPath, 'version', '--json'], { encoding: 'utf8' });
  assert.equal(v.status, 0, v.stderr);
  const vJson = JSON.parse(v.stdout);
  assert.equal(vJson.ok, true);
  assert.equal(vJson.name, 'aimegeo-publisher');
  assert.ok(vJson.platforms_count >= 15);

  const p = spawnSync(process.execPath, [cliPath, 'platforms', '--json'], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const pJson = JSON.parse(p.stdout);
  assert.equal(pJson.ok, true);
  assert.ok(pJson.article_platforms.includes('zhihu'));
  assert.ok(pJson.video_platforms.includes('douyin'));
});

test('CLI --help prints usage and exits 0', () => {
  const res = spawnSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /aimegeo-publisher/);
  assert.match(res.stdout, /--dry-run/);
});

test('CLI publish fails fast with structured error when required arguments are missing', () => {
  const res = spawnSync(process.execPath, [cliPath, 'publish', '--platform', 'zhihu', '--json'], { encoding: 'utf8' });
  assert.equal(res.status, 1);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'missing_title');
});

test('CLI publish --dry-run validates markdown article without touching live browsers', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimegeo-cli-dry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mdFile = path.join(dir, 'article.md');
  fs.writeFileSync(mdFile, '# 测试标题\n\n正文内容。', 'utf8');

  const res = spawnSync(
    process.execPath,
    [
      cliPath,
      'publish',
      '--platform', 'juejin',
      '--title', 'CLI 预检测试',
      '--markdown-file', mdFile,
      '--dry-run',
      '--json'
    ],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.dry_run, true);
});

test('CLI doctor --json returns diagnostic payload without throwing', () => {
  const res = spawnSync(process.execPath, [cliPath, 'doctor', '--browser-id', 'missing-env', '--json'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.recommended_browser, 'EasyBR');
  assert.ok(payload.easybr && typeof payload.easybr === 'object');
  assert.ok(payload.easy_webbridge && typeof payload.easy_webbridge === 'object');
  assert.ok(payload.binding_check && payload.binding_check.requested_ids.includes('missing-env'));
  assert.ok(Array.isArray(payload.ai_auto_actions));
  assert.ok(Array.isArray(payload.human_actions));
});
