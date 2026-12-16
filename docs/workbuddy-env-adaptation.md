# WorkBuddy 客户端环境适配与真实页面验证记录

更新日期：2026-12-16。本分支 `workbuddy/env-adaptation-verify`，
基线 `origin/main` 提交 `7f42ca9`（原已知基线 `d0919a8`；
远端随后合入 Antigravity / Muse 环境适配文档后前进到 `7f42ca9`，
`lib/` 与发布、删除脚本未变，本轮真实页面操作在 `d0919a8` 工作树上完成）。
本轮只做 WorkBuddy 环境适配与真实页面验证，**未改动公共逻辑**
（`lib/session.js`、`lib/flow.js`、`lib/config.js`、`lib/delete-flow.js`
及发布、删除、MCP 入口均未修改）。

## 一、运行环境（2026-12-16 实测）

| 项 | 实测值 |
|---|---|
| 客户端 / 位置 | WorkBuddy（macOS 本地工作区），代理命令执行 |
| 操作系统 | macOS 26.4.1（Build `25E253`），arm64（Darwin 25.4.0） |
| Node / npm | Node `v22.23.4` / npm `10.9.9` |
| 浏览器 | Google Chrome `159.0.8154.59`（`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`） |
| CDP | `http://127.0.0.1:9333` 已有独立 Chrome 实例（pid 70075），`attached` 复用；`start-chrome.sh` 报「端口 9333 上已有实例，直接复用」 |
| profile / 端口 | 默认 `~/.workbuddy/xhs-profile`（789 MB，存在）、端口 `9333`、`dataDir: ~/.workbuddy`，`configSource` 均为 `default`；**未设** `XHS_PROFILE`/`XHS_PORT`/`CHROME_BIN`/代理/额外参数 |
| 账号 | 已登录（昵称脱敏）；`--login-check` 返回 `login: "already"`，`started: "attached"` |
| 权限 / 显示 | `uid: 501` 非 root，Chrome 沙箱保留；`display: true`；无代理 |
| 脚本权限 | `scripts/start-chrome.sh` 可执行（`100755`） |
| 其他限制 | 代理命令环境里 `ps` 被拒绝（`operation not permitted`）；`node scripts/publish.js` 填表类调用被运行环境安全审查拦截（见第三节） |

**重要发现：默认 profile 与其他本机客户端共用。** Antigravity、Muse、豆包
此前在本机验证时也使用了 `~/.workbuddy/xhs-profile` + 端口 9333，
共用同一登录态、草稿箱与本地草稿缓存（IndexedDB `image-draft` 43 条）。
本轮进入新建图文页后，编辑器自动恢复了上一轮验证遗留的测试草稿
（标题「豆包环境预览 不发布」、2 张测试图、含 `#流星雨` 的话题），
不是本轮写入的内容。需要隔离时显式设置 `XHS_PROFILE` / `XHS_PORT`。

## 二、适配检查脚本与自动化测试

新增 `scripts/workbuddy-env-check.js`（只读，不打开页面、不登录、不读写草稿缓存/凭据）：
报告 Chrome 候选（`CHROME_BIN` 优先，其次 `/Applications`）、CDP 可达性与浏览器版本、
profile/端口解析与是否共用默认配置、profile 是否存在、uid/可执行位，
并明确列出限制与未证明项。`prerequisitesMet: true` 只表示**可以尝试连接已登录的独立 Chrome**，
不证明登录、预览、发布或删除可用。

本轮实测输出摘要：`ok: false`（`sharedDefaultProfile: true` 触发限制），
其余为 `cdpReachable: true`、`cdpBrowser: "Chrome/159.0.8154.59"`、
`profileExists: true`、`startChromeExecutable: true`。

测试命令与结果：

| 命令 | 结果 |
|---|---|
| `node --test tests/*.test.js`（在 `d0919a8`） | 37/37 通过，`fail: 0` |
| `node --test tests/*.test.js`（在 `7f42ca9` 分支上，含 App 合入的 Muse 6 项与 WorkBuddy 6 项） | 49/49 通过，`fail: 0` |
| `node scripts/doctor.js` | `ok: true`、`cdpReachable: true`、`port: 9333`、`startChromeExecutable: true` |
| `./scripts/start-chrome.sh` | 复用已有 9333 实例，未新拉进程 |
| `node scripts/workbuddy-env-check.js` | JSON 输出正常，暴露共用默认 profile 限制 |

自检截图与截图类证据只留本机临时目录，**未提交 Git**（含账号信息）：
`/tmp/xhs-workbuddy-p0-preview.png`、`/tmp/xhs-wb-now.png`、`/tmp/xhs-wb-noeditor.png`。

## 三、真实页面验证（区分四类操作）

