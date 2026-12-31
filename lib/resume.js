'use strict';

// A checkpoint belongs to one exact local image job and one live document.
// No fallback to another creator tab or an automatically restored platform draft.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const S = require('./selectors');
const Guard = require('./editor-guard');

const digest = value => createHash('sha256').update(value).digest('hex');
const block = message => { throw Object.assign(new Error(message), {stage:'selfcheck'}); };

function editorJob(runtime, opt) {
  if (opt.editId || opt.video || opt.loginCheck || opt.probeTopicsList?.length ||
      !opt.images.length || opt.images.some(file => /^https?:/i.test(file))) return null;
  const signature = digest(JSON.stringify([
    opt.title, opt.content, opt.images.map(file => digest(fs.readFileSync(file))), opt.topics,
    opt.visibility, opt.original, opt.aiGenerated, opt.schedule, opt.looseParagraphs, opt.pace,
    ...(opt.location ? [opt.location,opt.locationHint] : []),
  ]));
  const dir = path.join(runtime.stateDir, 'editors');
  const file = path.join(dir, signature + '.json');
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  if (saved?.attempted) throw Object.assign(new Error('此稿已尝试提交，请先核对笔记管理页，勿重复发布'), {
    stage:'verify', submissionStatus:'unknown',
  });
  if (saved && opt.restartEditor && opt.publish) block('重建编辑页须先预览，不可同时提交');
  return {
    file, saved:opt.restartEditor ? null : saved, userId:saved?.userId,
    token: (!opt.restartEditor && saved?.token) || randomUUID(),
  };
}

async function findEditor(browser, token) {
  const matches = [];
  for (const page of await browser.pages()) {
    try { Guard.checkRoute(page.url(), ''); } catch { continue; }
    if (await page.evaluate(key => window.__xhsPublishJob === key, token).catch(() => false)) matches.push(page);
  }
  if (matches.length !== 1) block('原编辑页已失效或不唯一，未重新上传。核对平台草稿及发布状态后可加 --restart-editor 单独预览');
  return matches[0];
}

async function fingerprint(page, state, count) {
  const { images, topics } = await page.evaluate(s => {
    const topics = Array.from(document.querySelectorAll(s.TOPIC_NODE.join(',')),
      node => node.getAttribute('data-topic') || node.getAttribute('href'));
    for (const selector of s.IMAGE_PREVIEW) {
      const nodes = Array.from(document.querySelectorAll(selector));
      if (!nodes.length) continue;
      const images = nodes.map(node => {
        const img = node.matches('img') ? node : node.querySelector('img');
        return img?.currentSrc || img?.src || '';
      });
      if (images.every(Boolean)) return {images, topics};
    }
    return {images:[], topics};
  }, S);
  if (images.length !== count || new Set(images).size !== count) return null;
  return digest(JSON.stringify([state.title, state.bodyText, state.imageCounter, state.topicCount, images, topics]));
}

function persist(job, data) {
  fs.mkdirSync(path.dirname(job.file), {recursive:true, mode:0o700});
  fs.writeFileSync(job.file, JSON.stringify(data), {mode:0o600});
  job.saved = data;
}

async function save(job, page, userId, state, count, fields = {}) {
  const hash = await fingerprint(page, state, count);
  if (!job.saved) await page.evaluate(key => { window.__xhsPublishJob = key; }, job.token);
  persist(job, {token:job.token, userId, hash, count, ...fields});
}

async function validate(job, page, state) {
  const {hash, count} = job.saved;
  if (!hash || hash !== await fingerprint(page, state, count))
    block('无法核对原稿文字、话题或图片顺序，已保留编辑页。核对草稿后可加 --restart-editor 单独预览');
}

function saveSettings(job, settings) {
  persist(job, {...job.saved, filled:{...job.saved.filled, settings}});
}

function markAttempt(job) {
  if (job?.saved) persist(job, {attempted:true, userId:job.saved.userId});
}

module.exports = {editorJob, findEditor, save, saveSettings, validate, markAttempt};
