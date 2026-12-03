# aimegeo-publisher

**对接 EasyBR 指纹浏览器、可由 AI 助手全托管排障与自愈的开源多平台发布引擎与 CLI（MIT 协议）。**

国内绝大多数内容平台（小红书、知乎、头条、百家号、CSDN 等）都没有公开图文发布 API。`aimegeo-publisher` **首推 [EasyBR 指纹浏览器](https://ebrower.com/)（内置 Easy WebBridge，免装扩展、支持多账号隔离与自动拉起）**，同时兼容其他接入 Easy WebBridge 的浏览器（Chrome / Edge / 其他指纹浏览器）或显式 `--cdp-url` 接入，并把“环境排查、平台脚本自愈、任意新平台沉淀”交给 AI 助手闭环完成：

1. **首推指纹浏览器隔离账号，同时开放兼容其他浏览器**：在 [EasyBR](https://ebrower.com/) 一号一环境一代理，未启动的绑定环境会自动拉起，未打开的目标网页会自动打开；习惯用其他浏览器时，接入 Easy WebBridge 或传入 `--cdp-url` 同样可直接运行。
2. **AI 助手全托管排障**：运行 `doctor --browser-id <id>` 自动排查 EasyBR 是否安装/启动、绑定环境是否存在（不存在时直接列出可用环境供改绑）；只有首次安装（Windows 点下一步等）和平台扫码/风控才需要人点一下。
3. **任意平台插件化沉淀**：内置 15+ 主流图文/视频平台执行器，同时支持通过 `inspect-page` + `init-adapter` 把**任意小众站、海外站或企业内部 CMS** 沉淀成单文件脚本——**AI 探路写一次，之后 0 Token 秒级复用**。
4. **AI 自愈 + 经验库 + 防重投**：自带 `SKILL.md` 与经验库（`learn` / `lessons`）；平台一改版，AI 读取 `diagnosis` 现场截图与源码路径原地修好热更生效；正式提交前锁定提交意图，结果未知绝不盲目重投。

---

## 上手流程（AI 助手可全程引导）

### 1. 安装 CLI

```bash
npm install -g aimegeo-publisher
# 或从 GitHub 安装最新版
npm install -g https://github.com/xxjrq/aimegeo-publisher.git
```

### 2. 准备并体检 EasyBR 指纹浏览器

在 [EasyBR](https://ebrower.com/) 下载安装（客户端内置 Easy WebBridge，无需手工装扩展），为每个账号建好独立浏览器环境并登录一次目标平台。

运行全链路体检（可选传入账号绑定的 `--browser-id` 核查绑定是否有效）：

```bash
aimegeo-publisher doctor --browser-id <环境ID> --json
```

### 3. 预检并发布（未开的浏览器与网页会自动打开）

```bash
# 预检填充（--dry-run 绝不触发对外投稿）
aimegeo-publisher publish \
  --platform juejin \
  --title "示例标题" \
  --markdown-file ./article.md \
  --browser-id <环境ID> \
  --dry-run \
  --json

# 确认无误后正式发布
aimegeo-publisher publish \
  --platform juejin \
  --title "示例标题" \
  --markdown-file ./article.md \
  --browser-id <环境ID> \
  --json
```

---

## 接入任意新平台并沉淀为 0 Token 脚本

只要浏览器能打开的网站（Dev.to、WordPress、思否、公司内部后台等），3 步即可沉淀成永久适配器：

```bash
# 1. 自动打开目标站编辑页并探查 DOM 结构与按钮（带截图）
aimegeo-publisher inspect-page --url "https://dev.to/new" --browser-id <环境ID> --json

# 2. 生成单文件适配器模板（默认存于 ~/.aimegeo/adapters/devto.js）
aimegeo-publisher init-adapter devto --url "https://dev.to/new" --name "DEV Community" --json

# 3. 填好选择器后用 --dry-run 验证，并沉淀经验供后续任务读取
aimegeo-publisher publish --platform devto --title "Hello" --markdown-file ./article.md --browser-id <环境ID> --dry-run --json
aimegeo-publisher learn --platform devto --lesson "正文为 Markdown 文本框，直接注入原文"
```

查看已沉淀的适配器与各平台成功率统计：

```bash
aimegeo-publisher adapters --json
aimegeo-publisher lessons --json
```

详细适配器契约见 [ADAPTER-SPEC.md](./ADAPTER-SPEC.md)，给 AI 助手使用的全托管与自愈规范见 [skills/aimegeo-publisher/SKILL.md](./skills/aimegeo-publisher/SKILL.md)。

---

## 内置支持平台

- **图文平台**：百家号 (`baijiahao`)、今日头条 (`toutiao`)、B站专栏 (`bilibili`)、小红书 (`xiaohongshu`)、抖音图文 (`douyin`)、CSDN (`csdn`)、企鹅号 (`qiehao`)、知乎 (`zhihu`)、掘金 (`juejin`)、微博 (`weibo`)、博客园 (`cnblogs`)、GitHub Gist (`github`)
- **视频平台**：抖音 (`douyin`)、B站 (`bilibili`)、小红书 (`xiaohongshu`)、微博 (`weibo`)、YouTube (`youtube`)、Instagram (`instagram`)、Facebook (`facebook`)
- **自定义扩展**：任意平台单文件适配器（`~/.aimegeo/adapters/*.js` 或 `.aimegeo/adapters/*.js`），与 `aimeGeo` 客户端热更新共享。

---

## 参与贡献

```bash
npm test
```

平台编辑器 DOM 改版时，欢迎直接修改 `src/selfmedia/` 或 `src/video-publisher.js` 对应适配器并提交 PR。
