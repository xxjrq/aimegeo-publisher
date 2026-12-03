'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ADAPTER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function normalizeAdapterId(value) {
  return String(value || '').trim().toLowerCase();
}

function splitDirList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.flatMap((item) => splitDirList(item));
  }
  const text = String(raw).trim();
  if (!text) return [];
  const parts = text.includes(path.delimiter) && !text.startsWith('http')
    ? text.split(path.delimiter)
    : text.split(',');
  return parts.map((item) => item.trim()).filter(Boolean);
}

function getAdapterDirs(options = {}) {
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const candidates = [
    ...splitDirList(options.adapterDirs),
    ...splitDirList(process.env.AIGEO_ADAPTERS_DIR),
    path.resolve(cwd, '.aimegeo', 'adapters'),
    path.join(os.homedir(), '.aimegeo', 'adapters'),
    path.resolve(__dirname, '..', 'adapters')
  ];
  const seen = new Set();
  const dirs = [];
  for (const dir of candidates) {
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    dirs.push(resolved);
  }
  return dirs;
}

function validateAdapter(mod, filePath, source = 'custom') {
  if (!mod || typeof mod !== 'object') {
    throw new Error(`适配器模块必须导出对象: ${filePath}`);
  }
  const id = normalizeAdapterId(mod.id);
  if (!ADAPTER_ID_RE.test(id)) {
    throw new Error(`适配器 id 不合法（仅支持小写字母、数字、-、_，长度 1~64）: ${mod.id || '(empty)'}`);
  }
  const entryUrl = String(mod.entryUrl || '').trim();
  if (!/^https?:\/\/\S+$/i.test(entryUrl)) {
    throw new Error(`适配器 ${id} 的 entryUrl 必须以 http:// 或 https:// 开头`);
  }
  if (typeof mod.publish !== 'function') {
    throw new Error(`适配器 ${id} 必须导出 publish(ctx) 函数`);
  }
  const contentTypes = Array.isArray(mod.contentTypes) && mod.contentTypes.length
    ? mod.contentTypes.map((item) => String(item || '').trim().toLowerCase()).filter(Boolean)
    : ['article'];
  const aliases = Array.isArray(mod.aliases)
    ? mod.aliases.map((item) => normalizeAdapterId(item)).filter(Boolean)
    : [];

  return {
    id,
    name: String(mod.name || id).trim(),
    version: String(mod.version || '1.0.0').trim(),
    contentTypes,
    entryUrl,
    aliases,
    notes: String(mod.notes || '').trim(),
    hasInspectAccount: typeof mod.inspectAccount === 'function',
    filePath: path.resolve(filePath),
    source,
    module: mod
  };
}

function clearModuleCache(resolvedPath) {
  try {
    delete require.cache[resolvedPath];
  } catch {
    // ignore
  }
  try {
    const resolved = require.resolve(resolvedPath);
    delete require.cache[resolved];
  } catch {
    // ignore
  }
  try {
    const real = fs.realpathSync(resolvedPath);
    delete require.cache[real];
  } catch {
    // ignore
  }
}

function loadAdapterFile(filePath, source = 'explicit') {
  const resolved = path.resolve(String(filePath || ''));
  if (!resolved || !fs.existsSync(resolved)) {
    throw new Error(`适配器文件不存在: ${resolved || filePath}`);
  }
  clearModuleCache(resolved);
  const loaded = require(resolved);
  return validateAdapter(loaded, resolved, source);
}

function discoverAdapters(options = {}) {
  const dirs = getAdapterDirs(options);
  const adapters = [];
  const byId = new Map();
  const byAlias = new Map();
  const errors = [];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      errors.push({ dir, message: error.message });
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
      if (!/\.(c?js)$/i.test(entry.name)) continue;

      const filePath = path.join(dir, entry.name);
      try {
        const adapter = loadAdapterFile(filePath, dir);
        if (byId.has(adapter.id)) {
          // 高优先级目录已注册同名适配器，跳过低优先级重复项
          continue;
        }
        byId.set(adapter.id, adapter);
        adapters.push(adapter);
        for (const alias of adapter.aliases) {
          if (!byAlias.has(alias)) {
            byAlias.set(alias, adapter);
          }
        }
      } catch (error) {
        errors.push({ dir, filePath, message: error.message });
      }
    }
  }

  return { adapters, byId, byAlias, dirs, errors };
}

function resolveAdapter(platform, options = {}) {
  if (options.adapterPath) {
    const explicitPath = String(options.adapterPath).trim();
    if (explicitPath) {
      return loadAdapterFile(explicitPath, 'explicit');
    }
  }
  const key = normalizeAdapterId(platform);
  if (!key) return null;
  const discovered = discoverAdapters(options);
  return discovered.byId.get(key) || discovered.byAlias.get(key) || null;
}

