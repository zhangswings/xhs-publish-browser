# Muse 云端环境适配与验证记录

更新日期：2026-12-16。分支 `muse/env-adaptation-verify`，
基线 `origin/main` 提交 `d0919a82d8962871587e683993251bba1c38c4a7`。
本轮只做 Muse 环境适配与真实页面验证，**不改动公共逻辑**
（`lib/session.js`、`lib/flow.js`、`lib/config.js`、`lib/delete-flow.js`
及发布、删除、MCP 入口均未修改）。历史验证见
[muse-p0-cloud-verify.md](muse-p0-cloud-verify.md)。

## 环境记录（2026-12-16 实测）

- 运行位置：Muse 云端 VM；Ubuntu 24.04.5 LTS x86_64，
  内核 7.0.0-57-generic；Node v24.22.1；以 root 运行（uid=0，
  无普通用户）；无图形显示（`DISPLAY` 未设置）。
- 浏览器：Google Chrome for Testing 159.0.8154.107（官方渠道，
  装在工作目录 `~/workspace/xhs-browser/chrome-linux64/`，
  系统无 Chrome/Chromium）。启动方式：仓库 `scripts/start-chrome.sh`
  + `XHS_HEADLESS=1`；CDP 只绑 127.0.0.1，实测可连接
  （Protocol 1.3）。root 运行必须 `--no-sandbox`；
  `kernel.apparmor_restrict_unprivileged_userns=1` 使非 root
  沙箱不可用，**不是已通过的正式部署方案**。
- profile 与会话：默认规则不变（`~/.workbuddy/xhs-profile`）；
  Muse 云端验证使用独立目录，经 `XHS_PROFILE` / `XHS_PORT`
  显式指定（如 `~/workspace/xhs-browser/profile-main-verify`、
  端口 19333），不与其他客户端共用登录态、记录文件或端口。
  profile 在工作目录可跨任务保留；浏览器进程不跨 VM 重置存活，
  需重新拉起（登录态恢复未实测，因独立 Chrome 无法登录）。
- 网络：VM 直连外网被挡，须经平台出口代理。Chrome 直连代理
  CONNECT 失败，需本机回环中继（127.0.0.1:18080，从环境变量
  注入代理认证，凭据不进命令行/日志）转发，
  工具侧 `XHS_PROXY_SERVER=http://127.0.0.1:18080`。
- 证书：出口代理为 TLS 中间人。把平台 CA
  （`/usr/local/share/ca-certificates/hatch-egress-ca.crt`）
  用 certutil 导入隔离 NSS 库，并以 `HOME` 重定向到工作目录
  使 Chrome 读取该库；**未关闭证书校验**，未用
  `--ignore-certificate-errors`。
  **CA 锚点会轮换**：本轮实测锚点指纹与 NSS 库中旧 CA 不一致，
  登录页子资源全部 `ERR_CERT_AUTHORITY_INVALID`、页面白屏，
  login-check 返回 `unknown`；删除旧 CA 并重新导入当前锚点、
  重启 Chrome 后登录页恢复渲染、login-check 正确返回
  `login_required`。每次云端会话开始应先核对 CA 指纹一致，
  不一致时刷新导入。`scripts/muse-cloud-check.js` 报告锚点
  是否存在（只报存在性，不输出凭据）。
- 额外参数：`XHS_CHROME_ARGS="--disable-http2 --disable-quic"`，
  云端实测登录页完整渲染所需。

## 适配检查脚本

`node scripts/muse-cloud-check.js`（只读）：报告浏览器候选
（`CHROME_BIN` 优先，其次工作目录独立 Chrome）、CDP 可达性、
profile/端口解析、代理与额外参数是否配置（只报布尔）、
出口 CA 锚点存在性、沙箱/显示限制，并明确列出未证明项。
「前提齐备」只表示可以尝试启动与连接，**不证明登录、预览、
发布或删除可用**。纯逻辑测试见 `tests/muse-env.test.js`。

## 本轮真实页面验证（2026-12-16 晚，main 基线 d0919a8）

前置条件：独立 profile（全新，未登录）、独立端口 19333、
回环中继运行中、CA 已按上节刷新、headless。
证据（截图与日志只留本地，不提交 Git）：
`~/workspace/xhs-browser/main-verify-login.png`、
`~/workspace/xhs-browser/main-verify-qr.png`、
`/tmp/xhs-chrome-mainverify.log`。

| 类别 | 执行 | 结果 |
|---|---|---|
| 独立 Chrome 启动/CDP | `./scripts/start-chrome.sh`（适配参数如上） | 通过：Chrome 159 就绪，CDP `/json/version` 可达 |
| 环境诊断 | `node scripts/doctor.js`、`node scripts/muse-cloud-check.js` | 通过：ok/cdpReachable 为真；唯一限制为 root 沙箱 |
| 登录页渲染 | CDP 打开 `creator.xiaohongshu.com/login` | CA 刷新前白屏（子资源证书失败）；刷新后完整渲染短信登录卡片（约 20s） |
| 登录检查 | `node scripts/publish.js --login-check --login-wait 0` | CA 刷新前 `unknown`（约 68s）；刷新后 `login_required`（约 11s），分类正确 |
| 扫码入口 | 点击登录卡片二维码切换（一次） | 跳转 `website-login/error`，`error_code=300012`、`IP at risk`，二维码不展示；记录后停止，未绕过、未试短信登录 |
| 不发布预览（dry-run） | 未执行 | 独立 Chrome 无法登录，填表回读无从执行；**未标记为通过** |
| 托管浏览器预览 | 本轮未重复 | 2026-12-16 晚用户扫码登录（测试账号）后 dry-run 填表回读通过、未发布；只证明托管浏览器流程，**不等于独立 Chrome/Puppeteer 路径通过**，登录态不共享 |
| 真实发布 | 未执行 | 无用户针对具体笔记的明确授权 |
| 删除预览 / 真实删除 | 未执行 | 无用户针对具体笔记的明确授权；删除两步流程见 `docs/delete-notes.md`，真实页面验收仍待指定可丢弃测试笔记 |

自动化测试：`node --test tests/p0.test.js tests/doubao-hardening.test.js tests/muse-env.test.js`
共 43 项全过（原有 37 + 新增 Muse 适配 6）。

## 已知限制与未完成项

- 独立 Chrome 云端登录：扫码被出口 IP 风控阻拦
  （`error_code=300012`，本轮复现）；短信登录未试，
  同出口 IP 结果未知且有账号风险，不建议试。
- 独立 Chrome 路径 dry-run、话题探测、发布、删除真实页面
  验证：依赖登录，均未完成。
- 非 root 沙箱：平台限制（见上），需平台提供非 root 用户
  或放宽 userns 后复测。
- 登录态跨 VM 重置恢复：未实测。
- `scripts/start-chrome.sh` 远端 tree 执行位（100755）：
  连接器 snapshot push 不支持文件 mode，无法经连接器恢复
  或读取；本地副本已可执行，仓库侧需本地 git 操作确认。
- 出口 IP 信誉是否变化、换出口后扫码是否可用：未核实；
  不为绕过风控改出口或伪装指纹。

## 结论

Muse 云端适配前提（独立浏览器、CDP、代理中继、CA 导入、
参数注入、独立 profile/端口）已固化为检查脚本与本文档，
并在 main 基线上复验。独立 Chrome 自动化流程仍卡在登录
风控与沙箱，未通过；云端登录与预览当前只能走托管浏览器
人工接管，且其结论不能外推到本仓库代码路径。
