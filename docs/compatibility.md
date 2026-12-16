# 兼容性与验证范围

更新时间：2026-12-16。适用基线：`main` `f9de5e3`。本页汇总已验证范围，不构成对平台未来行为的保证。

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

## 验收规则

1. **不发布预览**：验证使用独立 profile 或确认无残留草稿；核对截图中的图片数、标题、完整正文、话题与预览区。
2. **真实发布**：必须有针对具体内容的明确授权；记录 `published`、`submissionStatus`，并以管理页回查作为业务确认，不用 `accepted` 代替审核结果。
3. **删除预览**：必须有指定可丢弃测试笔记的完整 `noteId` 和标题；只允许第二步前的风险预览。
4. **真实删除**：必须另有逐篇明确授权；一次只处理一篇，不重试 `unknown`。
5. **公共逻辑变更**：自动化测试通过后，至少在 macOS 本地 Chrome 上重新验证受影响流程；涉及其他环境时同步更新本页与对应记录。
