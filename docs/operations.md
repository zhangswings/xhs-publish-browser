# 本地运营与归档

## 保持账号隔离

已有默认 profile 不需要迁移。先用 `node scripts/doctor.js` 确认端口、profile 和 stateDir。命名账号示例适合新建独立环境，须选用空闲端口。

```bash
unset XHS_PROFILE
export XHS_ACCOUNT=studio_a XHS_PORT=9444
./scripts/start-chrome.sh
node scripts/doctor.js
node scripts/publish.js --login-check --login-wait 0
```

XHS_ACCOUNT 使用 1–40 位小写字母、数字、短横线或下划线，首位为字母或数字。每个别名使用 ~/.workbuddy/xhs-accounts/别名/ 下独立的 profile、发布记录、删除确认码与历史数据。命名账号无法确认目录时拒绝接入；目录不能证明平台登录身份，仍需核对账号。使用不同终端或 MCP 服务实例分别设置环境变量。关闭别名用 unset XHS_ACCOUNT，并恢复原端口。

旧版手动指定 --profile 的发布记录和删除凭证仍位于父目录，多个手动目录请用不同父目录。快照、报告、追踪和评论待办按具体 profile 隔离，保存在同级的「目录名.xhs-state」内。不要在同一 profile 内切换平台账号后继续累计历史。

## 自动生成日报和周报

```bash
node scripts/monitor.js
node scripts/monitor.js --every-minutes 60 --author "<作者主页ID>"
```

第一条运行一次，采集一份账号及笔记快照，同时生成两份 Markdown。第二条在前台循环，Ctrl+C 停止，允许 15–1440 分钟。可重复传 --author 指定多位作者，默认不追踪任何作者。每轮结束后等待指定间隔，遇到错误停止。请保持 Chrome 在线，留意登录或验证提示。脚本不会安装系统定时任务、自动发文或进行飞书写入。

见[日报周报口径](report.md)、[追踪与待办](tracking.md)、[发布状态](verify-publish.md)。按时采集才能获得对应时段的观测点。每日或每周同一末日更新同名报告，原始快照独立保留。

## 飞书多维表格

默认从当前 profile 最近一次快照生成本地预览，只返回将要追加的内容。daily、weekly 为账号级报告，snapshot 为逐篇累计值，建议分表。账号列为本地别名，未命名时为 profile 目录名；若有多个相同目录名，请使用命名账号分别采集。

```bash
node scripts/archive.js weekly
node scripts/archive.js snapshot
```

先看预览中的 create_records，确认表、字段名称、数据范围和用户写入授权。表需有同名可写列。标题、账号、采集时间、统计开始、统计结束、复盘、笔记ID、首发时间为文本，曝光、观看、点赞、评论、收藏、分享、净涨粉、涨粉、封面点击率(%) 为数字，按对应模式选列。空值不补零，封面点击率使用百分数值。

仅在用户明确同意后，使用已登录的 lark-cli 用户身份，传入预览的 fetchedAt 与对应的目标表。下列操作会**追加**记录，不是更新，重复执行会产生重复行。

```bash
node scripts/archive.js weekly --base-token "<Base token>" --table-id "<表ID>" --snapshot-at "<预览的fetchedAt>" --write
```

脚本先读字段列表，再检查写入回执数量和忽略字段。若期间快照更新则重新预览。回执未知时查询目标表，不能自动重试。归档只传报告或笔记指标，不传评论正文、登录态或访问参数。本次仅验收本地字段映射、模拟回执和 CLI dry-run，未写远端表。
