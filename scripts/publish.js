#!/usr/bin/env node
/**
 * xhs-publish-browser — 通过本机 Chrome (CDP) 发布 / 修改小红书图文笔记。
 *
 * 四种用法：
 *   1) 发布新笔记
 *      node scripts/publish.js --title "标题" --content-file note.txt \
 *        --images a.png b.png --topics "话题1,话题2"
 *   2) 改已发布笔记（只覆盖标题/正文/话题，图片不动）
 *      node scripts/publish.js --edit <noteId> --content-file note.txt --topics "话题1,话题2"
 *   3) 只探测话题（查平台是否存在、多少浏览，不填表不发布）
 *      node scripts/publish.js --probe-topics "双子座流星雨,流星雨"
 *   4) 发布前预检话题（填表前先探测，把结果写进 warn）
 *      ... --topics "a,b" --precheck-topics
 *
 * 默认只填表 + 截图（dry-run）；加 --publish 才真正点发布。
 * 输出：单行 JSON，便于上游解析。
 */
'use strict';

const fs = require('fs');
const path = require('path');

let puppeteer;
try { puppeteer = require('puppeteer-core'); }
catch (e) {
  console.log(JSON.stringify({ ok: false, stage: 'deps', error: 'puppeteer-core 未安装：npm install' }));
  process.exit(1);
}

const S = require('../lib/selectors');
const H = require('../lib/humanize');
const Session = require('../lib/session');
const Flow = require('../lib/flow');
const { resolveRuntime } = require('../lib/config');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) { a._.push(k); continue; }
    const key = k.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) a[key] = true;
    else { a[key] = next; i++; }
  }
  return a;
}
const valueOptions = new Set(['--title', '--content', '--content-file', '--images', '--topics', '--edit', '--probe-topics', '--port', '--profile', '--shot', '--login-wait', '--publish-click', '--pace', '--visibility', '--schedule']);
const flagOptions = new Set(['--publish', '--precheck-topics', '--allow-extended', '--no-record', '--keep-open', '--login-check', '--original', '--ai-generated']);
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith('--') && !valueOptions.has(process.argv[i]) && !flagOptions.has(process.argv[i])) {
    console.log(JSON.stringify({ ok: false, stage: 'arguments', error: `不支持的参数: ${process.argv[i]}` }));
    process.exit(1);
  }
  if (valueOptions.has(process.argv[i]) && (!process.argv[i + 1] || process.argv[i + 1].startsWith('--'))) {
    console.log(JSON.stringify({ ok: false, stage: 'arguments', error: `缺少参数值: ${process.argv[i]}` }));
    process.exit(1);
  }
}
const args = parseArgs(process.argv);
for (const flag of flagOptions) {
  const key = flag.slice(2);
  const count = process.argv.slice(2).filter(x => x === flag).length;
  if (count > 1 || (args[key] !== undefined && ![true, 'true', 'false'].includes(args[key]))) {
    console.log(JSON.stringify({ ok: false, stage: 'arguments', error: `无效的布尔参数: ${flag}` }));
    process.exit(1);
  }
}
const enabled = key => args[key] === true || args[key] === 'true';

const toList = v => (v && v !== true) ? String(v).split(/[,，]/).map(s => s.trim()).filter(Boolean) : [];

if (args['probe-topics'] !== undefined && (!toList(args['probe-topics']).length || enabled('publish'))) {
  console.log(JSON.stringify({ ok: false, stage: 'arguments', error: '话题探测必须提供非空话题，且不能与 --publish 同时使用' }));
  process.exit(1);
}

// 话题探测必须显式指定编辑器来源：测试图片（--images）或指定测试笔记（--edit <noteId>）。
// 不再自动借用最近一篇笔记，避免误改/误探真实笔记。
if (args['probe-topics'] !== undefined && !(args.edit && args.edit !== true) && !(args.images && args.images !== true)) {
  console.log(JSON.stringify({ ok: false, stage: 'arguments', error: '探测话题需要明确提供编辑器来源：请加 --edit <测试笔记 noteId>，或 --images <测试图片>（新建页上传后探测）。不再自动借用最近一篇笔记。' }));
  process.exit(1);
}

let runtime;
try {
  runtime = resolveRuntime({ port: args.port, profile: args.profile });
} catch (e) {
  console.log(JSON.stringify({ ok: false, stage: 'arguments', error: e.message }));
  process.exit(1);
}

