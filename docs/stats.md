# 创作平台数据复盘

先运行 `node scripts/doctor.js`。统计连接已经启动的独立 Chrome。账号与笔记数据使用后台标签读取看板响应，结束后关闭工作页。粉丝趋势可通过已有创作平台页面的登录会话直接读取，不导航或关闭该页面；没有合适页面时使用后台工作页。登录过期、没有数据权限、平台要求验证时先在浏览器处理。无需导出 Cookie。

| 目标 | CLI | MCP 工具 xhs_stats 的参数 |
|---|---|---|
| 账号概览、环比、流量来源、粉丝趋势 | `node scripts/stats.js account --days 7` | `{"mode":"account","days":7}` |
| 粉丝趋势与概览 | `node scripts/stats.js fans --days 7` | `{"mode":"fans","days":7}` |
| 笔记累计表现、覆盖数和排行 | `node scripts/stats.js notes --limit 50` | `{"mode":"notes","limit":50}` |
| 单篇详情、来源、受众画像、同类比较及趋势 | `node scripts/stats.js note --note-id <完整ID>` | `{"mode":"note","noteId":"<完整ID>"}` |

CLI 支持 `--profile` 和 `--port`。MCP 使用服务端 XHS_PROFILE，可指定 port。JSON 默认只输出到标准输出，含账号经营数据和笔记 ID，勿提交到仓库。

## 读数规则

- 时间为北京时间。账号按平台返回的 firstDay 至 lastDay 统计 7 或 30 天，默认 7 天。仅展示平台标为可展示的环比 changePct。净涨粉直接取平台字段，不用新增减流失重算。
- 笔记列表按页面默认的**首发时间**筛选，以 publishedFrom 和 publishedThrough 为准。每行是该笔记在看板上的累计表现，不能当作账号在同一周期的增量。noteUpdatedAt 是笔记更新时间。fetchedAt 记录采集时间。
- 默认取 10 篇，可指定 1–100。按页面顺序翻页、核对日期范围和页号，按 ID 去重。先检查 partial、warnings、count/total。截取、重复或翻页失败时只解释已读样本。top 为各项正值前三，medianViews 为观看中位数，topViewSharePct 为观看最高一篇占样本总观看的百分比。
- totals 只加有数据的行，coverage 是各项有效篇数。缺失或不可用记 null，真实零值保留。interactions 是赞、评、藏、分享之和，四项齐全且观看大于零时才算每百次观看互动数。它与单篇平台互动率 platformInteractionPct 口径不同。
- 单篇累计取 core，日线、小时线可能只覆盖部分时段，不能相加代替累计。时长为秒，Pct 字段为百分数，comparisons 保留平台原始数值（如 clickRate 的 0.1 表示 10%）。sources 为空时不推断来源，更新点单看 sourcesUpdatedAt。

## 来源、粉丝和受众

- 账号命令依次打开账号和粉丝看板。两页只取所选的 7 天或 30 天数据。账号 `sources` 提供观看来源占比，`sourcesFirstDay`、`sourcesLastDay` 标明该项平台周期。
- `fans.overview` 保留粉丝看板的总粉丝数 `total`、新增 `newFans`、流失 `lostFans`，`fans.daily` 按北京时间合并每日数据。总粉丝数是存量，各日不能累加。粉丝页起止日单看 `fans.firstDay` 和 `fans.lastDay`，平台未提供时保留空值。账号概览的新增关注、取消关注、净涨粉各自保留，避免与粉丝页混算。
- 粉丝日线实际覆盖范围见 `fans.dailyFirstDay` 和 `fans.dailyLastDay`。实测 7 天与 30 天两个周期的粉丝日线均比账号概览早一天结束，且最后一个日点的总粉丝数与概览值不同。此现象未必固定，勿自行顺延日期、以日线末值替换概览值或按数组下标对齐。
- 单篇 `audience` 按性别、年龄、城市和兴趣返回 `gender`、`age`、`city`、`interest`。画像更新时点见 `audienceUpdatedAt`，样本不足时查看 `audienceTip`。来源与画像只使用指定笔记 ID 对应的响应。
- 来源和画像项中的 `pct` 为平台百分数。页面可能只列出部分城市或兴趣，返回数值也可能经过舍入，合计不一定为 100%。未获得的维度为 `null`，没有上报的日期或单日指标不补零。可选看板加载失败时保留核心数据，并在 `warnings` 中提示。

## 参考与差距

2026-12-19 核对 [上游 20 个工具](https://github.com/xpzouying/xiaohongshu-mcp/blob/9aa836622fd496c74d2fe04c38c0a8be082e59f5/mcp_server.go) 与[数据读取实现](https://github.com/xpzouying/xiaohongshu-mcp/blob/9aa836622fd496c74d2fe04c38c0a8be082e59f5/xiaohongshu/creator_stats.go)。上游账号统计含首页至多 10 篇，本工具把账号和列表分开查询，并支持分页。当前已在 macOS 独立 Chrome 验证账号 7/30 天概览、流量来源、粉丝日线、三页笔记列表及单篇详情与受众画像。

统计只输出按维度汇总的受众数据，不采集活跃粉丝的用户 ID、昵称等个人明细。自选日期、历史快照和跨期对比仍可继续扩展。

## 执行方式和限制

JSON 的 `transport` 为 `session-api` 或 `page`，`reusedPage` 说明是否复用现有创作页。独立接口目前只验证粉丝趋势。账号、笔记等接口直接请求在当前环境返回受限响应，继续使用页面采集，不以空数据代替失败。后台标签仍需要已启动、已登录的独立 Chrome，不保证所有系统和窗口管理器都不会显示新标签。
