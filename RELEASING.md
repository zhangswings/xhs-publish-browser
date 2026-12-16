# Releasing

本文件说明维护者如何准备和发布新版本。公开仓库、强制推送或历史改写属于需要维护者明确决定的操作，不由普通发布脚本自动执行。

## 版本规则

- 遵循 Semantic Versioning：破坏兼容性用 major，新功能用 minor，向后兼容修复用 patch。
- `package.json`、`package-lock.json` 根版本、`CHANGELOG.md` 必须一致。
- MCP `serverInfo.version` 从 `package.json` 读取，不需要手动修改。
- 当前版本线：`1.3.x`；Node.js 最低要求为 `22.12.0`。

## 发布前检查

```bash
npm ci
npm test
npm audit --audit-level=moderate
npm pack --dry-run
git diff --check
```

同时确认：

- [ ] README、SKILL、`docs/compatibility.md` 与实际能力、限制和验证结果一致。
- [ ] `CHANGELOG.md` 已填写日期、变更与已知限制。
- [ ] 新增或修改的页面流程已在真实或指定环境复验；未完成项保持未完成标记。
- [ ] 当前树与将公开的 Git 历史均不含 Cookie、二维码、profile、代理凭据、账号昵称、真实笔记 ID、含私人信息的截图或本机用户名。
- [ ] 依赖许可未变化，`THIRD_PARTY_NOTICES.md` 仍适用。
- [ ] CI 在支持的 Node 版本上通过。

## Tag 与 GitHub Release

在发布提交上创建带注释的 Tag：

```bash
git tag -a v1.3.0 -m "xhs-publish-browser v1.3.0"
git push origin v1.3.0
```

使用 `CHANGELOG.md` 中对应版本作为 Release Notes，重点列出新增能力、兼容性变化、安全边界和已知限制。不得把未验证的 Muse 独立 Chrome 云端路径写成已支持，也不要把 `accepted` 描述为审核通过或公开可见。

## npm 发布（可选）

npm 包发布前必须另行确认包名归属和发布权限。检查 `npm pack --dry-run` 的文件列表，避免把内部记录、截图或未预期文件带入发布包：

```bash
npm pack --dry-run
npm publish --access public
```

发布后核对 npm 页面版本、README 渲染与 `npm view` 元数据；发布前不要把 README 中的源码安装说明改写成已可 `npm install`。

## 公开仓库后的设置

公开仓库可启用以下 GitHub 功能：

1. 主分支 Ruleset / Branch Protection：要求 Pull Request、CI 通过、禁止强推。
2. Secret Scanning 与 Push Protection。
3. 私有漏洞报告（Private Vulnerability Reporting）。
4. Fork PR 首次贡献者审批与 Actions 最小权限；工作流中的第三方 Action 固定到完整提交 SHA。
5. GitHub Discussions、Demo 素材和 Social Preview。

