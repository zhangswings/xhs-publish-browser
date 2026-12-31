#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { attachBrowser } = require('../lib/cdp');
const { resolveRuntime } = require('../lib/config');
const { readRecord, repairRecord } = require('../lib/receipt');
const { verifyNote, validId } = require('../lib/verify-publish');

async function main() {
  const { values } = parseArgs({ options: Object.fromEntries(
    ['note-id', 'title', 'port', 'profile', 'max-pages', 'repair-ts'].map(name => [name, { type: 'string' }])) });
  const noteId = values['note-id'];
  const maxPages = Number(values['max-pages'] ?? 5);
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 10 || !validId(noteId) || (values.title !== undefined && !values.title.trim()))
    throw new Error('用法：verify.js --note-id <24位完整ID> [--title 完整标题] [--repair-ts 本地记录的完整ts] [--max-pages 1–10] [--port 端口] [--profile 目录]');
  const ts = values['repair-ts'];
  const title = values.title?.trim();
  const runtime = resolveRuntime(values);
  if (ts !== undefined && (!ts || !title)) throw new Error('修复记录需要完整时间、笔记 ID 和标题');
  const userId = ts ? readRecord(runtime, ts, title, noteId).row.userId : undefined;
  const browser = await attachBrowser(runtime);
  try {
    const result = await verifyNote(browser, { noteId, title, maxPages, runtime, userId });
    if (ts) {
      repairRecord(runtime, ts, noteId, title, result);
      result.repaired = true;
    }
    console.log(JSON.stringify({ ok: result.found, ...result }));
    if (!result.found) process.exitCode = 1;
  } finally {
    await browser.disconnect();
  }
}

main().catch(e => {
  console.log(JSON.stringify({ ok: false, stage: 'verify', status: 'unknown', error: e.message }));
  process.exitCode = 1;
});
