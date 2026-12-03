---
name: aimegeo-publisher
description: 使用 aimegeo-publisher CLI 驱动 EasyBR 指纹浏览器（Easy WebBridge）完成全自动发布、绑定环境排查、平台改版自愈，以及任意陌生平台探路并沉淀 0 Token 可复用脚本。
---

# aimegeo-publisher AI 助手全托管与自愈指南

本 Skill 适用于 Claude Code / Codex / Cursor / OpenClaw 等 AI 助手。**首推 [EasyBR 指纹浏览器](https://ebrower.com/)（内置 Easy WebBridge，免装扩展、支持未开环境自动拉起、多账号彻底隔离）；同时兼容其他通过 Easy WebBridge 接入的浏览器（Chrome / Edge / 其他指纹浏览器）以及显式 `--cdp-url` 高级接入。** 能由 AI 自动完成的事全部由 AI 自动做完，只把真正需要人点鼠标的动作清晰交给用户。

---

## AI 助手全托管职责 vs 仅需人工配合边界

### AI 助手全自动完成（不要推给用户）
- **环境体检与绑定排查**：运行 `aimegeo-publisher doctor --browser-id <id> --json`，自动核查 EasyBR 是否安装、是否运行、账号绑定的浏览器环境是否存在。
- **自动拉起环境与打开网页**：只要绑定环境在 EasyBR 中存在（即使当前未启动），发布或探查时系统会自动拉起该环境并自动打开目标平台网页。
- **平台改版自愈**：读取 `diagnosis` 中的现场截图与适配器源码路径，运行 `inspect-page` 看实时 DOM，原地修好选择器后热更生效。
- **陌生平台接入与经验沉淀**：通过 `inspect-page` + `init-adapter` 生成单文件适配器，跑通后用 `learn` 沉淀经验，下次 0 Token 秒发。

### 仅以下 3 种情况才需要用户介入
1. **首次下载/安装 EasyBR**：`doctor` 提示未安装或未启动时，由用户下载安装（Windows 按提示点“下一步”，macOS 拖入“应用程序”）并打开 EasyBR。
2. **首次登录或安全验证**：账号首次登录平台，或平台弹出扫码、滑块、实名认证等必须本人操作的验证（`needs_user_action`）。
3. **绑定环境不存在**：`doctor` 返回 `binding_check.status === "missing"`（`bound_environment_missing`）时，AI 列出 `available_environments`，请用户确认改绑哪个现有环境或新建环境。

---

## 工作流 A：发布前体检与标准发布

1. **先做环境与绑定排障**：
   ```bash
   aimegeo-publisher doctor --browser-id <id> --json
   ```
   - 若 `ready: false`：优先看 `human_actions`（比如未安装 EasyBR，或绑定环境不存在并列出可用环境列表）。
   - 若 `binding_check.status === "closed_can_auto_launch"`：直接继续，系统会自动拉起环境并打开网页。
2. **读取平台历史经验**：
   ```bash
   aimegeo-publisher lessons --platform <platform> --json
   ```
3. **先预检、再正式发布**：
   ```bash
   aimegeo-publisher publish --platform <platform> --title "<标题>" --markdown-file ./article.md --browser-id <id> --dry-run --json
   aimegeo-publisher publish --platform <platform> --title "<标题>" --markdown-file ./article.md --browser-id <id> --json
   ```

---

## 工作流 B：平台改版 / 报错自愈闭环

当 `publish` 返回 `ok: false` 时，**禁止盲目重试或猜原因**，按以下顺序自愈：

1. **读取返回 JSON 中的 `diagnosis`**：
   - `submission_unknown` / `no_resubmit: true`：**立即停止重投！** 提示用户先去平台创作后台确认是否已生成稿件。
   - `daily_limit_reached`：平台今日发文已满，提示换同平台其他号或次日再试。
   - `needs_user_action`：平台要求本人扫码/验证，请用户在对应 EasyBR 环境窗口完成后重试。
2. **定位失败现场**：
   - 查看 `diagnosis.screenshots` 中的最后一张截图，确认页面停在哪一步；
   - 运行页面探查拿到最新真实 DOM（会自动打开对应环境与页面）：
     ```bash
     aimegeo-publisher inspect-page --url "<编辑页URL>" --browser-id <id> --json
     ```
3. **原地修复并沉淀经验**：
   - 直接编辑 `diagnosis.source_file`（内置平台在 `src/selfmedia/`，自定义平台在 `~/.aimegeo/adapters/<platform>.js`）；
   - 运行单测（`npm test`）并用 `--dry-run` 复测确认通过；
   - 立即沉淀经验，下次零踩坑：
     ```bash
     aimegeo-publisher learn --platform <platform> --lesson "简述本次改版与修复点" --selector "<新CSS选择器>" --selector-key "<字段名>"
     ```

---

## 工作流 C：任意陌生 / 小众 / 海外 / 内部平台一键接入并沉淀

1. **探查目标平台编辑页**（系统会自动拉起环境并打开该网址）：
   ```bash
   aimegeo-publisher inspect-page --url "<目标站发布页URL>" --browser-id <id> --json
   ```
2. **生成单文件适配器骨架**：
   ```bash
   aimegeo-publisher init-adapter <platform_id> --url "<目标站发布页URL>" --name "<中文平台名>" --json
   ```
3. **写入确定性发布逻辑**（参照 `ADAPTER-SPEC.md`）：
   - 处理标题、正文、封面与插图；
   - `if (ctx.dryRun)` 必须直接返回 `{ success: true, status: 'draft_ready' }`，绝不点击发布；
   - 正式点击发布按钮前**必须**调用 `await ctx.markSubmitIntent()`；
   - 保留 `ctx.evidenceDir` 截图证据，并调用 `ctx.saveLesson(...)` 沉淀经验。
4. **预检 → 正式验证 → 沉淀**：之后每次发布该平台均为 **0 Token 秒级确定性执行**。

---

## 安全铁律

- **绝不伪造回执**：没在页面或接口看到真实提交证据，绝不返回 `submitted` / `published`。
- **防重投优先**：只要调用过 `markSubmitIntent()` 后发生异常，必须保守返回 `submission_unknown` + `no_resubmit: true`。
- **凭据不落盘**：适配器与经验库中严禁硬编码用户的 Cookie、Token 或密码。
