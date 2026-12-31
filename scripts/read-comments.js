#!/usr/bin/env node
'use strict';
/**
 * read-comments.js — 只读抓取小红书笔记正文与评论区（含楼中楼）
 *
 * 用法：
 *   node scripts/read-comments.js --url "https://xhslink.com/o/xxxx"
 *   node scripts/read-comments.js --url "<笔记链接>" --out comments.json
 *   node scripts/read-comments.js --url "<笔记链接>" --limit 300 --shot page.png
 *
 * 参数：
 *   --url <url>        笔记链接（支持 xhslink 短链；必填，或用 --note-id + --xsec-token）
 *   --note-id <id>     笔记 id（可选，配合 --url 省略时使用）
 *   --xsec-token <t>   可选，xsec_token
 *   --out <file>       把结构化结果写到文件（JSON）
 *   --limit <n>        最多抓多少条主评论（1–1000，默认 200）
 *   --no-replies       不展开楼中楼
 *   --no-scroll        不自动滚动加载更多
 *   --shot <file>      抓取后截图
 *   --port <n>         CDP 端口（默认 XHS_PORT 或 9333）
 *   --profile <dir>   独立 Chrome 登录目录（默认 XHS_PROFILE 或内置目录）
 *   --to-todos        同步主评论至当前账号本地待办，不发送内容
 *   --json             输出含 insights 的 JSON（不加此参数打可读摘要）
 *
 * 约束：只读；不点赞、不回复、不发布。已有独立 Chrome（scripts/start-chrome.sh）并登录更稳妥。
 */

const fs = require('fs');
const { verifyTarget } = require('../lib/comment-target');
const { insights } = require('../lib/comment-insights');
const { resolveRuntime } = require('../lib/config');
const { checkIdentity } = require('../lib/identity');
const { attachBrowser, newBackgroundPage } = require('../lib/cdp');

const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseArgs(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-replies') { opt.noReplies = true; continue; }
    if (a === '--no-scroll') { opt.noScroll = true; continue; }
    if (a === '--to-todos') { opt.toTodos = true; continue; }
    if (a === '--json') { opt.json = true; continue; }
    if (a === '-h' || a === '--help') { opt.help = true; continue; }
    if (a.startsWith('--')) {
      const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      opt[key] = argv[++i];
    }
  }
  return opt;
}

