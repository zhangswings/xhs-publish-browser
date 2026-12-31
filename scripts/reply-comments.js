#!/usr/bin/env node
'use strict';
/**
 * reply-comments.js — 以当前登录账号回复小红书笔记评论（默认 dry-run，加 --send 才提交）
 *
 * 用法：
 *   # 1) 预览：只定位目标评论并展示将回复的内容，不点击「回复」、不输入、不发送
 *   node scripts/reply-comments.js --url "https://xhslink.com/o/xxxx" \
 *     --comment-id 6b22xxxxxxxxxxxxxxxxxxxxxxxx --content "回复内容"
 *
 *   # 2) 单条真发（须传入预览返回的 24 位账号 ID）
 *   node scripts/reply-comments.js --url "<笔记链接>" --comment-id <id> --content-file reply.txt --expect-user-id <userId> --send
 *
 *   # 3) 批量（plan.json 为数组：[{ "commentId": "...", "author": "...", "expect": "...", "text": "..." }]）
 *   node scripts/reply-comments.js --url "<笔记链接>" --plan replies.json --expect-user-id <userId> --send --out result.json --shots ./shots
 *
 * 参数：
 *   --url <url>            笔记链接（支持 xhslink 短链）；与 --note-id 二选一
 *   --note-id <id>         笔记 id（配合 --xsec-token 可选）
 *   --xsec-token <token>   可选，xsec_token
 *   --comment-id <id>      目标评论 id（主评论或楼中楼均可；单条模式必填，或改给 --author + --expect）
 *   --author <name>        目标评论作者昵称（按 id 命中时用于校验；单独用于按内容定位）
 *   --expect <text>        目标评论正文片段（按 id 命中时用于校验；单独用于按内容定位）
 *   --content <text>       单条模式的回复内容
 *   --content-file <file>  从文件读取回复内容（换行会合并为空格，去首尾空白）
 *   --plan <file>          批量 plan JSON：非空数组，元素 { commentId?, author?, expect?, text }
 *   --send                 真正点击发送；不加时一律 dry-run（不点「回复」、不输入、不发送）
 *   --expect-user-id <id>  24 位小红书账号 ID（由预览返回）；--send 时必填（或通过 XHS_EXPECT_USER_ID 传入），防止切号误发
 *   --force                忽略「同线程本人已有同文案回复则跳过」，强制再发（可能重复，慎用）
 *   --out <file>           把结构化结果写到 JSON 文件
 *   --shots <dir>          每条处理后在该目录截图（NN_<author>.png）
 *   --shot <file>          处理完最后一条后截图
 *   --gap <ms>             两条回复之间的最小停顿（默认 1800；实际为 gap + 0~gap 随机）
 *   --verify-timeout <ms>  发送后等待回读确认的超时（默认 9000）
 *   --no-reload-verify     发送后未即时回读到时不刷新页面复验
 *   --no-scroll            不自动滚动加载更多评论
 *   --port <n>             CDP 端口（默认 XHS_PORT 或 9333）
 *   --profile <dir>        独立 Chrome 登录目录（默认 XHS_PROFILE 或内置目录）
 *   --json                 直接输出 JSON（默认打可读摘要）
 *   -h, --help             显示本说明
 *
 * 安全边界：
 *   - 回复会以当前独立 Chrome 已登录账号的身份公开可见；先用默认 dry-run 核对目标评论与文案，再加 --send。
 *   - 默认 dry-run：只展开回复、滚动加载与读取页面，不点目标评论的「回复」、不聚焦输入框、不输入、不提交。
 *   - 幂等：目标所在线程本人已有完全相同文案的回复时默认跳过（status: already）；--force 才强制再发。
 *   - 每次目标只点一次「发送」，不自动重试；未回读到同线程本人新增的回复时返回 unverified，请人工核对评论区。
 *   - 不点赞、不收藏、不删评论、不发笔记；不清空输入框里已存在的草稿（遇到草稿会中止该条）。
 *   - 目标定位：commentId 精确匹配（评论 item 的 id 去掉 `comment-` 前缀）；无 commentId 时用 author + expect 片段，
 *     命中多条会返回 ambiguous 并要求改用 commentId，绝不猜一条。
 *   - 选择器集中在本文件顶部；页面改版时只改这里，并同步 scripts/read-comments.js 的同类选择器。
 */

