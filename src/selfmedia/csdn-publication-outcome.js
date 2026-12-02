// Runs in the existing editor. Read native controls, never article prose or
// membership advertising alone, to identify a platform daily-limit response.
function readCsdnPublicationOutcome() {
  const visible = node => {
    const box = node.getBoundingClientRect(), style = getComputedStyle(node);
    return box.width > 0 && box.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  };
  const messages = [...document.querySelectorAll('body *')].filter(node => {
    if (!visible(node) || node.closest('textarea,input,[contenteditable="true"],.CodeMirror,.cm-editor,.markdown_views,.markdown-body,article')) return false;
    const text = (node.innerText || '').trim();
    return text.length > 0 && text.length < 180 && ![...node.children].some(child => (child.innerText || '').trim() === text)
      && /今日发文已达上限|当前已达发文上限|今日发文额度已用完|今天.*已达日发布上限/.test(text);
  }).map(node => (node.innerText || '').trim());
  return {url: location.href, title: document.title,
    editor_title: document.querySelector('.article-bar__title--input')?.value || '', native_messages: [...new Set(messages)]};
}

function csdnDailyLimitResult(state, expectedTitle, {submitCount, observedAt = new Date().toISOString()} = {}) {
  let url;
  try {url = new URL(state?.url);} catch {return null;}
  if (url.protocol !== 'https:' || !['editor.csdn.net', 'mp.csdn.net'].includes(url.hostname)
    || String(state.editor_title || '').trim() !== String(expectedTitle || '').trim()
    || ![0, 1].includes(submitCount) || !Number.isFinite(Date.parse(observedAt))) return null;
  const message = (Array.isArray(state.native_messages) ? state.native_messages : [])
    .find(value => typeof value === 'string' && /今日发文已达上限|当前已达发文上限|今日发文额度已用完|今天.*已达日发布上限/.test(value));
  if (!message) return null;
  const nextDay = new Date(Date.parse(observedAt) + 8 * 3600000);
  nextDay.setUTCHours(24, 0, 0, 0);
  const retryAfter = new Date(nextDay.getTime() - 8 * 3600000).toISOString();
  return {success: false, status: 'failed', publication_status: 'failed', accepted: false,
    submit_count: submitCount, submission_uncertain: false, no_resubmit: true, requires_user_action: false,
    failure_kind: 'platform_rejection', failure_code: 'native_daily_publish_limit', retry_after: retryAfter,
    native_rejection: {verified: true, platform: 'csdn', reason: 'daily_publish_limit', accepted: false,
      submission_uncertain: false, message: message.slice(0, 180), observed_at: observedAt, retry_after: retryAfter},
    message: 'CSDN 平台提示今日发文额度已用完，已停止；次日重新核验', publishURL: ''};
}

module.exports = {readCsdnPublicationOutcome, csdnDailyLimitResult};