function usage() {
  const s = fs.readFileSync(__filename, 'utf8');
  const m = s.match(/\/\*\*([\s\S]*?)\*\//);
  console.log((m ? m[1] : '').replace(/^\s*\* ?/gm, '').trim());
}

const OPT = parseArgs(process.argv.slice(2));
if (OPT.help) { usage(); process.exit(0); }

const PORT = Number(OPT.port || process.env.XHS_PORT || 9333);
const LIMIT = Number(OPT.limit ?? 200);
if (!Number.isInteger(LIMIT) || LIMIT < 1 || LIMIT > 1000) {
  console.error('--limit 应为 1–1000 的整数');
  process.exit(2);
}

function norm(t) {
  return String(t || '').replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

function buildUrl() {
  if (OPT.url) return OPT.url;
  if (OPT.noteId) {
    const base = `https://www.xiaohongshu.com/explore/${OPT.noteId}`;
    return OPT.xsecToken ? `${base}?xsec_token=${encodeURIComponent(OPT.xsecToken)}&xsec_source=pc_share` : base;
  }
  return null;
}

(async () => {
  const url = buildUrl();
  if (!url) {
    console.error('缺少 --url（或 --note-id）。用 --help 看用法。');
    process.exit(2);
  }

  let browser;
  try {
    browser = await attachBrowser({ port: PORT, profile: OPT.profile, defaultViewport: { width: 1440, height: 1000 } });
  } catch (e) {
    console.error(`连不上 CDP 端口 ${PORT}。${e.message}`);
    process.exit(1);
  }

  let page;
  let result;
  try {
    page = await newBackgroundPage(browser);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(3500);

    const finalUrl = page.url();
    if (/\/(login|website-login)|captcha/i.test(finalUrl)) {
      throw new Error(`需要登录或触发验证。先在独立 Chrome 里登录小红书。`);
    }

    const expectedId = verifyTarget(url, finalUrl);
    const runtime = resolveRuntime(OPT);
    const identity = await checkIdentity(page, runtime, { required: !!OPT.toTodos });
    try {
      await page.waitForSelector('.note-scroller, .comment-item, #detail-title', { timeout: 20000 });
    } catch (_) { /* 交给后面判空 */ }

    // 点开所有「展开 N 条回复 / 展开更多回复」
    async function expandReplies() {
      if (OPT.noReplies) return 0;
      let total = 0;
      for (let round = 0; round < 8; round++) {
        const clicked = await page.evaluate(() => {
          const cands = Array.from(document.querySelectorAll('button, a, [role="button"], .show-more, .more-reply, [class*="more-reply"], [class*="expand"]'));
          let n = 0;
          for (const el of cands) {
            const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
            if (!/^展开\s*(\d+\s*条)?回复$|^展开更多回复$|^查看更多回复$/.test(t)) continue;
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            if (el.dataset && el.dataset.__xhsReadClicked === '1') continue;
            if (el.dataset) el.dataset.__xhsReadClicked = '1';
            el.click();
            n++;
          }
          return n;
        });
        total += clicked;
        if (!clicked) break;
        await sleep(900);
      }
      return total;
    }

    // 滚动评论区加载更多（.note-scroller 同时含笔记正文与评论）
    let stableRounds = 0;
    let lastCount = -1;
    let scrolled = 0;
    if (!OPT.noScroll) {
      for (let i = 0; i < 80; i++) {
        await expandReplies();
        const st = await page.evaluate(() => {
          const sc = document.querySelector('.note-scroller');
          const cnt = document.querySelectorAll('.comment-item:not(.comment-item-sub)').length;
          if (sc) {
            sc.scrollTop = sc.scrollHeight;
            sc.dispatchEvent(new Event('scroll', { bubbles: true }));
          }
          return { cnt, top: sc ? sc.scrollTop : 0, h: sc ? sc.scrollHeight : 0, ch: sc ? sc.clientHeight : 0 };
        });
        scrolled++;
        await page.mouse.move(1120, 720).catch(() => {});
        await page.mouse.wheel({ deltaY: 700 }).catch(() => {});
        await sleep(1100);
        const after = await page.evaluate(() => ({
          cnt: document.querySelectorAll('.comment-item:not(.comment-item-sub)').length,
          top: (document.querySelector('.note-scroller') || {}).scrollTop || 0,
          h: (document.querySelector('.note-scroller') || {}).scrollHeight || 0,
          ch: (document.querySelector('.note-scroller') || {}).clientHeight || 0,
        }));
        const reachedBottom = after.top + after.ch >= after.h - 8;
        if (after.cnt === st.cnt) {
          if (reachedBottom) stableRounds++;
          else stableRounds = 0;
        } else {
          stableRounds = 0;
        }
        if (after.cnt !== lastCount) lastCount = after.cnt;
        if (stableRounds >= 3) break;
        if (after.cnt >= LIMIT) break;
      }
      await expandReplies();
      await sleep(500);
    } else {
      await expandReplies();
    }

    // 最终提取
    result = await page.evaluate(() => {
      const norm = t => String(t || '').replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
      const one = s => norm(s).replace(/\n/g, ' ');
      const g = (root, sel) => { const el = root.querySelector(sel); return el ? one(el.innerText) : ''; };
      const parseDate = root => {
        const d = root.querySelector('.info .date');
        if (!d) return { date: '', region: '' };
        const raw = norm(d.innerText).replace(/\n/g, ' ');
        const locEl = d.querySelector('.location');
        const region = locEl ? one(locEl.innerText) : '';
        const date = one(raw.replace(region, '').trim());
        return { date, region };
      };
      const mapItem = n => {
        const aw = n.querySelector('.author-wrapper');
        const name = aw ? g(aw, '.name') : '';
        const isAuthor = !!aw && g(aw, 'span.tag.xhs-tag-author') === '作者';
        const likeEl = n.querySelector('.interactions .like .count, .like-wrapper .count, .like .count');
        let likes = likeEl ? one(likeEl.innerText) : '';
        if (likes === '赞' || likes === '') likes = '0';
        const id = n.id ? n.id.replace(/^comment-/, '') : '';
        return Object.assign({
          id, author: name, isAuthor,
          text: g(n, '.content .note-text') || g(n, '.content'),
          likes,
        }, parseDate(n));
      };

      const threads = [];
      const parents = document.querySelectorAll('.parent-comment');
      if (parents.length) {
        for (const pc of parents) {
          const top = pc.querySelector('.comment-item:not(.comment-item-sub)');
          if (!top) continue;
          const t = mapItem(top);
          t.replies = Array.from(pc.querySelectorAll('.comment-item-sub')).map(mapItem);
          threads.push(t);
        }
      } else {
        for (const n of document.querySelectorAll('.comment-item:not(.comment-item-sub)')) {
          threads.push(Object.assign(mapItem(n), { replies: [] }));
        }
      }

      const meta = {
        url: location.origin + location.pathname,
        noteId: (location.pathname.match(/\/explore\/([0-9a-f]+)/) || [])[1] || '',
        title: one((document.querySelector('#detail-title') || {}).innerText || ''),
        desc: norm((document.querySelector('#detail-desc') || {}).innerText || ''),
        author: one((document.querySelector('.author-container .author-wrapper .info a.name') || document.querySelector('.username') || {}).innerText || ''),
        publishTime: g(document, '.bottom-container .date') || g(document, '.date'),
        liked: g(document, '.interact-container .like-wrapper .count') || g(document, '.like-wrapper .count'),
        collected: g(document, '.interact-container .collect-wrapper .count') || g(document, '.collect-wrapper .count'),
        commentCountShown: g(document, '.interact-container .chat-wrapper .count') || g(document, '.chat-wrapper .count'),
      };
      return { meta, threads };
    });

    result.identity = identity;
    result.meta.noteId = verifyTarget("https://www.xiaohongshu.com/explore/" + expectedId, result.meta.url);
    result.threads = result.threads.slice(0, LIMIT);
    result.stats = {
      threads: result.threads.length,
      replies: result.threads.reduce((n, t) => n + (t.replies ? t.replies.length : 0), 0),
      total: result.threads.reduce((n, t) => n + 1 + (t.replies ? t.replies.length : 0), 0),
      scrolled,
    };

    result.insights = insights(result.threads);
    if (OPT.toTodos && result.threads.length) {
      await checkIdentity(page, runtime, { required: true, expectedId: identity.userId });
      result.todos = require('../lib/tracking').importComments(runtime.stateDir, result);
    }
    if (OPT.shot) await page.screenshot({ path: OPT.shot }).catch(() => {});
  } finally {
    await page?.close().catch(() => {});
    try { await browser.disconnect(); } catch (_) {}
  }

  if (OPT.out) {
    fs.mkdirSync(require('path').dirname(require('path').resolve(OPT.out)), { recursive: true });
    fs.writeFileSync(OPT.out, JSON.stringify(result, null, 2) + '\n');
  }

  if (OPT.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const m = result.meta;
    console.log(`笔记：${m.title || '(无标题)'}  [${m.noteId}]`);
    console.log(`作者：${m.author || '-'}  发布时间：${m.publishTime || '-'}`);
    console.log(`互动：赞 ${m.liked || '-'} · 藏 ${m.collected || '-'} · 评论 ${m.commentCountShown || '-'}`);
    console.log(`抓取：主评论 ${result.stats.threads} 条，楼中楼 ${result.stats.replies} 条（共 ${result.stats.total} 条）`);
    const summary = result.insights;
    console.log(`样本洞察：疑问主评论 ${summary.questionThreads} 条，其中 ${summary.questionsWithoutObservedAuthorReply} 条在线程中未见作者回复`);
    if (summary.recurringTerms.length) console.log('重复出现的词：' + summary.recurringTerms.map(t => t.word + '（' + t.comments + ' 条）').join('、'));
    if (m.desc) console.log(`正文：${m.desc.replace(/\n+/g, ' ').slice(0, 120)}${m.desc.length > 120 ? '…' : ''}`);
    console.log('');
    result.threads.forEach((t, i) => {
      const tag = t.isAuthor ? ' [作者]' : '';
      console.log(`${String(i + 1).padStart(2, '0')}. ${t.author}${tag} · ${t.date} ${t.region} · 赞 ${t.likes}`);
      console.log(`    ${t.text.replace(/\n/g, '\n    ')}`);
      (t.replies || []).forEach(r => {
        console.log(`    ↳ ${r.author}${r.isAuthor ? ' [作者]' : ''} · ${r.date} ${r.region} · 赞 ${r.likes}`);
        console.log(`      ${r.text.replace(/\n/g, '\n      ')}`);
      });
    });
    if (OPT.out) console.log(`\nJSON 已写入：${OPT.out}`);
  }

  if (!result.threads.length) {
    console.error('\n未抓到评论：可能未加载完成、笔记无评论或页面改版（选择器在 scripts/read-comments.js 顶部集中维护）。');
    process.exitCode = 3;
  }
})().catch(err => {
  console.error('抓取失败：' + (err && err.message ? err.message : err));
  process.exit(1);
});
