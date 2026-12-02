# aimegeo-publisher

**AI 时代可自愈、可扩展任意平台的开源多平台发布引擎与 CLI（MIT 协议）。**

国内绝大多数内容平台（小红书、知乎、头条、百家号、CSDN 等）都没有公开图文发布 API，而纯靠 AI 每次现看屏幕操作浏览器又慢又烧 Token。`aimegeo-publisher` 走的是另一条路：

1. **连接真实已登录浏览器**：支持 **Chrome CDP**（单账号 2 分钟零配置直连）与 **EasyBR / Easy WebBridge**（多账号真指纹隔离，不串 Cookie、不掉登录态、不存密码）。
2. **任意平台插件化沉淀**：内置 15+ 主流图文/视频平台执行器，同时支持通过 `inspect-page` + `init-adapter` 把**任意小众站、海外站或企业内部 CMS** 沉淀成单文件确定性脚本——**AI 探路写一次，之后 0 Token 秒级复用**。
3. **AI 自愈 + 经验持久化学习**：自带 `SKILL.md` 与经验库（`learn` / `lessons`）；平台一改版，AI 读取 `diagnosis` 现场截图与源码路径原地修好并热更生效，无需重打包桌面客户端。
4. **防重投安全边界**：正式点击提交前自动登记提交意图，结果未知一律保守锁定 `submission_unknown`（已发起投稿，结果待核验），绝不盲目连发重复稿。

---

## 2 分钟上手（普通 Chrome 或 EasyBR）

### 1. 安装 CLI

```bash
npm install -g aimegeo-publisher
# 或从 GitHub 安装最新版
npm install -g https://github.com/xxjrq/aimegeo-publisher.git
```

### 2. 连接浏览器（二选一）

- **路线 A｜单账号零门槛（普通 Chrome）**：关闭 Chrome 后带调试端口启动并登录目标平台：
  ```bash
  # macOS 示例
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9222
  ```
  运行时加上 `--cdp-url http://127.0.0.1:9222`（或设置环境变量 `AIGEO_CDP_URL=http://127.0.0.1:9222`）。
- **路线 B｜多账号矩阵防关联（推荐 [EasyBR 指纹浏览器](https://ebrower.com/)）**：开启 Easy WebBridge 后，每个账号独立环境与代理，直接传 `--browser-id <id>`，彻底杜绝串号与连坐限流。

运行环境体检确认就绪：

```bash
aimegeo-publisher doctor --json
```

### 3. 预检并发布

```bash
# 本地与真实编辑器预检（--dry-run 绝不触发对外投稿）
aimegeo-publisher publish \
  --platform juejin \
  --title "示例标题" \
  --markdown-file ./article.md \
  --cdp-url http://127.0.0.1:9222 \
  --dry-run \
  --json

# 确认无误后正式发布
aimegeo-publisher publish \
  --platform juejin \
  --title "示例标题" \
  --markdown-file ./article.md \
  --cdp-url http://127.0.0.1:9222 \
  --json
```

---

## 接入任意新平台并沉淀为 0 Token 脚本

只要浏览器能打开的网站（Dev.to、WordPress、思否、公司内部后台等），3 步即可沉淀成永久适配器：

```bash
# 1. 探查目标站编辑页 DOM 与按钮结构（自动截屏并提取选择器）
aimegeo-publisher inspect-page --url "https://dev.to/new" --cdp-url http://127.0.0.1:9222 --json

# 2. 生成单文件适配器模板（默认存于 ~/.aimegeo/adapters/devto.js）
aimegeo-publisher init-adapter devto --url "https://dev.to/new" --name "DEV Community" --json

# 3. 填好选择器后用 --dry-run 验证，并沉淀经验供后续任务读取
aimegeo-publisher publish --platform devto --title "Hello" --markdown-file ./article.md --cdp-url http://127.0.0.1:9222 --dry-run --json
aimegeo-publisher learn --platform devto --lesson "正文为 Markdown 文本框，直接注入原文"
```

查看已沉淀的适配器与各平台成功率统计：

```bash
aimegeo-publisher adapters --json
aimegeo-publisher lessons --json
```

详细适配器契约见 [ADAPTER-SPEC.md](./ADAPTER-SPEC.md)，给 Claude Code / Codex / Cursor 使用的完整工作流见 [skills/aimegeo-publisher/SKILL.md](./skills/aimegeo-publisher/SKILL.md)。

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
