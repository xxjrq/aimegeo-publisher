'use strict';

const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const path = require('path');
const { openPage, connectPage, closeTarget } = require('../../cdp-client');
const { resolveLocalImageURL } = require('../../local-image-source');
const { sleep, escapeHTML, firstNonEmpty, normalizeImageList } = require('./publish-utils');

// 原实现位于 src/publish-service.js，__dirname 即 src/；本文件在 src/selfmedia/shared/ 下，
// 为保持搬移后路径解析行为完全一致，显式还原为 src/ 目录。
const srcDir = path.join(__dirname, '..', '..');

function resolveConfiguredImageRoot() {
  const fromEnv = String(process.env.AIGEO_IMAGE_ROOT || '').trim();
  if (fromEnv) return fromEnv;
  if (typeof globalThis.__AIGEO_IMAGE_ROOT__ === 'string' && globalThis.__AIGEO_IMAGE_ROOT__.trim()) {
    return globalThis.__AIGEO_IMAGE_ROOT__.trim();
  }
  if (typeof globalThis.__AIGEO_GET_IMAGE_ROOT__ === 'function') {
    try {
      const resolved = String(globalThis.__AIGEO_GET_IMAGE_ROOT__() || '').trim();
      if (resolved) return resolved;
    } catch {}
  }
  return '';
}

async function ensureArticleImages(httpBase, evidenceDir, title, imageSources, payload) {
  const assets = await ensureArticleImageAssets(httpBase, evidenceDir, title, imageSources, payload);
  return assets.map((item) => item.path).filter(Boolean);
}

async function ensureArticleImageAssets(httpBase, evidenceDir, title, imageSources, payload) {
  const sources = normalizeImageList(imageSources);
  const assets = [];
  const seenSource = new Set();
  const seenPath = new Set();
  for (const source of sources) {
    const key = String(source || "").trim();
    if (!key || seenSource.has(key)) continue;
    seenSource.add(key);
    const local = await resolveImageSource(source, evidenceDir).catch(() => "");
    if (!local || seenPath.has(local)) continue;
    seenPath.add(local);
    assets.push({ source: key, path: local, generated: false });
  }
  const targetCount = Math.max(1, Math.min(6, Number(payload.image_count || payload.imageCount || 1) || 1));
  if (assets.length >= targetCount) return assets.slice(0, 6);
  if (payload.auto_generate_images === false) return assets.slice(0, 6);
  while (assets.length < targetCount) {
    const generatedPath = await createArticleCover(httpBase, evidenceDir, title, payload, assets.length);
    assets.push({
      source: `__generated__${assets.length}`,
      path: generatedPath,
      generated: true
    });
  }
  return assets.slice(0, 6);
}

