# 排错手册

按返回 JSON 的 `stage` 字段定位。

## deps
`puppeteer-core 未安装` → `cd ~/.workbuddy/skills/xhs-publish-browser && npm install`

## chrome

**`Chrome 未能在 9333 端口就绪`**
- 检查端口占用：`lsof -nP -iTCP:9333 -sTCP:LISTEN`
- 有残留实例时结束它；**不要删** `~/.workbuddy/xhs-profile`（删了要重新登录）
- 换端口：`--port 9334`

**`没有可用的浏览器标签页` / `bringToFront 卡死`**
- 调试端口开着但零标签页时，脚本自动用 `PUT /json/new` 建页
- **不要调用 `page.bringToFront()`**：在已登录的发布页会卡死 CDP（实测 5 分钟超时）
- `protocolTimeout` 必须设 ≥300000，否则话题注入时默认 180s 会超时

**`Chrome 无法启动`**
- macOS 上 Chrome 136+ 禁止默认 profile 开调试端口；必须用独立 `--user-data-dir`（脚本已默认）

## login

**`等待登录超时`**
1. 找到脚本启动的 Chrome 窗口（标题「小红书创作服务平台」）
2. 完成短信或扫码登录
3. 重跑同一命令；已登录时 `login` 返回 `already`

**验证登录态**：`node scripts/publish.js --login-check --login-wait 0`

**登录态丢失**：profile 被清或长期未用 → 重新登录一次即可。

## tab

**`未找到「上传图文」标签页`**
- 浮层遮挡时脚本会 Esc → 点空白 → 摘节点三级降级
- 仍失败说明前端改版：在 `lib/selectors.js` 的 `IMAGE_TAB` 补选择器

## images / upload

**`第 N 张图片上传超时`**
- 单张 >32MB 会被拒；最多 18 张
- 上传第一张后页面会替换 `input[type=file]` 节点——脚本已改为每张重新获取 input
- 计数逻辑：优先页面 `N/18` 文本，兜底 `.img-preview-area .pr` 节点数
- 重跑会重新上传并**累加**，先在页面上清空旧图或用新 profile

## title / body

**标题被拼接**：标题框对 `Meta+A` 无响应（正文可以）。脚本用 React 原生 setter + `input` 事件直接设值。

**正文重复两遍**：正文全选必须用 `Meta+A`（macOS），`Control+A` 无效。脚本已做清空后长度校验，剩余 >1 字符直接报错。

**话题变成纯文本**：只有逐字符输入（拟人模式）才触发小红书话题联想；`--pace fast` 会跳过话题。偶发联想框不弹属正常，脚本重试 3 次后把未命中的词列进 `topicsFailed`，换更通用的词或手动从「话题」按钮选。

## selfcheck

自查门禁拒绝发布，说明页面状态与预期不符。看 `screenshot`：
- `标题与请求不一致` → 标题未正确设值
- `长度校验失败` → 标题/正文超长
- `页面存在错误提示` → 有 red error
- `正文过短` → 正文没填进去

## publish

**`点击后未跳转离开发布页`**
1. 看 `-after` 截图确认按钮位置；视口变化时用 `--publish-click "x,y"`
2. 新版按钮 `xhs-publish-btn` 在 closed shadow DOM，脚本按容器矩形 58.7%/48.9% 点；旧版 `button.bg-red` 直接点
3. 若点到「暂存离开」，笔记进草稿箱（内容不丢），从草稿箱恢复后重发

**显示成功但笔记没出现**：参考项目记录此现象——用非无头模式重发，或检查账号是否被风控限制网页版发布。

## 发布后

- 状态「审核中」：正常，几分钟到数小时
- 状态「未通过」：笔记管理页看原因，去掉绝对化表述后重发
- 同一账号不要多网页端同时登录，会把本会话踢出
