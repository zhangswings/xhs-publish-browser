'use strict';
const { newBackgroundPage } = require('./cdp');
const { ORIGIN } = require('./session');
const S = require('./selectors');
const { checkIdentity } = require('./identity');
const { postTime, inferCreated } = require('./receipt');

const validId = value => typeof value === 'string' && /^[0-9a-f]{24}$/.test(value);

// 仅观察当前发布页本次提交的响应，不重放请求，不保存请求头、请求体或完整响应。
async function responseId(response) {
  const url = new URL(response.url());
  if (!['https://edith.xiaohongshu.com', ORIGIN].includes(url.origin) ||
      !['/web_api/sns/capa/postgw/note/create', '/api/sns/web/v1/note'].includes(url.pathname) ||
      response.request().method() !== 'POST' || !response.ok()) return '';
  const body = await response.json();
  if (body?.code !== 0 || body.success !== true) return '';
  const data = body.data;
  const ids = new Set([data?.note_id, data?.noteId, data?.id].filter(validId));
  return ids.size === 1 ? [...ids][0] : '';
}

function watchSubmission(page) {
  const pending = [];
  const onResponse = response => pending.push(responseId(response).catch(() => ''));
  page.on('response', onResponse);
  return async () => {
    page.off('response', onResponse);
    const ids = new Set((await Promise.all(pending)).filter(Boolean));
    return ids.size === 1 ? [...ids][0] : '';
  };
}

function matchCard(cards, { noteId, title }) {
  if (!noteId) {
    const candidates = title ? cards.filter(c => c.title === title && validId(c.noteId))
      .map(c => ({ noteId: c.noteId, title: c.title })) : [];
    return { found: false, status: 'unknown', reason: 'no_id', candidates };
  }
  const matches = cards.filter(c => c.noteId === noteId);
  if (matches.length !== 1)
    return { noteId, found: false, status: 'unknown', reason: matches.length ? 'ambiguous' : 'not_in_view' };
  const card = matches[0];
  if (title !== undefined && card.title !== title)
    return { noteId, found: false, status: 'unknown', reason: 'title_mismatch' };
  return { noteId, found: true, title: card.title, status: card.status || 'unknown' };
}

function cardStatus(labels, notes, noteId) {
  const visible = new Map([['待审核','reviewing'], ['审核中','reviewing'], ['未通过','rejected'],
    ['审核未通过','rejected'], ['定时待发布','scheduled'], ['已发布','published']]);
  const explicit = new Set(labels.map(label => visible.get(label)).filter(Boolean));
  if (explicit.size > 1) return 'unknown';
  if (explicit.size === 1) return [...explicit][0];
  const matching = notes.filter(n => n.id === noteId);
  if (matching.length !== 1) return 'unknown';
  const note = matching[0];
  // 「全部」和「已发布」分区均观察到 tab_status=1。其他数字未经验证，不猜测。
  const scheduled = Number(note.schedule_post_time || 0);
  if (scheduled && (scheduled < 1e12 ? scheduled * 1000 : scheduled) > Date.now()) return 'unknown';
  return note.tab_status === 1 ? 'published' : 'unknown';
}

function managerResponse(response) {
  const u = new URL(response.url());
  return u.origin === ORIGIN && u.pathname === '/api/galaxy/v2/creator/note/user/posted' &&
    u.searchParams.get('tab') === '0' && /^\d+$/.test(u.searchParams.get('page'));
}

async function readResponse(response) {
  if (!response.ok()) return [];
  const body = await response.json();
  return body?.code === 0 && body.success !== false && Array.isArray(body.data?.notes) ? body.data.notes : [];
}

async function readCards(page) {
  const cards = await page.evaluate((origin, selector, titleSelector) => {
    if (location.origin !== origin || !/^\/new\/note-manager\/?$/.test(location.pathname))
      throw new Error('未进入笔记管理页');
    const elements = [...document.querySelectorAll(selector)];
    if (!elements.length && !/暂无笔记|还没有发布过笔记/.test(document.body.innerText))
      throw new Error('无法读取笔记卡片，请检查页面和登录态');
    return elements.map(card => {
      let noteId;
      try { noteId = JSON.parse(card.getAttribute('data-impression')).noteTarget.value.noteId; }
      catch { return null; }
      const title = card.querySelector(titleSelector)?.innerText.trim() || '';
      const labels = [...card.querySelectorAll('[class*="status"], [class*="audit"], [class*="tag"]')]
        .filter(el => el.getClientRects().length && !el.closest(titleSelector) && !el.querySelector(titleSelector))
        .map(el => el.innerText.trim());
      const lines = card.innerText.split('\n').map(line => line.trim()).filter(Boolean).slice(0,4);
      return { noteId, title, labels, lines };
    });
  }, ORIGIN, S.NOTE_CARD, S.NOTE_TITLE);
  if (cards.some(card => !validId(card?.noteId))) throw new Error('笔记卡片缺少有效 ID，无法确认完整列表');
  return cards;
}

