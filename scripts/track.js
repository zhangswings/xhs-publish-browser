#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { resolveRuntime } = require('../lib/config');
const { attachBrowser, newBackgroundPage } = require('../lib/cdp');
const { profile, collectAuthor, trackAuthor, importComments, todos } = require('../lib/tracking');

async function main() {
  const modes = { author: ['author','limit'], import: ['file'], todos: ['note-id','status'], set: ['note-id','comment-id','status'] };
  const { values, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries(
    [...Object.values(modes).flat(),'profile','port'].map(k => [k,{ type:'string' }])) });
  const [mode] = positionals;
  if (positionals.length !== 1 || !Object.hasOwn(modes, mode) ||
      Object.keys(values).some(k => ![...modes[mode],'profile','port'].includes(k)))
    throw new Error('用法：track.js author --author <ID或链接> | import --file <JSON> | todos | set --note-id <ID> --comment-id <ID> --status <状态>');
  const { stateDir } = resolveRuntime(values);
  const limit = Number(values.limit ?? 20);
  let result;
  if (mode === 'author') {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit 应为 1–100 的整数');
    const target = profile(values.author);
    const browser = await attachBrowser(values);
    let page;
    try {
      page = await newBackgroundPage(browser);
      const notes = await collectAuthor(page, target, limit);
      result = trackAuthor(stateDir, target.authorId, notes, limit);
    } finally {
      await page?.close().catch(() => {});
      await browser.disconnect();
    }
  } else if (mode === 'import') {
    if (!values.file) throw new Error('需要 --file 指向现有评论 JSON 文件');
    result = importComments(stateDir, JSON.parse(fs.readFileSync(values.file, 'utf8')));
  } else {
    result = todos(stateDir, { noteId: values['note-id'], commentId: values['comment-id'], status: values.status }, mode === 'set');
  }
  console.log(JSON.stringify({ ok: true, mode, ...result }, null, 2));
}

main().catch(e => {
  console.log(JSON.stringify({ ok: false, stage: 'track', error: e.message }));
  process.exitCode = 1;
});
