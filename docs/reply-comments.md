# 回复评论（reply-comments）

`scripts/reply-comments.js` 以独立 Chrome 当前已登录账号回复笔记下**已有的评论**。默认 dry-run 只定位与预览，`--send` 才点击回复并提交；每次只针对明确指定的评论，不新建主评论，不点赞、不收藏、不删评论。

## 命令

```bash
# 1) 预览（不点击目标评论的「回复」、不聚焦输入框、不输入、不发送）
node scripts/reply-comments.js --url "https://xhslink.com/o/xxxx" \
  --comment-id <commentId> --author "<作者昵称>" --expect "<原文片段>" \
  --content "回复内容"

# 2) 单条发送（须传入预览返回的 24 位账号 ID）
node scripts/reply-comments.js --url "<笔记链接>" --comment-id <commentId> \
  --content-file reply.txt --expect-user-id <userId> --send --shot reply-after.png

# 3) 批量：plan.json 非空数组，元素 { commentId?, author?, expect?, text }
node scripts/reply-comments.js --url "<笔记链接>" --plan replies.json \
  --expect-user-id <userId> --send --out reply-result.json --shots ./shots
```

`commentId` 是评论 item 的 id 去掉 `comment-` 前缀（主评论与楼中楼同一规则）。不提供 `commentId` 时用 `author` + `expect` 原文片段定位，命中多条返回 `ambiguous` 并列出候选，不会猜一条；同时提供 `commentId` 与 `author`/`expect` 时作为校验，不符返回 `mismatch`。

批量 plan 示例：

```json
[
  { "commentId": "6b22xxxxxxxxxxxxxxxxxxxxxxxx", "author": "示例用户", "expect": "报错片段", "text": "回复文案" },
  { "commentId": "6b22yyyyyyyyyyyyyyyyyyyyyyyy", "text": "第二条回复文案" }
]
```

## 安全边界

| 边界 | 行为 |
|---|---|
| 默认 dry-run | 只展开回复、滚动加载与读取页面；不点目标评论的「回复」按钮、不聚焦输入框、不输入、不提交 |
| 显式发送 | 只有 `--send` 才会输入并点击「发送」，且必须同时传入预览返回的 `--expect-user-id <24位账号ID>`（或 `XHS_EXPECT_USER_ID`），防止预览后切号误发；回复以当前登录账号公开可见，发送前先用预览核对目标与文案 |
| 幂等跳过 | 目标所在线程（`.parent-comment`）已有本人去空白后完全同文案的回复时跳过，`status: already`；`--force` 才强制再发（回读排除发送前已加载的旧回复 ID） |
| 单次提交 | 只点一次「发送」，不自动重试；未回读到同线程回复时 `status: unverified`、退出码 4，请人工核对评论区，不要直接重跑 |
| 不覆盖草稿 | 回复输入框已有内容时中止该条（`draft_present`），不清空、不输入 |
| 失败语义 | `not_found` / `ambiguous` / `mismatch` / `reply_box_missing` / `draft_present` / `input_mismatch` / `send_disabled` / `unverified` / `error` 均记为失败，整批退出码 4；不猜目标、不跳过校验 |

## 页面结构与选择器（2026-12 实测）

| 元素 | 选择器 / 特征 | 备注 |
|---|---|---|
| 滚动容器 | `.note-scroller` | 同时含笔记正文与评论 |
| 主评论 | `.parent-comment > .comment-item:not(.comment-item-sub)` | `id="comment-<commentId>"` |
| 楼中楼 | `.comment-item-sub` | 与主评论同在 `.parent-comment` 内，`id` 规则相同 |
| 展开回复 | `div.show-more`（文本「展开 N 条回复」） | 不是 `button`，选择器必须包含 `.show-more`；只看可见元素 |
| 回复按钮 | `.comment-item .reply`（`div.reply.icon-container`，内含 `svg.reply-icon`） | 主评论与楼中楼都有；文本为「回复」或数字 |
| 回复输入框 | `p#content-textarea[contenteditable="true"]` | 不是 `textarea`；点 `.reply` 后会聚焦到它 |
| 发送按钮 | `.right-btn-area button.submit` | 输入框为空时带 `disabled` 与 `gray`，有内容后才解除 |
| 取消按钮 | `.right-btn-area button.cancel` | 失败时保留草稿，不自动取消 |

选择器集中在 `scripts/reply-comments.js` 顶部；`scripts/read-comments.js` 的展开逻辑与此同源，页面改版时两处一起改。

## 输入与回读

- **逐字输入**：按字符调用键盘输入并加 45–110ms 随机间隔。评论输入框是 `contenteditable`，框架靠 `input` 事件更新状态，直接赋 `textContent` 不会生效。要求目标内唯一回复按钮激活输入框，原有草稿不覆盖。内容不一致返回 `input_mismatch` 并保留现场。
- **单行化**：文案中的换行合并为空格（与页面展示一致），并避免逐字输入换行时触发回车；上限按 1000 字校验。
- **发送后回读**：在目标评论所在线程的 `.comment-item-sub` 中查找当前账号新增且与文案去空白后完全一致的唯一回复，记录作者、是否作者标记与时间。先轮询 `--verify-timeout`（默认 9000ms）；未命中则刷新页面、重新展开与滚动再轮询最多 6000ms（`--no-reload-verify` 可关闭）；仍未命中返回 `unverified`。
- **干跑不触碰输入**：`status: preview` 同时给出 `existing` 与 `wouldSkip`，便于在 `--send` 前发现重复。

## 验证范围

- **2026-12-17，macOS 独立 Chrome（CDP 9333）**：以作者账号在真实笔记下回复 5 条评论（主评论 3 条、楼中楼 1 条、对已有回复的补充 1 条），全部回读确认；随后 dry-run 同一批 5 条均识别为「线程已有同文案回复」。
- **本地 mock 页面（`file://`，不联网）**：覆盖主评论发送、楼中楼发送、同线程已存在跳过、`--force` 强制再发、dry-run 不发送、`not_found`、按内容定位 `ambiguous`、`draft_present` 中止，以及部分失败时退出码 4。
- **自动化测试**：`tests/reply-comments.test.js` 覆盖参数校验、plan 解析与归一化、URL 构造、文案单行化，不依赖浏览器。
- **限制**：平台审核、折叠或接口延迟可能使新回复未即时出现，此时只会得到 `unverified`；主评论回复与楼中楼回复在页面上的展示顺序可能不同；未对真实笔记做自动重试、批量压测或并发发送。不同账号的回复能力与可见范围以登录页面的评论输入框是否出现为准（未出现返回 `reply_box_missing`）。

## 后台预览验证

在 macOS 独立 Chrome 9334 已登录环境，使用已有笔记分享链接读取评论后执行后台 dry-run，成功预览 1 条，发送 0 条。前一次自动验收在搜索阶段超时，改用已有链接后完成验证。正式发送流程未在本次验证中执行。不同窗口管理器和平台页面版本仍需各自验证。
