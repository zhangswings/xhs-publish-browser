# 视频、定时和发布设置

2026-12-19 在 macOS 的独立 Chrome 上用一段 6 秒纯色 MP4 实测上传预览、公开可见、定时时间和专用按钮识别，随后关闭定时开关。未实际提交，声明和定时受理仍待实测。先用获准的素材预览，核对账号、页面和文案，再决定是否提交。

## 视频预览

```bash
node scripts/publish.js --video ./clip.mp4 --title "标题" \
  --content-file note.txt --shot ./video-preview.png
```

- 仅新建，支持单个非空的本地 MP4、MOV、M4V 或 WebM 文件。平台对格式和编码的实际支持以页面为准。不能同时传图片、编辑目标或话题探测参数。
- **预览会上传素材**，可能产生平台草稿。不加 `--publish` 不会提交发布。上传后最多等待 5 分钟，核对所选文件及唯一播放器预览。上传控件被替换或清空时，页面仍须明确展示本次文件名。新版隐藏播放器还须有可用媒体源、元数据和正时长。旧预览存在时中止。缺少有效预览、处理失败或仍在转码时停止。
- 与图文共用标题、正文和话题回读。正式提交前再次检查视频状态。只点一次，不自动重传或重发。

## 定时预览

```bash
node scripts/publish.js --images ./cover.png --title "标题" \
  --content-file note.txt --schedule "YYYY-MM-DD HH:mm" --shot ./schedule-preview.png
```

- 将时间换成具体北京时间，或使用含时区的 ISO 整分钟，例如 `2027-01-01T08:30:00+08:00`。本工具沿用参考实现的 1 小时至 14 天范围，提交前再核对。浏览器须处于 UTC+08:00。编辑定时笔记时必须核对目标和时间；`--unschedule` / `unschedule: true` 仅支持预览，不能与 `--publish` / `publish: true` 或定时参数同时使用（关闭定时开关后提交可能立即公开发布，请在页面核对按钮文案后手动操作）。
- `settingsReadback` 回读定时开关和时间输入框。正式提交还要求发布区域内有唯一可用且文案精确为「定时发布」的按钮。预览的 settingsReadback.scheduleButtonReady 表示是否找到专用按钮，新版封闭组件通过无障碍树定位真实按钮，并复核宿主文案、可用状态、时间与开关。普通「发布」、任意点击坐标、隐藏或无法读取的控件均不可替代。若目标站点只展示通用按钮，请在页面手动核对和操作。
- 仅在创作平台成功页读到明确的定时受理信息和目标时间后，返回 `submissionStatus: "scheduled"`、`scheduled: true`、`published: false`。定时受理不保证到时发布或通过审核。结果为 `unknown` 时先核对管理页，禁止自动重试。

## 可见范围和声明

`--visibility public|self|mutual`、`--original`、`--ai-generated` 只在明确请求时设置。回读可见范围、原创开关、AI 选项「笔记含AI合成内容」。正式提交前再次核对，有冲突、弹窗或未确认的原创声明须知就停止。脚本不会代签声明须知。需要人工处理时，可在预览时加 `--keep-open`。

MCP 工具 `xhs_publish_note` 采用 `video`、`schedule`、`visibility`、`original`、`aiGenerated` 字段。默认仅预览；显式传 `publish: true` 才尝试提交。同一任务的本地图文可复用已核验编辑页。地点使用 --location，必要时用 --location-hint 区分同名地址。
