#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { resolveRuntime } = require('../lib/config');
const { attachBrowser, newBackgroundPage } = require('../lib/cdp');
const { validId, checkIdentity, bindIdentity } = require('../lib/identity');

async function main() {
  const { values } = parseArgs({ options: {
    port: { type:'string' }, profile: { type:'string' }, bind: { type:'string' },
  } });
  if (values.bind !== undefined && !validId(values.bind))
    throw new Error('--bind 须传入当前账号的完整 24 位用户 ID');
  const runtime = resolveRuntime(values);
  const browser = await attachBrowser(runtime);
  let page;
  try {
    page = await newBackgroundPage(browser);
    await page.goto('https://creator.xiaohongshu.com/new/note-manager', { waitUntil:'domcontentloaded', timeout:30000 });
    const actual = await checkIdentity(page, runtime, { required: true });
    const identity = values.bind ? bindIdentity(runtime, actual, values.bind) : actual;
    console.log(JSON.stringify({ ok:true, account:runtime.account, profile:runtime.profile, ...identity }));
  } finally {
    await page?.close().catch(() => {});
    await browser.disconnect();
  }
}

main().catch(e => {
  console.log(JSON.stringify({ ok:false, stage:'identity', error:e.message }));
  process.exitCode = 1;
});
