'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BUILTIN_SOURCE_HINTS = {
  weibo: 'src/selfmedia/weibo-publisher.js',
  cnblogs: 'src/selfmedia/cnblogs-publisher.js',
  zhihu: 'src/selfmedia/zhihu-publisher.js',
  juejin: 'src/selfmedia/juejin-publisher.js',
  bilibili: 'src/selfmedia/bilibili-publisher.js',
  toutiao: 'src/selfmedia/toutiao-publisher.js',
  baijiahao: 'src/selfmedia/baijiahao-native.js',
  csdn: 'src/selfmedia/csdn-publisher.js',
  xiaohongshu: 'src/selfmedia/xiaohongshu/xiaohongshu-workflow.js',
  qiehao: 'src/selfmedia/qiehao-publisher.js',
  github: 'src/github-gist-publisher.js'
};

function safePlatformKey(platform) {
  return String(platform || 'unknown')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '_') || 'unknown';
}

function getLearningsDir(options = {}) {
  if (options.dir) return path.resolve(options.dir);
  if (process.env.AIGEO_LEARNINGS_DIR) return path.resolve(process.env.AIGEO_LEARNINGS_DIR);
  return path.join(os.homedir(), '.aimegeo', 'learnings');
}

function getLearningFilePath(platform, options = {}) {
  return path.join(getLearningsDir(options), `${safePlatformKey(platform)}.json`);
}

function emptyLearningRecord(platform) {
  return {
    platform: safePlatformKey(platform),
    updated_at: '',
    stats: {
      total_runs: 0,
      success_count: 0,
      failure_count: 0,
      uncertain_count: 0,
      dry_run_count: 0,
      last_status: '',
      last_success_at: '',
      last_duration_ms: 0
    },
    selectors: {},
    lessons: [],
    last_failure: null
  };
}

function readPlatformLearning(platform, options = {}) {
  const filePath = getLearningFilePath(platform, options);
  if (!fs.existsSync(filePath)) return emptyLearningRecord(platform);
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return {
      ...emptyLearningRecord(platform),
      ...parsed,
      stats: {
        ...emptyLearningRecord(platform).stats,
        ...(parsed?.stats || {})
      },
      selectors: { ...(parsed?.selectors || {}) },
      lessons: Array.isArray(parsed?.lessons) ? parsed.lessons : []
    };
  } catch {
    return emptyLearningRecord(platform);
  }
}

