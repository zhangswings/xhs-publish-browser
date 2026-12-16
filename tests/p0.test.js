'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync, spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const base = path.join(__dirname, '..');
const flow = require('../lib/flow');
const H = require('../lib/humanize');
const Session = require('../lib/session');

test('发布只点击一次，即使页面没有跳转', async () => {
  const original = H.click; let clicks = 0;
  H.click = async () => { clicks++; };
  try {
    await flow.clickPublish({ evaluate: async () => ({ x: 0, y: 0, w: 100, h: 50, kind: 'widget', disabled: false }) }, {});
    assert.equal(clicks, 1);
  } finally { H.click = original; }
});

test('空地址和非预期跳转不视为成功', async () => {
  for (const url of ['', 'https://creator.xiaohongshu.com/login']) {
    const r = await flow.waitPublished({ evaluate: async () => url }, 1);
    assert.equal(r.published, false);
  }
  const r = await flow.waitPublished({ evaluate: async () => 'https://creator.xiaohongshu.com/publish/success' }, 10);
  assert.equal(r.status, 'accepted');
});

test('CLI 拒绝非法或重复发布参数', () => {
  for (const args of [['--publish', 'invalid'], ['--publish', '--publish'], ['--title', '--publish'], ['--visibility=self', '--publish'], ['--schedule=2027-01-01', '--publish'], ['--allow-extended', 'invalid']]) {
    const r = spawnSync(process.execPath, ['scripts/publish.js', ...args], { cwd: base, encoding: 'utf8' });
    assert.equal(JSON.parse(r.stdout).stage, 'arguments');
  }
});

test('MCP 拒绝字符串 publish 和注入参数', async () => {
  const child = spawn(process.execPath, ['scripts/mcp-server.js'], { cwd: base });
  let data = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', s => data += s);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'xhs_publish_note', arguments: { publish: 'false' } } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'xhs_publish_note', arguments: { title: '--publish' } } }) + '\n');
  child.stdin.end();
  await new Promise(resolve => child.on('close', resolve));
  const replies = data.trim().split('\n').map(JSON.parse);
  assert.equal(replies.length, 2);
  assert.ok(replies.every(r => r.result.isError));
});

test('MCP 暴露删除工具并拒绝参数注入与非法确认码', async () => {
  const child = spawn(process.execPath, ['scripts/mcp-server.js'], { cwd: base });
  let data = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', s => data += s);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'xhs_delete_note', arguments: { noteId: '--yes', title: '测试笔记' } } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'xhs_delete_note', arguments: { noteId: 'abc', title: '测试笔记', confirmCode: 'bad' } } }) + '\n');
  child.stdin.end();
  await new Promise(resolve => child.on('close', resolve));
  const replies = data.trim().split('\n').map(JSON.parse);
  assert.equal(replies.length, 3);
  const tool = replies[0].result.tools.find(t => t.name === 'xhs_delete_note');
  assert.ok(tool);
  assert.deepEqual(tool.inputSchema.required, ['noteId', 'title']);
  assert.equal(replies[1].result.isError, true);
  assert.equal(replies[2].result.isError, true);
  assert.equal(JSON.parse(replies[2].result.content[0].text).stage, 'args');
});

test('登录状态分类区分 IP 风控、未登录与就绪', () => {
  assert.equal(Session.classifyLoginState({
    url: 'https://www.xiaohongshu.com/website-login/error?error_code=300012&error_msg=IP%20at%20risk.',
    onLogin: false, ready: false,
  }), 'ip_risk');
  assert.equal(Session.classifyLoginState({
    url: 'https://creator.xiaohongshu.com/login', onLogin: true, ready: false,
  }), 'login_required');
  assert.equal(Session.classifyLoginState({
    url: 'https://creator.xiaohongshu.com/publish/publish?source=official', onLogin: false, ready: true,
  }), 'ready');
  assert.equal(Session.classifyLoginState({
    url: 'https://creator.xiaohongshu.com/publish/publish?source=official', onLogin: false, ready: false,
  }), 'unknown');
});

test('Chrome 启动参数支持代理与额外参数注入且 CDP 只绑回环', () => {
  const args = Session.buildChromeArgs(
    { profile: '/tmp/xhs-profile-test', port: 9333 },
    { XHS_HEADLESS: '1', XHS_PROXY_SERVER: 'http://127.0.0.1:18080', XHS_CHROME_ARGS: '--disable-http2 --disable-quic' },
  );
  assert.ok(args.includes('--headless=new'));
  assert.ok(args.includes('--remote-debugging-address=127.0.0.1'));
  assert.ok(args.includes('--proxy-server=http://127.0.0.1:18080'));
  assert.ok(args.includes('--disable-http2') && args.includes('--disable-quic'));
  assert.ok(args[args.length - 1].startsWith('https://creator.xiaohongshu.com/'));
});

