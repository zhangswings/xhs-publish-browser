# 作者追踪和评论待办

所有命令输出 JSON，并按选定的 Chrome profile 保存本地状态。使用命名账号时保持 XHS_ACCOUNT 一致，否则传同一账号对应的 --profile 或 XHS_PROFILE。只有查询作者主页需要连接已登录的独立 Chrome。待办操作不调用平台，不会发送评论或更改平台通知。

## 跟踪作者

```bash
node scripts/track.js author --author "<24位网页用户ID或完整主页链接>" --limit 20
```

仅访问指定作者主页的笔记分区，按页面顺序取公开样本并按笔记 ID 去重，默认 20 篇，上限 100 篇。置顶可能影响顺序。若 ID 直达失败，用网页复制的完整 HTTPS 主页地址，查询参数不会写入状态文件。

首次采集只建立基线。隔一段时间以相同账号和目标作者再次运行，newlySeen 列出此前从未观察到的笔记 ID。扩大样本也可能带入旧笔记，不能把首次观测直接当作刚刚发布。partial 表示未达到指定数量。未出现在本轮样本里的笔记保留上次数据，不推断为已删除。

每篇 delta 用当前可见计数减去 previousAt 时的计数，允许下降。缺少任一端读数时返回 null。主页面有时仅展示点赞，互动总数须赞、评、藏、分享四项齐全。approximate 和 previousApproximate 标出计数的近似值或下界。状态文件 authors/<作者ID>.json 仅保留各笔记最后一次观测，不存整张页面或访问令牌。

## 导入与复查评论

可直接使用 `node scripts/read-comments.js --url "<链接>" --to-todos --json` 同步至本地，或使用以下已有文件导入流程。MCP 可用 xhs_collect_todos 读取并同步，xhs_comment_todos 的 mode 为 todos 或 set。

```bash
node scripts/read-comments.js --url "<完整分享链接>" --out comments.json
node scripts/track.js import --file comments.json
node scripts/track.js todos
node scripts/track.js todos --note-id <笔记ID> --status review
node scripts/track.js set --note-id <笔记ID> --comment-id <评论ID> --status done
```

- 每条有 ID 和正文的非作者主评论建立一条待办，键由笔记 ID 和评论 ID 组成。楼中楼仅用于观察作者是否回复。todos 默认按点赞降序列出待处理及待复查项，--status all 包含已处理项。
- 重新读取并导入同篇评论，即可更新点赞、正文和作者回复线索。之前未见作者回复的 pending 项第一次观察到作者回复时转为 review。即便当次没有展开所有回复，已观察到的回复仍保留。未再次采集到的评论不自动移除。
- 用户可将状态设为 pending（待处理）、review（待复查）或 done（本地处理完毕）。已处理项不会因重复导入自动重开。作者回复标记来自采集结果，可能只回答同线程的其他问题，须人工核对。
- 本地 todos.json 包含评论昵称和正文，lastImportedAt 是导入时间。只导入当前账号对应的授权数据，勿将文件提交到仓库或公开发布。
