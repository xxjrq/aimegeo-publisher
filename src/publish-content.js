function rejectRemovedPlatform(...values) {
  if (values.some(value => /goofish|xianyu|闲鱼|咸鱼/i.test(String(value || '')))) {
    throw new Error('闲鱼商品发布流程已移除，请新建图文或视频发布任务');
  }
}
function normalizeContentType(payload = {}) {
  const value = String(payload.content_type ?? '').trim().toLowerCase() || 'article';
  if (!['article', 'video'].includes(value)) throw new Error('内容类型必须为图文或视频');
  for (const key of ['video_path', 'video_url']) {
    if (payload[key] != null && typeof payload[key] !== 'string') throw new Error('视频素材路径或地址必须是文本');
  }
  if (value === 'article' && (String(payload.video_path || '').trim() || String(payload.video_url || '').trim())) {
    throw new Error('图文内容不能携带视频素材，请在内容制作时选择正确类型');
  }
  return value;
}
function validateVideoSource(payload = {}) {
  const local = String(payload.video_path || '').trim();
  const remote = String(payload.video_url || '').trim();
  if (!local && !remote) throw new Error('视频任务缺少素材，请提供本机绝对路径或 HTTPS 视频地址');
  if (local && !require('path').isAbsolute(local)) throw new Error('视频文件必须使用本机绝对路径');
  if (remote) {
    let url;
    try { url = new URL(remote); } catch { throw new Error('视频地址无效'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('视频地址必须为 HTTPS，且不能携带账号密码或片段');
  }
  return { video_path: local, video_url: remote };
}
module.exports = { rejectRemovedPlatform, normalizeContentType, validateVideoSource };
