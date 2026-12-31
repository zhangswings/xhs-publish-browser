'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveRuntime } = require('../lib/config');
const { pageIdentity, checkIdentity, bindIdentity, boundId } = require('../lib/identity');
const { locateTarget, activateReply } = require('../scripts/reply-comments');

const me = 'a'.repeat(24), other = 'b'.repeat(24);
const account = { userId: me, nickname: '同名' };

function runtime(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-identity-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return name => resolveRuntime({ env: { HOME:home, XHS_ACCOUNT:name } });
}

test('只在明确指定登录 ID 时绑定，同名不同 ID 无法覆盖，按 profile 隔离', async t => {
  const profile = runtime(t);
  const first = profile('first'), second = profile('second');
  const page = { evaluate:async () => account };
  assert.equal((await checkIdentity(page, first, { required:true })).bound, false);
  assert.throws(() => bindIdentity(first, account, other), /不符/);
  assert.equal(boundId(first), '');
  assert.ok(bindIdentity(first, account, me).bound);
  assert.ok(bindIdentity(first, account, me).bound);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(first.stateDir, 'identity.json'))), { userId:me });
  assert.equal(boundId(second), '');
  const changed = { userId:other, nickname:'同名' };
  assert.throws(() => bindIdentity(first, changed, other), /其他账号/);
  page.evaluate = async () => changed;
  await assert.rejects(checkIdentity(page, first), { stage:'selfcheck' });
  await assert.rejects(checkIdentity(page, second, { expectedId:me }), /不一致/);
  assert.equal((await checkIdentity(page, second)).userId, other);
});

test('未知身份仅允许未绑定的只读检查，损坏的绑定不降级为未绑定', async t => {
  const profile = runtime(t)('main');
  const page = { evaluate:async () => null };
  assert.equal((await checkIdentity(page, profile)).userId, '');
  await assert.rejects(checkIdentity(page, profile, { required:true }), /无法确认/);
  bindIdentity(profile, account, me);
  await assert.rejects(checkIdentity(page, profile), /无法确认/);
  const file = path.join(profile.stateDir, 'identity.json');
  fs.writeFileSync(file, '{}');
  assert.throws(() => boundId(profile), /无效/);
  fs.writeFileSync(file, 'bad');
  assert.throws(() => boundId(profile), /无法读取/);
});

test('网页端读取登录账号，拒绝访客、昵称、非平台页面', async t => {
  global.location = { origin:'https://www.xiaohongshu.com' };
  const user = {};
  global.window = { __INITIAL_STATE__:{ user } };
  t.after(() => { delete global.window; delete global.location; });
  for (const info of [account, { value:account }, { _value:account }]) {
    user.userInfo = info;
    assert.deepEqual(await pageIdentity(), account);
  }
  user.userInfo = { ...account, guest:true };
  assert.equal(await pageIdentity(), null);
  user.userInfo = { nickname:'同名' };
  assert.equal(await pageIdentity(), null);
  user.userInfo = account;
  global.location.origin = 'https://example.org';
  assert.equal(await pageIdentity(), null);
});

test('创作平台只读同源请求有超时且仅返回身份字段，错误时拒绝猜测', async t => {
  global.location = { origin:'https://creator.xiaohongshu.com' };
  t.after(() => { delete global.location; });
  const body = { code:0, success:true, data:{ userId:me, userName:'同名', extra:'never' } };
  let request;
  t.mock.method(global, 'fetch', async (url, options) => {
    request = { url, ...options };
    return { ok:true, json:async () => body };
  });
  assert.deepEqual(await pageIdentity(), account);
  assert.equal(request.url, '/api/galaxy/user/info');
  assert.equal(request.method || 'GET', 'GET');
  assert.equal(request.redirect, 'error');
  assert.ok(request.signal instanceof AbortSignal);
  body.success = false;
  assert.equal(await pageIdentity(), null);
  global.fetch.mock.mockImplementation(async () => { throw new Error('timeout'); });
  assert.equal(await pageIdentity(), null);
});