const OPT = {
  port: runtime.port,
  profile: runtime.profile,
  title: args.title === true ? '' : (args.title || ''),
  content: args['content-file']
    ? fs.readFileSync(path.resolve(args['content-file']), 'utf8')
    : (args.content === true ? '' : (args.content || '')),
  images: [],
  topics: toList(args.topics),
  editId: (args.edit && args.edit !== true) ? String(args.edit).trim() : '',
  probeTopicsList: toList(args['probe-topics']),
  precheckTopics: enabled('precheck-topics'),
  allowExtended: enabled('allow-extended'),
  record: !enabled('no-record'),
  publish: enabled('publish'),
  shot: args.shot || path.resolve('xhs-publish-check.png'),
  loginWait: args['login-wait'] === undefined ? 300 : Number(args['login-wait']),
  clickXY: (args['publish-click'] && args['publish-click'] !== true)
    ? String(args['publish-click']).split(',').map(Number) : null,
  keepOpen: enabled('keep-open'),
  pace: args.pace === 'fast' ? false : true,
  loginCheck: enabled('login-check'),
  visibility: (args.visibility && args.visibility !== true) ? String(args.visibility).trim() : '',
  schedule: (args.schedule && args.schedule !== true) ? String(args.schedule).trim() : '',
  original: enabled('original'),
  aiGenerated: enabled('ai-generated'),
};