function writePlatformLearning(platform, record, options = {}) {
  const dir = getLearningsDir(options);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = getLearningFilePath(platform, options);
  const next = {
    ...record,
    platform: safePlatformKey(platform),
    updated_at: new Date().toISOString()
  };
  fs.writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function listPlatformLearnings(options = {}) {
  const dir = getLearningsDir(options);
  if (!fs.existsSync(dir)) return [];
  const items = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const platform = name.slice(0, -5);
    items.push(readPlatformLearning(platform, options));
  }
  return items.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

function recordLesson(platform, input = {}, options = {}) {
  const text = String(input.lesson || input.text || '').trim();
  const selectorKey = String(input.selectorKey || input.selector_key || '').trim();
  const selector = String(input.selector || '').trim();
  const selectorsMap = input.selectors && typeof input.selectors === 'object' ? input.selectors : null;
  if (!text && !selector && !selectorsMap) {
    throw new Error('缺少经验内容 (--lesson) 或选择器 (--selector)');
  }

  const current = readPlatformLearning(platform, options);
  if (selectorsMap) {
    for (const [k, v] of Object.entries(selectorsMap)) {
      if (String(k).trim() && String(v || '').trim()) {
        current.selectors[String(k).trim()] = String(v).trim();
      }
    }
  }
  if (selector) {
    current.selectors[selectorKey || 'last_verified'] = selector;
  }

  if (text) {
    const category = String(input.category || 'general').trim();
    const now = new Date().toISOString();
    const filtered = current.lessons.filter((item) => item.text !== text);
    filtered.unshift({
      text,
      category,
      ...(selector ? { selector } : {}),
      updated_at: now
    });
    current.lessons = filtered.slice(0, 50);
  }

  return writePlatformLearning(platform, current, options);
}

function collectEvidenceScreenshots(evidenceDir) {
  if (!evidenceDir || !fs.existsSync(evidenceDir)) return [];
  try {
    return fs.readdirSync(evidenceDir)
      .filter((name) => /\.(png|jpe?g|webp)$/i.test(name))
      .sort()
      .map((name) => path.join(evidenceDir, name));
  } catch {
    return [];
  }
}

function recordRunOutcome(platform, outcome = {}, options = {}) {
  try {
    const current = readPlatformLearning(platform, options);
    const stats = current.stats;
    const status = String(outcome.status || (outcome.success ? 'submitted' : 'failed')).trim();
    const isDryRun = outcome.dry_run === true;

    stats.total_runs += 1;
    stats.last_status = status;
    if (Number.isFinite(outcome.duration_ms)) {
      stats.last_duration_ms = Math.max(0, Math.round(outcome.duration_ms));
    }

    if (isDryRun) {
      stats.dry_run_count += 1;
    } else if (outcome.success === true || ['submitted', 'published', 'draft_saved', 'draft_only'].includes(status)) {
      stats.success_count += 1;
      stats.last_success_at = new Date().toISOString();
    } else if (['submission_unknown', 'submitted_unknown', 'readback_required'].includes(status)) {
      stats.uncertain_count += 1;
    } else {
      stats.failure_count += 1;
    }

    if (!isDryRun && outcome.success !== true && !['submitted', 'published', 'draft_saved', 'draft_only'].includes(status)) {
      const evidenceDir = outcome.evidenceDir || outcome.evidence_dir || '';
      current.last_failure = {
        at: new Date().toISOString(),
        status,
        code: String(outcome.code || outcome.failure_code || '').trim(),
        stage: String(outcome.stage || '').trim(),
        message: String(outcome.message || outcome.error || '').trim(),
        adapter_file: outcome.adapterFile || outcome.adapter_file || '',
        evidence_dir: evidenceDir,
        screenshots: collectEvidenceScreenshots(evidenceDir)
      };
    }

    return writePlatformLearning(platform, current, options);
  } catch {
    return null;
  }
}

function resolveSourceFile(platform, adapterFile) {
  if (adapterFile) return path.resolve(adapterFile);
  const key = safePlatformKey(platform);
  if (BUILTIN_SOURCE_HINTS[key]) {
    return path.resolve(__dirname, '..', BUILTIN_SOURCE_HINTS[key]);
  }
  return '';
}

function buildSelfHealingDiagnosis({ platform, result, error, adapterFile, evidenceDir, stage } = {}, options = {}) {
  const key = safePlatformKey(platform);
  const learning = readPlatformLearning(key, options);
  const resolvedEvidenceDir = evidenceDir || result?.evidenceDir || result?.evidence_dir || '';
  const screenshots = collectEvidenceScreenshots(resolvedEvidenceDir);
  const sourceFile = resolveSourceFile(key, adapterFile || result?.adapter_file);
  const status = String(result?.status || (error ? 'failed' : '')).trim();
  const message = String(error?.message || result?.message || result?.error || '').trim();
  const entryUrl = result?.entry_url || '';

  const nextSteps = [];
  if (status === 'submission_unknown' || result?.no_resubmit === true) {
    nextSteps.push('当前已发起过提交或结果未明，已自动锁定防重投；请先在平台创作后台核实是否已生成稿件，切勿直接重试提交。');
  } else if (status === 'daily_limit_reached') {
    nextSteps.push('平台今日发文额度已满（未提交），请更换同平台其他账号或次日再试。');
  } else if (status === 'needs_user_action') {
    nextSteps.push('平台要求本人登录、扫码或安全验证，请在浏览器完成人工处理后重新运行。');
  } else {
    if (screenshots.length) {
      nextSteps.push(`优先查看现场截图确认页面停留在哪一步：${screenshots[screenshots.length - 1]}`);
    }
    if (sourceFile) {
      nextSteps.push(`检查并更新平台适配器源码：${sourceFile}`);
    }
    if (entryUrl) {
      nextSteps.push(`运行页面探查查看最新 DOM：aimegeo-publisher inspect-page --url "${entryUrl}" --json`);
    }
    nextSteps.push(`修复后先跑预检：aimegeo-publisher publish --platform ${key} --title "测试" --markdown-file ./article.md --dry-run --json`);
    nextSteps.push(`跑通后沉淀经验：aimegeo-publisher learn --platform ${key} --lesson "一句话总结本次修复点"`);
  }

  return {
    platform: key,
    status,
    stage: stage || error?.publicationStage || result?.stage || '',
    message,
    source_file: sourceFile,
    evidence_dir: resolvedEvidenceDir,
    screenshots,
    known_selectors: learning.selectors,
    recent_lessons: learning.lessons.slice(0, 5),
    next_steps: nextSteps
  };
}

module.exports = {
  safePlatformKey,
  getLearningsDir,
  getLearningFilePath,
  readPlatformLearning,
  listPlatformLearnings,
  recordLesson,
  recordRunOutcome,
  collectEvidenceScreenshots,
  buildSelfHealingDiagnosis
};
