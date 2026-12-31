# 搜索样本与评论洞察

先启动已登录的独立 Chrome。脚本只在新标签页读取页面，退出后关闭该标签页。可使用 `--port` 和 `--profile` 指定现有实例。登录或验证提示需要人工处理。

## 同一关键词下的笔记对比

```bash
node scripts/search.js --keyword "上海地铁次卡" --limit 20
node scripts/search.js --keyword "上海地铁次卡" --limit 20 --compare-id <搜索样本中的完整笔记ID>
```

- 返回 JSON。按页面默认排序，仅统计笔记，按 ID 去重。默认取 20 篇，上限 100 篇。搜索结果随账号、时间和排序变化，样本不能代表平台全部笔记。
- `stop` 为 limit、end、empty 时分别表示已取到指定篇数、页面报告结束、页面明确显示空结果。stalled 或 timeout 时 `partial: true`，仅分析已读取的部分。登录、验证、页面结构无法识别均会报错。
- `metrics` 提供各项有效篇数 coverage、中位数 median 和正值前三 top。interactions 是赞、评、藏、分享合计，缺少任一项就为 null。万、亿或带加号的显示值按估算或下界计算，在每行 approximate 中标明。计数无法反映曝光、观看或互动率。
- `comparison` 按完整 ID 匹配本次样本，找不到会返回 found=false。peerMedian 取除目标外的有效样本，delta 是目标值减去该中位数。rank 按比目标高的有效篇数加一计算，并列同名次。
- 出于隐私考虑结果不含访问令牌。若简短的笔记地址无法访问，请从平台复制完整分享链接读评论。

## 从评论中提取待核对问题

```bash
node scripts/read-comments.js --url "<完整笔记链接>" --limit 100 --json
```

JSON 和 `--out` 文件均带 `insights`。提问识别只看非作者主评论的疑问词和标点；questionsToReview 显示未观察到作者回复的高赞问题，最多十条。作者可能已私下回复，评论也可能尚未展开，不能据此直接发送回复。mostLiked 取非作者发言中点赞最高的五条，recurringTerms 统计重复出现的中文分词和英文词，每条评论内同词只计一次。它们均包含已读取的楼中楼，按可用评论 ID 去重。

`--limit` 限制主评论条数，默认 200，范围 1–1000。使用 `--no-replies` 时不主动展开回复，仍可读取页面默认展示的楼中楼。评论与链接可能包含个人信息，请仅在获授权的范围内使用。

macOS 独立 Chrome 已验证真实搜索首批 10 篇与样本内对比，以及完整笔记链接的评论洞察。空结果和搜索翻页仍需真实页面验收。
