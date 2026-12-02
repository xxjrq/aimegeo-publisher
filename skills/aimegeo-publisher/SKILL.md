---
name: aimegeo-publisher
description: 使用 aimegeo-publisher CLI 在真实已登录浏览器（Chrome CDP 或 EasyBR / Easy WebBridge）中发布内容、处理平台改版自愈、以及为任意陌生平台探路并沉淀 0 Token 可复用适配器脚本。
---

# aimegeo-publisher AI 自愈与沉淀操作指南

本 Skill 适用于 Claude Code / Codex / Cursor / OpenClaw 等 AI 编程智能体。核心原则：**探路与修 Bug 时用 AI，沉淀成脚本后永久 0 Token 确定性执行；一切回执以真实浏览器页面证据为准，严禁盲目重投。**

---

## 工作流 A：标准发布（优先走 0 Token 确定性脚本）

1. **先读历史经验**：
   ```bash
   aimegeo-publisher lessons --platform <platform> --json
   ```
   若存在历史 `selectors` 或 `lessons`（例如封面比例限制、标签格式、弹窗关闭时机），先按经验准备入参。
2. **环境体检**（首次或不确定浏览器通道时）：
   ```bash
   aimegeo-publisher doctor --json
   ```
   - 单账号零配置：用户用 `--remote-debugging-port=9222` 启动 Chrome 并已登录目标站，命令加上 `--cdp-url http://127.0.0.1:9222`；
   - 多账号隔离：使用 EasyBR + Easy WebBridge，传入 `--browser-id <id>`。
3. **先 `--dry-run` 预检，再正式发布**：
   ```bash
   aimegeo-publisher publish --platform <platform> --title "<标题>" --markdown-file ./article.md --dry-run --json
   aimegeo-publisher publish --platform <platform> --title "<标题>" --markdown-file ./article.md --json
   ```

---

## 工作流 B：平台改版 / 报错自愈闭环

当 `publish` 返回 `ok: false` 时，**禁止盲目重试或猜原因**，按以下顺序自愈：

1. **读取返回 JSON 中的 `diagnosis`**：
   - 若 `status === "submission_unknown"` 或 `no_resubmit === true`：**立即停止重投！** 提示用户先去平台创作后台确认是否已生成草稿/审核中。
   - 若 `status === "daily_limit_reached"`：平台今日发文已满，提示换号或次日再试。
   - 若 `status === "needs_user_action"`：平台弹出登录/滑块/实名验证，请用户在浏览器人工完成后重试。
2. **定位失败现场**：
   - 查看 `diagnosis.screenshots` 中的最后一张截图，确认页面停在哪一步；
   - 必要时对目标编辑页执行只读探查，拿到最新真实 DOM 选择器：
     ```bash
     aimegeo-publisher inspect-page --url "<编辑页URL>" --cdp-url http://127.0.0.1:9222 --json
     ```
3. **原地修复并热更新验证**：
   - 直接编辑 `diagnosis.source_file`（内置平台在 `src/selfmedia/`，自定义平台在 `~/.aimegeo/adapters/<platform>.js`）；
   - 运行单测（如 `npm test`）并用 `--dry-run` 复测确认不再报错；
   - 跑通后立即沉淀经验，让下次发布零踩坑：
     ```bash
     aimegeo-publisher learn --platform <platform> --lesson "简述本次改版与修复点" --selector "<新CSS选择器>" --selector-key "<字段名>"
     ```

---

## 工作流 C：任意陌生 / 小众 / 海外 / 内部平台一键接入并沉淀

当用户要求发布到内置列表之外的任意网站（如 Dev.to、WordPress、Substack、思否、51CTO、企业内部 CMS 等）：

1. **探查目标平台编辑页**：
   ```bash
   aimegeo-publisher inspect-page --url "<目标站发布/新建文章页URL>" --cdp-url http://127.0.0.1:9222 --json
   ```
   根据返回的 `inputs`、`editors`、`file_inputs`、`action_buttons` 与截图看清真实页面结构。
2. **生成单文件适配器骨架**：
   ```bash
   aimegeo-publisher init-adapter <platform_id> --url "<目标站发布页URL>" --name "<中文平台名>" --json
   ```
   默认生成在 `~/.aimegeo/adapters/<platform_id>.js`（或项目内 `.aimegeo/adapters/`），CLI 与 `aimeGeo` 桌面客户端会自动热加载。
3. **写入确定性发布逻辑**（参照 `ADAPTER-SPEC.md`）：
   - 先处理标题、正文（Markdown / 富文本）、封面/插图；
   - `if (ctx.dryRun)` 必须直接返回 `{ success: true, status: 'draft_ready' }`，绝不点击最终发布；
   - 正式点击发布按钮前**必须**调用 `await ctx.markSubmitIntent()`；
   - 成功/失败均保留 `ctx.evidenceDir` 截图证据，并调用 `ctx.saveLesson(...)` 沉淀关键经验。
4. **预检 → 正式验证 → 沉淀**：
   - 先跑 `--dry-run` 确认编辑器填充与截图正确；
   - 征得用户确认后去掉 `--dry-run` 实投一次；
   - 之后每次发布该平台均为 **0 Token 秒级确定性执行**。

---

## 安全铁律

- **绝不伪造回执**：没在页面/接口看到真实提交证据，绝不返回 `submitted` / `published`。
- **防重投优先**：只要调用过 `markSubmitIntent()` 后发生超时或断开，必须保守返回 `submission_unknown` + `no_resubmit: true`。
- **凭据不落盘**：适配器源码与 `learnings` 中严禁硬编码用户的 Cookie、Token、密码或私有内网账号。