function buildAdapterTemplate({ id, name, entryUrl, contentTypes }) {
  const safeTypes = JSON.stringify(contentTypes && contentTypes.length ? contentTypes : ['article']);
  return `'use strict';

/**
 * 自定义平台发布适配器：${name} (${id})
 * 规范详见 aimegeo-publisher/ADAPTER-SPEC.md
 *
 * 调试步骤：
 *   1. aimegeo-publisher inspect-page --url "${entryUrl}" --json
 *   2. 编辑本文件中的选择器与表单填充逻辑
 *   3. aimegeo-publisher publish --platform ${id} --title "测试标题" --markdown-file ./article.md --dry-run --json
 */
module.exports = {
  id: ${JSON.stringify(id)},
  name: ${JSON.stringify(name)},
  version: '1.0.0',
  contentTypes: ${safeTypes},
  entryUrl: ${JSON.stringify(entryUrl)},
  aliases: [],
  notes: '由 aimegeo-publisher init-adapter 生成，可交由 AI 按 inspect-page 结果自动完善。',

  /**
   * 可选：只读检查当前浏览器账号登录态
   * @param {object} ctx
   */
  async inspectAccount(ctx) {
    const state = await ctx.page.evaluateFunction(() => ({
      url: location.href,
      title: document.title
    }));
    return {
      logged_in: !/login|signin|passport/i.test(String(state?.url || '')),
      account_name: '',
      url: state?.url || ctx.adapter.entryUrl
    };
  },

  /**
   * 必须：执行预检（dryRun=true）或真实发布（dryRun=false）
   * @param {object} ctx
   */
  async publish(ctx) {
    const { page, article, dryRun, evidenceDir, utils, markSubmitIntent, saveLesson } = ctx;
    await utils.sleep(1500);

    // 1. 填充标题与正文（请根据 inspect-page 输出替换为目标站真实选择器）
    const fillResult = await page.evaluateFunction((titleText, bodyText) => {
      const titleInput = document.querySelector('input[placeholder*="标题"], textarea[placeholder*="标题"], input[name*="title"]');
      if (titleInput) {
        titleInput.focus();
        titleInput.value = titleText;
        titleInput.dispatchEvent(new Event('input', { bubbles: true }));
        titleInput.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const editor = document.querySelector('[contenteditable="true"], .ProseMirror, textarea');
      if (editor) {
        editor.focus();
        if (editor.tagName === 'TEXTAREA') {
          editor.value = bodyText;
        } else {
          editor.innerText = bodyText;
        }
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return {
        hasTitleInput: Boolean(titleInput),
        hasEditor: Boolean(editor),
        url: location.href
      };
    }, article.title, article.content);

    await utils.captureEvidenceScreenshot(page, evidenceDir, '${id}-filled.png').catch(() => {});

    if (!fillResult?.hasTitleInput || !fillResult?.hasEditor) {
      return {
        success: false,
        status: 'failed',
        message: '未匹配到标题或正文编辑器选择器，请运行 inspect-page 更新适配器',
        evidenceDir
      };
    }

    // 2. --dry-run 预检在此安全返回，绝不触发真实对外投稿
    if (dryRun) {
      return {
        success: true,
        status: 'draft_ready',
        dry_run: true,
        message: '${name} 预检填充成功（--dry-run 未点击发布）',
        evidenceDir
      };
    }

    // 3. 正式投稿前必须先登记提交意图（防网络抖动重复发文）
    await markSubmitIntent();
    const clicked = await utils.clickVisibleText(page, ['发布', '发表', '提交', 'Publish']).catch(() => false);
    if (!clicked) {
      return {
        success: false,
        status: 'submission_unknown',
        submission_uncertain: true,
        no_resubmit: true,
        message: '${name} 未找到明确发布按钮，已锁定防重投',
        evidenceDir
      };
    }

    await utils.sleep(2500);
    await utils.captureEvidenceScreenshot(page, evidenceDir, '${id}-after-submit.png').catch(() => {});
    saveLesson('已通过自定义适配器完成提交流程', { category: 'publish_flow' });

    return {
      success: true,
      status: 'submitted',
      submit_count: 1,
      message: '${name} 已提交，公开状态待核验',
      evidenceDir
    };
  }
};
`;
}

function scaffoldAdapter(platform, options = {}) {
  const id = normalizeAdapterId(platform);
  if (!ADAPTER_ID_RE.test(id)) {
    throw new Error(`非法的平台标识 "${platform}"：仅支持小写字母、数字、连字符和下划线`);
  }
  const entryUrl = String(options.entryUrl || options.url || '').trim();
  if (!/^https?:\/\/\S+$/i.test(entryUrl)) {
    throw new Error('生成自定义适配器必须提供合法的编辑页地址 --url https://...');
  }
  const targetDir = options.dir
    ? path.resolve(options.dir)
    : path.join(os.homedir(), '.aimegeo', 'adapters');
  fs.mkdirSync(targetDir, { recursive: true });
  const filePath = path.join(targetDir, `${id}.js`);
  if (fs.existsSync(filePath) && !options.force) {
    throw new Error(`适配器文件已存在: ${filePath}（如需覆盖请加 --force）`);
  }
  const name = String(options.name || id).trim();
  const contentTypes = Array.isArray(options.contentTypes) && options.contentTypes.length
    ? options.contentTypes
    : ['article'];
  const content = buildAdapterTemplate({ id, name, entryUrl, contentTypes });
  fs.writeFileSync(filePath, content, 'utf8');
  return { id, name, entryUrl, contentTypes, filePath };
}

module.exports = {
  ADAPTER_ID_RE,
  normalizeAdapterId,
  getAdapterDirs,
  validateAdapter,
  loadAdapterFile,
  discoverAdapters,
  resolveAdapter,
  scaffoldAdapter
};
