# 兼容性与验证范围

更新时间：2026-12-31。适用公开版本：`v2.0.0`。本页汇总已验证范围，不构成对平台未来行为的保证。

## 通用接入方式与协议兼容

本项目不依赖模型 API，也不绑定客户端品牌。兼容性分为三层：

| 层级 | 接入协议 | 适用宿主 | 验证口径 |
|---|---|---|---|
| 本地命令 | CLI + 标准环境变量 | Codex、WorkBuddy、豆包工作、Antigravity、其他能执行本地命令的 Agent Harness | CLI 本身有自动化测试；各宿主按下方状态单独验收 |
| 工具调用 | stdio MCP JSON-RPC | Claude Desktop、Claude Code、Cursor 等支持 MCP 的客户端 | 服务端已有工具清单、参数校验与初始化测试；未逐一做客户端侧真实验收 |
| 操作规则 | `SKILL.md` | 能加载 Skill 或按 Markdown 指令执行本地动作的 Agent | 规则随仓库维护；宿主是否支持 Skill 加载与命令执行由该宿主决定 |

DeepSeek、Claude 是模型或模型服务；WorkBuddy、Codex、Antigravity、Claude Desktop、Cursor、Harness 是承载 Agent 的宿主或客户端。使用 DeepSeek 等模型的 Harness 只要支持本地命令、MCP 或 Skill 中的任一种方式，就可以调用本项目，不需要改动发布核心逻辑。

客户端名称仅用于说明协议适用范围或已有验证记录，不表示官方合作、认证或背书。通常需要本地 Node.js 与独立 Chrome 可访问；不支持本地命令的纯网页或移动聊天窗口不能直接运行本仓库。

## 平台与运行时

| 组合 | 独立 Chrome / CDP | 登录检查 | 不发布预览 | 真实发布 | 删除 | 状态 |
|---|---|---|---|---|---|---|
| macOS + 系统 Chrome | 已验证 | 已验证 | 已验证（多轮、含精确话题/无同名话题/预检） | 有历史成功记录；最新稳定性提交未重做真实发布 | 有历史接口证据；当前实现需指定测试笔记验收 | 本机稳定路径 |
| Linux 图形桌面 | 脚本支持 | 未独立验收 | 未验收 | 未验收 | 未验收 | 待验证 |
| Muse 云端 VM（独立 Chrome） | 启动与回环 CDP 已验证 | 页面可判定 `login_required`；扫码被风控 | 未完成 | 未完成 | 未完成 | 外部环境阻塞 |
| Muse 托管浏览器 | 非本仓库 CDP 路径 | 用户人工扫码成功 | 人工操作填表回读通过 | 未执行 | 未执行 | 仅证明托管流程 |
| Windows | 代码保留 | 未验收 | 未验收 | 未验收 | 未验收 | 不做可用性承诺 |

## 客户端适配状态

### WorkBuddy（macOS 本地）

- `scripts/workbuddy-env-check.js` 提供只读 Chrome、CDP、profile 与默认配置检查。
- 历史验证确认登录与 CDP 连接可用，同时发现共用默认 profile 可能恢复遗留草稿。
- 该验证记录中 WorkBuddy 运行环境曾拦截 `publish.js` 填表命令，因此 WorkBuddy 侧尚未取得完整官方 CLI dry-run 证据，需要在最新 `main` 上复验。
- 记录：[workbuddy-env-adaptation.md](workbuddy-env-adaptation.md)。

### 豆包工作环境（macOS 本地）

- `XHS_PROFILE` / `XHS_PORT` 与 `--profile` / `--port` 可显式选择环境，记录文件与确认码跟随实际 profile。
- 历史验证使用共享登录态（`~/.workbuddy/xhs-profile`、9333），在该条件下完成过预览；独立 `~/.doubaowork/xhs-profile` 与 9444 首次登录未验证。
- 该记录发现的话题回删问题已在 `f9de5e3` 修复，应在最新 `main` 重新执行 clean dry-run。
- 记录：[doubao-work-env-verify.md](doubao-work-env-verify.md)。

### Antigravity（macOS 本地）

- 较早基线记录过登录/退出/重登、预览、受限账号未知结果处理、真实发布与管理页回查。
- 在中间基线 `d0919a8` 上发现的话题回删与页面状态问题已由 `f9de5e3` 修复；修复后的独立复验由 Codex 在本机执行，尚需在 Antigravity 客户端内重新确认。
- 记录：[antigravity-p0-adapter.md](antigravity-p0-adapter.md)。

### Muse（云端 VM）

- Ubuntu 24.04.5、root、无图形显示；Chrome for Testing 可经回环 CDP 启动。
- 出网依赖平台代理；Chrome 直连代理失败，需本机中继；平台 CA 会轮换，需刷新隔离 NSS 库并保持证书校验开启。
- 独立 Chrome 扫码被 IP 风控拦截（`error_code=300012`），非 root 沙箱不可用；独立路径未完成登录、预览或发布。
- 用户在托管浏览器中扫码并完成填表回读，但托管会话与本仓库 CDP 流程不共享，不能视为本仓库云端自动化通过。
- 记录：[muse-env-adaptation.md](muse-env-adaptation.md)、[muse-p0-cloud-verify.md](muse-p0-cloud-verify.md)。

### Claude Desktop / Claude Code / Cursor 等 MCP 客户端

- 通过 `scripts/mcp-server.js` 的标准 stdio JSON-RPC 入口接入，工具清单与参数校验有自动化测试。
- 需要在客户端配置中指向本机 Node.js 与仓库绝对路径，并保证服务进程继承正确的 `XHS_PROFILE`、`XHS_PORT` 与 Chrome 环境。
- 本项目未在这些客户端中逐一完成真实页面验收；协议兼容不等同于客户端侧可用性认证。

### DeepSeek / 其他模型驱动的本地 Harness

- 本项目不调用 DeepSeek、Claude 或其他模型 API；模型选择与推理能力由宿主负责。
- 只要 Harness 能执行本地 CLI、连接 stdio MCP 或加载 Skill，就可以调用；目前没有针对某一个 Harness 产品的专属适配层或端到端验收结论。
- 验证时应确认宿主确实运行在能够访问独立 Chrome 的机器上，并遵循与 CLI/MCP 相同的 dry-run、用户确认与未知结果停止规则。

## 验收规则

1. **不发布预览**：验证使用独立 profile 或确认无残留草稿；核对截图中的图片数、标题、完整正文、话题与预览区。
2. **真实发布**：必须有针对具体内容的明确授权；记录 `published`、`submissionStatus`，并以管理页回查作为业务确认，不用 `accepted` 代替审核结果。
3. **删除预览**：必须有指定可丢弃测试笔记的完整 `noteId` 和标题；只允许第二步前的风险预览。
4. **真实删除**：必须另有逐篇明确授权；一次只处理一篇，不重试 `unknown`。
5. **公共逻辑变更**：自动化测试通过后，至少在 macOS 本地 Chrome 上重新验证受影响流程；涉及其他环境时同步更新本页与对应记录。

## 2.0 整合验证范围

本版跨功能验证覆盖模拟页面、模拟账号、离线队列和独立 Chrome 的本地测试页。历史记录不代表当前线上实测。发布、评论发送、删除、定时变更、通知标已读和飞书写入均未在真实账号上执行。
