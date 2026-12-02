const path = require('node:path');
const {createHash} = require('node:crypto');
function assertXhsFinalSubmissionMode(mode) {
  if (!['--execute', '--submit-reviewed'].includes(mode)) {
    throw Object.assign(new Error('xhs_stage_cannot_submit'), {code:'xhs_stage_cannot_submit'});
  }
}
function validateXhsPublicationRequest(body, {lease,article,userId} = {}) {
  const reject = message => {throw Object.assign(new Error(message),{code:'aimegeo_client_request_validation_rejected',phase:'client_request_validation',http_request_sent:false});};
  const p = body?.payload;
  if (!p || typeof p !== 'object' || Array.isArray(p)) reject('小红书长文合同不能为空');
      const text = p.xhs_native_text, cover = p.xhs_cover_image
      if (Object.keys(p).some(key => !['xhs_native_text','xhs_long_resume','xhs_cover_image','xhs_visual_review','xhs_stage_only'].includes(key))
        || !text || Object.keys(text).length !== 3 || Object.keys(text).some(key => !['title','summary','approvalPath'].includes(key))
        || typeof text.title !== 'string' || !text.title.trim() || [...text.title].length > 20 || /[\r\n]/.test(text.title)
        || typeof text.summary !== 'string' || [...text.summary].length > 1000 || !path.isAbsolute(text.approvalPath || '')
        || !cover || Object.keys(cover).length !== 4 || Object.keys(cover).some(key => !['path','sha256','width','height'].includes(key))
        || !path.isAbsolute(cover.path || '') || !/^[a-f0-9]{64}$/.test(cover.sha256 || '') || cover.width !== 1080 || cover.height !== 1440
        || p.xhs_stage_only !== true && p.xhs_stage_only !== false
        || !p.xhs_long_resume && p.xhs_stage_only !== true
        || !p.xhs_stage_only && !path.isAbsolute(p.xhs_visual_review || '')
        || p.xhs_visual_review !== undefined && !path.isAbsolute(p.xhs_visual_review || '')
        || p.xhs_long_resume !== undefined && !path.isAbsolute(p.xhs_long_resume || '')) reject('小红书长文仅允许审定短题、原摘要、竖封与绑定草稿证明')
  if (lease !== undefined) {
    const lp = lease?.payload || {};
    if (lease.user_id !== userId || lease.module_key !== 'publish.self_tasks' || lease.action !== 'publish'
      || lease.id !== body.lease_job_id || lease.status !== 'running' || lease.record_id !== body.record_id
      || lp.publish_account_id !== body.publish_account_id || body.id !== `geo-publication-job-${lease.id}`) reject('小红书长文与当前用户后台租约不一致');
      const p = body.payload, m = lp.xhs_media_binding, data = article?.payload || {}
      const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value)
        ? `[${value.map(canonical).join(',')}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
      const digest = value => createHash('sha256').update(value).digest('hex')
      const png = value => {
        if (typeof value !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(value)) reject('小红书正文素材不是正式原图')
        const bytes = Buffer.from(value.slice(value.indexOf(',') + 1),'base64')
        if (bytes.length < 24 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a') reject('小红书正文素材不是正式PNG')
        return {sha256:digest(bytes),width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)}
      }
      if (lp.platform !== 'xiaohongshu' || article?.id !== lp.source_article_id || article.user_id !== userId || article.module_key !== 'writing.articles'
        || Object.keys(p).some(key => canonical(lp[key]) !== canonical(p[key])) || !m || m.schema_version !== 1
        || m.source_article_id !== article.id || m.body_sha256 !== digest(data.content_markdown || '') || m.source_summary_sha256 !== digest(data.summary || '')
        || m.native_text_sha256 !== digest(canonical({title:p.xhs_native_text.title,summary:p.xhs_native_text.summary}))
        || !Array.isArray(data.content_images) || data.content_images.length !== 2
        || canonical(m.source_images) !== canonical(data.content_images.map(png)) || canonical(m.cover_source) !== canonical(png(data.portrait_image))
        || m.cover_source.sha256 !== p.xhs_cover_image.sha256 || m.cover_source.width !== 1080 || m.cover_source.height !== 1440) reject('小红书长文与正式租约、原稿或原图不一致')
  }
  return true;
}
module.exports = {validateXhsPublicationRequest, assertXhsFinalSubmissionMode};
