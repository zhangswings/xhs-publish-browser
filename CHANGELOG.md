# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 的格式，版本号遵循语义化版本约定。历史记录按仓库提交整理；未完成验收的能力不会被列为已支持。

## [Unreleased]

### Planned

- 在最新 `main` 上复验 WorkBuddy、豆包、Antigravity 的清洁 profile 预览流程。
- 设计 Muse 支持的托管浏览器/连接器路线，或等待平台提供可用的独立浏览器登录与沙箱条件。
- 研究可见范围、原创/AI 声明、定时发布的可回读校验；在可靠前保持门禁阻断。

## [2.0.0] - 2026-12-31

### Added

- 离线审稿与版本队列（`lib/queue.js`、`scripts/queue.js`）：默认本地生成预览，降低平台草稿堆积；支持本地质检（`lib/preflight.js`、`lib/quality.js`、`scripts/quality.js`）。
- 账号核验与隔离（`lib/identity.js`、`scripts/identity.js`、`XHS_ACCOUNT`）：记录最近成功登录账号作为离线任务 hints，不绑定特定个人账号；提供独立后台标签与 CDP 校验（`lib/cdp.js`）。
- 同任务编辑页续传与防误发校验（`lib/resume.js`、`lib/editor-guard.js`）：保护图片顺序、正文与话题一致性，未决提交禁止重复点击。
- 发布核验与回执补全（`lib/verify-publish.js`、`lib/receipt.js`、`scripts/verify.js`）：支持管理页差量核验、同标题受理拦截与带完整证据链的记录补全。
- 地点选择、视频预览、定时编辑预览及逐行正文保留（`lib/video.js`、`lib/publish-settings.js`、`lib/flow.js`）。
- 扩展为 20 个 MCP 工具（`lib/community-tools.js`、`scripts/mcp-server.js`），新增通知查询、搜索与评论洞察、账号/笔记数据统计、日报周报、本地看板、作者追踪、评论待办及 CLI 可选飞书归档。
- WorkBuddy 专用清单生成脚本 `scripts/workbuddy-skill.js`。

### Changed

- 正文填写改为逐行粘贴并用 Enter 分隔，保留段落内的列表换行，空行分隔段落；话题联想增加异步等待。
- 升级 `ws` 依赖至 `8.23.4`（`npm audit` 0 漏洞）。
- 整合公开版评论读取、指定评论回复及通用 AI 工作台接入说明，保留既有 CLI 与文档。

### Security

- 取消定时（`--unschedule` / `unschedule: true`）仅允许预览、禁止与 `--publish` / `publish: true` 同用，避免关闭定时开关后误触立即公开发布。
- 评论回复发送（`--send` / `send: true`）必须传入并核对预览返回的 24 位账号 ID（`--expect-user-id` / `expectUserId` 或 `XHS_EXPECT_USER_ID`），切号即中止且不覆盖最近登录记录。
- 通知列表打开可能清除未读标记，须显式授权；归档脚本默认本地预览，不暴露到 MCP，仅在显式 `--write` 且字段与快照时间匹配时追加。

### Breaking Changes

- MCP `xhs_publish_note` 新建本地图文或视频默认执行离线预览，线上预览或提交须携带同账号同素材生成的 `previewId`。
- `scripts/reply-comments.js --send` 与 MCP `xhs_reply_comment`（`send=true`）新增必填预览账号 ID（`--expect-user-id` / `expectUserId`）。
- `--unschedule` / `unschedule: true` 不可再与 `--publish` / `publish: true` 组合使用。

### Known limitations

- 本次整合验证覆盖离线模拟、模拟账号、隔离 Chrome 本地测试页及 GitHub CI；发布、评论发送、删除、定时变更、通知标已读及飞书写入均未在真实账号上执行。
- 真实页面视频/定时/声明提交与 WorkBuddy 实际导入仍待目标环境复验。

## [1.4.0] - 2026-12-17

### Added

- 只读评论抓取 CLI `scripts/read-comments.js`：打开笔记链接（支持 xhslink 短链），自动展开「展开 N 条回复」并滚动加载，输出笔记正文与评论区（主评论 + 楼中楼，含作者、是否作者、时间、地区与赞数），支持 `--json`、`--out`、`--limit`、`--shot`；全程只读，不点赞、不回复、不发布。
- 评论回复 CLI `scripts/reply-comments.js`：默认 dry-run 只定位并预览，`--send` 才以当前登录账号提交；支持单条与 `--plan` 批量、按 `commentId` 或 `author` + `expect` 定位（多条命中返回 `ambiguous`，不猜目标）、同线程同文案幂等跳过（`--force` 覆盖）、发送后回读同线程回复，未回读到返回 `unverified` 且不自动重试。
- [回复评论说明](docs/reply-comments.md)：安全边界、评论区 DOM 与选择器、逐字输入与回读判据、2026-12-17 真实验证与本地 mock 覆盖范围；新增 10 项不依赖浏览器的参数与解析测试。

