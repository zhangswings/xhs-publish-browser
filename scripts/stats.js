#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { attachBrowser } = require('../lib/cdp');
const { resolveRuntime } = require('../lib/config');
const { readStats, time } = require('../lib/stats');

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals:true,
    options:Object.fromEntries(['days','note-id','limit','port','profile'].map(k => [k,{type:'string'}])) });
  const mode = positionals[0] || 'notes';
  const days = Number(values.days ?? 7), limit = Number(values.limit ?? 10), noteId = values['note-id'];
  if (positionals.length > 1 || !['account','notes','note','fans'].includes(mode) ||
      (mode === 'note' ? !/^[a-f0-9]{24}$/.test(noteId) : noteId !== undefined) ||
      ![7,30].includes(days) || (!['account','fans'].includes(mode) && values.days !== undefined) ||
      !Number.isInteger(limit) || limit < 1 || limit > 100 || (mode !== 'notes' && values.limit !== undefined))
    throw new Error('用法：stats.js notes [--limit 1-100] | account [--days 7|30] | fans [--days 7|30] | note --note-id <24位ID>');
  const browser = await attachBrowser(values);
  try {
    const result = await readStats(browser,resolveRuntime(values),{mode,days,limit,noteId});
    console.log(JSON.stringify({ ok:true, mode, source:'creator.xiaohongshu.com/statistics',
      timeZone:'Asia/Shanghai', fetchedAt:time(Date.now()), ...result },null,2));
  } finally {
    await browser.disconnect();
  }
}
main().catch(e => {
  console.log(JSON.stringify({ ok:false, stage:'stats', error:e.message }));
  process.exitCode = 1;
});