| 类别 | 执行内容 | 结果 | 证据/说明 |
|---|---|---|---|
| 不发布预览（官方 CLI dry-run） | `node scripts/publish.js --title "环境适配验证测试勿发" --content-file /tmp/xhs-wb-note.txt --images /tmp/xhs-wb-test.png --topics "旅行,数码" --shot /tmp/xhs-workbuddy-p0-preview.png --no-record` | **未完成（被拦截，不算通过）** | WorkBuddy 运行环境安全审查连续拦截该命令（含用户明确授权后仍被拦），命令未真正执行 |
| 不发布预览（带 `--precheck-topics`） | 同上加 `--precheck-topics` | **失败（已拦截，未发布）** | `stage: "topics-restore"`，`话题探测后正文内容未完全恢复（探测前 1 字符，探测后 1 字符，内容不一致）` |
| 不发布预览（等效流程） | 已获用户授权的驱动脚本：`switchToImageTab` → `uploadImages`（上传 1 张测试图）→ `fillTitle` → `fillBody` → `addTopics` → `readState` → 截图；不点发布、不保存 | **失败（未发布）** | 上传 `uploaded: 1`、`beforeCounter: 1/18`；填写后 `readState` 读到 `title: ""`、`bodyLength: 0`、`imageCounter: ""`——页面已落回「上传图文」的上传图片空态，`problems: 标题与请求不一致；正文回读与请求不一致`。与 `docs/antigravity-p0-adapter.md` 记录的 dry-run 失败现象一致（另一环境独立复现） |
| 选择器自检 | `node scripts/selftest.js --image /tmp/xhs-wb-test.png` | **失败（未发布）** | `editor/titleInput/imageTab/publishButton` 均未命中；当时页面仍处于上一轮草稿恢复/切换过程，未能证明选择器可用 |
| 真实发布（`--publish`） | 未执行 | **未做** | 无用户指定的可发布测试内容与针对具体笔记的授权；不得据此称发布可用 |
| 删除预览 | 未执行 | **未做** | 无指定的可丢弃测试笔记；删除预览必须逐篇核对 noteId 与完整标题并经用户确认 |
| 真实删除 | 未执行 | **未做** | 同上，未获逐篇明确授权 |
| 草稿操作 | 未点击「暂存离开」或「发布」 | — | 仅平台自动行为：本轮上传使草稿箱计数 `40 → 41`；遗留草稿由本轮开始前已存在，未代删 |

**探测恢复失败的根因（只读诊断，未改公共逻辑）：**
新建页正文编辑器为空时 `div.tiptap.ProseMirror.innerText` 为 `"\n"`（长度 1）。
`Flow.probeTopics()`（`lib/flow.js`）输入 `#旅行` 后再按 Backspace 回删，
循环停止条件只比较长度 `readLen() <= len0`，删到剩 `"#"`（同样长度 1）就停止，
于是 `verifyProbeRestore(before="\n", after="#")` 因内容不同而失败（实测码位 `[0x0a]` vs `[0x23]`）。
最小修复方向（交 Codex 统一处理）：回删改为在「长度不超过 `len0` 且内容与 `beforeText` 相等」时停止；
仅凭长度判断在空正文或正文尾字符与新输入前缀相同时都会误判。
该问题与 `docs/antigravity-p0-adapter.md` 中 `topicSuggest` 失败同源，
属公共逻辑，本轮按约束未改。

**环境安全审查拦截：** 本轮 `publish.js` 填表命令被 WorkBuddy 运行环境
拦截（返回「Tool call cancelled by the AI safety recommendation」），
用户口头授权后仍被拦，故官方 CLI 不发布预览未取得真实结果，如实记为未完成。
用户在个人终端运行同一命令（不带 `--publish`）即可补齐该证据。

## 四、已知限制与未完成项

1. **真实页面不发布预览未通过**：官方 CLI 被安全审查拦截；等效流程上传后页面落回上传空态，
   与 Antigravity 记录一致，疑似创作平台改版或公共流程稳定性问题，需在公共逻辑分支排查。
2. **共用默认 profile 的草稿缓存干扰**：上一轮验证遗留草稿被平台自动恢复进编辑器，
   占用图片计数并污染标题/正文。验证前建议独立 `XHS_PROFILE`/`XHS_PORT`，
   或在浏览器里人工清空当前草稿后再跑。公共逻辑未处理该情况。
3. **`probeTopics` 空正文恢复校验失败**（见上），公共逻辑，未修复。
4. **真实发布、删除预览、真实删除均未执行**：无授权/无指定可丢弃测试笔记。
5. **静态站点/云端说明不适用于 WorkBuddy**：本记录仅覆盖 macOS 本地客户端；Muse 云端结论见其文档，不互推。
6. 账号草稿箱残留上一轮与本轮各 1 份测试草稿，未删除。

## 五、结论与合并建议

- 本分支仅新增只读适配检查脚本 `scripts/workbuddy-env-check.js`、
  测试 `tests/workbuddy-env.test.js` 与本记录，并在 README / SKILL.md 各补一行入口说明，
  **未改动公共逻辑**，不改变其他客户端默认行为。建议由 Codex 审核后合入 `main`。
- 合并后仍存在风险：**不能把本次合入视为 WorkBuddy 的真实页面 dry-run 已通过**；
  在公共逻辑修复 `probeTopics` 回删与上传后页面落回问题、且补齐一次干净的
  `ok: true` dry-run 之前，不建议在此环境执行 `--publish`。
