#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { resolveRuntime } = require('../lib/config');
const { attachBrowser, newBackgroundPage } = require('../lib/cdp');
const { checkIdentity } = require('../lib/identity');
const { snapshotHealth, captureSnapshot, saveSnapshot, saveReport, loadHistory, buildReport } = require('../lib/report');

async function main() {
  const { positionals,values } = parseArgs({ allowPositionals:true, options:{
    offline:{ type:'boolean' }, port:{ type:'string' }, profile:{ type:'string' },
  } });
  const mode = positionals[0];
  if (positionals.length !== 1 || !['daily','weekly','snapshot','health'].includes(mode) || (mode === 'snapshot' && values.offline))
    throw new Error('用法：report.js health | snapshot | daily [--offline] | weekly [--offline]');
  const runtime = resolveRuntime(values);
  if (mode === 'health') return snapshotHealth(loadHistory(runtime.stateDir));
  if (!values.offline) {
    const browser = await attachBrowser(runtime);
    let page;
    try {
      page = await newBackgroundPage(browser);
      const snapshot = await captureSnapshot(page);
      snapshot.userId = (await checkIdentity(page,runtime)).userId;
      saveSnapshot(runtime.stateDir,snapshot);
      if (mode === 'snapshot') return buildReport([snapshot],mode);
    } finally {
      await page?.close().catch(() => {});
      await browser.disconnect();
    }
  }
  const report = buildReport(loadHistory(runtime.stateDir),mode);
  return { ...report, reportPath:saveReport(runtime.stateDir,report) };
}

main().then(result => console.log(JSON.stringify(result))).catch(e => {
  console.log(JSON.stringify({ ok:false, stage:'report', error:e.message }));
  process.exitCode = 1;
});
