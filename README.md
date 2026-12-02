# aimegeo-publisher

开源多平台自媒体发布适配器与 CLI 工具，支持通过 **Easy WebBridge** 或 **Chrome CDP** 驱动本机已登录浏览器完成图文与视频发布，同时作为 `aimeGeo` 客户端的可热更新发布内核。

## 特性

- **零 Electron 依赖**：纯 Node.js（`>= 18`）实现，可独立运行于命令行或被 AI Agent（Claude Code / Codex / Cursor 等）直接调用。
- **保留现有登录态**：通过 Easy WebBridge 或本机 Chrome CDP 复用已登录浏览器会话，不存储平台密码。
- **结构化回执**：统一输出 JSON 结果与失败阶段码，支持 `--dry-run` 预检。

## 安装

```bash
npm install -g aimegeo-publisher
# 或在项目内直接运行
npx aimegeo-publisher --help
```

## CLI 子命令

```bash
# 查看版本与加载信息
aimegeo-publisher version --json

# 列出支持的图文与视频平台
aimegeo-publisher platforms --json

# 只读探测 Easy WebBridge 在线浏览器环境
aimegeo-publisher environments --json

# 只读检查指定平台账号登录态
aimegeo-publisher inspect-account --platform zhihu --browser-id <id> --json

# 发布或预检（--dry-run 不触发真实对外投稿）
aimegeo-publisher publish \
  --platform juejin \
  --title "示例标题" \
  --markdown-file ./article.md \
  --browser-id <id> \
  --dry-run \
  --json
```

## 支持平台

- **图文平台**：百家号 (`baijiahao`)、今日头条 (`toutiao`)、B站专栏 (`bilibili`)、小红书 (`xiaohongshu`)、抖音图文 (`douyin`)、CSDN (`csdn`)、企鹅号 (`qiehao`)、知乎 (`zhihu`)、掘金 (`juejin`)、微博 (`weibo`)、博客园 (`cnblogs`)、GitHub Gist (`github`)
- **视频平台**：抖音 (`douyin`)、B站 (`bilibili`)、小红书 (`xiaohongshu`)、微博 (`weibo`)、YouTube (`youtube`)、Instagram (`instagram`)、Facebook (`facebook`)

## 参与贡献

平台编辑器 DOM 改版时，欢迎直接修改 `src/selfmedia/` 或 `src/video-publisher.js` 对应适配器并提交 PR。建议先运行本地单元测试：

```bash
npm test
```