test('导航失败停留旧页面不判定登录成功', () => {
  const navError = new Error('net::ERR_CONNECTION_RESET');
  const timeout = Object.assign(new Error('Navigation timeout'), { name: 'TimeoutError' });
  const staleReady = {
    url: 'https://creator.xiaohongshu.com/publish/publish?source=official',
    timeOrigin: 100, ready: true,
  };
  assert.equal(Session.decideLoginOutcome(navError, 100, staleReady), 'unavailable');
  assert.equal(Session.decideLoginOutcome(navError, 100, { ...staleReady, timeOrigin: 200 }), 'unavailable');
  assert.equal(Session.decideLoginOutcome(timeout, 100, { ...staleReady, url: staleReady.url + '#draft' }), 'unavailable');
  assert.equal(Session.decideLoginOutcome(timeout, 100, { url: 'about:blank' }), 'unavailable');
  assert.equal(Session.decideLoginOutcome(timeout, 100, { ...staleReady, timeOrigin: 200 }), 'ready');
  assert.equal(Session.decideLoginOutcome(timeout, 100, {
    url: 'https://creator.xiaohongshu.com/login', timeOrigin: 200, ready: false,
  }), 'login_required');
  // 导航成功且在预期创作平台页面：正常判定就绪
  assert.equal(Session.decideLoginOutcome(null, 100, staleReady), 'ready');
  // 非预期页面即使含就绪文案也不判定就绪
  assert.equal(Session.classifyLoginState({
    url: 'https://www.xiaohongshu.com/explore', onLogin: false, ready: true,
  }), 'unknown');
  assert.equal(Session.classifyLoginState({
    url: 'about:blank', onLogin: false, ready: true,
  }), 'unknown');
});

test('其他登录错误不归类为 IP 风控', () => {
  assert.equal(Session.classifyLoginState({ url: 'chrome-error://chromewebdata/' }), 'unavailable');
  assert.equal(Session.classifyLoginState({ url: Session.CREATOR, ready: true, text: '正文里出现 IP at risk' }), 'ready');
  assert.equal(Session.classifyLoginState({ url: Session.ORIGIN + '/new/note-manager', ready: true }), 'unknown');
  // website-login/error 带其他错误码、无 IP at risk 证据：不是 ip_risk
  assert.equal(Session.classifyLoginState({
    url: 'https://www.xiaohongshu.com/website-login/error?error_code=300011&error_msg=login%20failed',
    onLogin: false, ready: false,
  }), 'unknown');
  assert.equal(Session.classifyLoginState({
    url: 'https://www.xiaohongshu.com/website-login/error',
    onLogin: false, ready: false, text: '登录失败，请重试',
  }), 'unknown');
  // 明确证据才判 ip_risk：错误码 300012，或页面明确提示 IP at risk
  assert.equal(Session.classifyLoginState({
    url: 'https://www.xiaohongshu.com/website-login/error?error_code=300012',
    onLogin: false, ready: false,
  }), 'ip_risk');
  assert.equal(Session.classifyLoginState({
    url: 'https://www.xiaohongshu.com/website-login/error',
    onLogin: false, ready: false, text: 'IP at risk. Switch to a secure network and retry.',
  }), 'ip_risk');
});

test('正文回读完整一致才通过，残留内容判失败', () => {
  const paras = ['第一段正文。', '第二段正文。'];
  const noTopics = { inserted: [], rewritten: [], rejected: [], failed: [] };
  // 无话题：规范化后完整一致才通过
  assert.equal(flow.verifyBodyReadback(paras, '第一段正文。\n\n第二段正文。', noTopics), true);
  // 前缀一致但尾部残留旧内容：失败（旧前缀校验会误放行）
  assert.equal(flow.verifyBodyReadback(paras, '第一段正文。 第二段正文。 旧草稿残留', noTopics), false);
  // 缺失尾部：失败
  assert.equal(flow.verifyBodyReadback(paras, '第一段正文。', noTopics), false);
  // 有话题：平台插入的话题节点在末尾，兼容 #名称[话题]# 形式
  const withTopic = { inserted: ['充电宝'], rewritten: [], rejected: [], failed: [] };
  assert.equal(flow.verifyBodyReadback(paras, '第一段正文。 第二段正文。\n#充电宝[话题]#', withTopic), true);
  // 平台改用规范名（rewritten actual）也兼容
  const rewritten = { inserted: [], rewritten: [{ requested: '充电宝', actual: '充电宝推荐' }], rejected: [], failed: [] };
  assert.equal(flow.verifyBodyReadback(paras, '第一段正文。 第二段正文。 #充电宝推荐[话题]#', rewritten), true);
  // 无精确话题留纯文本
  const plain = { inserted: [], rewritten: [], rejected: [], failed: ['冷门词'] };
  assert.equal(flow.verifyBodyReadback(paras, '第一段正文。 第二段正文。 #冷门词', plain), true);
  // 话题之后还有残留正文：失败
  assert.equal(flow.verifyBodyReadback(paras, '第一段正文。 第二段正文。 #充电宝[话题]# 多余残留', withTopic), false);
  // 多出预期外话题：失败
  assert.equal(flow.verifyBodyReadback(paras, '第一段正文。 第二段正文。 #充电宝[话题]# #别的词[话题]#', withTopic), false);
  // 话题缺失：失败
  assert.equal(flow.verifyBodyReadback(paras, '第一段正文。 第二段正文。', withTopic), false);
});

