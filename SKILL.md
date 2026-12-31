---
name: xhs-publish-browser
description: 通过独立 Chrome 操作小红书创作平台。支持发布图文笔记、编辑已发布笔记、探测和预检话题，以及经风险告知与逐篇确认后永久删除笔记。支持评论读取与回复、搜索、通知、账号数据分析、日报周报、看板、作者追踪、评论待办、飞书归档、离线审稿、账号核验、图文续传与回执检查。
---

# 小红书图文发布与校验（Chrome CDP · Agent Skill）

## 用途

用独立 Chrome 的登录态直连小红书创作平台，完成「上传图片 → 填标题 → 填正文 → 加话题 → 自查 → 点发布 → 核验」。不依赖第三方 API Key，默认使用独立 profile `~/.workbuddy/xhs-profile`。

## 2.0 功能入口

| 任务 | 操作和说明 |
|---|---|
| 查找选题、分析评论 | [搜索和洞察](docs/insights.md) |
| 看未读、阅读或回复评论 | [通知](docs/notifications.md) · [单条回复](docs/reply-comments.md) |
| 查看账号和笔记表现 | [数据口径](docs/stats.md) · [日报周报](docs/report.md) · [本地看板](docs/dashboard.md) |
| 作者追踪、评论待办 | [追踪](docs/tracking.md) |
| 监测和飞书归档 | [授权及范围](docs/operations.md) |
| 发布和编辑 | [离线队列](docs/queue.md) · [地点及定时](docs/publish-upgrade.md) · [回执](docs/verify-publish.md) |

查询未读优先使用 unread。打开通知列表可能清除未读，先取得明确同意。回复前展示当前账号、目标评论与回复原文，经逐条授权并核对预览账号 ID 后才发送。结果不明只回查。归档默认本地预览，核对目标表并得到授权后才能写入。不要将发布授权延伸到回复、归档或删除。

## 发布工作流

1. 默认先在本地审稿，使用 [队列](docs/queue.md) 或 MCP 的 xhs_publish_note。预览时展示正文、图片顺序、话题和设置。不要用线上试填代替普通审稿。
2. 发布前按当前登录账号检查笔记管理页，包括已发布、审核中和未通过。同稿已提交或结果不明时先核查，不要仅凭标题认领或重发。只在明确要求时设置声明，声明失败不能去掉参数重试。
3. 需要线上预览时使用队列的 --online 或 MCP 的 onlinePreview。直接运行 publish.js 也会上传，可能留下平台草稿。不要自动删除或覆盖任何已有草稿。
4. 获明确授权后提交一次。仅在原任务身份、素材及编辑状态核对通过时继续。遇到恢复旧稿、切号或图片不符，停下核对。提交后只查状态，accepted 不等于审核通过。
5. 使用 node scripts/verify.js --note-id 完整ID --title 完整标题 回查。缺 ID 时先核对管理页与发布记录，禁止再次点击。

## 何时使用

- 有一组排好的图片 + 标题 + 正文，要求**直接发布**到小红书
- 要**修改已发布笔记**的标题/正文/话题（图片不动）
- 要删除指定笔记时，先核对预览并提示永久删除风险，再等待用户单独确认
- 想知道某个话题词在平台上**到底存在吗、多少浏览量**
- `xhs-note-publish`（扫码发布页）缺 `AICONDUCTOR_API_KEY` 时的兜底

不同使用者可分别设置 XHS_ACCOUNT。最近一次成功核验的身份用于本地任务，不会代替浏览器登录。

> 亦提供零依赖 stdio MCP Server 入口 `scripts/mcp-server.js`（`npm run mcp`），供 Claude Desktop、Cursor 等 MCP 客户端挂载。项目总览与兼容性见 `README.md` 和 `docs/README.md`。

## 前置（一次性）

进入当前 Skill 的安装目录（豆包工作环境示例：`~/DoubaoWork/skills/xhs-publish-browser`）。如需豆包单独的登录态，先设置 `export XHS_PROFILE="$HOME/.doubaowork/xhs-profile"`，并用 `export XHS_PORT=9444` 指定空闲端口。启动与调用时保持配置一致。端口已有浏览器时会直接复用，不能只靠 profile 参数切换账号。

