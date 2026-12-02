# aimegeo-publisher

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

开源多平台自媒体发布适配器与 CLI 工具，支持通过 **Easy WebBridge** 或 **Chrome CDP** 驱动本机已登录浏览器完成图文与视频发布，同时也是 [aimeGeo](https://geo.aimmme.com/) 桌面客户端的可热更新发布内核。

## 核心特性

- **零 Electron 依赖**：纯 Node.js（`>= 18`）实现，可独立运行于终端或被 AI Agent（Claude Code / Codex / Cursor 等）直接调用。
- **复用真实浏览器登录态**：通过 Easy WebBridge（配合 EasyBR 指纹浏览器多账号隔离）或本机 Chrome CDP 驱动已登录页，不保存平台账号密码。
- **同一份代码两用**：
  - 命令行 / AI Agent 直接调用 `aimegeo-publisher`；
  - `aimeGeo` 桌面客户端（`v1.0.11+`）内置热更新加载器，平台改版时直接拉取本包新版本，无需重新安装客户端。
- **结构化 JSON 回执**：统一输出成功链接、草稿状态或失败阶段码，支持 `--dry-run` 本地预检。

## 安装

```bash
# 从 GitHub 安装
npm install -g https://github.com/xxjrq/aimegeo-publisher.git

# 或克隆运行
git clone https://github.com/xxjrq/aimegeo-publisher.git
cd aimegeo-publisher
npm install
node bin/aimegeo-publisher.js --help
```

## CLI 常用命令

```bash
# 查看版本与能力
aimegeo-publisher version --json

# 列出支持的图文与视频平台
aimegeo-publisher platforms --json

# 只读探测 Easy WebBridge / 浏览器环境
aimegeo-publisher environments --json

# 只读检查指定平台账号登录态
aimegeo-publisher inspect-account --platform zhihu --browser-id <id> --json

# 预检或发布（加 --dry-run 不触发真实对外投稿）
aimegeo-publisher publish \
  --platform juejin \
  --title "示例文章标题" \
  --markdown-file ./article.md \
  --browser-id <id> \
  --dry-run \
  --json
```

## 支持平台

- **图文平台（12）**：百家号 (`baijiahao`)、今日头条 (`toutiao`)、B站专栏 (`bilibili`)、小红书 (`xiaohongshu`)、抖音图文 (`douyin`)、CSDN (`csdn`)、企鹅号 (`qiehao`)、知乎 (`zhihu`)、掘金 (`juejin`)、微博 (`weibo`)、博客园 (`cnblogs`)、GitHub Gist (`github`)
- **视频平台（7）**：抖音 (`douyin`)、B站 (`bilibili`)、小红书 (`xiaohongshu`)、微博 (`weibo`)、YouTube (`youtube`)、Instagram (`instagram`)、Facebook (`facebook`)

## 生成热更新归档

```bash
npm run pack:bundle
# 产物位于 dist/aimegeo-publisher-<version>.tgz 与 dist/publisher-manifest.json
```

## 参与贡献

当某个平台编辑器改版导致元素选择器失效时，欢迎直接修改 `src/selfmedia/` 或 `src/video-publisher.js` 中对应平台适配器并提交 PR。

```bash
npm install
npm test
```

## License

[MIT](LICENSE)