test('新建空正文须能读回编辑器，且只能保留实际请求的话题', () => {
  assert.equal(flow.verifyBodyReadback([], null, {}), false);
  assert.equal(flow.verifyBodyReadback([], '\n', {}), true);
  assert.equal(flow.verifyBodyReadback([], '旧草稿', {}), false);
  const topics = { inserted: ['AI Agent'] };
  assert.equal(flow.verifyBodyReadback([], '#AI Agent[话题]#', topics), true);
  assert.equal(flow.verifyBodyReadback([], '旧草稿 #AI Agent[话题]#', topics), false);
  assert.equal(flow.verifyBodyReadback([], '', topics), false);
});

test('完整匹配带空格话题、规范名与纯文本，拒绝多余内容', () => {
  const topics = { inserted: ['AI', 'AI Agent'], rewritten: [{ actual: 'EV 新车' }], failed: ['冷门 词'] };
  const body = '正文\n#AI Agent[话题]# #EV 新车[话题]# #AI[话题]# #冷门 词';
  assert.equal(flow.verifyBodyReadback(['正文'], body, topics), true);
  assert.equal(flow.verifyBodyReadback(['正文'], body + ' 多余', topics), false);
  assert.equal(flow.verifyBodyReadback(['正文'], body.replace('AI Agent', 'AI'), topics), false);
});

test('start-chrome.sh 保持可执行权限', (t) => {
  if (process.platform === 'win32') { t.skip('Windows 不以文件 mode 表示可执行权限'); return; }
  const script = path.join(base, 'scripts', 'start-chrome.sh');
  const mode = fs.statSync(script).mode;
  assert.ok(mode & 0o111, 'scripts/start-chrome.sh 应有可执行位（git 中为 100755），可用 chmod +x 恢复');
  assert.doesNotThrow(() => fs.accessSync(script, fs.constants.X_OK));
});

test('话题探测回删以完整内容复位为准，不在残留话题符号处提前停止', () => {
  // 真实页面：空 ProseMirror 的 innerText 是换行占位，回删到 # 时长度仍与探测前相同。
  assert.equal(flow.shouldContinueProbeCleanup('\n', '#流星雨'), true);
  assert.equal(flow.shouldContinueProbeCleanup('\n', '#'), true);
  assert.equal(flow.shouldContinueProbeCleanup('\n', '\n'), false);
  // 已有正文：删除探测词后必须精确回到原文。
  assert.equal(flow.shouldContinueProbeCleanup('已有正文', '已有正文#流星雨'), true);
  assert.equal(flow.shouldContinueProbeCleanup('已有正文', '已有正文'), false);
  // 长度变短或等长但内容不同，都不能再按 Backspace，避免伤到原正文。
  assert.equal(flow.shouldContinueProbeCleanup('已有正文', '已有正'), false);
  assert.equal(flow.shouldContinueProbeCleanup('已有正文', '其他正文'), false);
});

test('freshPage 每次新建标签页，默认复用已有创作页', async () => {
  const existing = { url: () => Session.CREATOR };
  let newPageCalls = 0;
  const browser = {
    newPage: async () => { newPageCalls++; return { id: 'fresh' }; },
    pages: async () => [existing],
  };
  const fresh = await Session.chooseWorkingPage(browser, { freshPage: true, port: 9333 }, 'attached');
  assert.equal(fresh.id, 'fresh');
  assert.equal(newPageCalls, 1);
  const reused = await Session.chooseWorkingPage(browser, { port: 9333 }, 'attached');
  assert.equal(reused, existing);
  assert.equal(newPageCalls, 1);
});

test('MCP initialize 返回 package.json 中的版本号', async () => {
  const child = spawn(process.execPath, ['scripts/mcp-server.js'], { cwd: base });
  let data = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', s => data += s);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  child.stdin.end();
  await new Promise(resolve => child.on('close', resolve));
  const reply = JSON.parse(data.trim());
  assert.equal(reply.result.serverInfo.name, 'xhs-publish-browser');
  assert.equal(reply.result.serverInfo.version, require('../package.json').version);
});

test('创作页匹配只接受精确 origin，拒绝子串伪造 URL', () => {
  assert.equal(Session.isCreatorPageUrl(Session.CREATOR), true);
  assert.equal(Session.isCreatorPageUrl('https://creator.xiaohongshu.com/publish/update?id=1'), true);
  for (const url of [
    'https://creator.xiaohongshu.com.evil.example/publish',
    'https://evil.example/?next=https://creator.xiaohongshu.com',
    'https://creator.xiaohongshu.com@evil.example/publish',
    'http://creator.xiaohongshu.com/publish',
    'not a url',
  ]) assert.equal(Session.isCreatorPageUrl(url), false, url);
});