const fs = require('fs');
const { verifyTarget } = require('../lib/comment-target');
const { checkIdentity, validId } = require('../lib/identity');
const { resolveRuntime } = require('../lib/config');
const path = require('path');
const { attachBrowser, newBackgroundPage } = require('../lib/cdp');

const MAX_REPLY_LENGTH = 1000;
const DEFAULT_PORT = 9333;
const DEFAULT_GAP = 1800;
const DEFAULT_VERIFY_TIMEOUT = 9000;
const DEFAULT_NAV_TIMEOUT = 45000;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

// 与服务端展示无关的空白差异统一去掉，用于「已回复」判定与发送后回读比对
function squeeze(s) {
  return String(s || '')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, '');
}

// 评论按单行展示：换行归并为空格，避免逐字输入时触发回车提交
function oneLine(s) {
  return String(s || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\u00a0/g, ' ')
    .trim();
}

class UsageError extends Error {}

const BOOL_FLAGS = new Set(['send', 'force', 'json', 'help', 'no-scroll', 'no-reload-verify']);

function camel(k) {
  return k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function parseArgs(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { opt.help = true; continue; }
    if (!a.startsWith('--')) throw new UsageError(`无法识别的参数：${a}`);
    let body = a.slice(2);
    let val;
    const eq = body.indexOf('=');
    if (eq >= 0) { val = body.slice(eq + 1); body = body.slice(0, eq); }
    if (!body) throw new UsageError(`无法识别的参数：${a}`);
    if (BOOL_FLAGS.has(body)) {
      if (val === undefined) opt[camel(body)] = true;
      else if (/^(1|true|yes|on)$/i.test(val)) opt[camel(body)] = true;
      else if (/^(0|false|no|off)$/i.test(val)) opt[camel(body)] = false;
      else throw new UsageError(`参数 --${body} 只接受 true/false，收到：${val}`);
      continue;
    }
    if (val === undefined) {
      val = argv[++i];
      if (val === undefined || val.startsWith('--')) throw new UsageError(`参数 --${body} 缺少取值`);
    }
    opt[camel(body)] = val;
  }
  return opt;
}