async function resolveImageSource(source, evidenceDir) {
  const value = String(source || "").trim();
  if (!value) return "";
  const dataMatch = value.match(/^data:(image\/(?:png|jpeg|jpg|gif|webp|svg\+xml));base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (dataMatch) {
    const mime = dataMatch[1].toLowerCase();
    const encoded = dataMatch[2].replace(/\s/g, "");
    if (!encoded || encoded.length % 4 === 1) return "";
    const buffer = Buffer.from(encoded, "base64");
    const isSvg = mime === "image/svg+xml";
    const isPng = mime === "image/png" && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isJpeg = (mime === "image/jpeg" || mime === "image/jpg") && buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    const isGif = mime === "image/gif" && (buffer.subarray(0, 6).toString("ascii") === "GIF87a" || buffer.subarray(0, 6).toString("ascii") === "GIF89a");
    const isWebp = mime === "image/webp" && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
    const svgText = isSvg ? buffer.toString("utf8").replace(/^\uFEFF/, "").trim() : "";
    if (!buffer.length || (!isPng && !isJpeg && !isGif && !isWebp && !(isSvg && /<svg(?:\s|>)/i.test(svgText)))) return "";
    const ext = isSvg ? ".svg" : mime === "image/png" ? ".png" : mime === "image/gif" ? ".gif" : mime === "image/webp" ? ".webp" : ".jpg";
    fs.mkdirSync(evidenceDir, { recursive: true });
    const output = path.join(evidenceDir, `article-image-${crypto.randomUUID()}${ext}`);
    fs.writeFileSync(output, buffer);
    return output;
  }
  // 迁移后的图片引用是相对路径，直接落到本机媒体根，不必先拼 http 地址。
  if (value.startsWith("/assets/images/")) {
    try {
      const imageRoot=resolveConfiguredImageRoot();
      if (imageRoot) {
        const root=fs.realpathSync(imageRoot);
        const candidate=path.resolve(root, decodeURIComponent(value.slice("/assets/images/".length)));
        if (candidate.startsWith(root+path.sep) && fs.existsSync(candidate)) return fs.realpathSync(candidate);
      }
    } catch {}
  }
  if (/^https?:\/\//i.test(value)) {
    const imageRoot=resolveConfiguredImageRoot();
    const localImage=resolveLocalImageURL(value,imageRoot);
    if (localImage) return localImage;
    const ext = guessImageExt(value);
    const output = path.join(evidenceDir, `article-image-${Date.now()}-${Math.random().toString(16).slice(2)}${ext}`);
    await downloadFile(value, output);
    return output;
  }
  const local = value.startsWith("file://") ? new URL(value).pathname : value;
  if (fs.existsSync(local)) return local;
  if (value.startsWith("/")) {
    const publicPath = path.resolve(srcDir, "..", "..", "frontend", "public", value.replace(/^\/+/, ""));
    if (fs.existsSync(publicPath)) return publicPath;
  }
  const repoRelative = path.resolve(srcDir, "..", "..", "..", value.replace(/^\.?\//, ""));
  return fs.existsSync(repoRelative) ? repoRelative : "";
}

async function createArticleCover(httpBase, evidenceDir, title, payload, index = 0) {
  const target = await openPage(httpBase, "about:blank");
  const page = await connectPage(target.webSocketDebuggerUrl, 15000);
  const output = path.join(evidenceDir, index > 0 ? `article-cover-${index + 1}.png` : "article-cover.png");
  try {
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: 1200,
      height: 675,
      deviceScaleFactor: 1,
      mobile: false
    }).catch(() => undefined);
    await page.evaluate(`document.open();document.write(${JSON.stringify(renderArticleCoverHTML(title, payload, index))});document.close();`);
    await page.evaluate("document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true").catch(() => undefined);
    await sleep(500);
    await page.screenshot(output, {
      clip: { x: 0, y: 0, width: 1200, height: 675, scale: 1 },
      fromSurface: true
    });
  } finally {
    page.close();
    await closeTarget(httpBase, target.id).catch(() => undefined);
  }
  return output;
}

function downloadFile(url, output) {
  return new Promise((resolve, reject) => {
    const client = /^https:/i.test(url) ? https : http;
    const request = client.get(url, {
      timeout: 20000,
      headers: {
        "User-Agent": "Mozilla/5.0 aimeGeo/1.0"
      }
    }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        downloadFile(new URL(response.headers.location, url).toString(), output).then(resolve, reject);
        return;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        reject(new Error(`下载图片失败: HTTP ${response.statusCode}`));
        return;
      }
      const file = fs.createWriteStream(output);
      response.pipe(file);
      file.on("finish", () => file.close(() => resolve(output)));
      file.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("下载图片超时")));
    request.on("error", reject);
  });
}

function guessImageExt(url) {
  const clean = String(url || "").split("?")[0].split("#")[0];
  const ext = path.extname(clean).toLowerCase();
  if ([".jpg", ".jpeg", ".png", ".webp", ".gif"].includes(ext)) return ext;
  return ".png";
}

function guessMimeType(file) {
  const ext = path.extname(String(file || "")).toLowerCase();
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".webp") return "image/webp";
  if (ext === ".gif") return "image/gif";
  return "image/png";
}

