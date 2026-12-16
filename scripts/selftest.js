#!/usr/bin/env node
/**
 * 选择器自检 —— 小红书改版后先跑这个，比发布时才发现找不到元素省事。
 *
 *   node scripts/selftest.js --edit <noteId>   # 在编辑页做完整检查（推荐，无需图片）
 *   node scripts/selftest.js --image a.png     # 新建页：上传一张图后再检查
 *   node scripts/selftest.js                   # 新建页：只检查无需图片的部分
 *   追加 --topics                              # 再探一次话题联想浮层
 *
 * 说明：小红书图文新建页在**上传图片之后**才渲染标题框与正文编辑器，
 * 所以不传 --image 时 editor / titleInput 会被标记为 need-image 而不是判定失败。
 */
'use strict';

let puppeteer;
try { puppeteer = require('puppeteer-core'); }
catch (e) {
  console.log(JSON.stringify({ ok: false, stage: 'deps', error: 'puppeteer-core 未安装' }));
  process.exit(1);
}

const S = require('../lib/selectors');
const Session = require('../lib/session');
const Flow = require('../lib/flow');
const { resolveRuntime } = require('../lib/config');

const argv = process.argv.slice(2);
const getVal = k => { const i = argv.indexOf(k); return (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) ? argv[i + 1] : ''; };
const NOTE = getVal('--edit');
const IMAGE = getVal('--image');
let runtime;
try { runtime = resolveRuntime({ port: getVal('--port') || undefined, profile: getVal('--profile') || undefined }); }
catch (e) { console.log(JSON.stringify({ ok: false, stage: 'args', error: e.message })); process.exit(1); }
const PORT = runtime.port;
const PROFILE = runtime.profile;
const withTopics = argv.includes('--topics');
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const { browser, page } = await Session.connect({ port: PORT, profile: PROFILE, loginWait: 0, freshPage: true });
  await Session.ensureLoggedIn(page, { loginWait: 0 });

  let mode = 'create';
  if (NOTE) {
    mode = 'edit';
    await page.goto(`${Session.ORIGIN}/publish/update?id=${NOTE}&noteType=normal`, { waitUntil: 'domcontentloaded' });
    await sleep(6000);
  } else {
    await Session.switchToImageTab(page);
    await sleep(2000);
    if (IMAGE) await Flow.uploadImages(page, [IMAGE]).catch(() => {});
    await sleep(1500);
  }
  if (mode === 'create') await Session.dismissOverlay(page);

  const probe = await page.evaluate((S) => {
    const hit = sels => { for (const s of sels) { const e = document.querySelector(s); if (e) return s; } return null; };
    const edSel = hit(S.EDITOR);
    const ed = edSel ? document.querySelector(edSel) : null;
    const r = ed ? ed.getBoundingClientRect() : null;
    return {
      url: location.href,
      editor: edSel, editorVisible: !!(r && r.width && r.height),
      titleInput: hit(S.TITLE_INPUT),
      imageTab: S.IMAGE_TAB.some(sel => [...document.querySelectorAll(sel)]
        .some(e => (e.innerText || '').includes(S.READY_TEXT))),
      publishWidget: hit([S.PUBLISH_WIDGET]), publishLegacy: hit([S.PUBLISH_LEGACY]),
      topicSuggestContainer: hit(S.TOPIC_SUGGEST) || hit(S.TOPIC_SUGGEST_FALLBACK || []),
    };
  }, S).catch(e => ({ error: e.message }));

  const needImage = mode === 'create' && !IMAGE;
  const failed = [];
  const skipped = [];
  const judge = (name, ok) => {
    if (ok) return;
    if (needImage && (name === 'editor' || name === 'titleInput' || name === 'publishButton')) { skipped.push(name + ':need-image'); return; }
    failed.push(name);
  };
  judge('editor', !!(probe.editor || probe.editorVisible));
  judge('titleInput', !!probe.titleInput);
  // 上传后页面已进入表单态，标签本身不再渲染；此时编辑器命中即说明已成功进入图文发布页
  judge('imageTab', mode === 'edit' ? true : (!!probe.imageTab || !!probe.editor));
  judge('publishButton', !!(probe.publishWidget || probe.publishLegacy));

  const out = { ok: false, mode, page: probe, failed, skipped };

  if (withTopics && needImage) skipped.push('topicSuggest:need-image');
  if (withTopics && !needImage) {
    console.error('PROBE ' + JSON.stringify({ mode, ...probe }));
    try {
      const r = await Flow.probeTopics(page, ['流星雨'], { wait: 1600 });
      const list = r.probed['流星雨'] || [];
      out.topicProbe = { candidateCount: list.length, sample: list.slice(0, 3), restored: r.restored };
      if (!list.length) failed.push('topicSuggest');
      if (!r.restored) failed.push('topicProbeRestore');
    } catch (e) {
      out.topicProbe = { error: e.message };
      failed.push('topicSuggest');
    }
  }

  out.ok = failed.length === 0;
  console.log(JSON.stringify(out, null, 1));
  await page.close().catch(() => {});
  await browser.disconnect();
  if (!out.ok) process.exitCode = 1;
})().catch(e => { console.log(JSON.stringify({ ok: false, stage: 'selftest', error: e.message })); process.exit(1); });
