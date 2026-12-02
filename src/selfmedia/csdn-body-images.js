const fs = require('fs');
const crypto = require('crypto');
const os = require('node:os');
const path = require('node:path');
const attempted = new WeakMap();
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const {resolveImportedArticleImageAliases, decodeImageSource} = require('./imported-article-media');

function normalizeCsdnUploadedImageURL(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'i-blog.csdnimg.cn' || url.port || url.username || url.password || url.search
      || !/^\/direct\/[a-f0-9]{32}\.png$/i.test(url.pathname) || !['', '#pic_center'].includes(url.hash)) return '';
    url.hash = '';return url.href;
  } catch {return '';}
}

function csdnBodyLogoDimensions(expectation) {
  if (!['official-logo-v1', 'article-media-v1', 'imported-article-image-v1'].includes(expectation?.contract_version)) return {width: 512, height: 512};
  const width = ['article-media-v1', 'imported-article-image-v1'].includes(expectation.contract_version) ? expectation.width : expectation.logo_width;
  const height = ['article-media-v1', 'imported-article-image-v1'].includes(expectation.contract_version) ? expectation.height : expectation.logo_height;
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0 && value <= 4096)) {
    throw new Error('CSDN 通用官方Logo合同必须明确1至4096的原始PNG宽高');
  }
  return {width, height};
}

function preflightCsdnBodyLogoFiles(imagePaths, expectation) {
  const {width, height} = csdnBodyLogoDimensions(expectation);
  const articleImage = ['article-media-v1', 'imported-article-image-v1'].includes(expectation?.contract_version);
  const logoPaths = [];
  for (const file of new Set(imagePaths)) {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 6 * 1024 * 1024) continue;
    const bytes = fs.readFileSync(file);
    if (sha(bytes) !== expectation.sha256) continue;
    if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR'
      || bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) {
      throw new Error(articleImage ? `正文配图的PNG字节或原稿尺寸${width}×${height}不匹配，未开始上传` : `官方Logo原始PNG字节或合同尺寸${width}×${height}不匹配`);
    }
    logoPaths.push(file);
  }
  if (logoPaths.length !== 1) throw Object.assign(new Error(articleImage ? '正文配图与原稿记录不一致，未开始上传（未找到唯一匹配的本机图片）' : '缺少与合同SHA一致的唯一可验证本机官方Logo'),
    {code:'publication_local_asset_preflight_failed',phase:'local_asset_validation'});
  return {path: logoPaths[0], width, height};
}

function assertCsdnBodyUploadMapping(expectation, mapping) {
  const {width, height} = csdnBodyLogoDimensions(expectation);
  if (!mapping || mapping.source !== 'csdn_native_upload' || mapping.verified !== true || mapping.file_count !== 1
    || mapping.source_url !== expectation.source_url || mapping.source_sha256 !== expectation.sha256
    || (['article-media-v1', 'imported-article-image-v1'].includes(expectation.contract_version) && (mapping.role !== expectation.role
      || mapping.source_article_id !== expectation.source_article_id || mapping.body_sha256 !== expectation.body_sha256
      || (expectation.contract_version === 'article-media-v1' && mapping.manifest_sha256 !== expectation.manifest_sha256)))
    || mapping.natural_width !== width || mapping.natural_height !== height || mapping.complete !== true
    || !normalizeCsdnUploadedImageURL(mapping.native_url) || mapping.native_url !== normalizeCsdnUploadedImageURL(mapping.native_url)
    || !Number.isFinite(Date.parse(mapping.observed_at))) throw new Error('CSDN 正文图上传映射未与官方来源、哈希和原生图片绑定');
  return mapping;
}

