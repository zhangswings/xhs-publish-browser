'use strict';

const Session = require('./session');
const S = require('./selectors');
const { validId } = require('./verify-publish');

function block(message, details) {
  throw Object.assign(new Error(message), { stage: 'selfcheck', details });
}

function checkRoute(value, editId) {
  let url;
  try { url = new URL(value); } catch { block('无法读取编辑器地址'); }
  const ids = url.searchParams.getAll('id');
  const types = url.searchParams.getAll('noteType');
  const matches = editId
    ? validId(editId) && /^\/publish\/update\/?$/.test(url.pathname) && ids.length === 1 && ids[0] === editId &&
      (!types.length || (types.length === 1 && types[0] === 'normal'))
    : /^\/publish\/publish\/?$/.test(url.pathname) && !ids.length;
  if (url.origin !== Session.ORIGIN || !matches)
    block('创作平台页面或笔记 ID 与请求不符，已停止', { expectedId: editId || null, observedId: ids.length === 1 && validId(ids[0]) ? ids[0] : null });
}

// 仅返回差异摘要，避免把意外恢复的原草稿正文输出给调用者。
function checkDraft(state, imageCount = 0) {
  const fields = [];
  const titleLength = String(state.title || '').trim().length;
  const bodyLength = String(state.bodyText || '').trim().length;
  const detected = Number(state.imageCounter?.split('/')[0] || 0);
  if (titleLength) fields.push('标题');
  if (bodyLength) fields.push('正文');
  if (state.topicCount) fields.push('话题');
  if (detected !== imageCount) fields.push('图片数量');
  if (fields.length) block('新建页已有内容或素材数量异常，未覆盖，请核对草稿：' + fields.join('、'), {
    fields, titleLength, bodyLength, topicCount:state.topicCount, images:{ expected:imageCount, actual:detected },
  });
}

function changedFields(previous, current) {
  const labels = { title:'标题', bodyText:'正文', imageCounter:'图片数量', topicCount:'话题数量' };
  return Object.keys(labels).filter(k => previous[k] !== current[k]).map(k => labels[k]);
}

function compareState(previous, current) {
  const changed = changedFields(previous, current);
  if (changed.length) block('编辑器内容较上次核对发生变化：' + changed.join('、'), { fields:changed });
}

async function inspect(page, editId, { ready = false, beforeFill = false, imageCount = 0, previous } = {}) {
  checkRoute(page.url(), editId);
  if (ready) {
    await page.waitForFunction(s => (s.EDITOR.some(sel => document.querySelector(sel)) ||
      document.querySelector('[data-placeholder="' + s.EDITOR_PLACEHOLDER + '"]')) &&
      s.TITLE_INPUT.some(sel => document.querySelector(sel)), { timeout: 12000 }, S)
      .catch(() => block('无法确认标题和正文编辑器已加载'));
  }
  const restored = await page.evaluate(() => [...document.querySelectorAll('[role=dialog], .d-modal, .d-dialog, .d-popover')]
    .some(el => el.getClientRects().length && /恢复草稿|恢复上次|继续编辑上次|上次未完成/.test(el.innerText)));
  if (restored) block('平台提示恢复历史草稿，请人工核对后再操作');
  const state = await Session.readState(page);
  checkRoute(state.url, editId);
  if (ready && typeof state.bodyText !== 'string') block('无法回读正文编辑器，已停止');
  if (!editId && beforeFill) checkDraft(state, imageCount);
  if (previous) compareState(previous, state);
  return state;
}

module.exports = { checkRoute, checkDraft, changedFields, compareState, inspect };
