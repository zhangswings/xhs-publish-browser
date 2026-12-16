# 架构说明

`xhs-publish-browser` 是单进程 Node.js 工具集，通过 Chrome DevTools Protocol（CDP）连接独立 Chrome/Chromium。CLI、Agent Skill 与 MCP 共享同一套配置、会话、页面流程和校验逻辑。

## 总览

```mermaid
flowchart TB
  subgraph Entrypoints[入口层]
    CLI["scripts/publish.js · selftest.js · list.js · delete.js"]
    MCP["scripts/mcp-server.js（stdio JSON-RPC）"]
    SKILL["SKILL.md（Agent 操作约定）"]
  end

  subgraph Runtime[运行基础]
    CFG["lib/config.js"]
    DOC["scripts/doctor.js · muse-cloud-check.js · workbuddy-env-check.js"]
    SESSION["lib/session.js"]
    HUMAN["lib/humanize.js"]
  end

  subgraph Flows[业务流程]
    PUBLISH["lib/flow.js：上传、填写、话题、回读、发布"]
    DELETE["lib/delete-flow.js：两步删除"]
    SELECT["lib/selectors.js：集中选择器"]
  end

  CHROME["独立 Chrome / Chromium（127.0.0.1 CDP）"]
  PLATFORM["小红书创作平台"]

  SKILL --> CLI
  MCP --> CLI
  CLI --> CFG
  CLI --> SESSION
  SESSION --> HUMAN
  SESSION --> CHROME
  CHROME --> PLATFORM
  PUBLISH --> SELECT
  DELETE --> SELECT
  CLI --> PUBLISH
  CLI --> DELETE
  DOC --> CFG
```

## 模块职责

| 模块 | 职责 | 关键约束 |
|---|---|---|
| `lib/config.js` | 解析端口、profile、数据目录 | 参数优先于环境变量；记录和确认码跟随选中 profile |
| `lib/session.js` | CDP 连接、工作页选择、登录分类、浮层关闭、状态读取 | 默认复用已有创作页；`freshPage` 创建独立工作页；登录只认预期页面与明确证据 |
| `lib/humanize.js` | 对数正态延迟、逐字输入、鼠标轨迹 | `precise` 模式关闭抖动，用于话题候选等小目标 |
| `lib/selectors.js` | 集中维护页面选择器 | 改版时只修改此文件，并通过 `selftest` 验证 |
| `lib/flow.js` | 上传、填写标题/正文、话题探测与插入、发布与结果校验 | 完整回读；只点精确话题；不重复提交；探测后必须恢复原文 |
| `lib/delete-flow.js` | 删除目标校验、预览、一次性确认码、删除结果判断 | 唯一 `noteId`、完整标题、唯一弹窗；提交前使确认码失效；不自动重试 |
| `scripts/mcp-server.js` | stdio JSON-RPC，校验参数并调用 CLI 脚本 | 不绕过 CLI 校验；删除预览和确认使用同一流程 |
| `scripts/doctor.js` | 只读诊断本机 Chrome、CDP、profile、代理与沙箱 | `ok: true` 不代表登录或可发布 |
| `scripts/*-env-check.js` | 不同客户端的只读适配检查 | 只报告前提和限制，不输出凭据；不证明业务操作可用 |

## 发布流程

1. **准备配置**：`resolveRuntime()` 解析 `--port`/`--profile`、环境和默认值。
2. **连接浏览器**：确认 CDP 可达；未运行时按运行环境启动；只绑定回环地址。
3. **选择工作页**：发布、自检、列表、删除新建标签页；登录检查使用临时检查页。
4. **确认登录**：导航到创作平台；只接受预期 origin、页面证据与导航结果。IP 风控、未登录、页面不可用、状态不明分别报告。
5. **上传与填写**：新建页逐张上传并核对 `N/18` 计数；标题用 React 兼容设置器；正文整段粘贴并按空行分段。
6. **话题**：探测只输入并回删，按完整内容验证恢复；插入只点精确同名候选，无法精确匹配时保留纯文本并告警。
7. **回读与自查**：核对标题、完整正文、图片计数、话题与页面错误提示。正文与请求不一致、平台把话题绑定到不匹配名称等情况阻断提交。
8. **提交**：只有显式 `--publish` 才点击发布按钮；接受预期受理页或结果路径作为受理信号，不把 `accepted` 当作审核通过；失败或超时时不重试同一操作。
9. **收尾**：保存结构化 JSON 与截图；记录文件写入实际 profile 对应的数据目录；关闭本次工作页并断开连接。

## 删除流程

永久删除采用两次独立执行：

1. **预览**：按完整 `noteId` 精确找到唯一卡片，匹配标题；点击卡片内删除按钮，核对唯一确认弹窗的不可恢复提示与完整标题；点击「取消」并确认关闭；保存一次性确认码。
2. **用户确认**：客户端必须停下，展示目标账号、标题、ID 与不可恢复风险。确认码本身不代表授权。
3. **执行**：同一目标与配置下校验确认码、有效期和当前弹窗；提交前使确认码失效；仅认可目标 `note_id` 的明确成功响应。空白页、文字提示或卡片消失都不足以报告成功，异常返回 `unknown` 并停止。

## 结果语义

| 字段 / 阶段 | 含义 | 调用方行为 |
|---|---|---|
| `ok: true`, `published: false` | 预览完成，未提交 | 核对截图与页面；需要发布时显式重跑并加 `--publish` |
| `published: true`, `submissionStatus: "accepted"` | 观察到预期提交受理信号 | 需要时在管理页回查；不代表审核通过或公开可见 |
| `submissionStatus: "unknown"` / `stage: "publish"` | 提交结果不明确 | 先人工核对管理页，不自动重试 |
| `loginStatus: "login_required"` | 当前环境未登录 | 在目标环境完成登录后重试 |
| `loginStatus: "ip_risk"` | 平台明确提示出口 IP 风险 | 停止，不绕过风控 |
| `stage: "selfcheck"` | 回读或门禁校验失败 | 查看错误与截图，不提交 |
| 删除 `stage: "confirm"`, `deleted: false` | 预览并取消，未删除 | 展示风险，等待用户逐篇确认 |
| 删除 `deleted: true` | 收到目标笔记的明确删除成功响应 | 可按结果记录；不自动处理其他笔记 |
| 删除 `stage: "unknown"`, `deleted: null` | 删除结果不明确 | 人工核对管理页，不自动重试 |

## 数据与隐私边界

- 登录态位于独立 Chrome profile；项目不读取、上传或导出 Cookie。
- 发布/删除记录与删除确认码位于所选 profile 的父目录；可通过 `--no-record` 关闭发布记录。
- 自动截图和验证日志只用于本地核对，不应提交含账号信息或其他笔记的截图。
- 云端代理、CA 与中继由部署环境提供；项目只提供显式配置入口和只读诊断，不提供绕过风控或关闭 TLS 校验的实现。
