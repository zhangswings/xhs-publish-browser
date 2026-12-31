#!/usr/bin/env node
/**
 * xhs-publish-browser — 通过本机 Chrome (CDP) 发布 / 修改小红书图文笔记或新建视频。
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
const Settings = require('../lib/publish-settings');
const Video = require('../lib/video');
const Guard = require('../lib/editor-guard');
const Resume = require('../lib/resume');
const { checkIdentity } = require('../lib/identity');
const { watchSubmission, verifyNote, validId } = require('../lib/verify-publish');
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
const valueOptions = new Set(['--video', '--title', '--content', '--content-file', '--images', '--topics', '--edit', '--probe-topics', '--port', '--profile', '--shot', '--login-wait', '--publish-click', '--pace', '--visibility', '--schedule', '--location', '--location-hint']);
const flagOptions = new Set(['--restart-editor', '--unschedule', '--publish', '--precheck-topics', '--allow-extended', '--no-record', '--keep-open', '--login-check', '--original', '--ai-generated', '--tight-paragraphs', '--loose-paragraphs']);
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

let runtime, video, schedule;
try {
  for (const option of ['video', 'schedule', 'visibility', 'edit', 'location', 'location-hint']) {
    if (process.argv.slice(2).filter(x => x === '--' + option).length > 1 || (args[option] !== undefined && !args[option].trim()))
      throw new Error('不能重复或留空：--' + option);
  }
  if (args.edit !== undefined && !validId(args.edit)) throw new Error('--edit 需要 24 位完整笔记 ID');
  if (args.video && (args.images || args.edit || args['probe-topics'] || enabled('login-check') || args._.length))
    throw new Error('--video 只支持单个本地文件，不能混用图文、编辑、探测或登录检查');
  if (args['location-hint'] && !args.location) throw new Error('--location-hint 需要指定 --location');
  if ((args.schedule || args.location || enabled('unschedule')) && (args['probe-topics'] || enabled('login-check')))
    throw new Error('地点和定时参数不可与话题探测或登录检查混用');
  if (enabled('unschedule') && (!args.edit || args.schedule || enabled('publish')))
    throw new Error('--unschedule 仅用于编辑已定时笔记预览，不能与 --schedule 或 --publish 同时使用');
  if (args['publish-click'] && (args.video || args.schedule || args.location || enabled('unschedule') || args.visibility || enabled('original') || enabled('ai-generated')))
    throw new Error('视频或带设置的发布不能指定点击坐标');
  video = args.video ? Video.videoFile(args.video) : null;
  schedule = args.schedule ? Settings.parseSchedule(args.schedule.trim()) : '';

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
  restartEditor: enabled('restart-editor'),
  shot: args.shot || path.resolve('xhs-publish-check.png'),
  loginWait: args['login-wait'] === undefined ? 300 : Number(args['login-wait']),
  clickXY: (args['publish-click'] && args['publish-click'] !== true)
    ? String(args['publish-click']).split(',').map(Number) : null,
  keepOpen: enabled('keep-open'),
  pace: args.pace === 'fast' ? false : true,
  loginCheck: enabled('login-check'),
  visibility: (args.visibility && args.visibility !== true) ? String(args.visibility).trim() : '',
  video, schedule,
  unschedule:enabled('unschedule'),
  location:args.location?.trim(),
  locationHint:args['location-hint']?.trim(),
  original: enabled('original'),
  aiGenerated: enabled('ai-generated'),
  tightParagraphs: enabled('tight-paragraphs'),
  looseParagraphs: enabled('loose-paragraphs'),
};

if (args.images && args.images !== true) {
  const start = process.argv.indexOf('--images');
  for (let i = start + 1; i < process.argv.length && !process.argv[i].startsWith('--'); i++) {
    const item = process.argv[i];
    OPT.images.push(/^https?:\/\//i.test(item) ? item : path.resolve(item));
  }
}

// Blank lines delimit paragraphs. Keep line breaks inside lists and stanzas.
const PARAS = OPT.content.replace(/\r\n?/g, '\n').split(/\n{2,}/)
  .map(s => s.trim()).filter(Boolean);

let attempted = false;
let job;
function appendRecord(entry) {
  if (!OPT.record) return;
  try {
    fs.mkdirSync(path.dirname(runtime.recordFile), { recursive: true });
    fs.appendFileSync(runtime.recordFile, JSON.stringify({...entry,profile:runtime.profile}) + '\n');
  } catch (_) { /* 记录失败不影响主流程 */ }
}

