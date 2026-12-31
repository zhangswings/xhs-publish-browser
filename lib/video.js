'use strict';

const fs = require('node:fs');
const path = require('node:path');
const S = require('./selectors');
const Session = require('./session');

function videoFile(value) {
  if (!/\.(mp4|mov|m4v|webm)$/i.test(value) || /^https?:\/\//i.test(value))
    throw new Error('--video 需要单个本地 MP4、MOV、M4V 或 WebM 文件');
  const file = path.resolve(value);
  const stat = fs.statSync(file);
  if (!stat.isFile() || !stat.size) throw new Error('--video 必须是非空普通文件');
  return { file, name: path.basename(file), size: stat.size };
}

// 在目标页内读取。原上传 input 被替换时，需要页面仍明确展示本次文件名。
function inspectVideo(S, { name, size }) {
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const text = document.body.innerText;
  const files = [...document.querySelectorAll(S.VIDEO_INPUT)].flatMap(el => [...el.files]);
  const matched = files.length ? files.length === 1 && files[0].name === name && files[0].size === size :
    text.split('\n').some(line => line.trim() === name);
  // 新版用隐藏的解码播放器和可见文件名，上传后 input.files 已清空。
  const rendered = [...document.querySelectorAll('video')].filter(visible);
  const named = [...document.querySelectorAll('.preview-new .left .name')]
    .filter(el => visible(el) && el.innerText.trim() === name);
  const videos = rendered.length || named.length !== 1 ? rendered :
    [...document.querySelectorAll('.publish-video-container .hide-view-for-exact video.exact-video')]
      .filter(el => Number.isFinite(el.duration) && el.duration > 0);
  const hasPreview = videos.length === 1 && !!videos[0].currentSrc && !videos[0].error && videos[0].readyState >= 1;
  const failed = /上传失败|转码失败|处理失败|视频格式不支持/.test(text);
  const busy = /上传中|转码中|视频处理中/.test(text);
  const ready = matched && !busy && !failed && hasPreview;
  return { ready, matched, failed, busy, hasPreview };
}

function existingMedia(s) {
  return [...document.querySelectorAll(s.VIDEO_INPUT)].some(x => x.files.length) ||
    [...document.querySelectorAll('video, .img-preview-area .pr, .preview-new .left .name')].some(el =>
      el.getClientRects().length || (el.matches('video.exact-video') && !!el.currentSrc));
}

async function uploadVideo(page, video) {
  if (await page.evaluate(existingMedia, S)) throw new Error('发现已有素材，未切换或上传');
  await Session.dismissOverlay(page);
  const switched = await page.evaluate(s => {
    const tabs = [...document.querySelectorAll(s.IMAGE_TAB.join(','))]
      .filter(el => el.getClientRects().length && el.innerText.trim() === s.VIDEO_TAB);
    // 同时渲染多个导航副本时，已激活的视频分区无需再次切换。
    if (tabs.some(el => el.classList.contains('active')) && document.querySelectorAll(s.VIDEO_INPUT).length === 1) return true;
    if (tabs.length !== 1) return false;
    tabs[0].click();
    return true;
  }, S);
  if (!switched) throw new Error('未找到唯一上传视频标签');
  await page.waitForSelector(S.VIDEO_INPUT, { timeout: 8000 });
  const inputs = await page.$$(S.VIDEO_INPUT);
  if (inputs.length !== 1 || await page.evaluate(existingMedia, S))
    throw new Error('视频上传入口不唯一或存在旧素材，已停止');
  await inputs[0].uploadFile(video.file);
  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    const state = await page.evaluate(inspectVideo, S, video);
    if (state.failed) throw new Error('视频上传或处理失败');
    if (state.ready) {
      await page.waitForSelector(S.TITLE_INPUT.join(','), { visible: true, timeout: 10000 });
      await dismissCoverGuide(page);
      return 1;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('无法确认视频文件与预览，请检查上传状态，不自动重传');
}

async function dismissCoverGuide(page) {
  await page.evaluate(() => {
    const guide = document.querySelector('.pk-cover-guide-popover button.pk-cover-guide-confirm');
    if (guide?.innerText.trim() === '我知道了') guide.click();
  });
}

async function verifyVideo(page, video) {
  const state = await page.evaluate(inspectVideo, S, video);
  if (!state.ready) throw Object.assign(new Error('视频文件或预览状态未通过回读'), { stage: 'selfcheck' });
  return state;
}

module.exports = { videoFile, uploadVideo, verifyVideo };