// 管理页按需滚动加载，页码和每批条数均可能跳变。以实际新增卡片判断进度。
async function scanManager(page, { limit, noteId, maxPages = 5 }) {
  const pending = [];
  const observe = response => {
    if (managerResponse(response)) pending.push(readResponse(response).catch(() => []));
  };
  page.on?.('response', observe);
  try {
    const first = page.waitForResponse(managerResponse, { timeout:10000 }).catch(() => null);
    await page.goto(ORIGIN + '/new/note-manager', { waitUntil:'domcontentloaded', timeout:20000 });
    if (limit) {
      await page.waitForFunction(sel => document.querySelector(sel) ||
        /暂无笔记|还没有发布过笔记/.test(document.body.innerText) || location.pathname.startsWith('/login'),
        { timeout: 15000, polling: 250 }, S.NOTE_CARD);
    } else await page.waitForSelector(S.NOTE_CARD, { timeout:10000 });
    const response = await first;
    if (!pending.length && response) observe(response);
    let cards = await readCards(page);
    let pagesRead = 1;
    let stop;
    while (true) {
      if (limit && new Set(cards.map(c => c.noteId)).size >= limit) { stop = 'limit'; break; }
      if (noteId && cards.some(c => c.noteId === noteId)) { stop = 'found'; break; }
      if (!cards.length || (!noteId && !limit)) { stop = !cards.length ? 'empty' : 'no_id'; break; }
      if (pagesRead >= maxPages) { stop = 'max_pages'; break; }
      // 仅让最后一张卡片底边进入视口并不会触发管理页继续加载。
      await page.evaluate(sel => [...document.querySelectorAll(sel)].at(-1)?.scrollIntoView(), S.NOTE_CARD);
      // 后台 Chrome 可能延迟布局，捕获单像素触发布局更新，不落盘。
      if (page.screenshot) await page.screenshot({clip:{x:0,y:0,width:1,height:1}}).catch(() => {});
      const more = await page.waitForFunction((sel, previous) => document.querySelectorAll(sel).length > previous,
        { timeout: 4500, polling: 250 }, S.NOTE_CARD, cards.length).then(() => true, () => false);
      if (!more) { stop = 'no_growth'; break; }
      cards = await readCards(page);
      pagesRead++;
    }
    const rows = (await Promise.all(pending)).flat();
    for (const card of cards) {
      card.status = cardStatus(card.labels, rows, card.noteId);
      card.postTime = postTime(card, rows);
    }
    return { cards, pagesRead, stop };
  } finally { page.off?.('response', observe); }
}

async function submissionBaseline(browser, runtime, userId) {
  if (!validId(userId)) return null;
  let page;
  try {
    page = await newBackgroundPage(browser);
    const { cards } = await scanManager(page, { limit:1, maxPages:1 });
    await checkIdentity(page, runtime, { required:true, expectedId:userId });
    return { userId, cards:cards.map(({ noteId, title }) => ({ noteId, title })) };
  } catch {
    // 预读失败只关闭差量核验，仍可通过提交响应返回的完整 ID 核对。
    return null;
  } finally {
    if (page) await page.close().catch(() => {});
  }
}

async function verifyNote(browser, target) {
  let page;
  try {
    page = await newBackgroundPage(browser);
    const { cards, pagesRead, stop } = await scanManager(page, target);
    let userId;
    if (target.userId) {
      const identity = await checkIdentity(page, target.runtime, { required:true, expectedId:target.userId });
      userId = identity.userId;
    }
    const inferred = !target.noteId && userId ? inferCreated(cards, target) : '';
    const result = matchCard(cards, { ...target, noteId:target.noteId || inferred });
    if (result.found && userId) {
      result.userId = userId;
      result.postTime = cards.find(c => c.noteId === result.noteId).postTime;
      if (inferred) result.source = 'manager_delta';
    }
    return { ...result, pagesRead, stop };
  } catch {
    return { noteId: target.noteId, status: 'unknown', found: false, reason: 'manager_unavailable' };
  } finally {
    if (page) await page.close().catch(() => {});
  }
}

module.exports = { submissionBaseline, validId, watchSubmission, matchCard, cardStatus, verifyNote, scanManager };