### Changed

- README 与兼容性文档突出“不绑定模型或 AI 客户端”的 CLI / MCP / Skill 通用接入方式，明确区分协议兼容、已有环境验证与未逐一验收的客户端，覆盖 Codex、WorkBuddy、豆包工作、Antigravity、Claude、Cursor、DeepSeek Harness 等使用场景。

### Fixed

- 话题插入与探测改用真实按键输入（逐键 keydown/keypress），修复小红书话题联想浮层不弹出、导致话题预检与绑定失败的问题。

### Known limitations

- 评论读取与回复未提供 MCP 工具，仅 CLI 入口；评论回复尚未做真实页面批量压测，仅验证于指定笔记下的少量回复与本地 mock 页面。
- 评论回复后若平台审核、折叠或接口延迟导致未能即时回读，返回 `unverified` 需人工核对评论区，不自动重试。

## [1.3.1] - 2026-12-16

### Security

- 选择复用工作页时严格比较创作平台 URL `origin`，拒绝包含目标域名的伪造地址；补充精确 origin 与伪造 URL 的回归测试。

## [1.3.0] - 2026-12-16

### Added

- 面向 Agent 的 MCP 删除工具 `xhs_delete_note`：先预览并返回一次性确认码，用户逐篇确认后再执行。
- 删除流程的模拟页面与 CLI 校验覆盖：唯一目标、确认弹窗、取消结果、确认码失效、接口响应与未知结果。
- 统一运行时配置解析 `lib/config.js`；记录与删除确认码跟随实际选中的 profile。
- 运行时要求更新为 Node.js `>=22.12.0`，CI 覆盖 Node 22 / 24 / 26；依赖升级到 `puppeteer-core` 26.2.0。
- Muse、WorkBuddy 只读环境检查脚本及多环境验证记录。
- 文档导航、架构说明、兼容性矩阵、贡献指南、安全策略、行为规范、路线图与本变更日志。
- 自动化测试与基础语法 CI 配置。

### Changed

- 删除从实验脚本提升为 CLI 与 MCP 的受控功能，保留不可恢复风险提示与人工确认边界。
- 发布、自检、列表与删除每次使用新标签页，避免上一轮草稿或输入状态影响下一次运行；正常结束后关闭工作页。
- 话题探测必须显式提供测试图片或授权测试笔记，不再自动借用最近笔记。
- 发布记录文件位置统一跟随实际 profile；默认 profile 保持 `~/.workbuddy/xhs-profile`。

### Fixed

- 登录检查在导航失败时不采信旧页面状态；只接受预期创作平台页面。
- IP 风控仅在明确证据（如 `error_code=300012`、明确页面提示）时分类，不再把所有登录错误页归为风控。
- 标题、正文、图片与话题执行更严格的完整回读；编辑模式未传正文时不再误判为空正文。
- 话题探测按完整内容复位，修复空编辑器残留 `#` 导致预检/自检误报的问题。
- 带空格话题与平台规范名的校验、无同名话题纯文本回退与多轮 dry-run 稳定性得到修复。
- 修复 `scripts/start-chrome.sh` 执行权限丢失的回归，并增加 CI/诊断守卫。

### Security

- 删除第二步在点击确认前使确认码失效，且仅认可目标笔记的明确删除响应。
- 不引入敏感请求采集/重放工具；验证截图、Cookie、二维码、代理凭据不进入仓库。
- 代理、CA、沙箱条件仅作为显式环境配置和只读诊断，不提供关闭证书校验或绕过风控的路径。

### Known limitations

- Muse 云端独立 Chrome 登录仍受出口 IP 风控与非 root 沙箱限制；托管浏览器预览通过不等于本仓库 CDP 路径通过。
- 真实页面删除仍应以指定可丢弃测试笔记逐篇验收；自动流程不替代用户同意。
- 定时发布停用；可见范围、原创/AI 声明目前不能可靠回读，相关自动提交被阻断。
- Windows 与其他 Linux 桌面的完整真实页面路径尚未验收。

## [1.2.0] - 2026-12-14

### Added

- URL 图片解析、可见范围、定时发布、原创声明与 AI 生成内容声明参数。
- MCP Server 与跨平台命令入口。

### Notes

- 受后续页面回读限制影响，1.3.0 中定时发布暂停，部分发布设置仅用于预览后手动完成。

## [1.1.0] - 2026-12-13

### Added

- 基于 Node.js 与 `puppeteer-core` 的独立 Chrome CDP 发布 CLI。
- 图文上传、标题/正文填写、话题匹配、发布前自查与结构化结果。
- 拟人化输入节奏、集中选择器管理与基础排错文档。