if (args.images && args.images !== true) {
  const start = process.argv.indexOf('--images');
  for (let i = start + 1; i < process.argv.length && !process.argv[i].startsWith('--'); i++) {
    const item = process.argv[i];
    OPT.images.push(/^https?:\/\//i.test(item) ? item : path.resolve(item));
  }
}

// 段落按空行切分（与正文文件约定一致）；段内单换行视为软换行 → 合并为空格。
// 不合并的话 paste 注入会把每个 \n 再拆成一段，正文会凭空多出一堆空段。
const PARAS = OPT.content.replace(/\r\n/g, '\n').split(/\n{2,}/)
  .map(s => s.split('\n').map(l => l.trim()).filter(Boolean).join(' '))
  .filter(s => s.trim());

function appendRecord(entry) {
  if (!OPT.record) return;
  try {
    fs.mkdirSync(path.dirname(runtime.recordFile), { recursive: true });
    fs.appendFileSync(runtime.recordFile, JSON.stringify(entry) + '\n');
  } catch (_) { /* 记录失败不影响主流程 */ }
}

async function main() {
  if (OPT.schedule) Session.fail('settings', '定时发布的时区和页面回读尚未验证，请使用平台页面手动设置');
  const { browser, page, started } = await Session.connect(OPT.loginCheck ? OPT : { ...OPT, freshPage: true });
  if (OPT.loginCheck) {
    // Check in a separate tab: navigating the editor can discard an unsaved draft.
    const checkPage = await browser.newPage();
    const login = await Session.ensureLoggedIn(checkPage, OPT);
    await checkPage.close();
    console.log(JSON.stringify({ ok: true, login, started, profile: OPT.profile, port: OPT.port,
      profileNote: started === 'attached' ? '已连接现有浏览器；无法仅凭 profile 参数确认实际账号或配置目录' : undefined }));
    if (!OPT.keepOpen) browser.disconnect();
    return;
  }
  const login = await Session.ensureLoggedIn(page, OPT);

  // —— 模式 3：只探测话题 ——
  if (OPT.probeTopicsList.length) {
    // 话题联想只挂在正文编辑器上，而新建图文页在上传图片之后才渲染编辑器。
    // 所以探测要么走编辑页，要么先传一张图，否则一定拿不到编辑器。
    if (OPT.editId) {
      // 用户显式指定的测试笔记编辑页（只读探测，不保存）
      await page.goto(`${Session.ORIGIN}/publish/update?id=${OPT.editId}&noteType=normal`,
        { waitUntil: 'domcontentloaded' });
      await sleep(6000);
      await Session.dismissOverlay(page);
    } else {
      // 用户显式提供的测试图片：新建页上传后探测
      await Session.switchToImageTab(page);
      await Flow.uploadImages(page, OPT.images);
      await sleep(1500);
    }
    if (!(await Flow.pickEditorSel(page))) {
      Session.fail('topics', '当前页没有正文编辑器：新建页需先上传图片（加 --images）或改用 --edit <noteId> 在编辑页探测');
    }
    const probe = await Flow.probeTopics(page, OPT.probeTopicsList, OPT);
    await Session.dismissOverlay(page);
    await page.screenshot({ path: OPT.shot }).catch(() => {});
    console.log(JSON.stringify({ ok: true, stage: 'probe', login, probe, screenshot: OPT.shot }, null, 1));
    if (!OPT.keepOpen) { await page.close().catch(() => {}); browser.disconnect(); }
    return;
  }

  let uploaded = 0;
  let imgCleanup = () => {};
  try {
    if (OPT.editId) {
      // —— 模式 2：编辑已发布笔记 ——
      await page.goto(`${Session.ORIGIN}/publish/update?id=${OPT.editId}&noteType=normal`,
        { waitUntil: 'domcontentloaded' });
      await sleep(6000);
      await Session.dismissOverlay(page);
    } else {
      const resolved = await Flow.resolveImages(OPT.images);
      imgCleanup = resolved.cleanup;
      await Session.switchToImageTab(page);
      uploaded = await Flow.uploadImages(page, resolved.localPaths);
    }
  } finally {
    imgCleanup();
  }

  // —— 可选：发布前预检话题 ——
  let precheck = null;
  if (OPT.precheckTopics && OPT.topics.length) {
    precheck = await Flow.probeTopics(page, OPT.topics, OPT);
  }

  const titleCost = await Flow.fillTitle(page, OPT.title);
  const paras = PARAS.length ? await Flow.fillBody(page, PARAS, OPT) : 0;
  const topics = await Flow.addTopics(page, OPT.topics, OPT);

  const settings = {};
  if (OPT.visibility) settings.visibility = await Flow.setVisibility(page, OPT.visibility);
  if (OPT.original) settings.original = await Flow.setOriginal(page);
  if (OPT.aiGenerated) settings.aiGenerated = await Flow.setAiGenerated(page);
  if (OPT.schedule && !OPT.editId) settings.schedule = await Flow.setSchedule(page, OPT.schedule);

  await Session.dismissOverlay(page);
  const state = await Session.readState(page);
  await page.screenshot({ path: OPT.shot });

  const result = {
    ok: true, mode: OPT.editId ? 'edit' : 'create', started, login, uploaded,
    paragraphs: paras, title: state.title, titleCost, bodyLength: state.bodyLength,
    topics: topics.inserted.length, topicsFailed: topics.failed,
    topicsRewritten: topics.rewritten, topicsRejected: topics.rejected,
    topicCount: state.topicCount, imageCounter: state.imageCounter,
    hasError: state.hasError, lengthError: state.lengthError,
    screenshot: OPT.shot, published: false,
  };
  if (topics.skipped) result.topicSkipped = topics.skipped;
  if (topics.notes && topics.notes.length) result.topicNotes = topics.notes;
  if (precheck) result.precheck = precheck;
  if (Object.keys(settings).length) result.settings = settings;

  // 自查不通过就绝不发布
  const problems = [];
  if ((OPT.original && !settings.original) || (OPT.aiGenerated && !settings.aiGenerated)) problems.push('请求的内容声明未能设置');
  if (OPT.publish && (OPT.visibility || OPT.original || OPT.aiGenerated || OPT.schedule)) problems.push('发布设置尚无法可靠回读，请预览后在页面核对并手动发布');
  if (OPT.title && state.title !== OPT.title) problems.push('标题与请求不一致');
  if (state.lengthError) problems.push(`长度校验失败：${state.lengthError}`);
  if (state.hasError) problems.push('页面存在错误提示');
  if (PARAS.length && state.bodyLength < 10) problems.push('正文过短，疑似未填入');
  if ((!OPT.editId || PARAS.length) && !Flow.verifyBodyReadback(PARAS, state.bodyText, topics)) problems.push('正文回读与请求不一致');
  if (!OPT.editId && (!state.imageCounter || Number(state.imageCounter.split('/')[0]) !== OPT.images.length)) problems.push('图片数量无法核验或与请求不一致');
  if (topics.skipped && OPT.topics.length) problems.push('请求的话题未插入');
  if (precheck && !precheck.restored && !PARAS.length) problems.push('话题预检后正文未恢复');
  if (!OPT.editId && !uploaded) problems.push('没有上传任何图片');
  // 话题被改成别的词必须拦下：发出去等于给别人品牌导流。
  // 注意 extended 也要拦：「流星雨」→「流星雨大灯」长度差只有 2，会被 classifyTopic 判成
  // 正常扩展（旧版就是这么放过去的，内容等于挂到了汽车大灯话题下）。
  if (topics.rejected.length) {
    problems.push(`话题被平台改写成不匹配的名称，需换词后重跑：${
      topics.rejected.map(r => `「${r.requested}」→「${r.actual}」`).join('、')}`);
  }
  if (topics.rewritten.length && !OPT.allowExtended) {
    problems.push(`话题被平台绑定到别的名字，请确认是否接受（接受则加 --allow-extended）：${
      topics.rewritten.map(r => `「${r.requested}」→「${r.actual}」`).join('、')}`);
  }

  const warns = [];
  if (topics.skipped === 'fast-mode') warns.push('--pace fast 会跳过话题插入（整段注入触发不了联想），需要话题请去掉该参数');
  if (topics.failed.length) warns.push(`以下话题在平台没有精确同名话题，已保留为纯文本：${topics.failed.join('、')}`);
  if (topics.rewritten.length) {
    warns.push(`以下话题被平台绑定到规范话题名（正常，已沿用）：${
      topics.rewritten.map(r => `「${r.requested}」→「${r.actual}」`).join('、')}`);
  }
  if (precheck && precheck.probed) {
    const probeFailed = precheck.probeFailed || [];
    const missing = Object.entries(precheck.probed)
      .filter(([k, list]) => !probeFailed.includes(k) && !list.some(c => c.exact))
      .map(([k]) => k);
    if (missing.length) warns.push(`预检：这些词没有精确话题，将保留为纯文本：${missing.join('、')}`);
    if (probeFailed.length) warns.push(`预检：这些词没抓到候选（探测失败，不代表平台没有）：${probeFailed.join('、')}`);
    if (!precheck.restored) warns.push(`预检后正文长度未复原（差 ${precheck.delta} 字符），已由后续重写正文覆盖`);
  }
  if (warns.length) result.warn = warns.join('；');

  if (problems.length) {
    result.ok = false;
    result.stage = 'selfcheck';
    result.error = problems.join('；');
    console.log(JSON.stringify(result));
    if (!OPT.keepOpen) { await page.close().catch(() => {}); browser.disconnect(); }
    process.exit(1);
  }

  if (!OPT.publish) {
    result.needConfirm = '已填表但未发布。核对截图后加 --publish 再次运行；或手动点发布。';
    console.log(JSON.stringify(result));
    if (!OPT.keepOpen) { await page.close().catch(() => {}); browser.disconnect(); }
    return;
  }

  await H.delay('before_submit');
  result.clickAt = await Flow.clickPublish(page, OPT);
  const pub = await Flow.waitPublished(page, 45000, OPT.editId ? 'edit' : 'create');
  result.submissionStatus = pub.status;
  result.urlAfter = pub.url;
  result.published = pub.published;

  await page.screenshot({ path: OPT.shot.replace(/\.png$/, '-after.png') }).catch(() => {});
  if (!pub.published) {
    result.ok = false;
    result.stage = 'publish';
    result.error = '提交结果不确定；请先检查笔记管理页，勿直接重试';
    console.log(JSON.stringify(result));
    if (!OPT.keepOpen) { await page.close().catch(() => {}); browser.disconnect(); }
    process.exit(1);
  }

  // 回填 noteId：新建发布后跳的是 /publish/success，URL 里没有 id，需要去笔记管理页核对标题后取 noteId
  let noteId = OPT.editId || '';
  if (!noteId && OPT.record) {
    try {
      await page.goto(`${Session.ORIGIN}/new/note-manager`, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      const cards = await Session.listNotes(page, 5);
      const targetTitle = String(state.title || '').trim();
      const matches = targetTitle ? cards.filter(c => c.title === targetTitle) : [];
      result.noteLookup = matches.length ? 'candidate_only' : 'not_found';
      result.noteCandidates = matches.map(c => ({ noteId: c.noteId, title: c.title }));
      // A same-title card may predate this submission. Never assign it as the new note.
      noteId = '';
    } catch (_) {}
  }
  result.noteId = noteId;
  appendRecord({
    ts: new Date().toISOString(), mode: result.mode, noteId, title: state.title,
    bodyLength: state.bodyLength, topics: topics.inserted, url: pub.url,
  });

  console.log(JSON.stringify(result));
  if (!OPT.keepOpen) { await page.close().catch(() => {}); browser.disconnect(); }
}

main().catch(e => Session.fail(e.stage || 'runtime', e.message));