function thread(t) {
  const replies = [];
  const comment = (id, author, badge = false) => ({
    id:'comment-' + id,
    querySelector(selector) {
      if (selector === '.author-wrapper') return {
        innerText:'同名作者',
        querySelector:sel => {
          if (sel === '.name' || sel === '.author a.name')
            return { innerText:'同名作者', pathname:'/user/profile/' + author };
          if (sel === 'span.tag.xhs-tag-author' && badge) return { innerText:'作者' };
          return null;
        },
      };
      if (selector === '.content .note-text') return { innerText:'谢谢' };
      return null;
    },
    querySelectorAll:() => [],
    closest:sel => sel === '.parent-comment' ? { querySelectorAll:() => replies } : null,
    classList:{ contains:() => false },
    scrollIntoView() {},
  });
  global.document = { querySelectorAll:() => [comment('primary', other)] };
  t.after(() => { delete global.document; });
  const page = { evaluate:(fn, args) => fn(args) };
  const locate = before => locateTarget(page, { commentId:'primary' }, '谢谢', me, before);
  return { replies, comment, locate };
}

test('昵称含作者不视为作者，别人同文案及缺身份的回复均不能视为本人', async t => {
  const { replies, comment, locate } = thread(t);
  replies.push(comment('another', other, true));
  const loc = await locate();
  assert.equal(loc.target.author, '同名作者');
  assert.equal(loc.target.isAuthor, false);
  assert.equal(loc.existing, null);
  assert.equal(loc.uncertain, false);
  replies.push(comment('unknown', ''));
  assert.equal((await locate()).uncertain, true);
  assert.equal((await locate([])).existing, null);
});

test('幂等只认本人，发送确认要求同线程恰好一条带新 ID 的本人回复', async t => {
  const { replies, comment, locate } = thread(t);
  replies.push(comment('old', me, true));
  const old = await locate();
  assert.equal(old.existing.id, 'old');
  assert.equal(old.existing.isAuthor, true);
  replies.push(comment('another', other), comment('', me));
  assert.equal((await locate(old.replyIds)).existing, null);
  replies.push(comment('new', me));
  assert.equal((await locate(old.replyIds)).existing.id, 'new');
  replies.push(comment('second', me));
  assert.equal((await locate(old.replyIds)).existing, null);
});

function composer(t) {
  const input = { innerText:'', matches:() => true, offsetParent:{}, isContentEditable:true };
  const item = { id:'comment-primary', querySelectorAll:sel => sel === '.reply' ? buttons : [] };
  const items = [item];
  let clicks = 0;
  const button = { offsetParent:{}, closest:() => item, click:() => {
    clicks++;
    document.activeElement = input;
  } };
  const buttons = [button];
  global.document = {
    activeElement:null,
    querySelectorAll(sel) {
      if (sel === '#content-textarea') return [input];
      if (sel === '.comment-item') return items;
      return [];
    },
  };
  t.after(() => { delete global.document; });
  const page = {
    evaluate:async (fn, arg) => fn(arg),
    waitForFunction:async fn => { if (!fn()) throw new Error('timeout'); },
  };
  return { input, button, buttons, items, clicks:() => clicks, open:() => activateReply(page, 'primary') };
}

test('目标或按钮不唯一、按钮缺失或属于楼中楼时不触发回复', async t => {
  const { items, buttons, button, clicks, open } = composer(t);
  items.push(items[0]);
  assert.equal(await open(), 'reply_box_missing');
  items.pop();
  buttons.push(button);
  assert.equal(await open(), 'reply_box_missing');
  buttons.length = 0;
  assert.equal(await open(), 'reply_box_missing');
  buttons.push({ ...button, closest:() => ({ id:'comment-another' }) });
  assert.equal(await open(), 'reply_box_missing');
  assert.equal(clicks(), 0);
});

test('通用输入框已聚焦、点击无效时均中止，仅目标按钮触发页面聚焦后允许输入', async t => {
  const { input, button, clicks, open } = composer(t);
  document.activeElement = input;
  assert.equal(await open(), 'reply_box_missing');
  assert.equal(clicks(), 0);
  document.activeElement = null;
  const click = button.click;
  button.click = () => {};
  assert.equal(await open(), 'reply_box_missing');
  assert.equal(document.activeElement, null);
  button.click = click;
  assert.equal(await open(), 'ready');
  assert.equal(clicks(), 1);
});

test('点击前已有草稿、点击后恢复草稿均中止且保留原文', async t => {
  const { input, button, clicks, open } = composer(t);
  input.innerText = '已有草稿';
  assert.equal(await open(), 'draft_present');
  assert.equal(clicks(), 0);
  assert.equal(input.innerText, '已有草稿');
  input.innerText = '';
  const click = button.click;
  button.click = () => { click(); input.innerText = '回复草稿'; };
  assert.equal(await open(), 'draft_present');
  assert.equal(clicks(), 1);
  assert.equal(input.innerText, '回复草稿');
});
