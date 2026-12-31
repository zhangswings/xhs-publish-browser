'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const { ORIGIN } = require('../lib/session');
const { checkRoute, checkDraft, compareState, inspect } = require('../lib/editor-guard');
const { scanManager, verifyNote } = require('../lib/verify-publish');
const id = 'a'.repeat(24), other = 'b'.repeat(24);
const edit = ORIGIN + '/publish/update?id=' + id;
const create = ORIGIN + '/publish/publish?source=official';

test('编辑只接受创作平台的唯一精确 ID，新建不能进入修改页', () => {
  checkRoute(edit + '&noteType=normal', id);
  checkRoute(create, '');
  for (const url of [edit + '&id=' + id, edit + '&noteType=video', edit.replace(id, other),
    edit.replace(ORIGIN, 'https://example.org'), create, create + '&id=' + id, 'about:blank'])
    assert.throws(() => checkRoute(url, id), {stage:'selfcheck'});
  assert.throws(() => checkRoute(edit, ''), {stage:'selfcheck'});
  assert.throws(() => checkRoute(create + '&id=' + id, ''), {stage:'selfcheck'});
});

test('新建保护已有标题、正文、话题和图片，只报告差异字段与长度', () => {
  checkDraft({ title:'', bodyText:'\n', imageCounter:'2 / 18' }, 2);
  for (const data of [{title:'不应输出'}, {bodyText:'不应输出'}, {topicCount:1}, {imageCounter:'1/18'}])
    assert.throws(() => checkDraft(data), e => e.stage === 'selfcheck' && e.details.fields.length === 1 &&
      !JSON.stringify(e.details).includes('不应输出'));
  const state = {title:'标题', bodyText:'甲乙', imageCounter:'1/18', topicCount:1};
  compareState(state, {...state});
  assert.throws(() => compareState(state, {...state, bodyText:'丙丁', topicCount:2}),
    e => e.details.fields.join(',') === '正文,话题数量');
});

test('识别历史草稿提示，并在编辑器加载后复核页面地址和内容', async () => {
  const page = { url:() => edit, waitForFunction:async () => {}, evaluate:async () => true };
  await assert.rejects(inspect(page, id, {ready:true}), /历史草稿/);
  page.evaluate = async (fn,s) => s ? {url:create} : false;
  await assert.rejects(inspect(page, id, {ready:true}), /ID/);
  page.evaluate = async (fn,s) => s ? {url:edit, bodyText:null} : false;
  await assert.rejects(inspect(page, id, {ready:true}), /正文编辑器/);
  page.evaluate = async (fn,s) => s ? {url:edit, bodyText:'修改'} : false;
  await assert.rejects(inspect(page, id, {previous:{bodyText:'原文'}}), /正文/);
});

test('无效编辑参数、过大的查询范围和离线质检失败均在连接前终止', () => {
  for (const [script, args, stage] of [
    ['publish', ['--edit', id + '&id=' + other], 'arguments'],
    ['publish', ['--title', '标题'.repeat(11)], 'preflight'],
    ['list', ['101'], 'list'],
    ['verify', ['--note-id', id, '--max-pages', '11'], 'verify'],
  ]) {
    const r = spawnSync(process.execPath, ['scripts/' + script + '.js', ...args], { encoding:'utf8' });
    assert.equal(r.status, 1);
    const result = JSON.parse(r.stdout);
    assert.equal(result.stage, stage);
    if (stage === 'preflight') assert.ok(result.quality.blockers.length > 0 && result.published === false);
  }
});

function manager(batches) {
  const page = new EventEmitter();
  let batch = 0;
  const response = n => ({
    url:() => ORIGIN + '/api/galaxy/v2/creator/note/user/posted?tab=0&page=' + (n * 3),
    ok:() => true,
    json:async () => ({ code:0, data:{ page:n * 3 + 1, notes:batches[n].map(id => ({id, tab_status:1})) } }),
  });
  page.scrolls = 0;
  page.captures = 0;
  page.screenshot = async options => { assert.deepEqual(options.clip,{x:0,y:0,width:1,height:1}); page.captures++; };
  page.waitForResponse = async match => {
    assert.ok(match(response(0)));
    return response(0);
  };
  page.goto = async () => page.emit('response', response(0));
  page.waitForSelector = async () => {};
  page.waitForFunction = async (fn, opts, sel, previous) => {
    assert.equal(opts.polling,250);
    if (!previous) return;
    assert.equal(page.captures,page.scrolls);
    if (!batches[batch + 1]) throw new Error('timeout');
    page.emit('response', response(++batch));
  };
  page.evaluate = async (fn,arg) => {
    if (arg === ORIGIN) return batches.slice(0,batch + 1).flat().map(noteId => ({noteId,title:'同名',labels:[]}));
    page.scrolls++;
  };
  page.close = async () => {};
  return page;
}