```bash
npm install
node scripts/doctor.js
./scripts/start-chrome.sh  # macOS / Linux；首次在浏览器中扫码或短信登录
node scripts/publish.js --login-check --login-wait 0
```

**Chrome 必须可通过 CDP 连接，默认端口为 9333。** 可通过 `CHROME_BIN` 指定浏览器；云端代理场景另有 `XHS_PROXY_SERVER` / `XHS_CHROME_ARGS`。Linux 无显示环境需先解决交互登录，`XHS_HEADLESS=1` 仅供试验。

2026-12-16 Muse 云端实测独立 Chrome 登录页可渲染，但扫码被 IP 风控拦截、非 root 沙箱不可用。用户在 Muse 托管浏览器扫码登录并完成预览回读（未发布），不代表本工具能直接接入托管浏览器。详见 [Muse 云端验证记录](docs/muse-p0-cloud-verify.md) 与 [Muse 环境适配记录](docs/muse-env-adaptation.md)。

2026-12-16 WorkBuddy 本机（macOS）适配：`node scripts/workbuddy-env-check.js` 只读检查环境；默认 profile/端口如与其他本机客户端共用，上一轮验证遗留的本地草稿可能在新笔记上传后恢复进编辑器，验证前建议用独立 `XHS_PROFILE`/`XHS_PORT`。详见 [WorkBuddy 环境适配记录](docs/workbuddy-env-adaptation.md)。

macOS 手动启动示例：

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --user-data-dir="${XHS_PROFILE:-$HOME/.workbuddy/xhs-profile}" \
  --remote-debugging-address=127.0.0.1 --remote-debugging-port="${XHS_PORT:-9333}" \
  --disable-gpu --disable-software-rasterizer \
  --no-first-run --no-default-browser-check about:blank
```

## 操作模式

**1. 发布新笔记（默认 dry-run，只填表不发布）**

```bash
node scripts/publish.js --title "标题" --content-file note.txt \
  --images a.png b.png --topics "双子座流星雨,流星雨" \
  --precheck-topics --shot ./check.png
```

**2. 改已发布笔记**（只覆盖标题/正文/话题，图片保持原样；不传的项不动。若只传 `--topics` 不传 `--content-file`，新话题会追加到原正文末尾，改话题建议连同完整正文一起传）

```bash
node scripts/publish.js --edit <noteId> \
  --content-file note.txt --topics "双子座流星雨,流星雨" --shot ./edit.png
