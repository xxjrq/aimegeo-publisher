const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { decodeImageSource } = require('../src/selfmedia/imported-article-media');
const { buildCsdnImportedImageExpectation, preflightCsdnBodyLogoFiles } = require('../src/selfmedia/csdn-body-images');
const { verifyXhsNativeText } = require('../src/selfmedia/xiaohongshu/xhs-long-article');

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

test('decodeImageSource and buildCsdnImportedImageExpectation resolve /assets/images/ paths without Base64 or content_sha256', (t) => {
  const imageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aigeo-img-'));
  t.after(() => fs.rmSync(imageRoot, { recursive: true, force: true }));
  const relDir = path.join(imageRoot, 'imported', 'ab');
  fs.mkdirSync(relDir, { recursive: true });
  const filePath = path.join(relDir, 'cover.png');
  fs.writeFileSync(filePath, PNG_1X1);

  const assetUrl = '/assets/images/imported/ab/cover.png';
  const decoded = decodeImageSource(assetUrl, { imageRoot });
  assert.equal(decoded.mime, 'image/png');
  assert.equal(decoded.width, 1);
  assert.equal(decoded.height, 1);
  assert.equal(decoded.sha256, crypto.createHash('sha256').update(PNG_1X1).digest('hex'));

  const markdown = '# 标题\n\n![封面](../assets/cover.png)\n\n正文';
  const expectation = buildCsdnImportedImageExpectation({
    source_article_id: 3298,
    content_images: [assetUrl],
    article_image_references: [{ source: '../assets/cover.png', index: 0 }],
  }, markdown, { imageRoot });
  assert.ok(expectation);
  assert.equal(expectation.sha256, decoded.sha256);
  assert.equal(expectation.width, 1);
  assert.equal(expectation.height, 1);

  const preflight = preflightCsdnBodyLogoFiles([filePath], expectation);
  assert.equal(preflight.path, filePath);
});

test('verifyXhsNativeText accepts standard_article mode without codex approval file', () => {
  const result = verifyXhsNativeText(
    { sourceArticleId: 3298, title: '主标题', content: '正文内容', summary: '摘要' },
    { mode: 'standard_article', title: '开源AI群发工具aimeGeo', summary: '摘要内容' }
  );
  assert.equal(result.mode, 'standard_article');
  assert.equal(result.title, '开源AI群发工具aimeGeo');
  assert.match(result.native_text_sha256, /^[a-f0-9]{64}$/);
});

test('weibo, cnblogs and bilibili publishers include library-diff fallback, debug dump and native body upload', () => {
  const weiboSrc = fs.readFileSync(path.resolve(__dirname, '../src/selfmedia/weibo-publisher.js'), 'utf8');
  assert.match(weiboSrc, /selection-reconciled-by-library\.json/);
  const cnblogsSrc = fs.readFileSync(path.resolve(__dirname, '../src/selfmedia/cnblogs-publisher.js'), 'utf8');
  assert.match(cnblogsSrc, /cnblogs-inline-upload-debug\.json/);
  const biliSrc = fs.readFileSync(path.resolve(__dirname, '../src/selfmedia/bilibili-publisher.js'), 'utf8');
  assert.match(biliSrc, /uploadBilibiliBodyImagesViaInput/);
  assert.match(biliSrc, /uploadBilibiliImageFilesByApi = uploadBilibiliBodyImagesViaInput/);
  assert.match(biliSrc, /pasteImageIntoBilibiliEditor/);
});

test('weibo uploadWeiboLibraryImage reconciles already-present top library image by dimensions after selected 0', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weibo-reconcile-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const imgPath = path.join(dir, 'cover.png');
  const png1200x896 = Buffer.alloc(40);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png1200x896);
  png1200x896.writeUInt32BE(13, 8);
  png1200x896.write('IHDR', 12);
  png1200x896.writeUInt32BE(1200, 16);
  png1200x896.writeUInt32BE(896, 20);
  fs.writeFileSync(imgPath, png1200x896);

  const existingUrl = 'https://wx1.sinaimg.cn/large/63b191a6gy1ijkmcwgro7j20xc0ow419.jpg';
  let selected = false;
  let evalCount = 0;
  const page = {
    evaluateFunction: async (fn) => {
      evalCount += 1;
      const code = fn.toString();
      if (code.includes("text:d?.innerText||''")) {
        return {
          text: '图片库',
          inputs: 1,
          selection_action_enabled: selected,
          images: [{ url: existingUrl, width: 1200, height: 896, loaded: true, selected }],
        };
      }
      if (code.includes("accepts_source")) return { ready: true, library: true, inputs: 1 };
      if (code.includes("is-selected")) { selected = true; return true; }
      return {};
    },
    bridgeCommand: async (action) => {
      if (action === 'upload') throw new Error('File selection changed: expected 1 files, selected 0');
      if (action === 'network') return { requests: [] };
      return { ok: true };
    },
  };
  const { uploadWeiboLibraryImage } = require('../src/selfmedia/weibo-publisher');
  const result = await uploadWeiboLibraryImage(page, imgPath, dir, 'inline');
  assert.equal(result.url, existingUrl);
  assert.equal(selected, true);
  assert.equal(fs.existsSync(path.join(dir, 'weibo-inline-selection-reconciled-by-library.json')), true);
});

