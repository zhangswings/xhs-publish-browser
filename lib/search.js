'use strict';

const { setTimeout: sleep } = require('node:timers/promises');
const BASE = 'https://www.xiaohongshu.com';
const ID = /^[0-9a-f]{24}$/;
const METRICS = ['likes', 'comments', 'saves', 'shares', 'interactions'];

function options(values) {
  const keyword = values.keyword?.trim();
  const limit = Number(values.limit ?? 20);
  const compareId = values['compare-id'];
  if (!keyword || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (compareId !== undefined && !ID.test(compareId)))
    throw new Error('用法：search.js --keyword <关键词> [--limit 1..100] [--compare-id <24位笔记ID>]');
  return { keyword, limit, compareId };
}

// 只有明确展示的次数才能计入中位数。万、亿和 + 是显示值的估算/下界。
function readCount(raw) {
  const text = String(raw ?? '').trim();
  const m = text.match(/^(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?([万亿]?)\+?$/);
  if (!m || (m[2] && !m[3])) return null;
  const scale = { '': 1, 万: 1e4, 亿: 1e8 }[m[3]];
  const n = Math.round(Number(m[1].replace(/,/g, '') + (m[2] || '')) * scale);
  return Number.isSafeInteger(n) ? n : null;
}

function normalizeCard(card) {
  const fields = { likes: card.likedCount, comments: card.commentCount,
    saves: card.collectedCount, shares: card.sharedCount };
  const counts = Object.fromEntries(Object.entries(fields).map(([key, raw]) => [key, readCount(raw)]));
  const approximate = Object.keys(fields).filter(key => counts[key] !== null && /[万亿+]/.test(fields[key]));
  const values = Object.values(counts);
  return { noteId: card.id, title: card.title || '', type: card.type, author: card.author || '',
    url: BASE + '/explore/' + card.id, ...counts, approximate,
    interactions: values.includes(null) ? null : values.reduce((a, b) => a + b, 0) };
}

function median(sorted) {
  const n = sorted.length;
  if (!n) return null;
  return (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
}

function analyze(notes, compareId) {
  const target = notes.find(n => n.noteId === compareId);
  const comparison = compareId ? { noteId: compareId, found: !!target, metrics: {} } : undefined;
  const metrics = {};
  for (const key of METRICS) {
    const rows = notes.filter(n => n[key] !== null).sort((a, b) => b[key] - a[key]);
    metrics[key] = {
      coverage: rows.length, median: median(rows.map(n => n[key])),
      top: rows.filter(n => n[key] > 0).slice(0, 3).map(n => ({ noteId: n.noteId, title: n.title, value: n[key] })),
    };
    if (target) {
      const peers = rows.filter(n => n !== target).map(n => n[key]);
      const peerMedian = median(peers);
      const value = target[key];
      comparison.metrics[key] = { value, peerCount: peers.length, peerMedian,
        rank: value === null ? null : 1 + peers.filter(v => v > value).length,
        delta: value === null || peerMedian === null ? null : value - peerMedian };
    }
  }
  return { metrics, comparison };
}

// 在本次新开的搜索页里提取公开卡片。只取需要的字段，不返回登录信息、令牌或整段页面状态。
function snapshot(keyword) {
  const url = new URL(location.href);
  if (url.origin !== 'https://www.xiaohongshu.com' || !/^\/search_result\/?$/.test(url.pathname) ||
      url.searchParams.get('keyword') !== keyword || document.querySelector('.login-modal, .captcha-container'))
    return { error: '搜索页不匹配、要求登录或触发验证，请检查独立 Chrome' };
  const get = item => item?.value ?? item?._value ?? item;
  const search = window.__INITIAL_STATE__?.search;
  const current = get(search?.searchContext)?.keyword;
  if (current !== undefined && current !== keyword) return null;
  const state = get(search?.state);
  if (state === 'error') return { error: '平台报告搜索失败' };
  if (state === 'loading') return null;
  const feeds = get(search?.feeds);
  if (!Array.isArray(feeds)) return null;
  if (!feeds.length) return document.querySelector('.search-empty-wrapper') ? { cards: [], empty: true } : null;
  const cards = [];
  for (const item of feeds) {
    const card = item?.noteCard;
    if (item?.modelType !== 'note' || !card) continue;
    const { likedCount, commentCount, collectedCount, sharedCount } = card.interactInfo || {};
    cards.push({ id: item.id, type: card.type, title: card.displayTitle,
      author: card.user?.nickname || card.user?.nickName, likedCount, commentCount, collectedCount, sharedCount });
  }
  return { cards, end: get(search.hasMore) === false };
}

async function search(page, { keyword, limit, compareId }) {
  const url = new URL('/search_result', BASE);
  url.searchParams.set('keyword', keyword);
  url.searchParams.set('source', 'web_explore_feed');
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const notes = new Map();
  const deadline = Date.now() + 30000;
  let stop = 'timeout', idle = 0;
  while (Date.now() < deadline) {
    const batch = await page.evaluate(snapshot, keyword);
    if (batch?.error) throw new Error(batch.error);
    if (!batch) { await sleep(500); continue; }
    if (batch.empty && !notes.size) { stop = 'empty'; break; }
    const before = notes.size;
    for (const item of batch.cards) {
      if (ID.test(item.id)) notes.set(item.id, normalizeCard(item));
      if (notes.size >= limit) break;
    }
    if (notes.size >= limit) { stop = 'limit'; break; }
    if (batch.end) { stop = 'end'; break; }
    idle = notes.size === before ? idle + 1 : 0;
    if (idle >= 3) { stop = 'stalled'; break; }
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await sleep(1200);
  }
  if (!notes.size && stop !== 'empty') throw new Error('未确认搜索结果，请检查登录态、验证提示或页面结构');
  const rows = [...notes.values()];
  return { source: url.href, keyword, fetchedAt: new Date().toISOString(), count: rows.length, limit,
    stop, partial: ['timeout', 'stalled'].includes(stop), ...analyze(rows, compareId), notes: rows };
}

module.exports = { options, readCount, normalizeCard, analyze, snapshot, search };
