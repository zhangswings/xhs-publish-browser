# 主分支真实页面稳定性修复（2026-12-16）

- 基线：`origin/main` `230aec3`（含 Muse、Antigravity、豆包、WorkBuddy 环境验证记录）
- 修复分支：`codex/fix-main-page-stability`
- 范围：`lib/flow.js`、`lib/session.js` 与 `publish.js` / `selftest.js` / `list.js` / `delete.js` 工作页选择。

## 复现的问题

本机 macOS、Chrome 159、端口 9333、已登录独立 profile 的真实创作页面复现了环境验证记录中的两个公共问题：

1. **空编辑器话题探测误报未恢复**：`selftest.js --image <测试图> --topics` 与 `--precheck-topics` 输入话题词后回删失败。空 ProseMirror 编辑器的 `innerText` 是 `"\n"`（长度 1）；旧清理循环只按长度停止，删到 `"#"`（长度同为 1）便提前结束，导致 `"\n" !== "#"`，随后残留 `#`。
2. **重复执行复用受污染标签页**：在已残留测试草稿/输入的同一标签页上连续运行 `publish.js --topics ...`，平台话题联想不出现，已确认存在的话题（如「流星雨」「双子座流星雨」）被误报为无精确话题；回退的纯文本与正文连在一起，触发“正文回读与请求不一致”。相同流程在全新标签页中可正确插入话题；新页精确话题、无同名话题纯文本回退与 `--precheck-topics` 均已实测通过。

## 修复

- `lib/flow.js`：回删前读取当前完整内容，以 `shouldContinueProbeCleanup` 判断是否继续；空编辑器允许从 `"#"` 继续删到原始换行占位，探测到原文即停止。若长度已低于原文，或非空原文等长但内容不同，不再继续 Backspace，交由严格内容比对报告失败，避免损伤原文。
- `lib/session.js`：新增 `chooseWorkingPage`；`freshPage: true` 时通过 `browser.newPage()` 新建工作页，默认复用已有创作页的行为保持供测试使用。
- `scripts/publish.js`、`selftest.js`、`list.js`、`delete.js`：每次运行使用新标签页；`--login-check` 仍只开临时检查页。成功结束后关闭本次工作页；发布/探测可用 `--keep-open` 保留页面。
- 仍建议验证时显式使用独立 `XHS_PROFILE` / `XHS_PORT` 并在执行前核对当前页面。平台自动保存的草稿、共享 profile 的缓存和登录态隔离不由本修复代为清理。

## 验证结果

自动化：`node --test tests/*.test.js`，**51/51 通过**。新增两项覆盖话题回删内容复位与 freshPage 选择。

本机真实页面（同一已登录 profile 连续执行，均未点击发布）：

| 场景 | 结果 |
|---|---|
| `selftest.js --image <scratch/card.png> --topics` | `ok: true`，候选 12 个，含精确「流星雨」，`topicProbe.restored: true`，无失败项 |
| `publish.js --topics "流星雨,充电宝"`，2 张测试图 | `ok: true`，`uploaded: 2`、`topics: 2`、`topicCount: 2`、`imageCounter: "2/18"`、`published: false` |
| 紧接着 `publish.js --topics "双子座流星雨"`，1 张测试图 | `ok: true`，`uploaded: 1`、`topics: 1`、`topicCount: 1`、`imageCounter: "1/18"`、`published: false` |
| `publish.js --topics "不存在的测试话题CodexXYZ"` | `ok: true`，`topics: 0`、`topicCount: 0`、`topicsFailed` 含该词，保留纯文本并告警，`published: false` |
| `publish.js --topics "流星雨,充电宝" --precheck-topics`，1 张测试图 | `ok: true`，两词均有精确候选，`precheck.restored: true`、`delta: 0`，随后 `topics: 2`、`topicCount: 2`、`imageCounter: "1/18"`、`published: false` |

已目检第一轮 dry-run 截图：2 张测试图、标题、两段正文、蓝色话题 `#流星雨 #充电宝` 与右侧预览一致，未点击发布。截图、测试素材与账号信息仅留本地临时目录，未提交 Git。

## 尚未验证

- Muse 云端独立 Chrome 仍受出口 IP 风控（`error_code=300012`）和非 root 沙箱限制，未因本次本地修复而通过云端登录/预览。
- 本次未执行真实发布或删除；删除仍需按 `docs/delete-notes.md` 逐篇核对和用户明确确认。
- 未覆盖 Windows/Linux 图形环境、其他账号、其他网络或平台改版后的页面结构。
