'use strict';

// Observability never owns or retries a platform action. Only stable business
// identifiers and short outcome fields cross this boundary.
function publicationFields(job = {}, extra = {}) {
  const p = job.payload || {};
  const source = {user_id: job.user_id, task_id: job.record_id, job_id: job.lease_job_id || job.id,
    source_article_id: p.source_article_id, account_id: p.publish_account_id, platform: p.platform || job.platform, ...extra};
  const result = {};
  for (const key of ['user_id', 'task_id', 'job_id', 'source_article_id', 'account_id', 'platform', 'status', 'success',
    'count', 'duration_ms', 'attempt', 'no_resubmit', 'submission_uncertain', 'receipt_pending']) {
    const value = source[key];
    if (typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)
      || typeof value === 'string' && value.length <= 128) result[key] = value;
  }
  return result;
}

function createPublicationObserver(trace, job) {
  function event(name, fields = {}) {
    if (!trace?.event) return;
    try { Promise.resolve(trace.event(name, publicationFields(job, fields))).catch(() => {}); } catch {}
  }
  return {
    event,
    async run(name, action, fields = {}) {
      if (!trace?.run) return action();
      let promise;
      const once = () => promise ??= Promise.resolve().then(action);
      let timer;
      try {
        await Promise.race([Promise.resolve().then(() => trace.run(name, publicationFields(job, fields), async () => {
          const result = await once();
          return publicationFields(job, result && typeof result === 'object' ? result : {});
        }, {repeat_is_retry: false})), new Promise(resolve => {timer = setTimeout(resolve, 250);})]);
      } catch {} finally {clearTimeout(timer);}
      // The business promise, including its original error, is authoritative.
      // A broken sink before/after invoking once cannot discard or repeat it.
      return once();
    },
  };
}

module.exports = {createPublicationObserver, publicationFields};
