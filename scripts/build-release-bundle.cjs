#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const pkgRoot = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
const distDir = path.join(pkgRoot, 'dist');

function main() {
  fs.mkdirSync(distDir, { recursive: true });
  const stageRoot = fs.mkdtempSync(path.join(distDir, '.stage-'));
  const packageDir = path.join(stageRoot, 'package');
  fs.mkdirSync(packageDir, { recursive: true });

  try {
    for (const rel of ['package.json', 'LICENSE', 'README.md', 'ADAPTER-SPEC.md']) {
      const src = path.join(pkgRoot, rel);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(packageDir, rel));
    }
    for (const dir of ['bin', 'src', 'skills']) {
      const srcDir = path.join(pkgRoot, dir);
      if (!fs.existsSync(srcDir)) continue;
      fs.cpSync(srcDir, path.join(packageDir, dir), {
        recursive: true,
        filter: (item) => path.basename(item) !== '.DS_Store'
      });
    }

    const tgzName = `${pkg.name}-${pkg.version}.tgz`;
    const tgzPath = path.join(distDir, tgzName);
    if (fs.existsSync(tgzPath)) fs.unlinkSync(tgzPath);

    execFileSync('tar', ['-czf', tgzPath, '-C', stageRoot, 'package'], { stdio: 'inherit' });

    const bytes = fs.readFileSync(tgzPath);
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    const manifest = {
      name: pkg.name,
      version: pkg.version,
      file: tgzName,
      size: bytes.length,
      sha256,
      min_client_version: '1.0.0',
      released_at: new Date().toISOString()
    };
    const manifestPath = path.join(distDir, 'publisher-manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    process.stdout.write(`Built ${tgzPath} (${bytes.length} bytes, sha256=${sha256})\n`);
    process.stdout.write(`Manifest: ${manifestPath}\n`);
  } finally {
    fs.rmSync(stageRoot, { recursive: true, force: true });
  }
}

main();
