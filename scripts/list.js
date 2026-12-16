#!/usr/bin/env node
/**
 * 列最近笔记（只读）—— 拿 noteId 去 --edit，或确认某条笔记是否真的发出去了。
 *   node scripts/list.js [数量，默认 10]
 */
'use strict';

let puppeteer;
try { puppeteer = require('puppeteer-core'); }
catch (e) {
  console.log(JSON.stringify({ ok: false, stage: 'deps', error: 'puppeteer-core 未安装' }));
  process.exit(1);
}

const Session = require('../lib/session');
const { resolveRuntime } = require('../lib/config');

const argv = process.argv.slice(2);
const getVal = k => { const i = argv.indexOf(k); return (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[i + 1] : ''; };
let runtime;
try { runtime = resolveRuntime({ port: getVal('--port') || undefined, profile: getVal('--profile') || undefined }); }
catch (e) { console.log(JSON.stringify({ ok: false, stage: 'args', error: e.message })); process.exit(1); }
const PORT = runtime.port;
const PROFILE = runtime.profile;
const posArg = argv.find((a, idx) => !a.startsWith('--') && (idx === 0 || !argv[idx - 1].startsWith('--')));

(async () => {
  const limit = Math.max(1, Math.min(50, Number(posArg) || 10));
  const { browser, page } = await Session.connect({ port: PORT, profile: PROFILE, loginWait: 0, freshPage: true });
  await Session.ensureLoggedIn(page, { loginWait: 0 });
  await page.goto(`${Session.ORIGIN}/new/note-manager`, { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 4000));
  const notes = await Session.listNotes(page, limit);
  console.log(JSON.stringify({ ok: true, count: notes.length, notes }, null, 1));
  await page.close().catch(() => {});
  await browser.disconnect();
})().catch(e => { console.log(JSON.stringify({ ok: false, stage: 'list', error: e.message })); process.exit(1); });