```

**3. 探测话题**（不发布）

```bash
node scripts/publish.js --probe-topics "双子座流星雨,流星雨,观星" --images ./test.png
```

探测会在编辑器内输入并尝试回删探测词。请明确提供测试图片 `--images`，或指定已获授权的测试笔记 `--edit <noteId>`。不要自动借用最近的笔记，也不要把探测视为只读操作。

新任务使用独立页面。只复用同一任务核验通过的图文页面。同一 profile 仍可能恢复平台自动保存草稿，验证前建议隔离 profile 并确认页面。详见 `docs/main-page-stability-fix.md`。

**4. 正式发布**：在发布命令后加 `--publish`。先核对当前页面。结果不确定时先查管理页，勿重复提交。[声明与定时限制](docs/publish-upgrade.md)。

**其它脚本**

```bash
node scripts/list.js 10           # 列最近笔记，拿 noteId
node scripts/selftest.js --image ./test.png --topics  # 用测试图检查选择器和话题浮层
```

**5. 删除笔记**

**删除后无法恢复。** 仅在用户要求删除具体笔记时，先确认当前浏览器账号，使用管理页中的完整 ID 和标题逐篇预览。不能按标题猜测 ID，不批量删除。

```bash
node scripts/delete.js '<noteId>' --title '完整标题'
```

脚本核对唯一卡片及确认弹窗中的完整标题和不可恢复提示，取消弹窗并确认关闭后返回 `stage: confirm`、`deleted: false` 和 30 分钟有效的一次性确认码。此时必须停下，向用户展示目标账号、标题、ID 及风险，明确询问：“永久删除《标题》（ID）后无法恢复，是否确认删除这篇笔记？” **预览成功或拿到确认码不代表用户授权；CLI 不能自行验证用户是否已同意，客户端必须执行此确认。** 用户未明确同意、取消、改换目标或无法核实账号时，不执行下一步。

仅在用户看过上述风险并明确确认后，在相同浏览器、端口和 profile 中执行：

```bash
node scripts/delete.js '<noteId>' --title '完整标题' --confirm '<一次性确认码>'
```

通过 MCP 调用时使用 `xhs_delete_note`：先只传 `noteId` 和 `title` 获取预览与 `confirmCode`，按上述要求停下并取得用户明确同意；再次调用时传入同一目标和 `confirmCode`。缺少确认码时只会预览并取消，不会删除。

确认码在点击确定前失效。脚本通过创作平台页面操作，仅在观察到对应笔记的明确删除成功响应后返回 `deleted: true`。`stage: unknown` 或 `deleted: null` 表示结果未知，请人工核对笔记管理页，禁止自动重试。整合后的实现已通过模拟测试，真实页面删除验收仍需使用指定的可丢弃测试笔记完成。背景与实测边界见 `docs/delete-notes.md`。

## 话题匹配规则

**只点与请求词完全同名的话题；没有同名项就留纯文本，绝不点近似项。**

原因（2026-12 实测）：旧版在精确匹配失败后退回前缀匹配，把「流星雨」点成了 **「流星雨大灯」**（汽车灯话题，207 万浏览），「观星」点成「观星台」。更糟的是 `classifyTopic` 认为「流星雨」→「流星雨大灯」只是加了 2 个字的"正常扩展"，于是静默放行——内容就挂到了语义无关的话题下，等于给别人品牌导流。

配套的硬约束：

- 候选定位**限定在联想浮层容器内**（`#creator-editor-topic-container` / `div.topic-container`），且候选项必须可见、以 `#` 开头。旧版用宽泛选择器扫全页，会命中正文里的纯文本 `#标签`，典型症状是"匹配成功但点击落空"。
- 无精确项 → 记 `topicsFailed`，并在 `topicNotes` 里给出最近的 3 个候选及浏览量，供人工决定换不换词。
- 若坚持要用平台的规范话题名（如「充电宝」→「充电宝推荐」），显式加 `--allow-extended`；不加时 `rewritten` 会直接阻断发布，逼你确认。

## 输出字段

成功：`{ ok, mode, published, noteId, title, bodyLength, topics, topicsFailed, topicsRewritten, topicsRejected, topicNotes, topicCount, imageCounter, publishAt, screenshot, needConfirm? }`

- `topicCount`：编辑器内话题节点数（已按并集去重，旧版两选择器相加会翻倍）
- `topicSkipped`：`fast-mode` 时话题被整段跳过
- `precheck`：预检话题时每个词的可选列表与浏览量

发布成功后默认把 `ts / mode / noteId / title / bodyLength / topics / url` 追加到 `~/.workbuddy/xhs-posts.jsonl`。默认 profile 目录保持 `~/.workbuddy/xhs-profile` 不变；豆包环境请显式设置 `XHS_PROFILE`（及 `XHS_PORT`）或 `--profile`/`--port`。发布/删除记录与删除确认码文件都位于实际选中 profile 的上一级目录（如 `/path/to/xhs-profile` → `/path/to/xhs-posts.jsonl`、`/path/to/xhs-delete-pending.json`）。加 `--no-record` 可关闭记录。

## 参数

