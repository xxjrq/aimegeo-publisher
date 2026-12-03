# aimegeo-publisher 自定义平台适配器开发规范（ADAPTER-SPEC）

`aimegeo-publisher` 支持通过**单文件 CommonJS 模块**接入任意图文、视频或内部 CMS 平台，无需修改发布内核或重新打包客户端。

## 1. 自动发现目录与优先级

运行 `publish`、`adapters`、`platforms` 或 `aimeGeo` 客户端时，系统按以下优先级扫描 `.js` / `.cjs` 文件（高优先级目录中的同名 `id` 会覆盖低优先级，以 `_` 或 `.` 开头的文件会被忽略）：

1. CLI 显式传入 `--adapter <file>` 或 `--adapters-dir <dir>`
2. 环境变量 `AIGEO_ADAPTERS_DIR`（多目录用 `:` 或 `,` 分隔）
3. 当前工作目录 `.aimegeo/adapters/`
4. 全局用户目录 `~/.aimegeo/adapters/`（`init-adapter` 默认写入位置）
5. 包内 `./adapters/`

> 每次解析适配器会自动清理 `require.cache`，AI 修改脚本后**无需重启客户端或服务**，下次运行立即生效。

## 2. 导出契约

```js
'use strict';

module.exports = {
  // 必填：唯一小写标识（^[a-z0-9][a-z0-9_-]{0,63}$）
  id: 'devto',
  // 可选：展示名称
  name: 'DEV Community',
  // 可选：版本与支持类型
  version: '1.0.0',
  contentTypes: ['article'],
  // 必填：默认打开的新建/编辑页 URL
  entryUrl: 'https://dev.to/new',
  // 可选：别名列表
  aliases: ['dev.to'],

  // 可选：账号登录态只读核验
  async inspectAccount(ctx) {
    const info = await ctx.page.evaluateFunction(() => ({
      url: location.href,
      title: document.title
    }));
    return { logged_in: !/enter|login/i.test(info.url), url: info.url };
  },

  // 必填：执行预检或正式发布
  async publish(ctx) {
    const { page, article, dryRun, evidenceDir, utils, markSubmitIntent, saveLesson } = ctx;
    // 1. 填充表单...
    if (dryRun) {
      return { success: true, status: 'draft_ready', dry_run: true, evidenceDir };
    }
    // 2. 点击最终发布前必须调用 markSubmitIntent() 锁定防重投边界
    await markSubmitIntent();
    // 3. 点击发布并等待回执...
    saveLesson('DEV Community 使用 Markdown 编辑器直接注入正文即可', { category: 'editor' });
    return { success: true, status: 'submitted', submit_count: 1, evidenceDir };
  }
};
```

## 3. `ctx` 上下文对象字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `ctx.page` | `EasyWebBridgePage \| CdpPage` | 当前在 EasyBR 环境中打开的浏览器标签页对象，支持 `evaluateFunction(fn, ...args)`、`screenshot(path)`、`uploadFiles(...)` 等 |
| `ctx.article` | `object` | `{ title, content, summary, tags, cover, images, videoPath, contentType }` |
| `ctx.dryRun` | `boolean` | 为 `true` 时**严禁触发真实投稿** |
| `ctx.deliveryGoal` | `'publish' \| 'save_draft'` | 交付目标 |
| `ctx.evidenceDir` | `string` | 本次运行证据与截图存放目录 |
| `ctx.utils` | `object` | 内置常用工具：`sleep`, `clickVisibleText`, `evaluateFunctionWithTimeout`, `captureEvidenceScreenshot`, `markdownToParagraphs`, `escapeHTML`, `firstNonEmpty` |
| `ctx.markSubmitIntent()` | `async () => void` | 在点击最终发布前调用；一旦调用后发生异常，内核会自动锁定为 `submission_unknown` 防止重复发文 |
| `ctx.saveLesson(text, meta)` | `(text, meta) => void` | 沉淀平台经验与选择器到 `~/.aimegeo/learnings/<id>.json` |
