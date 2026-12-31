#!/usr/bin/env node
'use strict';
// 前台执行，停止进程即停止采集。仅写本地，绝不自动发布、回复或归档。
const { parseArgs } = require('node:util');
const { setTimeout:sleep } = require('node:timers/promises');
const { resolveRuntime } = require('../lib/config');
const { attachBrowser, newBackgroundPage } = require('../lib/cdp');
const { checkIdentity } = require('../lib/identity');
const { snapshotHealth, captureSnapshot, saveSnapshot, saveReport, loadHistory, buildReport } = require('../lib/report');
const { profile, collectAuthor, trackAuthor } = require('../lib/tracking');

async function cycle(runtime, targets) {
  const browser = await attachBrowser(runtime);
  const dir = runtime.stateDir;
  const authors = [];
  let page;
  try {
    page = await newBackgroundPage(browser);
    const snapshot = await captureSnapshot(page);
    snapshot.userId = (await checkIdentity(page,runtime)).userId;
    saveSnapshot(dir,snapshot);
    const history = loadHistory(dir);
    const reports = ['daily','weekly'].map(mode => saveReport(dir,buildReport(history,mode)));
    for (const target of targets) {
      const notes = await collectAuthor(page,target,20);
      const result = trackAuthor(dir,target.authorId,notes,20);
      authors.push({authorId:target.authorId, baseline:result.baseline, newlySeen:result.newlySeen, count:notes.length});
    }
    return {ok:true, fetchedAt:snapshot.fetchedAt, reports, authors, health:snapshotHealth(history), warnings:snapshot.warnings};
  } finally {
    await page?.close().catch(()=>{});
    await browser.disconnect();
  }
}

async function main() {
  const {values} = parseArgs({options:{profile:{type:'string'},port:{type:'string'},
    author:{type:'string',multiple:true},'every-minutes':{type:'string'}}});
  const runtime = resolveRuntime(values);
  const targets = (values.author || []).map(profile);
  const minutes = Number(values['every-minutes'] ?? 0);
  if (values['every-minutes'] !== undefined && (!Number.isInteger(minutes) || minutes < 15 || minutes > 1440))
    throw new Error('前台轮询间隔须为 15–1440 分钟；不传只运行一次');
  do {
    console.log(JSON.stringify(await cycle(runtime,targets)));
    if (minutes) await sleep(minutes * 60000);
  } while (minutes);
}
main().catch(e=>{
  console.log(JSON.stringify({ok:false,stage:'monitor',error:e.message}));
  process.exitCode=1;
});