function usage() {
  const s = fs.readFileSync(__filename, 'utf8');
  const m = s.match(/\/\*\*([\s\S]*?)\*\//);
  console.log((m ? m[1] : '').replace(/^\s*\* ?/gm, '').trim());
}

function buildUrl(opt) {
  if (opt.url) return opt.url;
  if (opt.noteId) {
    const base = `https://www.xiaohongshu.com/explore/${opt.noteId}`;
    return opt.xsecToken ? `${base}?xsec_token=${encodeURIComponent(opt.xsecToken)}&xsec_source=pc_share` : base;
  }
  return null;
}

function makeTarget(index, raw) {
  const n = index + 1;
  const commentId = String(raw.commentId || '').trim().replace(/^comment-/, '');
  if (raw.commentId && !commentId) throw new UsageError('评论 ID 不能为空');
  const author = String(raw.author || '').trim();
  const expect = String(raw.expect || '').trim();
  if (typeof raw.text !== 'string') throw new UsageError(`第 ${n} 条缺少回复文案 text`);
  const text = oneLine(raw.text);
  if (!text) throw new UsageError(`第 ${n} 条回复文案为空`);
  if (text.length > MAX_REPLY_LENGTH) throw new UsageError(`第 ${n} 条回复文案超过 ${MAX_REPLY_LENGTH} 字（当前 ${text.length} 字）`);
  if (!commentId && !(author && expect)) {
    throw new UsageError(`第 ${n} 条需要 commentId，或同时提供 author 与 expect 片段用于定位`);
  }
  return { index, label: `第 ${n} 条`, commentId, author, expect, text };
}

function loadPlan(opt) {
  if (opt.plan && (opt.content !== undefined || opt.contentFile !== undefined || opt.commentId)) {
    throw new UsageError('--plan 不能与 --content / --content-file / --comment-id 混用');
  }
  if (opt.plan) {
    let raw;
    try { raw = fs.readFileSync(opt.plan, 'utf8'); } catch (e) { throw new UsageError(`读不到 --plan 文件：${opt.plan}（${e.code || e.message}）`); }
    let arr;
    try { arr = JSON.parse(raw); } catch (e) { throw new UsageError(`--plan 不是合法 JSON：${e.message}`); }
    if (!Array.isArray(arr) || !arr.length) throw new UsageError('--plan 必须是非空数组：[{ "commentId": "...", "text": "..." }]');
    return arr.map((it, i) => {
      if (!it || typeof it !== 'object' || Array.isArray(it)) throw new UsageError(`第 ${i + 1} 条不是对象`);
      return makeTarget(i, {
        commentId: it.commentId !== undefined ? it.commentId : it.id,
        author: it.author,
        expect: it.expect,
        text: it.text !== undefined ? it.text : it.content,
      });
    });
  }
  if (opt.content !== undefined && opt.contentFile !== undefined) {
    throw new UsageError('--content 与 --content-file 只能给一个');
  }
  let text;
  if (opt.content !== undefined) text = opt.content;
  else if (opt.contentFile !== undefined) {
    try { text = fs.readFileSync(opt.contentFile, 'utf8'); } catch (e) { throw new UsageError(`读不到 --content-file：${opt.contentFile}（${e.code || e.message}）`); }
  } else {
    throw new UsageError('缺少回复内容：--content 或 --content-file（批量用 --plan）');
  }
  return [makeTarget(0, { commentId: opt.commentId, author: opt.author, expect: opt.expect, text })];
}

function positiveInt(name, raw, fallback, min) {
  if (raw === undefined) return fallback;
  const v = Number(raw);
  if (!Number.isInteger(v) || v < min) throw new UsageError(`参数 ${name} 需为不小于 ${min} 的整数，收到：${raw}`);
  return v;
}

function resolveExpectedUserId(opt, env = process.env) {
  const fromArg = opt.expectUserId !== undefined ? String(opt.expectUserId).trim() : '';
  const fromEnv = env && env.XHS_EXPECT_USER_ID !== undefined ? String(env.XHS_EXPECT_USER_ID).trim() : '';
  if (opt.expectUserId !== undefined && !validId(fromArg)) {
    throw new UsageError('--expect-user-id 须为 24 位小红书账号 ID');
  }
  if (fromEnv && !validId(fromEnv)) {
    throw new UsageError('XHS_EXPECT_USER_ID 须为 24 位小红书账号 ID');
  }
  if (fromArg && fromEnv && fromArg !== fromEnv) {
    throw new UsageError('--expect-user-id 与 XHS_EXPECT_USER_ID 不一致');
  }
  const expectedUserId = fromArg || fromEnv;
  if (opt.send && !expectedUserId) {
    throw new UsageError('--send 必须配合 --expect-user-id <24位账号ID>（或环境变量 XHS_EXPECT_USER_ID）核对预览时的登录账号');
  }
  return expectedUserId;
}

/* ---------------- 页面内选择器与操作 ---------------- */

// 点击所有可见的「展开 N 条回复 / 展开更多回复」；该按钮实际是 div.show-more，不一定在 button 里
async function expandReplies(page) {
  return page.evaluate(() => {
    let n = 0;
    const cands = Array.from(document.querySelectorAll('.show-more, button, a, [role="button"], [class*="more-reply"], [class*="expand"]'));
    for (const el of cands) {
      const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
      if (!/^展开\s*(\d+\s*条)?回复$|^展开更多回复$|^查看更多回复$/.test(t)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (el.dataset && el.dataset.__xhsReplyExpanded === '1') continue;
      if (el.dataset) el.dataset.__xhsReplyExpanded = '1';
      el.click();
      n++;
    }
    return n;
  });
}

// 滚 .note-scroller（同时含正文与评论）加载全部评论；与 read-comments.js 同一套稳定判据
async function loadComments(page, noScroll) {
  if (noScroll) {
    await expandReplies(page);
    await sleep(700);
    return 0;
  }
  let scrolled = 0;
  let stable = 0;
  for (let i = 0; i < 80; i++) {
    await expandReplies(page);
    const before = await page.evaluate(() => {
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
    await sleep(1000);
    const after = await page.evaluate(() => ({
      cnt: document.querySelectorAll('.comment-item:not(.comment-item-sub)').length,
      top: (document.querySelector('.note-scroller') || {}).scrollTop || 0,
      h: (document.querySelector('.note-scroller') || {}).scrollHeight || 0,
      ch: (document.querySelector('.note-scroller') || {}).clientHeight || 0,
    }));
    const bottom = after.top + after.ch >= after.h - 8;
    if (after.cnt === before.cnt) {
      if (bottom) stable++;
      else stable = 0;
    } else {
      stable = 0;
    }
    if (stable >= 3) break;
  }
  await expandReplies(page);
  await sleep(600);
  return scrolled;
}

/**
 * 定位目标评论并回读它所在线程的楼中楼。
 * 返回 { ok, matchedBy, target, isSub, existing, replyIds, ... }；
 * 定位失败返回 { ok:false, status: 'not_found' | 'ambiguous' | 'mismatch', ... }。
 */
async function locateTarget(page, target, replyText, userId = '', beforeIds = null) {
  return page.evaluate(({ id, author, expect, reply, userId, beforeIds }) => {
    const squeezeIn = s => String(s || '')
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, '');
    const norm = s => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    const base = n => {
      const aw = n.querySelector('.author-wrapper');
      const nameEl = aw?.querySelector('.name');
      const link = aw?.querySelector('.author a.name');
      const authorId = link?.pathname?.match(/^\/user\/profile\/([a-f0-9]{24})\/?$/)?.[1] || '';
      const tEl = n.querySelector('.content .note-text') || n.querySelector('.content');
      const dEl = n.querySelector('.info .date');
      return {
        id: String(n.id || '').replace(/^comment-/, ''),
        author: norm(nameEl?.innerText),
        authorId,
        isAuthor: norm(aw?.querySelector('span.tag.xhs-tag-author')?.innerText) === '作者',
        text: norm(tEl ? tEl.innerText : ''),
        date: dEl ? norm(dEl.innerText).split(' ')[0].slice(0, 40) : '',
      };
    };
    const all = Array.from(document.querySelectorAll('.comment-item'));
    let item = null;
    let matchedBy = '';
    if (id) {
      const matches = all.filter(n => n.id === 'comment-' + id || n.id === id);
      if (matches.length > 1) return { ok: false, status: 'ambiguous', candidates: matches.map(base) };
      item = matches[0];
      if (item) matchedBy = 'id';
    }
    if (!id && author && expect) {
      const cands = all.filter(n => {
        const b = base(n);
        return b.author === author && squeezeIn(b.text).includes(squeezeIn(expect));
      });
      if (cands.length > 1) return { ok: false, status: 'ambiguous', candidates: cands.map(base) };
      if (cands.length === 1) { item = cands[0]; matchedBy = 'author+expect'; }
    }
    if (!item) return { ok: false, status: 'not_found', totalComments: all.length };
    const tb = base(item);
    if (matchedBy === 'id') {
      if (author && tb.author !== author) return { ok: false, status: 'mismatch', reason: '命中评论的作者与 --author/plan.author 不符', found: tb };
      if (expect && !squeezeIn(tb.text).includes(squeezeIn(expect))) return { ok: false, status: 'mismatch', reason: '命中评论的正文与 --expect/plan.expect 不符', found: tb };
    }
    const isSub = item.classList.contains('comment-item-sub');
    const scope = item.closest('.parent-comment');
    const replies = scope ? Array.from(scope.querySelectorAll('.comment-item-sub')).map(base) : [];
    const sameText = replies.filter(r => reply && squeezeIn(r.text) === squeezeIn(reply));
    const own = sameText.filter(r => userId && r.authorId === userId && r.id && r.id !== tb.id);
    const before = new Set(beforeIds || []);
    const added = own.filter(r => !before.has(r.id));
    const existing = beforeIds === null ? own[0] || null : added.length === 1 ? added[0] : null;
    const uncertain = sameText.some(r => !r.authorId || !r.id);
    const replyIds = replies.map(r => r.id).filter(Boolean);
    item.scrollIntoView({ block: 'center' });
    return { ok: true, matchedBy, isSub, target: tb, existing, replyIds, uncertain, hasThread: !!scope };
  }, { id: target.commentId || '', author: target.author || '', expect: target.expect || '', reply: replyText || '', userId, beforeIds });
}

// 只允许目标评论自己的「回复」激活编辑框。普通一级评论也使用相同的输入框。
async function activateReply(page, commentId) {
  const clicked = await page.evaluate(cid => {
    const inputs = Array.from(document.querySelectorAll('#content-textarea'));
    if (inputs.some(inp => inp.innerText?.trim())) return 'draft_present';
    if (inputs.length > 1 || inputs.includes(document.activeElement)) return 'reply_box_missing';
    const matches = Array.from(document.querySelectorAll('.comment-item'))
      .filter(n => n.id === 'comment-' + cid || n.id === cid);
    if (!cid || matches.length !== 1) return 'reply_box_missing';
    const buttons = Array.from(matches[0].querySelectorAll('.reply'))
      .filter(btn => btn.closest('.comment-item') === matches[0]);
    if (buttons.length !== 1 || !buttons[0].offsetParent) return 'reply_box_missing';
    buttons[0].click();
    return 'clicked';
  }, commentId);
  if (clicked !== 'clicked') return clicked;
  try {
    await page.waitForFunction(() => {
      const inp = document.activeElement;
      return inp?.matches('p#content-textarea[contenteditable="true"]') && !!inp.offsetParent;
    }, { timeout: 2500 });
  } catch { return 'reply_box_missing'; }
  const state = await readComposer(page);
  if (!state.active) return 'reply_box_missing';
  return state.value.trim() ? 'draft_present' : 'ready';
}

async function readComposer(page) {
  return page.evaluate(() => {
    const inputs = document.querySelectorAll('#content-textarea');
    const inp = inputs.length === 1 ? inputs[0] : null;
    const buttons = Array.from(document.querySelectorAll('.right-btn-area button.submit'))
      .filter(btn => btn.offsetParent && /^\s*发送\s*$/.test(btn.innerText || ''));
    const btn = buttons.length === 1 ? buttons[0] : null;
    const rect = btn?.getBoundingClientRect();
    return {
      active: !!inp && inp === document.activeElement && !!inp.offsetParent && inp.isContentEditable,
      value: inp?.innerText || '',
      submit: btn && !btn.disabled && !/disabled/.test(btn.className) && rect.width && rect.height
        ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null,
    };
  });
}

async function readNoteMeta(page) {
  return page.evaluate(() => {
    const one = s => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    const g = sel => { const el = document.querySelector(sel); return el ? one(el.innerText) : ''; };
    return {
      url: location.origin + location.pathname,
      noteId: (location.pathname.match(/\/explore\/([0-9a-f]+)/) || [])[1] || '',
      title: g('#detail-title'),
      author: g('.author-container .author-wrapper .info a.name') || g('.username'),
      commentCountShown: g('.interact-container .chat-wrapper .count') || g('.chat-wrapper .count'),
    };
  });
}

async function replyOne(page, target, cfg) {
  const res = {
    index: target.index,
    commentId: target.commentId || '',
    author: target.author || '',
    text: target.text,
  };

  let loc;
  try { loc = await locateTarget(page, target, target.text, cfg.userId); }
  catch (e) { res.status = 'error'; res.reason = '定位评论失败：' + (e && e.message ? e.message : e); return res; }

  if (!loc.ok) {
    res.status = loc.status;
    if (loc.reason) res.reason = loc.reason;
    if (loc.candidates) res.candidates = loc.candidates.map(c => ({ id: c.id, author: c.author, text: c.text.slice(0, 60) }));
    if (loc.found) res.found = { id: loc.found.id, author: loc.found.author, text: loc.found.text.slice(0, 60) };
    if (loc.totalComments !== undefined) res.totalComments = loc.totalComments;
    return res;
  }

  res.comment = {
    id: loc.target.id,
    author: loc.target.author,
    isSub: loc.isSub,
    date: loc.target.date,
    text: loc.target.text.slice(0, 80),
  };
  res.matchedBy = loc.matchedBy;
  if (loc.existing) res.existing = { id: loc.existing.id, authorId: loc.existing.authorId, author: loc.existing.author, date: loc.existing.date, text: loc.existing.text.slice(0, 80) };

  const cannotVerify = !cfg.userId || !loc.hasThread || !loc.target.id || loc.uncertain;
  if (cannotVerify) res.warning = '当前账号、目标线程或同文案回复身份无法核实，不能自动发送';
  // dry-run：到此为止，不点目标评论的「回复」、不碰输入框
  if (!cfg.send) {
    res.status = 'preview';
    res.wouldSkip = !!loc.existing && !cfg.force;
    return res;
  }

  // 幂等：同线程本人已有完全相同文案的回复则跳过，避免重复发送
  if (loc.existing && !cfg.force) {
    res.status = 'already';
    return res;
  }

  if (cannotVerify) {
    res.status = 'unverified_target';
    res.reason = res.warning;
    return res;
  }

  await checkIdentity(page, cfg.runtime, { required: true, expectedId: cfg.userId });
  // 1) 只触发一次目标内的回复按钮，未激活时不接管通用评论输入框。
  verifyTarget(cfg.expectedUrl, page.url());
  const activation = await activateReply(page, loc.target.id);
  if (activation !== 'ready') {
    res.status = activation;
    res.reason = activation === 'draft_present'
      ? '输入框已有草稿，未清空或取消，请人工处理后重试'
      : '无法确认目标评论的回复按钮唯一且已激活回复框，未输入或发送';
    return res;
  }

  // 2) 输入后回读。焦点或内容不符时保留现场，不清空、不重新输入。
  for (const ch of Array.from(target.text)) {
    await page.keyboard.type(ch);
    await sleep(rand(45, 110));
  }
  await sleep(rand(350, 600));
  verifyTarget(cfg.expectedUrl, page.url());
  await checkIdentity(page, cfg.runtime, { required: true, expectedId: cfg.userId });
  const state = await readComposer(page);
  if (!state.active || squeeze(state.value) !== squeeze(target.text)) {
    res.status = 'input_mismatch';
    res.reason = '回复框失去焦点或回读与文案不一致，已保留输入内容，未提交';
    return res;
  }
  if (!state.submit) {
    res.status = 'send_disabled';
    res.reason = '未找到唯一可用的发送按钮，未提交';
    return res;
  }

  // 3) 只点一次「发送」，不自动重试。
  await page.mouse.click(state.submit.x, state.submit.y).catch(() => {});
  await sleep(600);

  // 4) 回读确认：同线程出现当前账号、文案完全一致的新回复
  const verifyComment = { commentId: loc.target.id || target.commentId, author: target.author, expect: target.expect };
  let verified = null;
  let verifiedVia = '';
  const poll = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try { verifyTarget(cfg.expectedUrl, page.url()); } catch { return null; }
      const chk = await locateTarget(page, verifyComment, target.text, cfg.userId, loc.replyIds).catch(() => null);
      if (chk && chk.ok && chk.existing) return chk.existing;
      await sleep(500);
    }
    return null;
  };
  verified = await poll(cfg.verifyTimeout);
  if (verified) verifiedVia = 'poll';
  if (!verified && cfg.reloadVerify) {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: cfg.timeout }).catch(() => {});
    await sleep(4200);
    await loadComments(page, false).catch(() => {});
    verified = await poll(Math.min(cfg.verifyTimeout, 6000));
    if (verified) verifiedVia = 'reload';
  }
  if (verified) {
    res.status = 'sent';
    res.verifiedVia = verifiedVia;
    res.verified = {
      id: verified.id,
      author: verified.author,
      authorId: verified.authorId,
      isAuthor: verified.isAuthor,
      date: verified.date,
      text: verified.text.slice(0, 140),
    };
  } else {
    res.status = 'unverified';
    res.reason = '已点击发送，但未回读到同线程本人新增的回复（可能延迟、审核或未发出）；请人工核对评论区，不要直接重跑（可能重复）';
  }
  return res;
}

