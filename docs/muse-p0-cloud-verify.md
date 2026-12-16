# Muse 云端 P0 验证记录（2026-12-16）

验证环境：Muse 云端 VM，Ubuntu 24.04.5 LTS x86_64，Node v24.22.1，
Google Chrome for Testing 159.0.8154.107（官方渠道，装在工作目录，未改系统设置）。
分支 `codex/p0-muse`，交接提交 `80f259c`。以下均为直接实测，除非标注为推测。

## 本机 / 云端独立 Chrome / 托管浏览器：分别验证了什么

- **本机（用户 Mac，交接文档记录）**：真实小红书创作平台 dry-run
  通过，报告 `ok: true`、图片 1/18、`published: false`，截图已目检；
  未做真实提交，不代表自动发布验证通过。本机测试当时 4/4 通过。
- **Muse 云端独立 Chrome（本工具代码路径）**：启动、CDP、依赖、
  登录页渲染通过；扫码登录被 IP 风控阻拦（`error_code=300012`），
  非 root 沙箱不可用（只能 root + `--no-sandbox`，非正式部署）。
  云端登录与该路径 dry-run **未通过**，限制如实记录于下文，
  未绕过风控、未关闭证书校验、未读取/提交任何账号凭证。
- **Muse 托管浏览器（非本工具路径）**：用户扫码登录与 dry-run
  填表回读预览通过（见「托管浏览器登录与 dry-run」节）。这只能
  证明托管浏览器流程可行，**不能**写成本仓库独立 Chrome 自动化
  流程已通过；托管浏览器登录态与独立 Chrome 不共享。

## 验收逐项结果

1. **仓库读取**：通过。经 GitHub 连接器授权并选择仓库后可读，
   分支 HEAD 为 `80f259c`（Document Muse P0 validation handoff）。
2. **Node / 依赖 / 独立浏览器 / CDP**：通过。
   `npm install` 成功（puppeteer-core）；`node --test tests/p0.test.js`
   修复前 4/4、修复后 6/6 通过。独立 headless Chrome + 新临时 profile +
   回环 CDP（127.0.0.1）可启动连接，`scripts/doctor.js` 可诊断。
3. **创作中心登录页**：部分通过。登录页可完整渲染（短信登录卡片）；
   点击扫码入口被小红书风控拦截，跳转 `website-login/error`，
   `error_code=300012` / `IP at risk`，二维码不展示。未尝试登录，
   未读取/输出 Cookie。登录失效（`login_required`）、网络失败
   （`unavailable`）、IP 风控（`ip_risk`）现已分别报告。
4. **登录后 dry-run**：独立 Chrome 路径未完成。扫码被风控阻拦，独立 Chrome 无法登录，
   故标题/正文/图片/话题回读与截图核对未在该路径执行；本机 dry-run
   证据见交接文档，不等同于云端通过。未发布任何笔记。
   （同日晚托管浏览器 dry-run 已通过，见「托管浏览器登录与 dry-run」节。）
5. **修复已证实问题**：见下，独立分支提交，未改 `codex/p0-muse`。
6. **证据区分**：本文只记实测；未核实项在文末单列。

## 云端网络与浏览器适配（实测）

- VM 直连外网被挡，须经平台出口代理。Chrome 直连代理 CONNECT 失败；
  本机回环中继（127.0.0.1，从环境变量注入代理认证，凭据不进命令行）
  转发后隧道打通。工具侧以 `XHS_PROXY_SERVER=http://127.0.0.1:<中继端口>` 注入。
- 代理为 TLS 中间人，Chrome 不信任其 CA（`ERR_CERT_AUTHORITY_INVALID`）。
  把平台 CA 导入隔离的 NSS 库（`HOME` 重定向到工作目录）后正常；
  未使用 `--ignore-certificate-errors`。
- 加 `--disable-http2 --disable-quic` 后登录页完整渲染（约 15s）；
  工具侧以 `XHS_CHROME_ARGS="--disable-http2 --disable-quic"` 注入。
- Muse 托管浏览器能显示二维码，但登录态与独立 Chrome 不共享，
  本工具不能连接托管浏览器（与 README/SKILL 原述一致）。

## 沙箱 / 非 root（实测，正式部署的硬限制）

