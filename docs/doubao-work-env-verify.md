# 豆包工作环境适配与真实页面验证记录

- 日期：2026-12-16
- 仓库：`git@github.com:zhangswings/xhs-publish-browser.git`
- 分支：`doubao-work-env-adapt-verify`
- 基线：`origin/main` = `d0919a8`（`Expose guarded deletion through MCP and validate modal controls`）
- 范围：仅豆包工作环境适配核对与真实页面验证；未修改 `lib/session.js`、`lib/flow.js`、`lib/config.js`、`lib/delete-flow.js` 及发布/删除/MCP 入口等公共逻辑。

## 运行环境

| 项目 | 实测结果 |
| --- | --- |
| 系统 | macOS 26.4.1 (25E253), arm64 |
| Node / npm | Node v22.23.2 / npm 10.9.8 |
| 浏览器 | Google Chrome 159.0.8154.59（`/Applications/Google Chrome.app`） |
| 当前 CDP | 仅 `127.0.0.1:9333` 在线；`9444` 无 CDP |
| 当前 profile | `$HOME/.workbuddy/xhs-profile`（已存在，与 WorkBuddy 共用登录态） |
| 豆包独立 profile | `$HOME/.doubaowork/xhs-profile` 不存在（按用户要求本轮不验证 9444 首次登录） |
| 代理 / 无头 / 额外参数 | 未设置 `XHS_PROXY_SERVER`、`XHS_HEADLESS`、`XHS_CHROME_ARGS` |
| 权限 | uid 501，非 root；`scripts/start-chrome.sh` 可执行 |

本轮真实验证显式使用：

```bash
export XHS_PROFILE="$HOME/.workbuddy/xhs-profile"
export XHS_PORT=9333
```

这样不改变默认 profile 规则，只复用当前已登录的 CDP 浏览器。注意：端口已有 CDP 浏览器时工具会直接复用，无法仅凭 `XHS_PROFILE` 切换或确认账号。

## 适配结论

1. 现有 `main` 已通过 `XHS_PROFILE`、`XHS_PORT`（以及 `--profile`、`--port`）支持显式选择 profile 与端口；`doctor.js`、`publish.js`、`list.js`、`delete.js` 均遵循 `lib/config.js` 的 `resolveRuntime()`，记录与确认码文件跟随实际 profile 目录。
2. 豆包工作环境只需要显式设置环境变量，不需要修改公共配置解析逻辑，也不需要改变其他客户端默认登录目录（默认仍为 `~/.workbuddy/xhs-profile`）。
3. 本轮没有新增或修改运行时代码，仅补充本验证记录。

## 自动化与诊断命令

```bash
node scripts/doctor.js
XHS_PROFILE="$HOME/.doubaowork/xhs-profile" XHS_PORT=9444 node scripts/doctor.js
node --test tests/*.test.js
```

实测结果：

- 默认诊断：`ok:true`，`cdp:true`，`port:9333`，`profileExists:true`，`configSource:default/default`。
- 显式豆包环境诊断：`ok:true`（仅表示浏览器可启动配置），`cdp:false`，`port:9444`，`profileExists:false`，`configSource:env/env`。
- 自动化测试：`37 tests / 37 pass / 0 fail`。

## 真实页面验证

### 1. 登录检查与笔记列表（只读）

```bash
XHS_PROFILE="$HOME/.workbuddy/xhs-profile" XHS_PORT=9333 \
  node scripts/publish.js --login-check --login-wait 0

XHS_PROFILE="$HOME/.workbuddy/xhs-profile" XHS_PORT=9333 \
  node scripts/list.js 5
```

结果：

- 登录检查：`ok:true`，`login:"already"`，`started:"attached"`。
- 列表读取：`ok:true`，读取前 5 条成功；后续 `list.js 12` / `list.js 30` 未找到测试笔记 `<测试笔记ID>`（标题「豆包工作通路验收」）。

### 2. 发布「不发布预览」（不点击发布）

```bash
export XHS_PROFILE="$HOME/.workbuddy/xhs-profile"
export XHS_PORT=9333
node scripts/publish.js \
  --title "豆包环境预览 不发布" \
  --content-file /tmp/doubao-env-note.txt \
  --images /tmp/xhs-test-1.png /tmp/xhs-test-2.png \
  --topics "流星雨,充电宝" \
  --shot /tmp/doubao-env-preview.png
```