test('分页只按卡片增量继续，第二批精确 ID 与该批状态关联，首批命中不滚动', async () => {
  const page = manager([[other],[id]]);
  const result = await verifyNote({newPage:async () => page}, {noteId:id, title:'同名'});
  assert.equal(result.pagesRead, 2);
  assert.equal(result.status, 'published');
  assert.equal(page.scrolls, 1);
  assert.equal(page.captures,1);
  assert.equal(page.listenerCount('response'), 0);
  const first = manager([[other],[id]]);
  assert.equal((await scanManager(first, {noteId:other})).stop, 'found');
  assert.equal(first.scrolls, 0);
});

test('列表按需加载；页数上限、无增长、无精确 ID 时不再滚动或猜测', async () => {
  assert.equal((await scanManager(manager([[id],[other]]), {limit:2})).stop, 'limit');
  assert.equal((await scanManager(manager([[id,id],[other]]), {limit:2})).pagesRead, 2);
  assert.equal((await scanManager(manager([[id],[other]]), {limit:2,maxPages:1})).stop, 'max_pages');
  assert.equal((await scanManager(manager([[id]]), {limit:2})).stop, 'no_growth');
  const page = manager([[other],[id]]);
  const result = await verifyNote({newPage:async () => page}, {title:'同名'});
  assert.equal(result.found, false);
  assert.equal(result.candidates.length, 1);
  assert.equal(page.scrolls, 0);
});

test('离线模拟新建，预览带账号和质检，正式提交前切号则阻止点击', t => {
  const root=require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'guard-'));
  t.after(()=>require('node:fs').rmSync(root,{recursive:true,force:true}));
  const stub = `
    const Session = require('./lib/session');
    const Flow = require('./lib/flow');
    const Settings = require('./lib/publish-settings');
    const page = new (require('node:events').EventEmitter)();
    let checks = 0;
    const state = {url:Session.CREATOR, title:'', bodyText:'', bodyLength:0, topicCount:0, imageCounter:''};
    page.browser = () => ({});
    page.url = () => state.url;
    page.evaluate = async fn => fn.name === 'pageIdentity' ? {userId:(checks++ ? 'b' : 'a').repeat(24)} : false;
    page.waitForFunction = page.screenshot = page.close = async () => {};
    Session.connect = async () => ({page,browser:{disconnect:async () => {}}});
    Session.ensureLoggedIn = async () => 'already';
    Session.switchToImageTab = Session.dismissOverlay = async () => {};
    Session.readState = async () => ({...state});
    Flow.resolveImages = async () => ({localPaths:['file.png'],cleanup:()=>{}});
    Flow.uploadImages = async () => {state.imageCounter = '1/18'; return 1;};
    Flow.fillTitle = async (_,value) => {state.title = value; return 2;};
    Flow.addTopics = async () => ({inserted:[],failed:[],rewritten:[],rejected:[]});
    Flow.clickPublish = async (_,opt,attempt,beforeClick) => {await beforeClick(); throw Error('不允许点击');};
    Settings.applySettings = Settings.checkSettings = async () => ({});
    require('./lib/humanize').delay = async () => {};
    require('./lib/preflight').preflight = async () => ({ok:true,blockers:[],warnings:[]});
    process.argv = ['node','publish.js','--images','https://example.invalid/file.png','--title','测试',...process.argv.slice(1)];
    require('./scripts/publish');
  `;
  for (const publish of [false,true]) {
    const r = spawnSync(process.execPath, ['-e',stub,'--',...(publish ? ['--publish'] : [])], {encoding:'utf8',
      env:{ ...process.env, XHS_EXPECT_USER_ID:id, XHS_ACCOUNT:'', XHS_PROFILE:require('node:path').join(root,'profile') }});
    const out = JSON.parse(r.stdout);
    assert.equal(out.identity.userId,id);
    assert.equal(out.quality.ok,true);
    assert.equal(out.published,false);
    assert.equal(out.ok,!publish);
    if (publish) {
      assert.equal(out.submissionStatus,'blocked');
      assert.match(out.error,/账号/);
    }
  }
});