- VM 只有 root（无 UID≥1000 普通用户），`nobody` 存在。
- 以 `nobody` 在可写目录运行 Chrome 且不加 `--no-sandbox`：
  启动即 `FATAL: No usable sandbox!`。原因：Ubuntu 24.04
  `kernel.apparmor_restrict_unprivileged_userns=1` 限制无特权 user
  namespace；`chrome_sandbox` 非 setuid（且当前权限下 `chown` 不被允许），
  候选目录多为 `nosuid`。不修改系统安全设置则无法启用沙箱。
- 结论：云端当前只能 root + `--no-sandbox` 运行，**不能作为已通过的
  正式部署方案**。代码已改为：root 或 `XHS_NO_SANDBOX=1` 时才关闭沙箱，
  非 root 默认保留沙箱；`doctor.js` 报告 uid 与沙箱提示。
  若平台将来提供非 root 用户或放宽 userns，应先复测沙箱再谈正式部署。

## 本次代码修改（均对应已证实问题）

- `lib/session.js`
  - 新增 `classifyLoginState`：区分 `ready` / `login_required` /
    `ip_risk`（error_code=300012）/ `unknown`；`ensureLoggedIn` 遇
    IP 风控明确报告并停止。
  - `ensureLoggedIn` 导航超时不再直接报 `unavailable`：云端实测
    domcontentloaded 超 30s 时页面其实已跳 `/login`，旧代码误报
    `unavailable`（33s），修复后轮询判定为 `login_required`（约 9s）。
    固定 sleep 3.5s 改为最长 60s 轮询落定。
  - 新增 `buildChromeArgs`：CDP 显式绑 127.0.0.1；支持
    `XHS_PROXY_SERVER` / `XHS_CHROME_ARGS`；沙箱按上节条件开关。
- `scripts/start-chrome.sh`：同上参数注入与沙箱条件，CDP 绑回环。
- `scripts/doctor.js`：报告 uid/root、沙箱提示、代理与额外参数是否配置
  （只报布尔，不输出凭据）。
- `tests/p0.test.js`：新增登录分类与启动参数测试（共 6 项，云端全过）。

## 托管浏览器登录与 dry-run（2026-12-16 晚，实测）

与上文独立 Chrome 路径不同，本节走 Muse 托管（云端）浏览器，
由用户本人接管扫码、批准测试素材后执行；未读取/导出任何
cookie 或凭证。

- **登录**：用户扫码登录小红书创作服务平台成功（测试账号），
  账号状态正常，无验证码/风控提示；登录态保留在托管浏览器
  profile 中。
- **dry-run 通过**：标题「云端 dry-run 测试（不发布）」、正文
  「这是一次云端发布流程 dry-run，只填表回读核对，不会真正发布。 #测试」、
  1 张测试图。回读：图片 1/18，标题、正文原文一致，话题
  #测试 生效（下拉选「#测试 / 新建话题」，未发布故未真正建话题），
  页面无错误/警告，发布按钮可见可用但未点击；未发布、未定时、
  未改账号配置、未手动存草稿。
- **未核实**：草稿箱原有 1 条；填写过程中后台是否自动保存，
  无法从页面确认。
- **边界**：托管浏览器 dry-run 通过只证明云端登录 + 填表流程
  可行，不等于本仓库代码（独立 Chrome/Puppeteer 路径）在云端
  跑通；独立 Chrome 仍被出口 IP 风控（`error_code=300012`）与
  无非 root 沙箱阻拦，上文结论不变。真实发布仍需用户逐条
  明确确认。

## 合并 main 前修复（2026-12-16 晚，基于 286aa05）

- **启动脚本执行位**：本地 `scripts/start-chrome.sh` 已恢复可执行；
  新增测试断言执行位（Windows 跳过），`doctor.js` 报告
  `startChromeExecutable`。注意：GitHub 连接器的 snapshot push
  不支持文件 mode（push_files 只有 path+content，无 git trees API），
  远端 tree 中该文件 mode 无法经连接器恢复或读取；仓库侧恢复需在
  本地执行 `git update-index --chmod=+x scripts/start-chrome.sh`
  后提交推送。在此之前，干净 clone 后新增的执行位测试会失败，
  这是预期的守卫行为。