在发布页没有残留草稿时，实测通过：

```json
{"ok":true,"mode":"create","started":"attached","login":"already","uploaded":2,"paragraphs":2,"title":"豆包环境预览 不发布","bodyLength":71,"topics":2,"topicsFailed":[],"topicCount":2,"imageCounter":"2/18","hasError":false,"published":false}
```

核对截图（本地 `/tmp/doubao-env-preview.png`，含账号信息，未提交 Git）：2 张测试图、标题、两段正文（保留空行分段）、`#流星雨 #充电宝` 两个话题均已填入；页面未执行发布。

### 3. 话题预检 `--precheck-topics`（当前公共逻辑缺陷）

```bash
XHS_PROFILE="$HOME/.workbuddy/xhs-profile" XHS_PORT=9333 \
  node scripts/publish.js \
    --title "豆包环境预览 不发布" \
    --content-file /tmp/doubao-env-note.txt \
    --images /tmp/xhs-test-1.png /tmp/xhs-test-2.png \
    --topics "流星雨,充电宝" \
    --precheck-topics \
    --shot /tmp/doubao-env-precheck.png
```

实测失败：

```json
{"ok":false,"stage":"topics-restore","error":"话题探测后正文内容未完全恢复（探测前 1 字符，探测后 1 字符，内容不一致）"}
```

原因定位（`lib/flow.js`，基线 `d0919a8`）：

- 空 ProseMirror 编辑器 `innerText` 为 `"\n"`（长度 1）。
- `probeTopics()` 回删循环按 `readLen() <= len0` 判断停止；输入 `#流星雨` 后删到长度 1 时停止，编辑器残留 `"#"`。
- `verifyProbeRestore()` 对完整内容做严格比较，发现 `"\n" !== "#"`，抛出 `topics-restore`。

影响与复现：

- 该问题属于公共逻辑 `lib/flow.js`，本轮按要求未修改，交由 Codex 统一处理。
- 失败会留下平台自动保存草稿（测试图 + 残留 `#`）。若不清空草稿就重跑「不发布预览」，会出现标题/正文回读为空、图片计数从 `1/18` 起算，从而被自查门禁拦截并返回 `stage:"selfcheck"`。
- 建议 Codex 修复方向：回删应以内容复位为准（例如循环回删到内容等于探测前内容/空内容，而不是只比较 `innerText.length`），并覆盖空编辑器、仅换行、已有正文三种场景的恢复测试。

## 未完成项与限制

1. **删除预览 / 真实删除未执行**：测试笔记 `<测试笔记ID>` 已不在笔记管理列表（`list.js` 12/30 条均未找到），且没有其他已明确授权的具体测试笔记。删除必须逐篇两步确认，因此本轮不执行删除预览或真实删除。
2. **真实发布未执行**：没有具体笔记的用户明确授权，未传 `--publish`。
3. **豆包独立 profile 未验证**：按用户要求，不验证 `~/.doubaowork/xhs-profile` + 9444 的首次登录及该端口真实页面联调；本轮真实验证使用的是与 WorkBuddy 共用的 9333 登录态。账号隔离和独立 profile 的登录态需后续单独验收。
4. **测试草稿残留**：话题预检失败及预览测试在发布页留下了平台自动保存草稿。已尽量清理标题/正文与图片，但平台要求至少保留 1 张图片，最后 1 张测试图无法通过删除按钮移除；未执行发布。建议在账号后台手动删除该测试草稿（内容为测试图，无敏感信息）。未发布任何公开笔记。
5. **公共配置解析未改动**：现有环境变量与 `--profile`/`--port` 已满足豆包环境选择；如后续需要调整公共解析，交由 Codex 统一整合。

## 证据位置（本地，未提交 Git）

- `/tmp/doubao-env-preview.png`：不发布预览成功截图（含账号信息，勿提交）。
- `/tmp/doubao-env-precheck.png`：话题预检失败后的页面截图。
- `/tmp/doubao-env-note.txt`、`/tmp/xhs-test-1.png`、`/tmp/xhs-test-2.png`：本轮测试文本与测试图。
- 原始截图、Cookie、登录态及确认码均未写入仓库。