function renderCsdnMappedMarkdown(markdown, expectation, mapping) {
  assertCsdnBodyUploadMapping(expectation, mapping);
  if (sha(String(markdown)) !== expectation.body_sha256) throw new Error('CSDN 映射前原稿哈希变化，停止投稿');
  if (expectation.insert_at_start === true) {
    if (expectation.contract_version !== 'official-logo-v1') throw new Error('CSDN 正文Logo前置缺少明确的通用官方图合同');
    let fence = '';
    for (const line of String(markdown).split('\n')) {
      const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
      if (marker) {if (!fence) fence = marker[1][0];else if (marker[1][0] === fence) fence = '';continue;}
      if (!fence && /!\[|<img\b/i.test(line)) throw new Error('CSDN 正文Logo前置仅允许原稿无图片');
    }
    // Only this in-memory platform rendering changes. The saved source and its
    // quality/body hash retain their exact original UTF-8 bytes and final newline.
    return `![项目官方Logo](${mapping.native_url})\n\n${String(markdown)}`;
  }
  let count = 0, fence = '';
  const rendered = String(markdown).split('\n').map(line => {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (marker) {if (!fence) fence = marker[1][0];else if (marker[1][0] === fence) fence = '';return line;}
    if (fence) return line;
    return line.replace(/!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:[ \t]+["'][^\n]*?["'])?[ \t]*\)/g, (image, angleURL, plainURL) => {
      if ((angleURL || plainURL) !== expectation.source_url) return image;
      const offset = image.indexOf(angleURL || plainURL, image.indexOf('](') + 2);
      count++;return image.slice(0, offset) + mapping.native_url + image.slice(offset + (angleURL || plainURL).length);
    });
  }).join('\n');
  if (count !== 1) throw new Error('CSDN 正文官方图片映射须唯一，停止投稿');
  return rendered;
}

async function readCsdnBodyUploadState(page) {
  return page.evaluateFunction(() => {
    const roots = document.querySelectorAll('.layout__panel--preview .preview__inner-2.markdown_views');
    const editors = document.querySelectorAll('.editor__inner.markdown-highlighting, .editor__inner');
    const text = String(editors.length === 1 ? editors[0].textContent : '');
    return {preview_found: roots.length === 1, editor_found: editors.length === 1,markdown_empty:!text.trim(),
      markdown_urls: [...text.matchAll(/!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:[ \t]+["'][^\n]*?["'])?[ \t]*\)/g)]
        .slice(0, 20).map(match => (match[1] || match[2]).slice(0, 2048)),
      images: roots.length === 1 ? [...roots[0].querySelectorAll('img')].slice(0, 20).map(img => ({
        src: String(img.getAttribute('src') || '').slice(0, 2048), current_src: String(img.currentSrc || '').slice(0, 2048),
        complete: img.complete === true, natural_width: Number(img.naturalWidth) || 0, natural_height: Number(img.naturalHeight) || 0
      })) : []};
  });
}

function addedImageURL(before, after, field) {
  const urls = state => field === 'markdown' ? state.markdown_urls : state.images.map(img => img.current_src || img.src);
  const counts = values => {
    const result = new Map();for (const value of values) {
      const key = normalizeCsdnUploadedImageURL(value) || value;
      result.set(key, (result.get(key) || 0) + 1);
    }return result;
  };
  const oldCounts = counts(urls(before)), newCounts = counts(urls(after));
  const changes = [...new Set([...oldCounts.keys(), ...newCounts.keys()])]
    .map(url => ({url, count: (newCounts.get(url) || 0) - (oldCounts.get(url) || 0)})).filter(item => item.count !== 0);
  if (!changes.length) return '';
  if (changes.length !== 1 || changes[0].count !== 1 || !normalizeCsdnUploadedImageURL(changes[0].url)) {
    throw new Error('CSDN 本次上传的正文图变化不唯一，停止投稿');
  }
  return changes[0].url;
}

async function prepareCsdnArticleImageScratch(page, {sleep}) {
  const text = '本次文章配图准备。\n\n', directory = fs.mkdtempSync(path.join(os.tmpdir(),'aigeo-csdn-image-'));
  const filename = path.join(directory,'article-image-prepare.md');
  fs.writeFileSync(filename,text,{mode:0o600});
  try {
    const inputReady = await page.evaluateFunction(() => {
      const inputs = document.querySelectorAll('#import-markdown-file-input');
      return inputs.length === 1 && inputs[0].type === 'file' && /\.md/.test(inputs[0].accept || '');
    });
    if (!inputReady) throw new Error('CSDN 配图准备缺少唯一原生Markdown导入控件');
    let consumed;
    try {await page.uploadFiles([filename],'#import-markdown-file-input');}
    catch (error) {
      if (!/File selection changed: expected 1 files, selected 0$/.test(error.message || '')) throw error;
      consumed = error;
    }
    for (let index=0;index<20;index++) {
      page.abortSignal?.throwIfAborted();
      const ready = await page.evaluateFunction(expected => {
        const editors = document.querySelectorAll('.editor__inner'), previews = document.querySelectorAll('.layout__panel--preview .preview__inner-2.markdown_views');
        return editors.length === 1 && previews.length === 1 && editors[0].textContent.trim() === expected.trim()
          && previews[0].textContent.trim() === expected.trim() && previews[0].querySelectorAll('img').length === 0;
      },text);
      if (ready) return {via:'csdn_native_markdown_import',scratch_sha256:sha(text),file_input_reset:Boolean(consumed)};
      await sleep(200);
    }
    if (consumed) throw consumed;
    throw new Error('CSDN 原生配图准备正文回读不一致');
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
}

async function uploadCsdnBodyLogoOnce(page, imagePaths, expectation, {sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), onImageEvent = async () => {},retainedMapping} = {}) {
  if(retainedMapping){
    preflightCsdnBodyLogoFiles(imagePaths,expectation);assertCsdnBodyUploadMapping(expectation,retainedMapping);
    const state=await readCsdnBodyUploadState(page),url=retainedMapping.native_url;
    const emptyRestored=retainedMapping.restored_empty_original===true&&state.markdown_empty&&state.markdown_urls.length===0&&state.images.length===0;
    if(!state.editor_found||!state.preview_found||!emptyRestored&&(state.markdown_urls.length!==1||normalizeCsdnUploadedImageURL(state.markdown_urls[0])!==url||state.images.length!==1||normalizeCsdnUploadedImageURL(state.images[0].current_src||state.images[0].src)!==url||!state.images[0].complete||state.images[0].natural_width!==retainedMapping.natural_width||state.images[0].natural_height!==retainedMapping.natural_height))throw Error('CSDN 原已上传正文图回读变化，禁止重传');
    await onImageEvent({phase:'retained_original_upload_reused',native_url:url,source_sha256:retainedMapping.source_sha256});return retainedMapping;
  }
  const key = ['article-media-v1', 'imported-article-image-v1'].includes(expectation.contract_version) ? expectation.sha256 : 'official-logo';
  const attempts = attempted.get(page) || new Set();
  if (attempts.has(key) || attempts.has('official-logo') || key === 'official-logo' && attempts.size) throw new Error('CSDN 本任务已尝试上传正文图片，禁止重复上传');
  attempts.add(key);attempted.set(page, attempts);
  const {path: logoPath, width, height} = preflightCsdnBodyLogoFiles(imagePaths, expectation);
  page.abortSignal?.throwIfAborted();
  if (['article-media-v1', 'imported-article-image-v1'].includes(expectation.contract_version)) {
    const prepared = await prepareCsdnArticleImageScratch(page,{sleep});
    await onImageEvent({phase:'scratch_import_verified',...prepared});
  }
  const before = await readCsdnBodyUploadState(page);
  if (!before.editor_found || !before.preview_found) throw new Error('CSDN 正文图片上传前未确认唯一原生编辑区');
  const trigger = await page.evaluateFunction(allowExisting => {
    if (document.querySelector('.uploadPicture input[type="file"]')) return allowExisting ? {clicked: true, existing: true} : null;
    const buttons = [...document.querySelectorAll('button[data-title^="图片"]')].filter(button => {
      const rect = button.getBoundingClientRect(), style = getComputedStyle(button);
      return !button.disabled && button.getAttribute('aria-disabled') !== 'true'
        && rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    });
    if (buttons.length !== 1) return null;
    buttons[0].scrollIntoView({block: 'center'});const rect = buttons[0].getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (!hit || !buttons[0].contains(hit)) return null;
    buttons[0].click();return {clicked: true};
  }, ['article-media-v1', 'imported-article-image-v1'].includes(expectation.contract_version));
  if (!trigger?.clicked) throw new Error('CSDN 未确认唯一原生图片工具按钮，停止上传');
  const token = `csdn-body-${crypto.randomBytes(8).toString('hex')}`;
  let selector;
  for (let i = 0; i < 10 && !selector; i++) {
    page.abortSignal?.throwIfAborted();
    selector = await page.evaluateFunction(marker => {
      const inputs = [...document.querySelectorAll('.uploadPicture input[type="file"]')].filter(input =>
        !input.disabled && /image\/png/.test(input.accept || ''));
      if (inputs.length > 1) throw new Error('CSDN 原生图片文件控件不唯一');
      if (!inputs.length) return '';
      inputs[0].setAttribute('data-aigeo-body-logo', marker);
      return `.uploadPicture input[type="file"][data-aigeo-body-logo="${marker}"]`;
    }, token);
    if (!selector) await sleep(300);
  }
  if (!selector) throw new Error('CSDN 原生图片面板未就绪，停止上传');
  page.abortSignal?.throwIfAborted();
  await onImageEvent({phase:'native_file_selection_intent',source_sha256:expectation.sha256});
  const uploaded = await page.uploadFiles([logoPath], selector);
  await onImageEvent({phase:'native_file_selection_returned',file_count:uploaded?.fileCount ?? null});
  if (uploaded?.fileCount !== 1) throw new Error('CSDN 正文图未确认只选择一个文件，停止投稿');
  for (let i = 0; i < 20; i++) {
    page.abortSignal?.throwIfAborted();
    const after = await readCsdnBodyUploadState(page);
    if (!after.editor_found || !after.preview_found) throw new Error('CSDN 上传后正文编辑区丢失，停止投稿');
    const markdownURL = addedImageURL(before, after, 'markdown');
    const previewURL = addedImageURL(before, after, 'preview');
    if (markdownURL && previewURL && markdownURL !== previewURL) throw new Error('CSDN 上传图片与正文URL不匹配');
    if (markdownURL && previewURL) {
      const matches = after.images.filter(img => normalizeCsdnUploadedImageURL(img.current_src || img.src) === markdownURL);
      if (matches.some(img => img.complete && (img.natural_width !== width || img.natural_height !== height))) {
        throw new Error(`CSDN 本次原生上传图片尺寸不为合同原始尺寸${width}×${height}`);
      }
      if (matches.length && matches.every(img => img.complete && img.natural_width === width && img.natural_height === height)) {
        return assertCsdnBodyUploadMapping(expectation, {source: 'csdn_native_upload', verified: true, file_count: 1,
          source_url: expectation.source_url, source_sha256: expectation.sha256, native_url: markdownURL,
          ...(['article-media-v1', 'imported-article-image-v1'].includes(expectation.contract_version) ? {role: expectation.role, source_article_id: expectation.source_article_id,
            body_sha256: expectation.body_sha256, ...(expectation.contract_version === 'article-media-v1' ? {manifest_sha256: expectation.manifest_sha256} : {})} : {}),
          observed_at: new Date().toISOString(), complete: true, natural_width: width, natural_height: height});
      }
    }
    await sleep(500);
  }
  throw new Error('CSDN 本次正文图片上传未获得唯一、完整加载的原生图片证据');
}

function assertNoMarkdownImages(markdown) {
  let fence = '';
  for (const line of String(markdown).split('\n')) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (marker) {if (!fence) fence = marker[1][0];else if (marker[1][0] === fence) fence = '';continue;}
    if (!fence && /!\[|<img\b/i.test(line)) throw new Error('CSDN 两图合同仅允许无图片的审定原稿');
  }
}

/** Existing imported drafts keep their one Markdown image at its original
 * position. Bind the saved reference and inline asset before any native write;
 * uploading and URL replacement never mutate the source record. */
function buildCsdnImportedImageExpectation(payload, markdown, options = {}) {
  if (payload?.imported_article?.schema_version === 1) {
    const resolved = resolveImportedArticleImageAliases(payload, String(markdown));
    if (!resolved.markdown_images.length && !resolved.references.length) return null;
    if (resolved.markdown_images.length !== 1 || resolved.references.length !== 1 || resolved.images.length !== 1) {
      throw new Error('CSDN 导入稿单张正文图片、原稿SHA或保存资产不一致');
    }
    const image = resolved.images[0], reference = resolved.references[0];
    return {contract_version: 'imported-article-image-v1', source_article_id: payload.source_article_id,
      body_sha256: resolved.body_sha256, role: 'inline', source_asset_role: image.asset.role,
      source_url: reference.source, sha256: image.sha256, width: image.width, height: image.height,
      logo_width: image.width, logo_height: image.height};
  }
  const decodeSource = value => {try {return decodeURIComponent(value);} catch {return '';}};
  const rawReferences = payload.article_image_references;
  const uniqueLiteralReferences = Array.isArray(rawReferences)
    && new Set(rawReferences.map(reference => `${reference?.index}:${reference?.source}`)).size === rawReferences.length;
  const references = uniqueLiteralReferences ? [...new Map(rawReferences.map(reference => [
    `${reference?.index}:${decodeSource(reference?.source || '')}`, reference
  ])).values()] : rawReferences;
  const imagePattern = /!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:[ \t]+["'][^\n]*?["'])?[ \t]*\)/g;
  const images = [];let fence = '', unsupported = false;
  for (const line of String(markdown).split(/\r?\n/)) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (marker) {if (!fence) fence = marker[1][0];else if (marker[1][0] === fence) fence = '';continue;}
    if (fence) continue;
    const remainder = line.replace(imagePattern, (_image, angle, plain) => {images.push(angle || plain);return '';});
    if (/!\[|<img\b/i.test(remainder)) unsupported = true;
  }
  const hasRelative = images.some(source => /^(?:\.\.?\/)/.test(source));
  if (!hasRelative && (!Array.isArray(references) || references.length === 0)) return null;
  if (!payload.content_sha256 && !unsupported && Array.isArray(references) && references.length === 1 && images.length === 1) {
    const ref = references[0];
    const sourceEntry = Array.isArray(payload.content_images) ? payload.content_images[ref?.index] : '';
    if (typeof sourceEntry === 'string' && sourceEntry.startsWith('/assets/images/')) {
      const decoded = decodeImageSource(sourceEntry, { imageRoot: options.imageRoot });
      if ([decoded.width, decoded.height].every(value => Number.isSafeInteger(value) && value > 0 && value <= 4096)) {
        return {
          contract_version: 'imported-article-image-v1',
          source_article_id: Number(payload.source_article_id) || 0,
          body_sha256: sha(String(markdown)),
          role: 'inline',
          source_asset_role: 'cover',
          source_url: images[0],
          sha256: decoded.sha256,
          width: decoded.width,
          height: decoded.height,
          logo_width: decoded.width,
          logo_height: decoded.height,
        };
      }
    }
  }
  const assets = Array.isArray(payload.image_assets) ? payload.image_assets.filter(asset => asset?.role === 'inline') : [];
  const reference = references?.[0], asset = assets[0], source = reference?.source;
  const decodedSource = typeof source === 'string' ? decodeSource(source) : '';
  const sourcePath = decodedSource.replace(/^(?:\.\.?\/)+/, '');
  const original = payload.publication_media_normalization?.original_assets?.filter(item => item?.role === 'inline');
  const normalizedAsset = payload.publication_media_normalization?.revision === 'existing-assets-png-v1'
    && asset?.source?.kind === 'lossless_format_conversion' && asset.source.original_path === sourcePath
    && original?.length === 1 && original[0].path === sourcePath && original[0].sha256 === asset.source.original_sha256
    && original[0].width === asset.width && original[0].height === asset.height;
  if (!Number.isSafeInteger(payload.source_article_id) || payload.source_article_id <= 0
    || !/^[a-f0-9]{64}$/.test(payload.content_sha256 || '') || sha(String(markdown)) !== payload.content_sha256
    || !Array.isArray(references) || references.length !== 1 || !Number.isSafeInteger(reference.index) || reference.index < 0
    || !hasRelative || images.length !== 1 || decodeSource(images[0]) !== decodedSource || unsupported
    || !/^(?:\.\.?\/)+[^?#\\%\s]+\.png$/i.test(decodedSource)
    || path.posix.normalize(sourcePath) !== sourcePath || assets.length !== 1 || asset.path !== sourcePath && !normalizedAsset
    || !/^[a-f0-9]{64}$/.test(asset.sha256 || '')
    || ![asset.width, asset.height].every(value => Number.isSafeInteger(value) && value > 0 && value <= 4096)) {
    throw new Error('CSDN 导入稿单张正文图片、原稿SHA或保存资产不一致');
  }
  return {contract_version: 'imported-article-image-v1', source_article_id: payload.source_article_id,
    body_sha256: payload.content_sha256, role: 'inline', source_url: images[0], sha256: asset.sha256,
    width: asset.width, height: asset.height, logo_width: asset.width, logo_height: asset.height};
}

function buildCsdnArticleMediaExpectation(payload, markdown) {
  const contract = payload.production_contract;
  const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (contract?.version !== 'article-media-v1' || !Number.isSafeInteger(contract.source_article_id) || contract.source_article_id <= 0
    || Number(payload.source_article_id) !== contract.source_article_id || !validHash(contract.body_sha256)
    || sha(String(markdown)) !== contract.body_sha256 || !validHash(contract.manifest_sha256)
    || !Array.isArray(contract.images) || contract.images.length !== 2 || !Array.isArray(payload.image_assets)) {
    throw new Error('CSDN 正文配图生产合同与文章或正文哈希不一致');
  }
  const images = contract.images.map((image, index) => {
    const role = index === 0 ? 'cover' : 'body_card', insertAt = index === 0 ? 'start' : 'end';
    const assets = payload.image_assets.filter(asset => asset?.role === role);
    if (image.role !== role || image.insert_at !== insertAt || !validHash(image.sha256)
      || ![image.width, image.height].every(value => Number.isSafeInteger(value) && value > 0 && value <= 4096)
      || assets.length !== 1 || assets[0].sha256 !== image.sha256 || (assets[0].width !== undefined && assets[0].width !== image.width) || (assets[0].height !== undefined && assets[0].height !== image.height)) {
      throw new Error('CSDN 正文配图资产与生产合同不一致');
    }
    return {role, sha256: image.sha256, width: image.width, height: image.height, insert_at: insertAt};
  });
  if (images[0].sha256 === images[1].sha256) throw new Error('CSDN 封面与正文配图不得重复');
  assertNoMarkdownImages(markdown);
  return {contract_version: 'article-media-v1', source_article_id: contract.source_article_id,
    body_sha256: contract.body_sha256, manifest_sha256: contract.manifest_sha256, images};
}

function articleImageExpectation(expectation, image) {
  return {...image, contract_version: 'article-media-v1', source_article_id: expectation.source_article_id,
    body_sha256: expectation.body_sha256, manifest_sha256: expectation.manifest_sha256};
}

function preflightCsdnArticleMediaFiles(imagePaths, expectation) {
  return expectation.images.map(image => ({...image,
    ...preflightCsdnBodyLogoFiles(imagePaths, articleImageExpectation(expectation, image))}));
}

async function uploadCsdnArticleMediaOnce(page, imagePaths, expectation, options = {}) {
  // Validate the complete pair before the first native upload, including the
  // second file, so an invalid body card never leaves a partial selection.
  preflightCsdnArticleMediaFiles(imagePaths, expectation);
  const mappings = [];
  for (const [index,image] of expectation.images.entries()) {
    const emit = event => options.onImageEvent?.({at:new Date().toISOString(),index,role:image.role,
      source_article_id:expectation.source_article_id,body_sha256:expectation.body_sha256,manifest_sha256:expectation.manifest_sha256,
      source_sha256:image.sha256,...event});
    await emit({phase:'image_attempt_intent'});
    try {
      const mapping = await uploadCsdnBodyLogoOnce(page,imagePaths,articleImageExpectation(expectation,image),{...options,onImageEvent:emit});
      if (mappings.some(existing => existing.native_url === mapping.native_url)) throw new Error('CSDN 两张正文配图返回相同原生URL，停止投稿');
      mappings.push(mapping);
      await emit({phase:'native_mapping_verified',mapping});
    } catch (error) {
      await emit({phase:'image_attempt_failed',message:String(error.message || error),completed_image_count:mappings.length});
      throw error;
    }
  }
  return mappings;
}

function renderCsdnArticleMediaMarkdown(markdown, expectation, mappings) {
  if (sha(String(markdown)) !== expectation.body_sha256) throw new Error('CSDN 映射前原稿哈希变化，停止投稿');
  assertNoMarkdownImages(markdown);
  if (!Array.isArray(mappings) || mappings.length !== 2) throw new Error('CSDN 正文配图上传映射不完整');
  expectation.images.forEach((image, index) => assertCsdnBodyUploadMapping(articleImageExpectation(expectation, image), mappings[index]));
  if (mappings[0].native_url === mappings[1].native_url) throw new Error('CSDN 正文配图上传映射重复');
  return `![文章封面](${mappings[0].native_url})\n\n${String(markdown)}${String(markdown).endsWith('\n') ? '' : '\n'}\n![正文配图](${mappings[1].native_url})\n`;
}

module.exports = {prepareCsdnArticleImageScratch,csdnBodyLogoDimensions, preflightCsdnBodyLogoFiles, normalizeCsdnUploadedImageURL, assertCsdnBodyUploadMapping, renderCsdnMappedMarkdown, uploadCsdnBodyLogoOnce,
  buildCsdnImportedImageExpectation, buildCsdnArticleMediaExpectation, preflightCsdnArticleMediaFiles, uploadCsdnArticleMediaOnce, renderCsdnArticleMediaMarkdown};
