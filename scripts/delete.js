#!/usr/bin/env node
/**
 * 删除已发布笔记（走创作平台「笔记管理」页的删除入口，不可恢复）。
 *
 * 强制两步确认，单次运行绝不会真正删除：
 *   第一步（预览 + 领确认码，只弹确认框后取消）：
 *     node scripts/delete.js <noteId> --title "标题"
 *     → 精确匹配唯一卡片、校验标题与平台确认弹窗、点击弹窗内「取消」并确认已关闭、
 *       确认码落盘并回读一致后，才输出一次性 confirmCode（30 分钟有效）
 *   第二步（凭确认码真正删除）：
 *     node scripts/delete.js <noteId> --title "标题" --confirm <confirmCode>
 */
'use strict';

let puppeteer;
try { puppeteer = require('puppeteer-core'); }
catch (e) {
  console.log(JSON.stringify({ ok: false, stage: 'deps', error: 'puppeteer-core 未安装：npm install' }));
  process.exit(1);
}

const Session = require('../lib/session');
const { resolveRuntime } = require('../lib/config');
const DeleteFlow = require('../lib/delete-flow');

const argv = process.argv.slice(2);
const getVal = k => { const i = argv.indexOf(k); return (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[i + 1] : ''; };
const out = (o) => console.log(JSON.stringify(o));
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  if (argv.includes('--yes')) {
    out({ ok: false, stage: 'args', error: '不支持 --yes 直接删除。请严格两步：先不带 --confirm 预览并领取确认码，核对无误后再带 --confirm <确认码> 执行。' });
    process.exit(1);
  }
  const allowed = ['--title', '--note-id', '--confirm', '--shot', '--port', '--profile'];
  const flags = argv.filter(value => value.startsWith('--'));
  const positional = argv.filter((value, index) => !value.startsWith('--') && (!index || !argv[index - 1].startsWith('--')));
  if (flags.some(flag => !allowed.includes(flag) || !getVal(flag).trim()) || new Set(flags).size !== flags.length || positional.length + Number(flags.includes('--note-id')) > 1) {
    out({ ok: false, stage: 'args', error: '参数缺失、重复或不支持。仅允许一个目标，须精确指定笔记 ID 和 --title。' });
    process.exit(1);
  }
  const NOTE_ID = (positional[0] || getVal('--note-id')).trim();
  const TITLE = getVal('--title');
  const CONFIRM = getVal('--confirm');
  const SHOT = getVal('--shot') || '';
  if (!NOTE_ID) { out({ ok: false, stage: 'args', error: '缺少 noteId。用法：node scripts/delete.js <noteId> --title "标题" [--confirm <确认码>]' }); process.exit(1); }
  if (!TITLE) { out({ ok: false, stage: 'args', error: '必须用 --title 指定笔记标题，与页面卡片和确认弹窗双重比对后才允许继续' }); process.exit(1); }

  if (CONFIRM && !/^[0-9a-f]{12}$/.test(CONFIRM)) {
    out({ ok: false, stage: 'args', error: '确认码格式无效，请先预览并核对永久删除风险。' });
    process.exit(1);
  }

  let runtime;
  try {
    runtime = resolveRuntime({ port: getVal('--port') || undefined, profile: getVal('--profile') || undefined });
  } catch (e) {
    out({ ok: false, stage: 'args', error: e.message });
    process.exit(1);
  }

  const { browser, page } = await Session.connect({ port: runtime.port, profile: runtime.profile, loginWait: 0, freshPage: true });
  try {
    await Session.ensureLoggedIn(page, { loginWait: 0 });
    await page.goto(`${Session.ORIGIN}/new/note-manager`, { waitUntil: 'domcontentloaded' });
    await sleep(5000);
    const current = new URL(page.url());
    if (current.origin !== Session.ORIGIN || current.pathname !== '/new/note-manager') throw new Error('未进入创作平台笔记管理页，已停止');

    const { checkIdentity } = require('../lib/identity');
    const identity = await checkIdentity(page, runtime, { required:true });
    const result = await DeleteFlow.runDelete({
      userId:identity.userId,
      recheck:() => checkIdentity(page, runtime, { expectedId:identity.userId }),
      page, noteId: NOTE_ID, title: TITLE, confirmCode: CONFIRM,
      pendingFile: runtime.pendingFile, recordFile: runtime.recordFile, port: runtime.port, profile: runtime.profile,
      shot: SHOT || undefined, sleep,
    });
    result.identity = identity;
    result.port = runtime.port;
    result.profile = runtime.profile;
    out(result);
    if (!result.ok) process.exitCode = 1;
  } finally {
    await page.close().catch(() => {});
    try { await browser.disconnect(); } catch (_) {}
  }
})().catch(e => { out({ ok: false, stage: 'delete', error: e.message }); process.exit(1); });