async function openEdit(page) {
  await page.goto(`${Session.ORIGIN}/publish/update?id=${OPT.editId}&noteType=normal`,
    { waitUntil: 'domcontentloaded' });
  await sleep(6000);
  await Guard.inspect(page, OPT.editId, { ready: true });
  await Session.dismissOverlay(page);
}

async function main() {
  let quality;
  if (!OPT.loginCheck && !OPT.editId && !OPT.probeTopicsList.length) {
    quality = await require('../lib/preflight').preflight(OPT, runtime);
    if (quality.blockers.length) Session.fail('preflight', quality.blockers.join('；'), { quality, published:false });
  }
  job = Resume.editorJob(runtime, OPT);
  const { browser, page, started } = await Session.connect({ ...OPT, freshPage: true, resumeToken:job?.saved?.token });
  try {
    await run(page, started, quality);
  } finally {
    if (!OPT.keepOpen && (!job?.saved || attempted)) await page.close().catch(() => {});
    await browser.disconnect().catch(() => {});
  }
}

async function run(page, started, quality) {
  if (OPT.loginCheck) {
    // Check in a separate tab: navigating the editor can discard an unsaved draft.
    const login = await Session.ensureLoggedIn(page, OPT);
    const identity = await checkIdentity(page, runtime, {required:true});
    console.log(JSON.stringify({ ok: true, identity, login, started, profile: OPT.profile, port: OPT.port,
      profileNote: started === 'attached' ? '已连接现有浏览器；无法仅凭 profile 参数确认实际账号或配置目录' : undefined }));
    return;
  }
  const resumed = job?.saved;
  const login = resumed ? 'resumed' : await Session.ensureLoggedIn(page, OPT);

  const identity = await checkIdentity(page, runtime, {
    required: !!OPT.publish || !!job, expectedId: process.env.XHS_EXPECT_USER_ID || job?.userId || '',
  });
  if (job?.userId && job.userId !== identity.userId) Session.fail('selfcheck', '原稿所属账号不一致，未继续编辑');
  if (OPT.publish && !OPT.editId && !OPT.video)
    await require('../lib/preflight').assertNotPublished(runtime, identity.userId, OPT.title);
  const baseline = OPT.publish && !OPT.editId && !OPT.schedule
    ? await require('../lib/verify-publish').submissionBaseline(page.browser(), runtime, identity.userId) : null;
  if (OPT.title?.trim() && baseline?.cards.some(c => c.title.trim() === OPT.title.trim()))
    Session.fail('selfcheck', '当前账号近期已有同标题笔记，请先核对管理页，未重复提交');
  if (resumed) await Resume.validate(job, page, await Guard.inspect(page, '', {ready:true}));
  else if (!OPT.editId) await Guard.inspect(page, '', { beforeFill: true });

  // —— 模式 3：只探测话题 ——
  if (OPT.probeTopicsList.length) {
    // 话题联想只挂在正文编辑器上，而新建图文页在上传图片之后才渲染编辑器。
    // 所以探测要么走编辑页，要么先传一张图，否则一定拿不到编辑器。
    if (OPT.editId) {
      // 用户显式指定的测试笔记编辑页（只读探测，不保存）
      await openEdit(page);
    } else {
      // 用户显式提供的测试图片：新建页上传后探测
      await Session.switchToImageTab(page);
      await Guard.inspect(page, '', { beforeFill: true });
      await Flow.uploadImages(page, OPT.images);
      await sleep(1500);
    }
    if (!(await Flow.pickEditorSel(page))) {
      Session.fail('topics', '当前页没有正文编辑器：新建页需先上传图片（加 --images）或改用 --edit <noteId> 在编辑页探测');
    }
    const initial = await Guard.inspect(page, OPT.editId, { ready:true, beforeFill:true, imageCount:OPT.images.length });
    const probe = await Flow.probeTopics(page, OPT.probeTopicsList, OPT);
    await Session.dismissOverlay(page);
    await Guard.inspect(page, OPT.editId, { previous:initial });
    await page.screenshot({ path: OPT.shot }).catch(() => {});
    console.log(JSON.stringify({ ok: true, stage: 'probe', login, identity, probe, screenshot: OPT.shot }, null, 1));
    return;
  }

  let uploaded = 0;
  let imgCleanup = () => {};
  try {
    if (resumed?.count === OPT.images.length) {
      uploaded = resumed.count;
    } else if (OPT.editId) {
      // —— 模式 2：编辑已发布笔记 ——
      await openEdit(page);
    } else if (OPT.video) {
      uploaded = await Video.uploadVideo(page, OPT.video);
    } else {
      const resolved = await Flow.resolveImages(OPT.images);
      imgCleanup = resolved.cleanup;
      if (!resumed) await Session.switchToImageTab(page);
      const offset = resumed?.count || 0;
      await Guard.inspect(page, '', { beforeFill:true, imageCount:offset });
      uploaded = await Flow.uploadImages(page, resolved.localPaths, {
        offset,
        onProgress:job ? async count => {
          const current = await Guard.inspect(page, '', {beforeFill:true, imageCount:count});
          await Resume.save(job, page, identity.userId, current, count);
        } : undefined,
      });
    }
  } finally {
    imgCleanup();
  }

  const initial = await Guard.inspect(page, OPT.editId, { ready:true, beforeFill:!resumed?.filled, imageCount:OPT.images.length });
  let {precheck = null, titleCost, paras, topics, settings} = resumed?.filled || {};
  if (!resumed?.filled) {
    if (OPT.precheckTopics && OPT.topics.length) {
      precheck = await Flow.probeTopics(page, OPT.topics, OPT);
      await Guard.inspect(page, OPT.editId, { previous:initial });
    }
    titleCost = await Flow.fillTitle(page, OPT.title);
    if (OPT.title) await Guard.inspect(page, OPT.editId, { previous:{ ...initial, title:OPT.title } });
    paras = PARAS.length ? await Flow.fillBody(page, PARAS, OPT) : 0;
    topics = await Flow.addTopics(page, OPT.topics, OPT);
    if (job) await Resume.save(job, page, identity.userId, await Guard.inspect(page, ''), uploaded,
      {filled:{titleCost, paras, topics, precheck}});
  }

  if (!settings) {
    const location = OPT.location && await Flow.setLocation(page, OPT.location, OPT.locationHint);
    settings = await Settings.applySettings(page, OPT, Flow.setVisibility);
    if (location) settings.location = location;
    if (OPT.locationHint) settings.locationHint = OPT.locationHint;
  }
  if (OPT.location && !settings.location) Session.fail('location', '缺少原稿地点，未提交');
  if (!Object.keys(settings).length) await Session.dismissOverlay(page);
  const state = await Guard.inspect(page, OPT.editId);
  await page.screenshot({ path: OPT.shot });

  const result = {
    ok: true, mode: OPT.editId ? 'edit' : 'create', started, login, identity, quality, uploaded,
    resumed:!!resumed, uploadedNow:uploaded - (resumed?.count || 0),
    paragraphs: paras, title: state.title, titleCost, bodyLength: state.bodyLength,
    topics: topics.inserted.length, topicsFailed: topics.failed,
    topicsRewritten: topics.rewritten, topicsRejected: topics.rejected,
    topicCount: state.topicCount, imageCounter: state.imageCounter,
    hasError: state.hasError, lengthError: state.lengthError,
    screenshot: OPT.shot, published: false, mediaType: OPT.video ? 'video' : 'image',
    ...(settings.location ? {location:settings.location} : {}),
    ...(OPT.schedule ? { publishAt: OPT.schedule, timeZone: 'Asia/Shanghai', scheduled: false } : {}),
  };
  if (OPT.editId) result.editDiff = {
    noteId: OPT.editId, fields: Guard.changedFields(initial, state),
    bodyLengthBefore: initial.bodyLength, bodyLengthAfter: state.bodyLength,
    topicCountBefore: initial.topicCount, topicCountAfter: state.topicCount,
  };
  if (topics.skipped) result.topicSkipped = topics.skipped;
  if (topics.notes && topics.notes.length) result.topicNotes = topics.notes;
  if (precheck) result.precheck = precheck;
  if (Object.keys(settings).length) result.settings = settings;

  // 自查不通过就绝不发布
  const problems = [];
  try {
    if (OPT.video) result.videoReadback = await Video.verifyVideo(page, OPT.video);
    result.settingsReadback = await Settings.checkSettings(page, settings);
  } catch (e) { problems.push(e.message); }
  if ((state.title || '') !== (OPT.title || initial.title || '')) problems.push('标题与请求不一致');
  if (state.lengthError) problems.push(`长度校验失败：${state.lengthError}`);
  if (state.hasError) problems.push('页面存在错误提示');
  if (PARAS.length && state.bodyLength < 10) problems.push('正文过短，疑似未填入');
  const expectedBody = OPT.editId && !PARAS.length ? [initial.bodyText] : PARAS;
  if (!Flow.verifyBodyReadback(expectedBody, state.bodyText, topics, true)) problems.push('正文回读与请求不一致');
  if (OPT.editId && initial.imageCounter !== state.imageCounter) problems.push('编辑时原笔记图片数量发生变化');
  if (OPT.editId && !PARAS.length && !OPT.topics.length && initial.topicCount !== state.topicCount) problems.push('编辑时原笔记话题数量发生变化');
  if (!OPT.editId && !OPT.video && (!state.imageCounter || Number(state.imageCounter.split('/')[0]) !== OPT.images.length)) problems.push('图片数量无法核验或与请求不一致');
  if (topics.skipped && OPT.topics.length) problems.push('请求的话题未插入');
  if (precheck && !precheck.restored && !PARAS.length) problems.push('话题预检后正文未恢复');
  if (!OPT.editId && !uploaded) problems.push('没有上传任何素材');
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
    result.submissionStatus = 'blocked';
    result.stage = 'selfcheck';
    result.error = problems.join('；');
    console.log(JSON.stringify(result));
    process.exitCode = 1;
    return;
  }

  if (!OPT.publish) {
    if (job) {
      await Resume.validate(job, page, state);
      Resume.saveSettings(job, settings);
      result.resumeReady = true;
    }
    result.needConfirm = OPT.unschedule
      ? '已关闭定时发布开关（仅预览，未提交）。取消定时后提交可能立即公开发布，请在页面核对按钮文案后手动操作。'
      : result.settingsReadback?.scheduleButtonReady === false
        ? '未识别到专用定时按钮，禁止自动提交，请在页面核对定时设置。'
        : '已填表但未发布。核对截图后加 --publish 再次运行；或手动点发布。';
    console.log(JSON.stringify(result));
    return;
  }

  if (OPT.unschedule) Session.fail('selfcheck', '取消定时仅支持预览，禁止自动提交，请在页面手动核对并操作');

  let startedAt;
  await H.delay('before_submit');
  const beforeClick = async () => {
    try {
      await checkIdentity(page, runtime, { required:true, expectedId:identity.userId });
      const current = await Guard.inspect(page, OPT.editId, { previous:state });
      if (job && (resumed || job.saved.hash)) await Resume.validate(job, page, current);
      if (current.hasError || current.lengthError) throw new Error('提交前发现页面校验错误，已停止');
    } catch (e) {
      e.stage = 'selfcheck';
      throw e;
    }
    if (OPT.video) await Video.verifyVideo(page, OPT.video);
    await Settings.checkSettings(page, settings);
    startedAt = new Date().toISOString();
    Resume.markAttempt(job);
    attempted = true;
    if (OPT.schedule) await Settings.checkSettings(page, settings, true);
  };
  const stopWatching = OPT.editId ? async () => OPT.editId : watchSubmission(page);
  try {
    if (OPT.schedule) {
      // 只有专用路径能提交定时发布。普通发布按钮与自定义点击坐标都不可用。
      await beforeClick();
    } else {
      result.clickAt = await Flow.clickPublish(page, OPT, 0, beforeClick);
    }
  } catch (e) {
    await stopWatching();
    result.ok = false;
    result.stage = e.stage || 'publish';
    if (e.details) result.details = e.details;
    result.submissionStatus = attempted ? 'unknown' : 'blocked';
    result.error = e.message + (result.submissionStatus === 'unknown' ? '；请核对管理页，勿直接重试' : '');
    console.log(JSON.stringify(result));
    process.exitCode = 1;
    return;
  }
  const pub = await Flow.waitPublished(page, 45000, OPT.editId ? 'edit' : 'create');
  if (OPT.schedule) {
    result.scheduled = pub.published && await page.evaluate(expected => {
      const text = document.body.innerText;
      return /定时发布成功|已设置定时发布|将于/.test(text) && text.includes(expected);
    }, OPT.schedule).catch(() => false);
    pub.status = result.scheduled ? 'scheduled' : 'unknown';
    pub.published = false;
  }
  result.submissionStatus = pub.status;
  result.urlAfter = pub.url;
  result.published = pub.published;

  await page.screenshot({ path: OPT.shot.replace(/\.png$/, '-after.png') }).catch(() => {});
  const noteId = await stopWatching();
  result.noteId = noteId;
  // 即使跳转结果未知也仅回查，不凭同名卡片反推新笔记 ID 或再次提交。
  result.verification = await verifyNote(page.browser(), {
    noteId, title:state.title.trim() || undefined, baseline:pub.published ? baseline : null,
    runtime, userId:identity.userId, startedAt,
  });
  if (result.verification.found && result.verification.noteId) result.noteId = result.verification.noteId;
  if (!result.noteId) {
    result.noteCandidates = result.verification.candidates || [];
    result.noteLookup = result.noteCandidates.length ? 'candidate_only' : 'not_found';
  }
  if (!pub.published && !result.scheduled) {
    result.ok = false;
    result.stage = 'publish';
    result.error = '提交结果不确定；请先检查笔记管理页，勿直接重试';
    console.log(JSON.stringify(result));
    process.exitCode = 1;
    return;
  }

  appendRecord({
    ts: new Date().toISOString(), mode: result.mode, noteId:result.noteId, title: state.title,
    userId:identity.userId, startedAt, location:settings.location,
    bodyLength: state.bodyLength, topics: topics.inserted, url: pub.url,
    verificationStatus: result.verification.status, mediaType: result.mediaType, publishAt: result.publishAt, submissionStatus: result.submissionStatus,
  });

  console.log(JSON.stringify(result));
}

Session.useExceptions();
main().catch(e => {
  console.log(JSON.stringify({ok:false, stage:e.stage || 'runtime', error:e.message,
    submissionStatus:e.submissionStatus || (attempted ? 'unknown' : 'blocked'),
    published:false, details:e.details, resumeReady:!!job?.saved?.hash, ...e.extra}));
  process.exitCode = 1;
});