| 参数 | 说明 |
|---|---|
| `--title` | 标题，≤20 字（中文 1 / ASCII 0.5）。编辑模式不传则不动标题 |
| `--content-file` / `--content` | 正文；段落用**空行**分隔，段内单换行会保留（逐行粘贴并用 Enter 分隔） |
| `--images a.png b.png ...` | 图片本地路径或 `http(s)://` URL，顺序即笔记顺序（编辑模式忽略） |
| `--topics "a,b"` | 话题名（不带 #） |
| `--edit <noteId>` | 编辑已发布笔记 |
| `--probe-topics "a,b"` | 探测话题候选，必须显式指定测试图片（`--images`）或授权测试笔记（`--edit`）；不自动借用最近笔记；探测前后比对完整正文，无法确认恢复即报错 |
| `--precheck-topics` | 填表前先探测 `--topics` 里的词 |
| `--allow-extended` | 允许话题被绑定到平台规范名（默认拦下） |
| `--visibility <v>` | 可见范围：`public`（公开）/ `self`（仅自己可见）/ `mutual`（仅互关）；必须回读一致 |
| `--schedule <time>` | 按北京时间，核对页面后仅用定时按钮 |
| `--original` | 勾选原创声明；回读失败则停止 |
| `--ai-generated` | 内容类型声明选择 AI 生成内容；回读失败则停止 |
| `--publish` | 加此参数才真点发布 |
| `--shot <path>` | 自查截图路径 |
| `--port` / `--profile` | CDP 端口 / Chrome 用户数据目录 |
| `--login-check` | 只检查登录态 |
| `--pace fast` | 关拟人节奏（调试用；**会跳过话题插入**） |
| `--keep-open` / `--no-record` | 保持连接 / 不写发布记录 |

## 已修复的坑（勿回退）

1. **正文分段改为逐行粘贴 + Enter 并保持焦点**。整篇粘贴在部分编辑器中会被压成单行，因此现在逐行 `paste(text/plain)` 并在行间执行 `H.toEnd(page)` + `press('Enter')`。话题起新段前也要先 `ed.focus()`。
2. **`Session.CREATOR` 是带 query 的完整 URL**（`.../publish/publish?source=official`）。拼子路径必须用 `Session.ORIGIN`，否则会得到 `.../publish/publish?source=official/publish/update?id=...` 这种畸形地址。
3. **`Session.fail()` 直接 `process.exit(1)`**，外层 `try/catch` 拦不住。它之后的清理逻辑不会执行，调试时留意输出被截断。
4. **冷启动后立刻操作会报 `Requesting main frame too early!`**。`connect()` 里已等主框架就绪，仍失败时手动起 Chrome（见上）。
5. **profile 残留锁**：非正常退出会留下 `SingletonLock` 指向已死 PID，新实例起不来。清 `~/.workbuddy/xhs-profile/Singleton{Lock,Socket,Cookie}` 后再启动。
6. **别用 `newPage()` 不关**：标签页堆到 40+ 后 CDP 会整体超时（`Network.enable timed out`）。脚本用完 `.close()`。
7. 编辑页的 `input[type=file]` 失效，加图必须走 `waitForFileChooser()`；图片只能追加到末尾；发布按钮命中点在容器**中心**（发布页是 `58.7%/48.9%`）。
8. macOS 下正文全选用 **Meta+A**；标题框连 Meta+A 都无效，走 React 原生 setter + `input` 事件。
9. 小红书图文**新建页在上传图片之后**才渲染标题框、正文编辑器和发布按钮，所以 `selftest.js` 不传 `--image` 时会把 editor / titleInput / publishButton 标成 `need-image` 而不是判失败。

## 设计要点

| 维度 | 实现 |
|---|---|
| 拟人化 | 间隔用对数正态分布；逐字符输入；鼠标贝塞尔曲线 + 落点抖动 |
| 候选点击 | 下拉项高度仅 ~40px，抖动能偏离到相邻项 → `H.click(..., {precise:true})` 关抖动 |
| 选择器 | 集中在 `lib/selectors.js`，改版只改一处；`selftest.js` 可一键验证 |
| 图片上传 | 逐张上传 + 等 `N/18` 计数增长，防乱序丢图 |
| 正文容器 | 5 级选择器 + `data-placeholder` 兜底 |
| 话题回读 | 限定编辑器内查 `a[data-topic]`，读 JSON `name`；全局查会读出 A,B,A,B 交错 |
| 成功判据 | 仅接受创作平台预期路径作为受理信号；结果不明时返回 unknown，不自动重复点击 |
| 自查门禁 | 标题不符 / 长度超限 / 页面报错 / 正文过短 / 话题被改写 → 拒绝点发布 |

MCP 新建本地图文或视频时先用 xhs_login_check 核验身份，再离线预览。线上预览及正式提交需携带返回的 previewId 和原始参数。账号、文案、图片或设置有改动时重新离线预览。远程链接不提供本地文件内容核验。