/* ---------------- 结果输出 ---------------- */

const STATUS_TEXT = {
  sent: '已发送并回读确认',
  already: '已存在同文案回复，跳过',
  preview: '预览（未发送）',
  not_found: '未找到目标评论',
  ambiguous: '按内容定位命中多条',
  mismatch: '命中评论与预期不符',
  reply_box_missing: '回复输入框未出现',
  draft_present: '输入框有草稿，已中止该条',
  input_mismatch: '输入内容回读不一致',
  send_disabled: '发送按钮禁用',
  unverified: '已点击发送但未回读到',
  unverified_target: '核验信息不足，未发送',
  error: '出错',
};

function printItem(r, total) {
  const c = r.comment || r.found || {};
  const who = c.author || r.author || '?';
  const label = r.status === 'preview'
    ? (r.wouldSkip ? '预览：本人已有同文案回复，--send 时会跳过' : r.warning ? '预览：无法核验' : '预览：将回复')
    : (STATUS_TEXT[r.status] || r.status);
  console.log('');
  console.log(`[${r.index + 1}/${total}] ${who}（评论 ${c.id || r.commentId || '-'}）→ ${label}`);
  if (c.text) console.log(`    原评论：${c.text}${c.isSub ? '（楼中楼）' : ''}`);
  if (['preview', 'already', 'sent', 'unverified'].includes(r.status)) console.log(`    回复文案：${r.text}`);
  if (r.verified) console.log(`    回读确认：${r.verified.author}${r.verified.isAuthor ? ' [作者]' : ''} · ${r.verified.date || '-'} · ${r.verified.text}`);
  if (r.existing && r.status === 'already') console.log(`    已有回复：${r.existing.author} · ${r.existing.date || '-'}`);
  if (r.warning && !r.reason) console.log(`    提示：${r.warning}`);
  if (r.reason) console.log(`    原因：${r.reason}`);
  if (r.candidates && r.candidates.length) {
    console.log(`    候选（请改用 commentId 指定）：${r.candidates.map(x => `${x.author}/${x.id}`).join('；')}`);
  }
}

