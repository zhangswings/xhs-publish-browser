---
name: xhs-publish-browser
description: 通过独立 Chrome 操作小红书创作平台。支持发布图文笔记、编辑已发布笔记、探测和预检话题、只读抓取评论区、经确认后代发评论回复，以及经风险告知与逐篇确认后永久删除笔记。不适用于视频、定时发布或只需发布页二维码的场景。
agent_created: true
---

# 小红书图文发布与校验（Chrome CDP · Agent Skill）

## 用途

用独立 Chrome 的登录态直连小红书创作平台，完成「上传图片 → 填标题 → 填正文 → 加话题 → 自查 → 点发布 → 核验」。不依赖第三方 API Key，默认使用独立 profile `~/.workbuddy/xhs-profile`。

本 Skill 不绑定模型或客户端：任何能加载 `SKILL.md`、执行本地命令或通过 stdio MCP 调用的 Agent 宿主都可以使用；能力取决于宿主能否访问同一台机器上的独立 Chrome。

## 何时使用

- 有一组排好的图片 + 标题 + 正文，要求**直接发布**到小红书
- 要**修改已发布笔记**的标题/正文/话题（图片不动）
- 要删除指定笔记时，先核对预览并提示永久删除风险，再等待用户单独确认
- 要读取笔记评论区（只读），或以当前账号**回复指定评论**（先预览、再经用户明确同意后 `--send`）
- 想知道某个话题词在平台上**到底存在吗、多少浏览量**
- `xhs-note-publish`（扫码发布页）缺 `AICONDUCTOR_API_KEY` 时的兜底

不适用：视频笔记、多账号切换。

> 亦提供零依赖 stdio MCP Server 入口 `scripts/mcp-server.js`（`npm run mcp`），供支持 stdio MCP 的客户端（如 Claude Desktop、Claude Code、Cursor）挂载。项目总览与兼容性见 `README.md` 和 `docs/README.md`。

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

每次发布、自检、列表与删除使用独立新标签页，不复用旧草稿页（发布可加 `--keep-open` 保留页面）。同一 profile 仍可能恢复平台自动保存草稿，验证前建议隔离 profile 并确认页面。详见 `docs/main-page-stability-fix.md`。

**4. 正式发布**：在发布命令后加 `--publish`。再次运行会重新填表，必须核对当前页面；结果不确定时先查管理页，勿重复提交。定时功能暂停；指定可见范围或声明时自动发布暂停，请核对后手动操作。

**其它脚本**

```bash
node scripts/list.js 10           # 列最近笔记，拿 noteId
node scripts/selftest.js --image ./test.png --topics  # 用测试图检查选择器和话题浮层
node scripts/read-comments.js --url "https://xhslink.com/o/xxxx" --out comments.json  # 只读抓笔记与评论（含楼中楼）
node scripts/reply-comments.js --url "https://xhslink.com/o/xxxx" --comment-id <id> --content "回复内容"  # 回复预览；加 --send 才发送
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

**6. 回复评论（默认预览，`--send` 才发送）**

```bash
# 预览：只定位目标评论并展示文案，不点「回复」、不输入、不发送
node scripts/reply-comments.js --url "https://xhslink.com/o/xxxx" \
  --comment-id <commentId> --author "<作者昵称>" --expect "<原文片段>" --content "回复内容"

# 用户核对目标评论与文案并明确同意后，加 --send 发送
node scripts/reply-comments.js --url "<笔记链接>" --comment-id <commentId> --content-file reply.txt --send

# 批量：plan.json 为非空数组 [{ commentId?, author?, expect?, text }]
node scripts/reply-comments.js --url "<笔记链接>" --plan replies.json --send --out result.json --shots ./shots
```

回复会以当前独立 Chrome 已登录账号**公开可见**。必须先 dry-run 预览并向用户展示目标评论（作者 + 原文）与回复文案；用户明确同意后，再在同一浏览器、端口与 profile 中加 `--send` 执行，不批量代发未确认的评论。

| 规则 | 说明 |
|---|---|
| 定位 | `commentId` 精确（评论 item 的 id 去掉 `comment-` 前缀），或 `author` + `expect` 原文片段；命中多条返回 `ambiguous` 并列出候选，不猜一条；同时给出时 `author`/`expect` 作为校验，不符返回 `mismatch` |
| 幂等 | 目标所在线程已有去空白后完全同文案的回复时跳过（`status: already`）；`--force` 才强制再发（可能重复，需用户明确要求） |
| 单次提交 | 只点一次「发送」，不自动重试；未回读到同线程回复时 `status: unverified`、退出码 4，让用户人工核对评论区，**不要直接重跑** |
| 草稿 | 输入框已有内容时中止该条（`draft_present`），不清空、不覆盖；先人工处理 |
| 结果字段 | `{ ok, dryRun, note, results[], stats }`；单条结果含 `status`、`comment`、`text`、`verified`（回读到的回复作者/时间/文案）或 `reason`/`candidates` |

| 回复参数 | 说明 |
|---|---|
| `--comment-id` / `--author` / `--expect` | 目标评论定位与校验（单条模式至少给 `--comment-id`，或 `--author` + `--expect`） |
| `--content` / `--content-file` | 回复文案；换行合并为空格，上限 1000 字 |
| `--plan <file>` | 批量 plan JSON；不能与单条参数混用 |
| `--send` | 真正提交；不加一律 dry-run |
| `--force` | 忽略同文案幂等跳过 |
| `--out` / `--shots` / `--shot` | 结果 JSON、每条截图目录、最后一条截图 |
| `--gap` / `--verify-timeout` / `--no-reload-verify` | 条间停顿（默认 1800ms 起随机）、发送后回读超时（默认 9000ms）、关闭刷新复验 |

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
| `--content-file` / `--content` | 正文；段落用**空行**分隔，段内换行会被合并成空格 |
| `--images a.png b.png ...` | 图片本地路径或 `http(s)://` URL，顺序即笔记顺序（编辑模式忽略） |
| `--topics "a,b"` | 话题名（不带 #） |
| `--edit <noteId>` | 编辑已发布笔记 |
| `--probe-topics "a,b"` | 探测话题候选，必须显式指定测试图片（`--images`）或授权测试笔记（`--edit`）；不自动借用最近笔记；探测前后比对完整正文，无法确认恢复即报错 |
| `--precheck-topics` | 填表前先探测 `--topics` 里的词 |
| `--allow-extended` | 允许话题被绑定到平台规范名（默认拦下） |
| `--visibility <v>` | 可见范围：`public`（公开）/ `self`（仅自己可见）/ `mutual`（仅互关）；回读不可靠，带此参数时自动提交被阻断，需预览后手动发布 |
| `--schedule <time>` | 暂停使用：云端时区与页面回读尚未验证 |
| `--original` | 勾选原创声明；同上，自动提交被阻断 |
| `--ai-generated` | 内容类型声明选择 AI 生成内容；同上，自动提交被阻断 |
| `--publish` | 加此参数才真点发布 |
| `--shot <path>` | 自查截图路径 |
| `--port` / `--profile` | CDP 端口 / Chrome 用户数据目录 |
| `--login-check` | 只检查登录态 |
| `--pace fast` | 关拟人节奏（调试用；**会跳过话题插入**） |
| `--keep-open` / `--no-record` | 保持连接 / 不写发布记录 |

