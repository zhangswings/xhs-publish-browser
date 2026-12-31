# 核对发布账号

使用与发布相同的 `XHS_ACCOUNT`、`XHS_PORT` 或 `--profile`、`--port`。先在独立 Chrome 登录，运行下列命令核对登录 ID 和昵称。无需设置固定账号。

```sh
node scripts/identity.js
```

每个 profile 将最近一次核验成功的账号保存在对应的 `<profile目录名>.xhs-state/last-login.json`，仅含 `userId`、昵称和核验时间 `verifiedAt`。未登录、核验失败或账号不符合任务要求时不会覆盖。登录态由 Chrome 保管。离线预览使用本地记录，线上上传和提交仍需读取创作平台的当前账号。

切换账号后重新运行 `node scripts/identity.js`。原账号的队列草稿保留在本地，切回并核验原账号后可继续。需要分别保管两位使用者的资料时，请使用独立 profile 或不同的命名账号。队列中的账号筛选不提供本机文件访问隔离。

## 可选固定绑定

仅当用户明确要求此 profile 始终使用指定账号时，才用当前账号的完整 24 位十六进制 ID 运行以下命令。

```sh
node scripts/identity.js --bind 0123456789abcdef01234567
```

绑定保存在同目录的 `identity.json`。绑定仅核对 ID，不会自动登录。绑定后其他账号无法用于当前 profile 的发布流程。若需改用其他账号，请选择另一个 profile。