/* ---------------- 入口 ---------------- */

async function main() {
  let opt;
  try { opt = parseArgs(process.argv.slice(2)); } catch (e) {
    if (e instanceof UsageError) { console.error('reply-comments: ' + e.message); process.exit(2); }
    throw e;
  }
  if (opt.help) { usage(); return; }

  let targets, expectedUserId;
  try {
    const port = positiveInt('--port', opt.port !== undefined ? opt.port : (process.env.XHS_PORT || DEFAULT_PORT), DEFAULT_PORT, 1);
    if (port > 65535) throw new UsageError(`--port 超出范围：${port}`);
    opt.port = port;
    opt.gap = positiveInt('--gap', opt.gap, DEFAULT_GAP, 0);
    opt.verifyTimeout = positiveInt('--verify-timeout', opt.verifyTimeout, DEFAULT_VERIFY_TIMEOUT, 500);
    opt.timeout = positiveInt('--timeout', opt.timeout, DEFAULT_NAV_TIMEOUT, 5000);
    targets = loadPlan(opt);
    expectedUserId = resolveExpectedUserId(opt);
  } catch (e) {
    if (e instanceof UsageError) { console.error('reply-comments: ' + e.message); process.exit(2); }
    throw e;
  }
  const url = buildUrl(opt);
  if (!url) {
    console.error('reply-comments: 缺少 --url（或 --note-id）。用 --help 看用法。');
    process.exit(2);
  }

  let browser;
  try {
    browser = await attachBrowser({ port: opt.port, profile: opt.profile, defaultViewport: { width: 1440, height: 1000 } });
  } catch (e) {
    console.error(`reply-comments: 连不上 CDP 端口 ${opt.port}。${e.message}`);
    process.exit(1);
  }

  let page;
  let out;
  try {
    page = opt.send ? await browser.newPage() : await newBackgroundPage(browser);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: opt.timeout });
    await sleep(3500);
    const finalUrl = page.url();
    if (/\/(login|website-login)|captcha/i.test(finalUrl)) {
      throw new Error(`需要登录或触发验证。先在独立 Chrome 里登录小红书。`);
    }
    const expectedId = verifyTarget(url, finalUrl);
    const runtime = resolveRuntime(opt);
    const identity = await checkIdentity(page, runtime, {
      required: !!opt.send || !!expectedUserId,
      expectedId: expectedUserId,
    });
    try {
      await page.waitForSelector('.note-scroller, .comment-item, #detail-title', { timeout: 20000 });
    } catch (_) { /* 交给后面定位判空 */ }

    await loadComments(page, !!opt.noScroll);
    const note = await readNoteMeta(page);
    const expectedUrl = 'https://www.xiaohongshu.com/explore/' + expectedId;
    note.noteId = verifyTarget(expectedUrl, note.url);
    const cfg = {
      runtime,
      userId: identity.userId,
      send: !!opt.send,
      force: !!opt.force,
      reloadVerify: opt.noReloadVerify ? false : true,
      verifyTimeout: opt.verifyTimeout,
      timeout: opt.timeout,
    };

    if (!opt.json) {
      console.log(`当前账号：${identity.nickname || '-'} [${identity.userId || '无法识别'}]`);
      console.log(`笔记：${note.title || '(无标题)'} [${note.noteId || '-'}] · 作者 ${note.author || '-'}`);
      console.log(cfg.send ? '模式：--send（会真正发送回复）' : '模式：dry-run（不点击「回复」、不输入、不发送）');
    }

    const results = [];
    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (i > 0) await sleep(opt.gap + rand(0, opt.gap));
      let r;
      try {
        verifyTarget(expectedUrl, page.url());
        r = await replyOne(page, t, { ...cfg, expectedUrl });
      } catch (e) {
        r = { index: t.index, commentId: t.commentId || '', author: t.author || '', text: t.text, status: 'error', reason: String(e && e.message ? e.message : e) };
      }
      results.push(r);
      if (!opt.json) printItem(r, targets.length);

      // 截图（仅对已定位到的目标；纯定位失败时页面在别处，不截图避免误导）
      const safe = String((r.comment && r.comment.author) || r.author || ('item' + (i + 1))).replace(/[^\w\u4e00-\u9fff.-]+/g, '_').slice(0, 24) || ('item' + (i + 1));
      try {
        if (opt.shots && r.comment) {
          fs.mkdirSync(opt.shots, { recursive: true });
          await page.screenshot({ path: path.join(opt.shots, `${String(i + 1).padStart(2, '0')}_${safe}.png`) });
        }
        if (opt.shot && (targets.length === 1 || i === targets.length - 1)) {
          fs.mkdirSync(path.dirname(path.resolve(opt.shot)), { recursive: true });
          await page.screenshot({ path: opt.shot });
        }
      } catch (_) { /* 截图失败不影响结果 */ }
    }

    const stats = { total: results.length, sent: 0, already: 0, previewed: 0, failed: 0 };
    for (const r of results) {
      if (r.status === 'sent') stats.sent++;
      else if (r.status === 'already') stats.already++;
      else if (r.status === 'preview') stats.previewed++;
      else stats.failed++;
    }
    out = { ok: stats.failed === 0, dryRun: !opt.send, identity, note, results, stats };
  } finally {
    await page?.close().catch(() => {});
    try { await browser.disconnect(); } catch (_) {}
  }

  if (opt.out) {
    fs.mkdirSync(path.dirname(path.resolve(opt.out)), { recursive: true });
    fs.writeFileSync(opt.out, JSON.stringify(out, null, 2) + '\n');
  }
  if (opt.json) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log('');
    console.log(`完成：发送 ${out.stats.sent} · 已有跳过 ${out.stats.already} · 预览 ${out.stats.previewed} · 失败 ${out.stats.failed}`);
    if (out.dryRun) {
      console.log('未发送任何内容。');
      if (identity.userId) console.log(`发送时请传 --send --expect-user-id ${identity.userId}`);
    }
    if (opt.out) console.log(`JSON 已写入：${opt.out}`);
  }
  if (!out.ok) process.exitCode = 4;
}

module.exports = { locateTarget, activateReply, parseArgs, loadPlan, buildUrl, oneLine, squeeze, resolveExpectedUserId, UsageError };

if (require.main === module) {
  main().catch(err => {
    console.error('reply-comments 失败：' + (err && err.message ? err.message : err));
    process.exit(1);
  });
}
