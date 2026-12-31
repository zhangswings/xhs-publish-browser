'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { normalizeCard, readCount } = require('./search');
const { verifyTarget } = require('./comment-target');

const ID = /^[0-9a-f]{24}$/;
const COMMENT = /^[a-zA-Z0-9_-]{1,128}$/;
const STATUS = ['pending', 'review', 'done'];
const ORIGIN = 'https://www.xiaohongshu.com';

function profile(value) {
  const error = '请传入 24 位网页用户 ID 或完整 HTTPS 小红书主页链接';
  let url;
  try { url = new URL(ID.test(value) ? ORIGIN + '/user/profile/' + value : value); }
  catch { throw new Error(error); }
  const authorId = url.pathname.match(/^\/user\/profile\/([0-9a-f]{24})\/?$/)?.[1];
  if (!authorId || ![ORIGIN, 'https://xiaohongshu.com'].includes(url.origin) || url.username || url.password)
    throw new Error(error);
  // 仅导航时使用分享参数，不保存链接或访问令牌。不打开收藏、点赞分区。
  const target = new URL('/user/profile/' + authorId, ORIGIN);
  for (const key of ['xsec_token', 'xsec_source'])
    if (url.searchParams.has(key)) target.searchParams.set(key, url.searchParams.get(key));
  return { authorId, url: target.href };
}

// 在作者页执行，仅读取笔记分区。页面状态里的 Ref 可能已经解包。
function profileCards(authorId) {
  if (location.origin !== 'https://www.xiaohongshu.com' ||
      location.pathname.replace(/\/$/, '') !== '/user/profile/' + authorId ||
      document.querySelector('.login-modal, .captcha-container'))
    return { error: '未进入指定作者主页，请检查完整链接和登录状态' };
  const unwrap = v => v?.value ?? v?._value ?? v;
  const user = window.__INITIAL_STATE__?.user;
  const tab = unwrap(user?.activeTab);
  if (tab?.query && tab.query !== 'note') return { error: '当前主页分区不是笔记' };
  const notes = unwrap(user?.notes)?.[tab?.index ?? 0];
  if (!Array.isArray(notes)) return null;
  const cards = [];
  for (const item of notes) {
    const card = item?.noteCard;
    if (!card || (item.modelType && item.modelType !== 'note')) continue;
    if (card.user?.userId && card.user.userId !== authorId)
      return { error: '笔记作者与指定账号不符，已停止更新' };
    const { likedCount, commentCount, collectedCount, sharedCount } = card.interactInfo || {};
    cards.push({ id: item.id, type: card.type, title: card.displayTitle,
      author: card.user?.nickname || card.user?.nickName, likedCount, commentCount, collectedCount, sharedCount });
  }
  return cards;
}

async function collectAuthor(page, target, limit) {
  try { await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 30000 }); }
  catch { throw new Error('无法加载作者主页，请核对完整分享链接'); }
  const notes = new Map();
  const deadline = Date.now() + 20000;
  let idle = 0;
  while (Date.now() < deadline) {
    const cards = await page.evaluate(profileCards, target.authorId);
    if (cards?.error) throw new Error(cards.error);
    if (!cards?.length) { await sleep(500); continue; }
    const before = notes.size;
    for (const card of cards) {
      if (ID.test(card.id)) notes.set(card.id, normalizeCard(card));
      if (notes.size === limit) return [...notes.values()];
    }
    idle = before === notes.size ? idle + 1 : 0;
    if (idle >= 3) break;
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await sleep(1200);
  }
  if (!notes.size) throw new Error('未识别到该作者的公开笔记，未更新基线');
  return [...notes.values()];
}

function read(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
}

function save(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function trackAuthor(dir, authorId, notes, limit, now = new Date().toISOString()) {
  if (!ID.test(authorId) || !notes.length) throw new Error('无法确认作者或笔记样本');
  const file = path.join(dir, 'authors', authorId + '.json');
  const prior = read(file);
  const baseline = !prior.fetchedAt;
  const seen = prior.notes || {};
  const newlySeen = [];
  const rows = notes.map(note => {
    const old = seen[note.noteId];
    if (!old && !baseline) newlySeen.push(note.noteId);
    const delta = {};
    for (const key of ['likes','comments','saves','shares','interactions']) {
      delta[key] = Number.isFinite(old?.[key]) && Number.isFinite(note[key]) ? note[key] - old[key] : null;
    }
    seen[note.noteId] = { ...note, lastSeen: now };
    return { ...note, previousAt: old?.lastSeen || null, previousApproximate: old?.approximate || [], delta };
  });
  save(file, { authorId, fetchedAt: now, notes: seen });
  return { authorId, fetchedAt: now, baseline, newlySeen, count: rows.length, limit,
    partial: rows.length < limit, notes: rows };
}

function importComments(dir, input, now = new Date().toISOString()) {
  const noteId = input?.meta?.noteId;
  if (!ID.test(noteId) || !Array.isArray(input.threads))
    throw new Error('请导入 read-comments.js 生成的 JSON，必需 meta.noteId 与 threads');
  if (input.meta.url) verifyTarget(ORIGIN + '/explore/' + noteId, input.meta.url);
  const file = path.join(dir, 'todos.json');
  const tasks = read(file);
  const result = { noteId, added: 0, updated: 0, skipped: 0, movedToReview: 0 };
  const seen = new Set();
  for (const thread of input.threads) {
    const id = thread?.id;
    if (!id || !COMMENT.test(id) || thread.isAuthor || !thread.text?.trim() || seen.has(id)) {
      result.skipped++;
      continue;
    }
    seen.add(id);
    const key = noteId + ':' + id;
    const old = tasks[key];
    const authorReplySeen = (thread.replies || []).some(r => r.isAuthor === true);
    let status = old?.status || 'pending';
    if (status === 'pending' && authorReplySeen && !old?.authorReplySeen) {
      status = 'review';
      result.movedToReview++;
    }
    tasks[key] = { noteId, title: input.meta.title, commentId: id, author: thread.author, text: thread.text,
      likes: readCount(thread.likes), status, authorReplySeen: old?.authorReplySeen || authorReplySeen,
      lastImportedAt: now, statusChangedAt: old?.status === status ? old.statusChangedAt : now };
    result[old ? 'updated' : 'added']++;
  }
  if (seen.size) save(file, tasks);
  return result;
}

function todos(dir, { noteId, status, commentId }, update = false) {
  if ((noteId !== undefined && !ID.test(noteId)) ||
      (update && (!noteId || !commentId || !COMMENT.test(commentId) || !STATUS.includes(status))) ||
      (!update && status !== undefined && ![...STATUS,'all'].includes(status)))
    throw new Error('请检查笔记 ID、评论 ID 和状态 pending / review / done');
  const file = path.join(dir, 'todos.json');
  const tasks = read(file);
  if (update) {
    const item = tasks[noteId + ':' + commentId];
    if (!item) throw new Error('指定笔记和评论没有匹配的待办');
    item.status = status;
    item.statusChangedAt = new Date().toISOString();
    save(file, tasks);
    return { item };
  }
  const items = Object.values(tasks).filter(t => (!noteId || t.noteId === noteId) &&
    (status ? status === 'all' || t.status === status : t.status !== 'done'))
    .sort((a,b) => (b.likes ?? -1) - (a.likes ?? -1));
  return { count: items.length, items };
}

module.exports = { profile, profileCards, collectAuthor, trackAuthor, importComments, todos };
