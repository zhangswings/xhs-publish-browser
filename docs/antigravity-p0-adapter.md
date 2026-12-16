# Antigravity 环境适配与真实页面验证记录（2026-12-16）

- **基线分支 / 提交**：`origin/main`（`d0919a8`）
- **验证分支**：`antigravity/env-verify`
- **公共逻辑**：未改动 `lib/` 与 `scripts/`

## 1. 运行环境与限制

- **客户端**：Antigravity（macOS 本地工作区）
- **操作系统**：macOS 26.4.1（Build `25E253`，Darwin 25.4.0 arm64）
- **Node.js / npm**：`v26.15.0` / `11.21.3`
- **浏览器**：Google Chrome `159.0.8154.59`（`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`）
- **CDP 连接**：`http://127.0.0.1:9333` 可达（`attached` 复用已启动的独立 Chrome）
- **Profile 与隔离**：
  - 默认复用 `~/.workbuddy/xhs-profile`（与 WorkBuddy 默认配置共用，端口 `9333`）。
  - 如需在 Antigravity 中使用独立登录态，可通过环境变量隔离，不改动其他客户端默认目录：
    ```bash
    export XHS_PROFILE="$HOME/.gemini/xhs-profile"
    export XHS_PORT=9555
    ```
  - Antigravity 内置浏览器（`browser_sandbox`）与上述独立 Chrome profile **不共享**登录态与 Cookie。
- **网络 / 代理 / 显示**：本机直连，无代理配置，具备图形显示环境（`display: true`），非 root（`uid: 501`）。

## 2. 自动化测试与 MCP 冒烟

1. **原有单元测试**：
   - 命令：`node --test tests/*.test.js`
   - 结果：37/37 全部通过（`fail: 0`，耗时约 4.5s）。
2. **环境诊断**：
   - 命令：`node scripts/doctor.js`
   - 结果：`ok: true`，`browserAvailable: true`，`cdpReachable: true`，`port: 9333`，`startChromeExecutable: true`。
3. **MCP Server 冒烟**：
   - 命令：通过 stdio 向 `node scripts/mcp-server.js` 发送 `initialize` 与 `tools/list`
   - 结果：正常返回 `serverInfo`（`xhs-publish-browser` `1.2.0`）及工具列表（含 `xhs_login_check`、`xhs_list_notes`、`xhs_delete_note`、`xhs_probe_topics` 等）。

## 3. 真实页面验证（基于 `d0919a8`）

> 账号信息、笔记 ID 与真实标题已脱敏，原始截图仅保存在本地临时目录，未提交 Git。

| 验证项 | 执行命令 / 范围 | 结果 | 说明与证据 |
|---|---|---|---|
| 登录态检查 | `node scripts/publish.js --login-check --login-wait 0` | 通过 | `ok: true`，`login: "already"`，`started: "attached"` |
| 笔记列表读取 | `node scripts/list.js 5` | 通过 | `ok: true`，`count: 5`（返回当前账号最近 5 篇已发布笔记，已脱敏） |
| 选择器自检 | `node scripts/selftest.js --image <scratch/verify-card.png> --topics` | 部分通过 | `editor`（`div.tiptap.ProseMirror`）、`titleInput`、`publishWidget`（`xhs-publish-btn`）、`topicSuggestContainer`（`div.topic-container`）均命中；`topicSuggest` 失败：`无法读取探测前后的编辑器内容，不能确认已恢复` |
| 不发布预览（dry-run #1） | `node scripts/publish.js --title "Antigravity环境验证预览" --content-file <note> --images <img.png> --topics "双子座流星雨" --shot <dryrun.png>` | 失败（已拦截，未发布） | `uploaded: 1`，`paragraphs: 2`，`topicsFailed: ["双子座流星雨"]`；`selfcheck` 拦截（`title: ""`，`bodyLength: 0`，`imageCounter: ""`，`hasError: true`），截图显示页面停留在「笔记管理」页 |
| 不发布预览（dry-run #2） | 同上，去掉 `--topics` 参数 | 失败（已拦截，未发布） | `stage: "upload"` 报错：`未找到图片上传 input[type=file]` |
| 真实发布（`--publish`） | 未执行 | 未完成 | 无可丢弃测试笔记且未获针对具体笔记的发布授权 |
| 删除预览 / 真实删除 | 未执行 | 未完成 | 当前账号无指定的可丢弃测试笔记，且未获针对具体笔记的删除授权 |

## 4. 已知问题与建议

1. **当前阻塞点（公共逻辑，本轮未改动）**：
   - `selftest.js --topics` 在已上传测试图后，话题探测阶段报 `无法读取探测前后的编辑器内容，不能确认已恢复`。
   - `publish.js` 在连续执行时，首次出现填写后页面落回「笔记管理」导致 `selfcheck` 失败，第二次在已有标签页状态下报 `未找到图片上传 input[type=file]`。
2. **是否建议合入 `main`**：
   - 本分支仅更新 Antigravity 环境适配与实测记录文档，未改动 `lib/` 与 `scripts/` 公共逻辑，**可安全合入 `main`**（文档同步）。
   - 公共发布/话题探测在当前创作平台页面下的稳定性问题需另行在公共逻辑分支排查，**不建议在未复通 dry-run 前直接用于 `--publish`**。