## 已修复的坑（勿回退）

1. **正文分段不能靠键盘 Enter**。CDP `Input.insertText` 不设置 DOM 焦点，`press('Enter')` 打在 body 上，九段正文会粘成一坨。现在整篇用 `paste(text/plain)` 注入，ProseMirror 按换行拆段。话题起新段前也要先 `ed.focus()`。
2. **`Session.CREATOR` 是带 query 的完整 URL**（`.../publish/publish?source=official`）。拼子路径必须用 `Session.ORIGIN`，否则会得到 `.../publish/publish?source=official/publish/update?id=...` 这种畸形地址。
3. **`Session.fail()` 直接 `process.exit(1)`**，外层 `try/catch` 拦不住。它之后的清理逻辑不会执行，调试时留意输出被截断。
4. **冷启动后立刻操作会报 `Requesting main frame too early!`**。`connect()` 里已等主框架就绪，仍失败时手动起 Chrome（见上）。
5. **profile 残留锁**：非正常退出会留下 `SingletonLock` 指向已死 PID，新实例起不来。清 `~/.workbuddy/xhs-profile/Singleton{Lock,Socket,Cookie}` 后再启动。
6. **别用 `newPage()` 不关**：标签页堆到 40+ 后 CDP 会整体超时（`Network.enable timed out`）。脚本用完 `.close()`。
7. 编辑页的 `input[type=file]` 失效，加图必须走 `waitForFileChooser()`；图片只能追加到末尾；发布按钮命中点在容器**中心**（发布页是 `58.7%/48.9%`）。
8. macOS 下正文全选用 **Meta+A**；标题框连 Meta+A 都无效，走 React 原生 setter + `input` 事件。
9. 小红书图文**新建页在上传图片之后**才渲染标题框、正文编辑器和发布按钮，所以 `selftest.js` 不传 `--image` 时会把 editor / titleInput / publishButton 标成 `need-image` 而不是判失败。
10. **评论区 DOM 与发布页完全不同**：回复输入框是 `p#content-textarea[contenteditable="true"]`，不是 `textarea`；点目标评论的 `.reply`（`div.reply.icon-container`）后它会被聚焦。直接赋值 `textContent` 不会触发页面状态，必须逐字符 `keyboard.type`（或 `keyboard.sendCharacter` 兜底）；中文走 `Input.insertText` 也可，但逐字更接近真人节奏。
11. **「展开 N 条回复」是 `div.show-more`**，不在 `button` 里；只查 `button` 会永远漏掉楼中楼（实测只抓到 4 主评论 + 2 楼中楼，补上 `.show-more` 后为 4 + 5）。展开后要等渲染完成再读 `.comment-item-sub`。
12. **评论为空时「发送」按钮禁用**：`.right-btn-area button.submit` 带 `disabled` + `gray`；必须回读输入框内容与文案一致且按钮解除禁用后再点，整次只点一次。文案先单行化——逐字输入换行会触发回车。
13. **评论回复也要回读与幂等**：新回复显示在同线程的 `.comment-item-sub`（常排在最前，主评论的回复可能显示在旧回复上方）；回读在同线程内按去空白后完全一致匹配，未命中先轮询、再刷新复验，仍未命中返回 `unverified`，不自动重试。发送前若同线程已有同文案回复则跳过（`already`），避免重跑重复发送。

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
| 评论回复 | 默认 dry-run；`commentId` 精确或 `author` + `expect`（多条即 `ambiguous`）；同线程同文案幂等跳过；逐字输入；发送后线程内回读，不自动重试 |
