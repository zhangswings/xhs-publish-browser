# 文档导航

2.0.0 · [本地看板](dashboard.md) · [账号核验](identity.md) · [发布质检](quality.md) · [版本队列与素材库](queue.md) · [账号隔离、监测与归档](operations.md) · [发布核验](verify-publish.md) · [日报周报](report.md) · [追踪和待办](tracking.md)

其他使用说明 · [复盘](stats.md) · [搜索和洞察](insights.md) · [通知与评论](notifications.md) · [视频、定时与设置](publish-upgrade.md)

本目录保存使用说明、架构说明与环境验证记录。README 提供项目概览与快速开始；这里按用途组织详细资料。

## 使用者

| 文档 | 说明 |
|---|---|
| [SKILL.md](../SKILL.md) | Agent 操作规则、命令、参数与输出字段 |
| [排错手册](../references/troubleshooting.md) | 按错误阶段定位登录、浏览器、上传、填写与发布问题 |
| [删除笔记](delete-notes.md) | 永久删除风险、两步确认、接口证据与操作限制 |
| [回复评论](reply-comments.md) | 评论回复默认预览、幂等跳过、回读确认、选择器与验证范围 |
| [兼容性记录](compatibility.md) | 各客户端实际验证范围与未完成项 |

## 开发者与维护者

| 文档 | 说明 |
|---|---|
| [架构说明](architecture.md) | 模块边界、数据流、状态与提交/删除结果语义 |
| [主分支页面稳定性修复](main-page-stability-fix.md) | 空编辑器回删与工作页隔离的问题、修复和实测 |
| [差距分析与迭代规划](差距分析与迭代规划.md) | 与开源参考项目的功能差距和演进方向 |
| [贡献指南](../CONTRIBUTING.md) | 开发环境、分支、测试与提交要求 |
| [安全策略](../SECURITY.md) | 漏洞报告与凭证处理边界 |
| [路线图](../ROADMAP.md) / [变更日志](../CHANGELOG.md) | 后续计划与版本记录 |
| [发布流程](../RELEASING.md) | 版本、Tag、Release 与公开发布前检查 |

## 环境验证记录

这些文档是特定日期、特定提交和特定环境下的验收记录，不等同于对所有平台版本的承诺。公共逻辑修复后，仍应在目标客户端重新运行不发布预览。

| 环境 | 文档 |
|---|---|
| Muse 云端（P0 阶段） | [交接记录](muse-p0-handoff.md) · [云端验证](muse-p0-cloud-verify.md) |
| Muse 云端（最新适配检查） | [Muse 环境适配](muse-env-adaptation.md) |
| Antigravity 本地 | [Antigravity 环境验证](antigravity-p0-adapter.md) |
| 豆包工作环境 | [豆包环境验证](doubao-work-env-verify.md) |
| WorkBuddy 本地 | [WorkBuddy 环境适配](workbuddy-env-adaptation.md) |
| 当前主分支本地复验 | [页面稳定性修复](main-page-stability-fix.md) |

## 文档维护约定

- 能力声明必须对应已验证范围内的事实；未验收能力写明「待验证」或外部阻塞。
- 真实验证记录包含日期、基线提交、环境、执行范围、结果和限制；截图、Cookie、二维码与原始凭据只留本地。
- 修改登录、回读、提交或删除规则时，同步更新 `README.md`、`SKILL.md` 与对应专题文档。
