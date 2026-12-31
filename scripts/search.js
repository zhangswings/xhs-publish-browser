#!/usr/bin/env node
'use strict';

const { parseArgs } = require('node:util');
const { attachBrowser, newBackgroundPage } = require('../lib/cdp');
const { options, search } = require('../lib/search');

async function main() {
  const { values } = parseArgs({ options: Object.fromEntries(
    ['keyword', 'limit', 'compare-id', 'port', 'profile'].map(key => [key, { type: 'string' }])) });
  const query = options(values);
  const browser = await attachBrowser(values);
  let page;
  try {
    page = await newBackgroundPage(browser);
    const result = await search(page, query);
    console.log(JSON.stringify({ ok: true, ...result }, null, 2));
  } finally {
    if (page) await page.close().catch(() => {});
    await browser.disconnect();
  }
}

main().catch(e => {
  console.log(JSON.stringify({ ok: false, stage: 'search', error: e.message }));
  process.exitCode = 1;
});