- **登录检查导航失败**：导航失败且 URL 与导航前相同（停留旧页面）
  时不再把旧状态当作登录成功，返回无法确认（`unknown`，上层在
  不等待登录时报 `unavailable`）；`ready`/`login_required` 只认
  creator.xiaohongshu.com 的预期页面。导航失败但 URL 已变化
  （如超时已跳 `/login`）仍按新页面分类，保留云端实测修复。
- **正文回读收紧**：无话题时规范化后须与请求完整一致，不再只
  校验前缀；有话题时正文后只能跟预期话题段（`#名称[话题]#`，
  含平台规范名与纯文本话题），残留/多余/缺失都判失败。
- **IP 风控分类收紧**：只在 `error_code=300012` 或 URL/页面明确
  提示 `IP at risk` 时返回 `ip_risk`；其他登录错误落入 `unknown`。
- **文档脱敏**：真实测试账号昵称已改为「测试账号」，保留验证
  日期、操作结果与限制说明（历史提交信息中的昵称未改写）。
- **测试**：`node --test tests/p0.test.js` 共 10 项全过（原 6 项
  + 新增导航失败停留旧页面、其他登录错误非 ip_risk、正文残留、
  启动脚本权限 4 项），云端 VM 实测。
- **发布设置限制（与代码一致）**：定时发布已停用（传 `--schedule`
  直接报错）；指定可见范围、原创声明、AI 声明因页面回读不可靠，
  带这些参数时自动提交被阻断，须预览核对后手动发布。

## 未完成 / 未核实

- 独立 Chrome 云端登录（扫码被 IP 风控阻拦；短信登录未试，同出口 IP 下结果未知，
  且反复尝试有账号风险，不建议试）。托管浏览器登录已通过，见上节。
- 独立 Chrome 路径的云端 dry-run 填表回读、截图核对、话题探测（依赖其登录；
  托管浏览器 dry-run 已通过，见上节）。
- 登录态跨任务/跨 VM 重置持久化（依赖登录；profile 在工作目录可持久，
  浏览器进程不跨重置存活，需重新拉起，未实测恢复）。
- 非 root 沙箱运行（平台限制，见上）。
- 出口 IP 信誉是否随时间变化、换出口后扫码是否可用（未核实）。
- 远端 tree 中 `scripts/start-chrome.sh` 的执行位（100755）恢复：
  连接器不支持文件 mode，需本地 git 操作后推送，见上节。

## 适配建议

- 登录与发布在云端当前只能走 Muse 托管浏览器人工接管；独立 Chrome
  路线卡在 IP 风控，不是代码问题。不要为绕过风控改出口或伪装指纹。
- 若平台提供非 root 运行或可用沙箱，先复测 `doctor.js` 的沙箱提示
  与无 `--no-sandbox` 启动，再评估正式部署。
- 素材路径：云端素材须先落到 VM 工作目录；登录态只存独立 profile，
  不导出、不迁移、不提交 Git（截图/二维码同理）。

## main 基线复验（2026-12-16 晚，分支 muse/env-adaptation-verify）

基线 `origin/main` `d0919a8`。只做环境适配与真实页面验证，
公共逻辑未改动。完整记录见
[muse-env-adaptation.md](muse-env-adaptation.md)，要点：

- 独立 Chrome 启动、CDP、doctor 与新增
  `scripts/muse-cloud-check.js` 适配检查通过；唯一环境限制
  仍为 root 无沙箱。
- 新发现：平台出口 CA 锚点会轮换。NSS 库中旧 CA 与当前锚点
  指纹不一致时，登录页子资源全部证书校验失败、白屏，
  login-check 返回 `unknown`；刷新导入当前 CA 并重启后，
  登录页完整渲染，login-check 正确返回 `login_required`
  （约 11s）。未关闭证书校验。
- 扫码入口再次被 IP 风控阻拦（`error_code=300012` /
  `IP at risk`），记录后停止，未绕过、未试短信。
- 独立 Chrome 路径 dry-run、真实发布、删除预览与真实删除
  均未执行（无法登录 / 无逐篇授权），未标记为通过。
  托管浏览器结论边界不变。
- 测试：`node --test tests/p0.test.js tests/doubao-hardening.test.js tests/muse-env.test.js`
  43/43 通过。
