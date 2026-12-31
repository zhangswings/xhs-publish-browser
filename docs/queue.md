# 本地版本队列与素材库

每条草稿独立保存到当前 profile 对应的状态目录。不会启动后台任务。以下命令在仓库根目录执行。

在素材旁创建 draft.json，路径相对 JSON 文件解析。图片与视频二选一。视频使用 video 字段，值为单个本地文件路径。

```json
{
  "title": "周末出行记录",
  "content": "今天试了一条新的步行路线。",
  "images": ["01.jpg", "02.jpg"],
  "topics": ["周末去哪儿"]
}
```

地点使用 location 和可选的 locationHint（地址提示）。其他可选字段包括 visibility（public、self 或 mutual）、original、aiGenerated（布尔值）和 schedule（北京时间 YYYY-MM-DD HH:mm，检查时距当前 1 小时至 14 天）。只支持新建。定时由平台处理，本地不会到点执行。

```sh
node scripts/queue.js save --file draft.json
node scripts/queue.js list
node scripts/queue.js check --id ID
node scripts/queue.js preview --id ID
node scripts/queue.js save --file draft.json --id ID
node scripts/queue.js show --id ID --version 1
node scripts/queue.js assets
```

- 用 save 返回的实际 id 替换 ID。再次保存增加版本号并作废旧预览。每版保留文案与完整素材副本，占用本机空间。assets 列出所有版本的素材路径，可在新草稿中复用。不要直接修改副本。
- check 只做本地检查。相同标题、正文和按顺序完全相同的素材会阻止另建重复项，修改话题或设置请沿用原 ID。
- 默认 `preview` 是离线审稿。返回的 `file` 指向当前版本的 `preview.html`，可用本地浏览器打开，按顺序查看图片或视频、正文、话题和设置。它引用同版本素材副本，不要单独移动。预览不连接创作平台，实际排版和话题匹配以发布页为准。
- 如果返回 `needIdentity`，请按[账号核验](identity.md)运行 `node scripts/identity.js`，然后重新执行离线预览。默认使用此 profile 最近成功核验的账号。切换登录后先更新账号记录。已有归属的草稿只允许原账号使用。
- 可选线上预览为 `node scripts/queue.js preview --id ID --online`。此步骤会上传素材，平台可能自动保存草稿。仅在确实需要看平台排版且已获上传授权时使用。
- 原图文编辑页丢失时，先核对平台草稿和笔记管理页。确认尚未提交且需要重建时，使用 `node scripts/queue.js preview --id ID --online --restart-editor` 单独重建预览。此操作会重新上传，不会删除平台草稿。
- 核对账号、版本号、图片顺序、正文和设置，用户确认正式发布后运行 `node scripts/queue.js submit --id ID --confirm-version N`，N 为刚才预览的版本。离线预览已通过时可直接提交，无需额外执行线上预览。提交前核对账号、版本和素材摘要，文件改动后需保存新版本再预览。
- 同一条草稿串行操作。blocked 可修复后再预览。submitting 或 unknown 需核对，禁止自动重发。accepted 仅代表平台受理。
- 草稿、回执和截图在 profile 同级的 `<profile目录名>.xhs-state/queue/<id>/<版本>/`。

## 回查已提交的笔记

```sh
node scripts/queue.js refresh --id ID --max-pages 5
```

使用 list 返回的本地草稿 ID。命令连接已登录的独立 Chrome，只读访问笔记管理页，默认最多加载 5 批，可选 1–10。只使用提交回执已保存的完整笔记 ID 核对唯一卡片，同时核对提交账号与非空标题。缺少 ID 时需人工核实，不能按同名候选认领。

确认后更新本地 status 和 verifiedAt，原始提交回执保留。状态可能是 scheduled、reviewing、published 或 rejected。审核未通过会写入 rejected 并返回退出码 1。未命中、状态未知、账号或标题不符时也返回退出码 1，保留原记录。回查不会上传、提交或解除重复提交限制。独立使用 verify.js 不会更新本地队列。
