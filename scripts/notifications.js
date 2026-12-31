#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { attachBrowser, newBackgroundPage } = require('../lib/cdp');

const labels = { mentions: '评论和@', likes: '赞和收藏', connections: '新增关注' };
const site = 'https://www.xiaohongshu.com';

function options(args) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    tab: { type: 'string' }, limit: { type: 'string' }, 'mark-read': { type: 'boolean' },
    port: { type: 'string' }, profile: { type: 'string' },
  } });
  const mode = positionals[0] ?? 'unread';
  const limit = Number(values.limit ?? 20);
  const tab = values.tab ?? 'mentions';
  if (positionals.length > 1 || !['unread','list'].includes(mode) ||
      !Object.hasOwn(labels, tab) || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      (mode === 'unread' && (values.tab !== undefined || values.limit !== undefined || values['mark-read'])))
    throw new Error('用法：notifications.js unread | list --mark-read [--tab mentions|likes|connections] [--limit 1..100]');
  if (mode === 'list' && !values['mark-read'])
    throw new Error('打开通知中心可能清除评论和@及目标分区的未读标记，用户同意后才可加 --mark-read');
  return { mode, tab, limit, port: values.port, profile: values.profile };
}

function unread(data) {
  const counts = { total: data?.unread_count, mentions: data?.mentions, likes: data?.likes, connections: data?.connections };
  if (!Object.values(counts).every(n => Number.isSafeInteger(n) && n >= 0))
    throw new Error('未读数缺失，不能判断为零');
  return { counts, hasUnread: Object.values(counts).some(n => n > 0) };
}

async function readCount(page) {
  const [res] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'GET' &&
      r.url().split('?')[0] === 'https://edith.xiaohongshu.com/api/sns/web/unread_count', { timeout: 16000 }),
    page.goto(site + '/explore', { waitUntil: 'domcontentloaded' }),
  ]);
  const body = await res.json();
  if (!res.ok() || body.code !== 0 || body.success === false || !page.url().startsWith(site + '/explore'))
    throw new Error('无法读取未读数，请检查小红书网页端登录态');
  return unread(body.data);
}

function selectItems(payload, limit) {
  if (!Array.isArray(payload?.messageList)) throw new Error('通知列表未加载');
  const items = [];
  let filtered = 0;
  for (const row of payload.messageList) {
    const { itemInfo: item, commentInfo: comment } = row;
    if ([item,comment].some(v => v?.illegalInfo?.illegalStatus && v.illegalInfo.illegalStatus !== 'NORMAL')) {
      filtered++;
      continue;
    }
    items.push({ id: row.id, type: row.type, title: row.title, time: row.time,
      author: row.userInfo?.nickname || row.user?.nickname,
      noteId: item?.type === 'note_info' ? item.id : undefined,
      commentId: comment?.id, comment: comment?.content });
  }
  return { items: items.slice(0,limit), filtered, hasMore: Boolean(payload.hasMore) || items.length > limit };
}

async function readList(page, { tab, limit }) {
  await page.goto(site + '/notification', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => [...document.querySelectorAll('.reds-tab-item')]
    .some(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'),
    { polling:250, timeout:12000 });
  if (new URL(page.url()).origin !== site || !['/notification','/notification/'].includes(new URL(page.url()).pathname))
    throw new Error('未进入通知中心，请检查登录态');
  if (tab !== 'mentions') {
    await page.evaluate(label => {
      const matches = [...document.querySelectorAll('.reds-tab-item')].filter(e => e.innerText.trim() === label);
      if (matches.length !== 1) throw new Error('无法唯一识别通知分区');
      matches[0].click();
    }, labels[tab]);
  }
  const ready = (key, previous) => {
    const state = window.__INITIAL_STATE__?.notification?.notificationMap?.[key];
    return Array.isArray(state?.messageList) && (state.messageList.length > previous || state.hasMore === false);
  };
  await page.waitForFunction(ready, { timeout: 12000, polling: 250 }, tab, 0);
  for (let i = 0; ; i++) {
    const payload = await page.evaluate(key => JSON.parse(JSON.stringify(
      window.__INITIAL_STATE__.notification.notificationMap[key])), tab);
    const result = selectItems(payload,limit);
    if (!payload.hasMore || result.items.length >= limit || i >= 10) return { tab, ...result };
    await page.mouse.wheel({ deltaY: 1500 });
    try { await page.waitForFunction(ready, { timeout: 4500, polling: 250 }, tab, payload.messageList.length); }
    catch { return { tab, ...result, warning: '未加载更多通知，仅返回已读到的部分' }; }
  }
}

async function main() {
  const opt = options(process.argv.slice(2));
  const browser = await attachBrowser(opt);
  let page;
  try {
    page = await newBackgroundPage(browser);
    const data = opt.mode === 'unread' ? await readCount(page) : await readList(page,opt);
    console.log(JSON.stringify({ ok: true, mode: opt.mode, mayMarkRead: opt.mode === 'list', ...data }));
  } finally {
    await page?.close().catch(() => {});
    await browser.disconnect();
  }
}

module.exports = { options, unread, selectItems, readList };
if (require.main === module) main().catch(e => {
  console.log(JSON.stringify({ ok: false, stage: 'notifications', error: e.message }));
  process.exitCode = 1;
});
