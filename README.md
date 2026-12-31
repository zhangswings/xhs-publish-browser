# xhs-publish-browser

**不绑定模型或 AI 客户端的小红书图文发布与校验工具。** 通过独立 Chrome/Chromium 的 CDP 会话，将「上传图片 → 填写标题与正文 → 话题预检 → 页面回读 → 发布/编辑/删除」变成可审计的 CLI、MCP 与 Agent Skill 工作流。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js >= 22.12](https://img.shields.io/badge/Node.js-%3E%3D22.12-339933?logo=nodedotjs&logoColor=white)](package.json)
[![MCP stdio](https://img.shields.io/badge/MCP-stdio-5B5BD6)](scripts/mcp-server.js)
[![Agent Skill](https://img.shields.io/badge/Agent-Skill-111827)](SKILL.md)

<p align="center"><img src="docs/assets/social-preview.png" alt="xhs-publish-browser — 面向 AI Agent 的小红书图文发布与校验工具" width="100%"></p>

> [!IMPORTANT]
> 本项目通过社区前端页面自动化操作创作平台，依赖页面结构并可能受平台改版、账号权限、出口网络或风控影响。默认执行 **dry-run（只填写、不发布）**；真实发布与删除都需要明确操作意图。Muse 云端独立 Chrome 登录目前受 IP 风控和沙箱限制，尚不能视为云端自动发布已可用。

[文档导航](docs/README.md) · [AI 工作台接入](#接入任何-ai-工作台) · [快速开始](#快速开始) · [Agent 与 MCP](#agent-skill-与-mcp) · [兼容性](#兼容性) · [安全边界](#可靠性设计) · [参与贡献](CONTRIBUTING.md)

---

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

## 为什么是它

小红书没有面向个人开发者的公开笔记发布 API。本项目选择在不保存第三方 API Key、不读取日常浏览器 profile 的前提下，复用独立 Chrome/Chromium 的登录态，完成发布前的信息回读、话题核验与安全门禁。

它适合已经准备好图片、标题和正文，希望让 Agent 完成可复核操作的人，也适合需要把发布能力接入本地自动化流程的开发者。

| 你关心的问题 | 项目做法 |
|---|---|
| 是否依赖付费 API Key | 不依赖；使用独立 Chrome/Chromium 的已登录会话 |
| 是否读取日常浏览器数据 | 不读取；默认使用独立 profile `~/.workbuddy/xhs-profile` |
| 会不会直接发布 | 默认不会；只有显式传入 `--publish` 才提交，删除另有一次性确认码与人工确认要求 |
| 怎么避免填错内容 | 回读标题、正文、图片计数与话题，任何不一致都阻断自动提交 |
| 能否接入 Agent | 提供 CLI、stdio MCP Server 与 [SKILL.md](SKILL.md)，不绑定模型或客户端 |
| 是否跨客户端可用 | 取决于宿主是否支持本地命令、MCP 或 Skill；WorkBuddy、豆包、Antigravity、Muse 的验证范围与限制见[兼容性](#兼容性) |

## 接入任何 AI 工作台

本项目不调用模型 API，也不绑定特定模型或客户端。只要宿主具备以下任一能力，就可以复用同一套发布校验规则与独立 Chrome 登录态。

| 接入方式 | 宿主需要具备 | 典型宿主 / 场景 |
|---|---|---|
| **CLI** | 能执行本地命令并继承环境变量 | Codex、WorkBuddy、豆包工作、Antigravity，或基于 DeepSeek 等模型的本地 Agent Harness |
| **MCP Server** | 能连接标准 stdio MCP | Claude Desktop、Claude Code、Cursor 等支持 MCP 的客户端 |
| **Agent Skill** | 能加载 `SKILL.md` 并调用本地命令 | 支持 Skill 的 Agent 工作台，或直接按 Markdown 指令执行的 Agent |

DeepSeek、Claude 等是模型或模型服务；WorkBuddy、Codex、Antigravity、Harness 等是运行 Agent 的宿主或客户端。**能否使用本项目取决于宿主能否执行本地命令、连接 stdio MCP 或加载 Skill，并访问运行独立 Chrome 的同一台机器。** 使用 DeepSeek 等模型的 Harness 只要提供其中任一接入能力，也可以调用本项目。

> 以上名称仅用于说明典型兼容场景或已有环境记录，不代表官方合作、认证或品牌背书，也不表示每个客户端均已完成真实验收。实际能力、登录态与限制以[兼容性记录](docs/compatibility.md)为准；不同客户端不会自动共享浏览器登录态，建议为不同环境设置独立的 `XHS_PROFILE` 与 `XHS_PORT`。

## 核心能力

- **发布与预览**：新建图文笔记，先用[离线队列](docs/queue.md)核对内容，再显式发布。MCP 新建默认离线，onlinePreview=true 允许上传。直接运行 publish.js 会上传。
- **编辑已发布笔记**：按 `noteId` 进入编辑页，只修改传入的标题、正文或话题。
- **话题探测与预检**：只在平台联想候选中点击精确同名话题；没有同名项时保留纯文本并告警。
- **发布前自查**：标题、正文、图片、话题或页面状态不符合请求时拒绝提交。
- **评论读取与回复**：只读抓取笔记正文、评论与楼中楼；回复评论默认预览，`--send` / `send=true` 须传入预览返回的 24 位账号 ID，同线程已有同文案回复自动跳过，发送后回读确认。
- **搜索、通知与运营复盘**：支持搜索对比、评论洞察、未读查询、账号/笔记看板、日报周报、本地看板、作者追踪、评论待办及默认预览的 CLI 飞书归档。
- **两步删除**：先核对唯一 `noteId`、完整标题和不可恢复提示，取消弹窗后返回一次性确认码；用户逐篇明确确认后才提交删除。
- **结果可审计**：返回结构化 JSON；提交结果不确定时返回 `unknown`，不自动重复点击。
- **环境诊断**：提供通用 `doctor`、Muse 云端适配检查与 WorkBuddy 本机只读检查。

### 操作模式

| 操作 | CLI 入口 | MCP 工具 | 说明 |
|---|---|---|---|
| 发布/预览图文或视频 | `scripts/publish.js` / `scripts/queue.js` | `xhs_publish_note` | 默认预览（MCP 新建本地默认离线）；`--publish` 才提交；`--unschedule` 仅预览 |
| 编辑已发布笔记 | `scripts/publish.js --edit <noteId>` | `xhs_publish_note` | 只改传入字段 |
| 账号与质检/核验 | `scripts/identity.js` / `scripts/quality.js` / `scripts/verify.js` | `xhs_identity` / `xhs_quality` / `xhs_queue` / `xhs_verify_note` | 核对登录身份、离线质检、查看队列、回查管理页状态 |
| 话题探测 | `scripts/publish.js --probe-topics` | `xhs_probe_topics` | 必须显式提供测试图片或测试笔记 |
| 自检 | `scripts/selftest.js` | `xhs_selftest` | 校验页面选择器与话题联想 |
| 列出笔记 | `scripts/list.js` | `xhs_list_notes` | 只读，获取 `noteId` 或回查发布结果 |
| 搜索与评论 | `scripts/search.js` / `scripts/read-comments.js` / `scripts/reply-comments.js` | `xhs_search` / `xhs_read_comments` / `xhs_reply_comment` | 回复默认预览，发送须传 `expectUserId` |
| 通知查询 | `scripts/notifications.js` | `xhs_unread` / `xhs_notifications` | 打开列表可能清除未读，须显式授权 |
| 数据、追踪与看板 | `scripts/stats.js` / `scripts/report.js` / `scripts/track.js` / `scripts/dashboard.js` | `xhs_stats` / `xhs_report` / `xhs_track_author` / `xhs_comment_todos` / `xhs_collect_todos` | 账号统计、日报周报、作者追踪、评论待办 |
| 监测与飞书归档 | `scripts/monitor.js` / `scripts/archive.js` | — | 前台监测；归档默认预览，仅 CLI `--write` 追加 |
| 删除笔记 | `scripts/delete.js` | `xhs_delete_note` | 预览/一次性确认码两步流程 |
| 环境诊断 | `scripts/doctor.js` 等 | — | 只读，不登录、不发布 |

## 快速开始

### 环境要求

- Node.js `>= 22.12.0`（当前覆盖 Node 22、24、26）
- npm
- Google Chrome 或 Chromium
- macOS / Linux 可使用仓库启动脚本；Linux 无图形环境需解决交互登录，`XHS_HEADLESS=1` 仅供试验
- Windows 代码路径已保留，但完整真实页面流程尚未验收

### 安装

```bash
git clone https://github.com/zhangswings/xhs-publish-browser.git
cd xhs-publish-browser
npm ci
```

本仓库当前未发布到 npm，请从源码目录运行；贡献者可参考 [CONTRIBUTING.md](CONTRIBUTING.md)。

### 启动独立浏览器

macOS / Linux：

```bash
./scripts/start-chrome.sh
node scripts/doctor.js
node scripts/publish.js --login-check --login-wait 0
```

首次使用时，请在启动的独立 Chrome 窗口中完成扫码或短信登录。登录态只保存在该浏览器 profile 中。不要使用已登录日常账号的浏览器 profile。`doctor.js` 返回 `ok: true` 只说明浏览器与运行环境具备基本条件，不代表已登录或可以发布。

端口已有 CDP 实例时工具会复用该浏览器，不能仅凭 `--profile` 切换账号；使用前请确认端口连接的是预期浏览器。

### 第一次 dry-run

```bash
node scripts/publish.js \
  --title "标题（20 字以内）" \
  --content-file ./note.txt \
  --images ./card1.png ./card2.png \
  --topics "充电宝,坐飞机" \
  --precheck-topics \
  --shot ./check.png
```

- 不传 `--publish` 时只填写并截图，不发布。
- 正文文件以空行分段；段内单换行会保留（逐行粘贴并用 Enter 分隔）。
- 默认每次使用新标签页，避免复用上一轮残留输入；`--keep-open` 可保留本次页面。
- 核对截图、JSON 与页面内容无误后，才在命令末尾加 `--publish`。

返回 JSON 示例：

```json
{
  "ok": true,
  "mode": "create",
  "uploaded": 2,
  "title": "标题（20 字以内）",
  "bodyLength": 70,
  "topics": 2,
  "topicCount": 2,
  "topicsFailed": [],
  "imageCounter": "2/18",
  "published": false,
  "needConfirm": "已填表但未发布..."
}
```

真实提交时，只有观察到创作平台预期结果才报告成功；超时、页面异常或结果不明会返回 `submissionStatus: "unknown"` 并停止，不会自动重复点击。结果不明时先人工核对笔记管理页。

### 其他常用命令

```bash
# 列出最近笔记，获取 noteId
node scripts/list.js 10

# 修改已发布笔记（只覆盖传入字段）
node scripts/publish.js --edit <noteId> --content-file ./note.txt --topics "充电宝,坐飞机"

# 用测试图片探测话题；会输入并回删探测词，不发布
node scripts/publish.js --probe-topics "双子座流星雨,流星雨" --images ./test.png

# 选择器与话题浮层自检
node scripts/selftest.js --image ./test.png --topics

# 删除预览（不会真正删除）
node scripts/delete.js '<noteId>' --title '<完整标题>'
```

删除是**不可恢复操作**。预览只核对目标并返回 30 分钟有效的一次性确认码；必须向用户展示目标与风险并取得明确同意后，才能使用同一 `noteId`、标题和确认码执行第二步。完整规则见 [删除说明](docs/delete-notes.md)。

## 环境配置

CLI 参数优先于环境变量；记录文件与删除确认码跟随实际选中的 profile 目录。

| 配置 | 默认值 | 作用 |
|---|---|---|
| `--profile` / `XHS_PROFILE` | `~/.workbuddy/xhs-profile` | 独立浏览器 profile；不同环境建议使用独立目录 |
| `--port` / `XHS_PORT` | `9333` | CDP 端口；同一端口只对应一个运行实例 |
| `CHROME_BIN` | 自动探测系统 Chrome | 指定 Chrome/Chromium 可执行文件 |
| `XHS_HEADLESS` | 未启用 | 设为 `1` 试验无头模式；交互登录需自行验证 |
| `XHS_PROXY_SERVER` | 未设置 | 云环境经本机中继出网时指定 Chrome 代理 |
| `XHS_CHROME_ARGS` | 未设置 | 追加浏览器启动参数，例如 `--disable-http2 --disable-quic` |
| `XHS_NO_SANDBOX` | 未设置 | 显式关闭沙箱；仅用于已理解风险的受控环境。root 运行会强制关闭 |

独立 profile 示例：

```bash
export XHS_PROFILE="$HOME/.doubaowork/xhs-profile"
export XHS_PORT=9444
```

共享默认 profile 时，平台自动保存的草稿可能被恢复到新页面。验证或接入新客户端时建议使用独立 `XHS_PROFILE` 与空闲端口，并在提交前核对当前账号和页面。详见 [主分支稳定性修复记录](docs/main-page-stability-fix.md)。

## Agent Skill 与 MCP

### Agent Skill

将 [SKILL.md](SKILL.md) 交给支持 Skill / 本地命令执行的 Agent。Skill 内已约定何时预览、何时发布、删除前如何要求用户确认，以及遇到风控、登录失效或未知提交结果时的处理方式。

### MCP Server

启动零依赖 stdio JSON-RPC 服务：

```bash
npm run mcp
```

本地 MCP 客户端配置示例：

```json
{
  "mcpServers": {
    "xhs-publish-browser": {
      "command": "node",
      "args": ["/absolute/path/to/xhs-publish-browser/scripts/mcp-server.js"]
    }
  }
}
```

MCP 共暴露 **20 个工具**：

- 发布与校验：`xhs_login_check`、`xhs_identity`、`xhs_quality`、`xhs_queue`、`xhs_list_notes`、`xhs_probe_topics`、`xhs_publish_note`、`xhs_verify_note`、`xhs_selftest`、`xhs_delete_note`
- 互动与搜索：`xhs_search`、`xhs_unread`、`xhs_notifications`、`xhs_read_comments`、`xhs_reply_comment`
- 数据与运营：`xhs_stats`、`xhs_report`、`xhs_track_author`、`xhs_comment_todos`、`xhs_collect_todos`

MCP 删除与 CLI 共用两步校验：首次调用返回预览和确认码，不会删除；客户端必须停下取得用户明确同意，再以相同目标和确认码调用。MCP 回复默认预览，`send=true` 必须传入预览返回的 24 位 `expectUserId`。MCP 新建本地图文或视频默认离线预览，线上预览与提交须携带 `previewId`。飞书归档与前台监测不暴露到 MCP。

MCP 的浏览器运行环境由服务进程继承；需要在豆包或其他环境使用时，请同时设置其 `XHS_PROFILE` 与 `XHS_PORT`。

## 可靠性设计

```mermaid
flowchart LR
  A["CLI / Agent Skill / MCP"] --> B["配置解析与运行诊断"]
  B --> C["独立 Chrome / Chromium · CDP"]
  C --> D["会话与拟人化输入"]
  D --> E["上传 / 填写 / 话题预检"]
  E --> F["完整内容回读与自查门禁"]
  F -->|"dry-run"| G["截图与结构化结果"]
  F -->|"显式 --publish"| H["单次点击与提交结果校验"]
  E --> I["删除：唯一目标校验 → 取消预览 → 一次性确认"]
```

- **精确回读**：标题、正文与话题必须与请求一致；无同名话题时可保留纯文本并提示，但不会误点近似话题。
- **重新验证正文**：话题探测前后的编辑器内容必须恢复，不能只看长度。
- **避免旧状态污染**：发布、自检、列表与删除使用独立新标签页；正常结束后关闭工作页。
- **一次提交**：触发发布后不因响应慢重复点击；未观察到明确成功结果时返回未知。
- **删除双重校验**：唯一 `noteId`、完整标题、唯一弹窗、一次性确认码与目标删除接口响应，任一项不匹配即停止。
- **不采集凭证**：不读取或导出 Cookie、鉴权头、签名参数；不提供绕过风控、关闭证书校验或直接重放敏感请求的路径。

更多模块边界与失败语义见 [架构说明](docs/architecture.md)，常见故障见 [排错手册](references/troubleshooting.md)。

## 兼容性

> 以下是截至 2026-12-16 的**已记录验证结果**。平台页面、网络出口和客户端版本变化后需要重新验收；未列出的组合不视为已支持。

| 环境 | 已验证 | 未完成 / 限制 | 记录 |
|---|---|---|---|
| macOS 本地独立 Chrome（当前 `main` 稳定路径） | 登录检查、选择器/话题自检、精确话题、无同名话题回退、`--precheck-topics`、多轮 dry-run | 本次复验未执行真实发布；删除需单独逐篇授权 | [稳定性修复](docs/main-page-stability-fix.md) |
| WorkBuddy 桌面端 | macOS 环境只读检查；登录/CDP 曾验证 | 共享 profile 曾恢复遗留草稿；WorkBuddy 运行环境当时拦截过 CLI 填表命令，需客户端侧复验 | [WorkBuddy 记录](docs/workbuddy-env-adaptation.md) |
| 豆包工作环境 | 配置解析、环境诊断、共享登录态下的预览记录 | 独立 `~/.doubaowork/xhs-profile` 与 9444 首次登录未验证；旧记录中的公共问题需在最新 `main` 复验 | [豆包记录](docs/doubao-work-env-verify.md) |
| Antigravity 本地 | 曾完成登录检查、预览、真实发布及管理页回查（较早基线） | 最新 `main` 的公开稳定性修复需在 Antigravity 侧重新执行一次干净 dry-run | [Antigravity 记录](docs/antigravity-p0-adapter.md) |
| Muse 云端 VM | 独立 Chrome 可启动并连接回环 CDP；托管浏览器由用户扫码后完成预览回读 | 独立 Chrome 扫码被 IP 风控拦截（`error_code=300012`）且无非 root 沙箱；独立路径未完成登录、预览或发布；托管浏览器结果不证明本仓库路径可用 | [Muse 记录](docs/muse-env-adaptation.md) |
| Windows / 其他 Linux 桌面 | 代码路径与单元测试 | 尚无该客户端的完整真实页面验收 | [回归与路线图](ROADMAP.md) |

Muse 验证中确认过平台出口 CA 会轮换：必须刷新隔离 NSS 库中的受信任 CA，不能以关闭证书校验代替。详见 [Muse P0 验证记录](docs/muse-p0-cloud-verify.md)。

## 已知限制

- 支持本地视频上传预览与回读核验，但视频/定时/声明的真实提交仍待目标环境实测；`--unschedule` / `unschedule: true` 仅支持预览。不适用于自动多账号切换或绕过平台风控。
- [发布设置](docs/publish-upgrade.md)必须按页面实际状态核对。无法确认时停止，不能去掉已要求的声明重试。
- 平台是社区应用而非稳定 API；改版可能影响选择器、输入行为或话题联想，需要运行 `selftest` 并按 [排错手册](references/troubleshooting.md) 更新选择器。
- 真实发布的最终可见性、审核结果与账号权限以创作平台为准；`accepted` 不等于审核通过或公开可见。
- 删除两步流程已通过模拟与接口证据验证，但真实页面删除仍应只在指定的可丢弃测试笔记上、取得逐篇明确授权后验收。
- 评论回复只针对指定的已有评论，不新建主评论、不点赞或删除；平台审核、折叠或接口延迟可能使新回复未即时回读（返回 `unverified`，需人工核对），且尚未做真实页面批量压测。
- Muse 托管浏览器自动化路线尚未由本仓库实现；当前云端真实页面登录与发布未通过验收。

## 文档

| 文档 | 内容 |
|---|---|
| [文档导航](docs/README.md) | 按用户、开发者、验证记录分类的完整索引 |
| [SKILL.md](SKILL.md) | Agent 操作规则与参数速查 |
| [架构说明](docs/architecture.md) | 模块职责、流程、状态和安全边界 |
| [删除说明](docs/delete-notes.md) | 两步删除、风险提示、接口证据与验证边界 |
| [回复评论说明](docs/reply-comments.md) | 评论回复的安全边界、选择器、回读判据与验证范围 |
| [排错手册](references/troubleshooting.md) | 按 `stage` 定位常见错误 |
| [路线图](ROADMAP.md) | 已完成事项、下一步与外部阻塞 |
| [发布流程](RELEASING.md) | 版本、Tag、GitHub Release 与公开发布前检查 |
| [变更日志](CHANGELOG.md) | 版本变化与兼容性说明 |
| [贡献指南](CONTRIBUTING.md) / [行为规范](CODE_OF_CONDUCT.md) | 开发、测试、提交与协作要求 |
| [安全策略](SECURITY.md) | 私密报告问题及凭证处理规则 |
| [差距分析与迭代规划](docs/差距分析与迭代规划.md) | 与参考项目的功能差距与后续方向 |

## 参与贡献

欢迎提交问题、文档、测试和经过验证的适配改进。

```bash
npm ci
npm test
node scripts/doctor.js
```

修改页面流程、选择器或提交/删除逻辑时，请同时提供自动化测试与目标环境真实验证结果；不要在测试中发布真实笔记或删除已有笔记，也不要提交登录态、Cookie、截图中的账号信息和真实笔记 ID。详细要求见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 安全

请不要在公开 Issue 中发布 Cookie、profile、二维码、代理凭据、包含账号信息的截图或未脱敏的真实笔记 ID。漏洞与敏感问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 致谢

- 设计思路参考社区项目 [xpzouying/xiaohongshu-mcp](https://github.com/xpzouying/xiaohongshu-mcp)；本项目聚焦图文发布、严格回读与跨客户端适配。
- 浏览器自动化基于 [Puppeteer](https://pptr.dev/) 的 `puppeteer-core`。

## 2.0 图文任务

默认按 [本地队列](docs/queue.md) 审稿。使用同一浏览器配置、相同本地图片及发布参数时，可继续原页面。仅在图片顺序和内容均能核对时续传；关闭、刷新、手工改动后先检查已有草稿。远程图片、视频、已有笔记编辑不参与续传。

提交响应缺少 ID 时，工具核对同一账号提交前后的管理页、标题、时间和状态。证据不足时不重发。已核实完整 ID 后可执行 `node scripts/verify.js --note-id ID --title 标题 --repair-ts 原记录时间`。不能据此补写缺少账号或提交起始时间的旧日志。

运行 `node scripts/workbuddy-skill.js` 输出 WorkBuddy 专用清单，打包时仅替换副本中的 SKILL.md。源清单供 Codex 使用。设置 XHS_TEST_CHROME 为 Chrome 可执行文件路径后运行 npm test，可额外验证本地模拟编辑页面。

MCP 新建本地图文或视频时先用 xhs_login_check 核验身份，再离线预览。线上预览及正式提交需携带返回的 previewId 和原始参数。账号、文案、图片或设置有改动时重新离线预览。远程链接不提供本地文件内容核验。

## License

[MIT](LICENSE)
