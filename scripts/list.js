#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { attachBrowser, newBackgroundPage } = require('../lib/cdp');
const { resolveRuntime } = require('../lib/config');
const { scanManager } = require('../lib/verify-publish');

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true,
    options: { port:{type:'string'}, profile:{type:'string'}, 'max-pages':{type:'string'} } });
  const limit = Number(positionals[0] ?? 10);
  const maxPages = Number(values['max-pages'] ?? 5);
  if (positionals.length > 1 || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 10)
    throw new Error('用法：list.js [1–100] [--max-pages 1–10] [--port 端口] [--profile 目录]');
  const runtime = resolveRuntime(values);
  const browser = await attachBrowser(runtime);
  let page;
  try {
    page = await newBackgroundPage(browser);
    const { cards, pagesRead, stop } = await scanManager(page, {limit,maxPages});
    const notes = [...new Map(cards.map(card => [card.noteId, card])).values()].slice(0, limit);
    const partial = notes.length < limit && stop !== 'empty';
    console.log(JSON.stringify({ ok:true, count:notes.length, notes, pagesRead, stop, partial }, null, 1));
  } finally {
    await page?.close().catch(() => {});
    await browser.disconnect();
  }
}
main().catch(e => {
  console.log(JSON.stringify({ ok:false, stage:'list', error:e.message }));
  process.exitCode = 1;
});
