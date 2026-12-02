const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

async function fileHash(file, signal) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file, {signal})) hash.update(chunk);
  return hash.digest('hex');
}

function readVideoPublicationFields(payload = {}, platform) {
  const title = String(payload.article_title || payload.title || '').trim();
  const description = String(payload.video_description ?? payload.content_markdown ?? payload.content ?? '').trim();
  if (!title) throw new Error('视频标题不能为空');
  const limit = {douyin:30, weibo:30, xiaohongshu:20, youtube:100}[platform] || 80;
  if ([...title].length > limit) throw new Error(`当前平台视频标题不能超过 ${limit} 字`);
  if (payload.tags != null && !Array.isArray(payload.tags)) throw new Error('视频标签必须为文本数组');
  const tags = (payload.tags || []).map(tag => {
    if (typeof tag !== 'string') throw new Error('视频标签必须为文本');
    const value = tag.trim().replace(/^#+|#+$/g, '').trim();
    if (!value || /[#\r\n\u0000-\u001f\u007f]/.test(value) || [...value].length > 30) throw new Error('视频标签必须为不含井号或换行的1至30字文本');
    return value;
  });
  if (new Set(tags).size !== tags.length) throw new Error('视频标签不能重复');
  if (tags.length > (platform === 'douyin' ? 5 : 10)) throw new Error(platform === 'douyin' ? '抖音最多 5 个视频话题' : '视频标签不能超过10个');
  const cover = readCover(String(payload.video_cover_path || payload.cover_image || '').trim(), payload.cover_image);
  // 抖音不接受"缺字段静默放行"：竖封面、独立横封面、至少一个原生话题是硬门禁，
  // 不看 video_variant_platform 开关，避免从非标准入口建的任务跳过封面/话题就点发布。
  let landscapeCover = null;
  if (platform === 'douyin') {
    if (!cover) throw new Error('抖音视频缺少竖封面文件，已停止发布');
    landscapeCover = readCover(String(payload.video_landscape_cover_path || '').trim());
    if (!landscapeCover) throw new Error('抖音视频缺少独立的横封面文件，已停止发布');
    if (cover.path === landscapeCover.path) throw new Error('抖音视频的横竖封面不能是同一张图');
    if (landscapeCover.sha256 !== payload.video_landscape_cover_sha256) {
      throw new Error('抖音视频的横竖封面文件与任务快照不一致');
    }
    if (!tags.length) throw new Error('抖音视频必须至少带 1 个原生话题，已停止发布');
  }
  let category = payload.video_category ?? payload.native_options?.video_category ?? '';
  if (typeof category !== 'string' && (!Array.isArray(category) || category.some(value => typeof value !== 'string'))) throw new Error('视频分类必须为文本或分类路径');
  category = Array.isArray(category) ? category.map(value => value.trim()).filter(Boolean) : category.trim();
  if (Array.isArray(category) && !category.length) category = '';
  if (payload.ai_generated != null && typeof payload.ai_generated !== 'boolean') throw new Error('AI生成声明必须为布尔值');
  return {title, description, tags, cover, category, aiGenerated: payload.ai_generated, ...(landscapeCover ? {landscapeCover} : {})};
}

function readCover(coverPath, sourceImage) {
  if (coverPath) {
    if (!path.isAbsolute(coverPath)) throw new Error('视频封面必须为本机绝对路径');
    const stat = fs.statSync(coverPath);
    if (!stat.isFile() || stat.size < 24 || stat.size > 20 * 1024 * 1024) throw new Error('视频封面必须为有效图片文件，且不能超过20MB');
    const bytes = fs.readFileSync(coverPath);
    const png = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const webp = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    if (!png && !jpeg && !webp) throw new Error('视频封面内容必须为 PNG、JPEG 或 WebP 图片');
    const cover = {path: coverPath, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: stat.size};
    if (typeof sourceImage === 'string' && sourceImage.startsWith('data:')) {
      const encoded = sourceImage.match(/^data:image\/(?:png|jpe?g|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
      if (!encoded || encoded[1].length > 28 * 1024 * 1024
        || crypto.createHash('sha256').update(Buffer.from(encoded[1], 'base64')).digest('hex') !== cover.sha256) {
        throw new Error('本机视频封面与已保存的平台封面不一致，已停止上传');
      }
    }
    return cover;
  }
  return null;
}

async function videoPreparationBinding(job, platform, asset, fields, signal) {
  const payload = job.payload || {};
  const videoHash = await fileHash(asset.path, signal);
  if (payload.video_sha256 !== undefined && (!/^[a-f0-9]{64}$/.test(payload.video_sha256) || videoHash !== payload.video_sha256)) {
    throw new Error('本机视频与已保存的成品指纹不一致，已停止上传');
  }
  const recordId = Number(job.record_id || payload.publish_task_id || payload.record_id) || 0;
  const sourceId = Number(payload.source_article_id || payload.article_id) || 0;
  const accountId = Number(payload.publish_account_id || payload.account_id) || 0;
  const source = {platform, record_id: recordId, source_article_id: sourceId, publish_account_id: accountId,
    user_id: Number(job.user_id || payload.user_id) || 0, source_video_variant_sha256: String(payload.source_video_variant_sha256 || ''),
    title: fields.title, description: fields.description,
    tags: fields.tags, video_sha256: videoHash, video_size: asset.size,
    cover_sha256: fields.cover?.sha256 || '', category: fields.category, ai_generated: fields.aiGenerated ?? null,
    ...(fields.landscapeCover ? {landscape_cover_sha256: fields.landscapeCover.sha256} : {})};
  return {...source, sha256: crypto.createHash('sha256').update(JSON.stringify(source)).digest('hex')};
}

function assertVideoPreparationBinding(actual, expected) {
  if (!actual || !expected || actual.sha256 !== expected.sha256 || actual.record_id !== expected.record_id
    || actual.source_article_id !== expected.source_article_id || actual.publish_account_id !== expected.publish_account_id
    || !expected.record_id || !expected.source_article_id || !expected.publish_account_id) {
    throw new Error('视频准备记录与当前任务、原稿、账号或素材不一致，已停止恢复');
  }
}

function videoPreparationFile(evidenceDir, binding) {
  if (!binding.record_id || !binding.source_article_id || !binding.publish_account_id) return '';
  return path.join(path.dirname(evidenceDir), '.video-preparations', `${binding.user_id}-${binding.platform}-${binding.record_id}.json`);
}

function readVideoPreparation(file, binding) {
  if (!file || !fs.existsSync(file)) return null;
  const proof = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (proof.version !== 1 || !proof.nonce || !Number.isSafeInteger(proof.tab_id)) throw new Error('视频原生准备记录无效，保留原稿等待核验');
  assertVideoPreparationBinding(proof.binding, binding);
  return proof;
}

function saveVideoPreparation(file, proof) {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  const temporary = `${file}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(proof, null, 2)}\n`, {mode: 0o600, flag: 'wx'});
  fs.renameSync(temporary, file);
}

async function prepareNativeVideoFields(_page, _platform, fields, options = {}) {
  // 抖音必须走原生封面/话题执行器。没有横封面时不能落到下面的"通用放行"分支，
  // 否则会出现"一个封面、一个话题都没选就发布"的后门。
  if (_platform === 'douyin') {
    if (!fields.cover || !fields.landscapeCover) {
      return {ok: false, message: '抖音缺竖封面或独立横封面，保留原稿等待核验'};
    }
    return require('./douyin-video-native').prepareDouyinVideoNativeFields(_page, fields, options);
  }
  if (_platform === 'bilibili' && (fields.cover || fields.tags.length || fields.category || fields.aiGenerated !== undefined)) {
    return require('./bilibili-video-native').prepareBilibiliVideoNativeFields(_page, fields, options);
  }
  if (_platform === 'xiaohongshu' && (fields.cover || fields.tags.length || fields.aiGenerated !== undefined)) {
    return require('./xhs-video-native').prepareXhsVideoNativeFields(_page, fields, options);
  }
  if (fields.cover || fields.tags.length || fields.category || fields.aiGenerated === true) {
    return {ok: false, message: '视频已上传并保留原稿；需要核验平台封面、标签、分类与AI声明控件后继续原页处理'};
  }
  return {ok: true, evidence: {}};
}

async function verifyNativeVideoFields(page, platform, fields, proof) {
  if (platform === 'douyin') {
    if (!fields.cover || !fields.landscapeCover) return {ok: false, message: '抖音缺竖封面或独立横封面，保留原稿等待核验'};
    return require('./douyin-video-native').verifyDouyinVideoNativeFields(page, fields, proof);
  }
  if (platform === 'bilibili' && (fields.cover || fields.tags.length || fields.category || fields.aiGenerated !== undefined)) {
    return require('./bilibili-video-native').verifyBilibiliVideoNativeFields(page, fields, proof);
  }
  if (platform === 'xiaohongshu' && (fields.cover || fields.tags.length || fields.aiGenerated !== undefined)) {
    return require('./xhs-video-native').verifyXhsVideoNativeFields(page, fields, proof);
  }
  return {ok: true};
}

module.exports = {readVideoPublicationFields, videoPreparationBinding, assertVideoPreparationBinding,
  videoPreparationFile, readVideoPreparation, saveVideoPreparation, fileHash, prepareNativeVideoFields, verifyNativeVideoFields};
