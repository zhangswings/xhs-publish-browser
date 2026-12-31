# 通知和评论管理

独立 Chrome 须已登录小红书网页端，创作平台与网页端登录状态可能不同。支持 --port、--profile。

| 任务 | CLI | MCP |
|---|---|---|
| 查询未读 | `node scripts/notifications.js unread` | `xhs_unread` |
| 查看通知 | `node scripts/notifications.js list --tab mentions --limit 20 --mark-read` | `xhs_notifications`，参数 tab、limit、markRead |
| 读取评论与洞察 | `node scripts/read-comments.js --url "<平台分享链接>" --json` | `xhs_read_comments`，参数 url 或 noteId、limit、noReplies、noScroll |
| 单条回复预览 | `node scripts/reply-comments.js --url "<平台分享链接>" --comment-id "<ID>" --content "回复" --json` | `xhs_reply_comment`，参数 url 或 noteId、commentId、content，可选 author、expect、expectUserId（`send=true` 必填）、send |

未读检查只进入发现页，返回 counts、hasUnread。仅按次检查，不自动常驻或向外推送。计数缺失时报错，不显示为零。通知不含私信。

打开通知列表可能将默认的评论和@及目标分区标为已读。先告知后果并取得用户同意，才可传 --mark-read 或 markRead=true。分区为 mentions（默认）、likes、connections。默认 20 条，最多 100 条；hasMore 表示可能还有记录。filtered 统计已加载但因状态不可见而过滤的记录。

评论操作优先使用完整 HTTPS 分享链接。若笔记 ID 与跳转后地址不一致，立即停止。有指定评论 ID 时禁止回退到同名同文的其他评论。先核对回复账号、目标和文案，用户逐条明确同意后再传 `send=true` 并带上预览返回的 24 位 `expectUserId`（CLI 为 `--expect-user-id`），防止预览后切号误发。未验证成功时人工检查，禁止自动重发。

本机已验证未读计数、MCP 读取评论与单条回复预览，未发送回复。通知列表只用模拟数据测试，未打开真实通知中心。