function sanitizeMultipartFilename(fileName) {
  return String(fileName || "image.png").replace(/[\r\n"]/g, "_");
}

function renderArticleCoverHTML(title, payload, index = 0) {
  // 优先使用 cover_meta 配置
  const coverMeta = payload && payload.cover_meta ? payload.cover_meta : null;

  let brand, displayTitle, subtitle, bottom;

  if (coverMeta) {
    brand = coverMeta.top ? String(coverMeta.top).trim() : 'aimeGeo';
    const mid1 = coverMeta.mid1 ? String(coverMeta.mid1).trim() : '';
    displayTitle = mid1 || title;
    subtitle = coverMeta.mid2 ? String(coverMeta.mid2).trim() : '';
    if (!subtitle) {
      subtitle = index > 0 ? '正文配图 · 流程拆解 · 关键要点' : '浏览器环境隔离 · 内容协作 · 自动化发布';
    }
    bottom = coverMeta.bottom ? String(coverMeta.bottom).trim() : '';
  } else {
    brand = firstNonEmpty(payload.cover_brand, 'aimeGeo');
    displayTitle = title;
    subtitle = firstNonEmpty(
      index > 0 ? payload.content_image_subtitle : '',
      payload.cover_subtitle,
      payload.summary,
      index > 0 ? '正文配图 · 流程拆解 · 关键要点' : '浏览器环境隔离 · 内容协作 · 自动化发布'
    );
    bottom = '';
  }

  const safeTitle = escapeHTML(splitTitle(displayTitle, 18).join('\n'));
  const safeBottom = bottom ? escapeHTML(bottom) : '';
  const bottomHtml = safeBottom ? `<div class="bottom">${safeBottom}</div>` : '';

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", Arial, sans-serif; background: #f7fafc; }
    .cover { width: 1200px; height: 675px; position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 30px 96px 50px; color: #11263f; background: linear-gradient(135deg, #f8fbff 0%, #e9f5f2 54%, #fff8ee 100%); text-align: center; }
    .brand { position: relative; z-index: 2; font-size: 14px; font-weight: 500; color: #0f766e; opacity: 0.6; margin-bottom: 8px; letter-spacing: 1px; }
    h1 { position: relative; z-index: 2; max-width: 1050px; margin: 0; font-size: 96px; line-height: 1.25; font-weight: 850; white-space: pre-line; letter-spacing: -0.5px; overflow-wrap: anywhere; text-shadow: 0 4px 20px rgba(0,0,0,0.08); }
    .subtitle { position: relative; z-index: 2; max-width: 850px; margin-top: 10px; color: #4b6279; font-size: 20px; line-height: 1.5; font-weight: 400; opacity: 0.75; }
    .line { position: relative; z-index: 2; width: 80px; height: 4px; margin-top: 18px; border-radius: 999px; background: #0f9f8e; }
    .bottom { position: absolute; bottom: 24px; left: 0; right: 0; z-index: 2; font-size: 15px; font-weight: 600; color: #4b6279; opacity: 0.7; letter-spacing: 1px; }
  </style>
</head>
<body>
  <main class="cover">
    <div class="brand">${escapeHTML(brand)}</div>
    <h1>${safeTitle}</h1>
    <div class="subtitle">${escapeHTML(subtitle)}</div>
    <div class="line"></div>
    ${bottomHtml}
  </main>
</body>
</html>`;
}

function splitTitle(title, maxLen) {
  const text = String(title || "").trim();
  if (text.length <= maxLen) return [text];
  const parts = [];
  let rest = text;
  while (rest.length > maxLen && parts.length < 3) {
    parts.push(rest.slice(0, maxLen));
    rest = rest.slice(maxLen);
  }
  if (rest) parts.push(rest);
  return parts;
}

module.exports = {ensureArticleImages, ensureArticleImageAssets, resolveImageSource, createArticleCover, downloadFile, guessImageExt, guessMimeType, sanitizeMultipartFilename, renderArticleCoverHTML, splitTitle};