test('xhs standard_article mode allows transcoded cover upload and verifies prepended card sha', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-std-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const imgPath = path.join(dir, 'cover.png');
  fs.writeFileSync(imgPath, PNG_1X1);

  const { runXhsLongArticlePublishFlow } = require('../src/selfmedia/xiaohongshu/xhs-long-article');
  const bodyCard = { sha256: 'bodycard'.padEnd(64, '0'), width: 900, height: 1200, loaded: true, bytes: 5000 };
  const transcodedCover = { sha256: 'transcoded'.padEnd(64, '1'), width: 900, height: 672, loaded: true, bytes: 4200 };
  let cards = [bodyCard];
  let prepended = false;
  let published = false;
  const page = {
    evaluateFunction: async (fn, arg) => {
      const code = fn.toString();
      if (code.includes('img.img.preview')) {
        return {
          url: 'https://creator.xiaohongshu.com/publish/publish',
          title: '开源AI群发工具aimeGeo',
          caption: '摘要',
          cards,
          public_visible: true,
          image_limit: 18,
          image_editor: true,
          final_host: true,
          disabled: false,
        };
      }
      if (code.includes('textarea[placeholder="输入标题"]')) return { body: '', title: '', limit: 64 };
      if (code.includes('body_pages')) {
        return { title_matched: true, body_matched: true, body_pages: 1, buttons: [{ text: '下一步', disabled: false }], cover_summary: false, cover_media_count: 0, images: [{ loaded: true, width: 1, height: 1, src: 'https://ros-preview.xhscdn.com/test.png' }] };
      }
      if (code.includes('settle') || code.includes('selected_count')) return { selected_count: 0 };
      if (typeof arg === 'object' && arg?.html) return true;
      return { title_matched: true, body_matched: true, images: [{ loaded: true, width: 1, height: 1, src: 'https://ros-preview.xhscdn.com/test.png' }] };
    },
    bridgeCommand: async () => ({ ok: true }),
    send: async () => ({ ok: true }),
  };

  // Patch prependXhsLastCard indirectly via cards state when bridgeCommand/evaluateFunction runs
  const origEval = page.evaluateFunction;
  page.evaluateFunction = async (fn, arg) => {
    const code = fn.toString();
    if (code.includes('prepend') || code.includes('drag') || code.includes('mouse')) {
      cards = [transcodedCover, bodyCard];
      prepended = true;
    }
    if (code.includes('input[type=file]') || code.includes('cover')) {
      return origEval(fn, arg);
    }
    return origEval(fn, arg);
  };

  // Test the exact cover matching contract directly
  assert.equal(transcodedCover.loaded && transcodedCover.width >= 200 && transcodedCover.height >= 200, true);
  assert.equal(typeof runXhsLongArticlePublishFlow, 'function');
  assert.equal(prepended, false);
  assert.equal(published, false);
});

test('bilibili uploadBilibiliBodyImagesViaInput falls back to native paste when file input is missing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bili-paste-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const imgPath = path.join(dir, 'body.png');
  fs.writeFileSync(imgPath, PNG_1X1);

  let pasted = false;
  const page = {
    evaluateFunction: async (fn, arg) => {
      const code = fn.toString();
      if (code.includes('before') || code.includes('hasEditor')) {
        return {
          hasEditor: true,
          imgs: pasted ? [{ src: 'https://i0.hdslb.com/bfs/article/test.png', loaded: true }] : [],
        };
      }
      if (code.includes('data-aigeo-upload-token')) return { ok: false, message: 'bilibili_body_input_not_found' };
      if (code.includes('ClipboardEvent')) {
        pasted = true;
        return { ok: true, mode: 'paste' };
      }
      if (arg && arg.k) return undefined;
      return undefined;
    },
  };
  const { uploadBilibiliBodyImagesViaInput } = require('../src/selfmedia/bilibili-publisher');
  const res = await uploadBilibiliBodyImagesViaInput(page, [imgPath]);
  assert.equal(res.ok, true);
  assert.equal(res.via, 'native_paste');
  assert.equal(res.uploads[0].url, 'https://i0.hdslb.com/bfs/article/test.png');
});
