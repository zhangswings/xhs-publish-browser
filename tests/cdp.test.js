'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { probeCdp, inspectCdp, attachBrowser, waitForCdp } = require('../lib/cdp');
const { chooseWorkingPage } = require('../lib/session');

async function fixture(t) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs cdp-'));
  const server = http.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const endpoint = `ws://127.0.0.1:${port}/devtools/browser/example`;
  const info = { Browser: 'Chrome/159.0', webSocketDebuggerUrl: endpoint };
  server.on('request', (req, res) => res.end(JSON.stringify(info)));
  t.after(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(profile, { recursive: true, force: true });
  });
  return { profile, port, server, endpoint, info };
}

test('CDP 只认本机同端口的浏览器端点，拒绝普通 HTTP、跳转、错误路径', async t => {
  const { port, info, server, endpoint } = await fixture(t);
  assert.equal((await probeCdp(port)).endpoint, endpoint);
  for (const invalid of [undefined, 'malformed', endpoint.replace('127.0.0.1', 'example.com'),
    endpoint.replace(String(port), '1'), endpoint.replace('/browser/', '/page/')]) {
    info.webSocketDebuggerUrl = invalid;
    assert.equal((await probeCdp(port)).status, 'occupied');
  }
  server.removeAllListeners('request');
  server.on('request', (req, res) => res.writeHead(302, { location: '/other' }).end());
  assert.equal((await probeCdp(port)).status, 'occupied');
});

test('CDP 占用时禁止连接，端口拒绝与无响应分别报告', async t => {
  const { port, profile, server, info } = await fixture(t);
  info.Browser = 'Other';
  let attempts = 0;
  await assert.rejects(attachBrowser({ port, profile }, () => attempts++), /已占用/);
  assert.equal(attempts, 0);
  server.removeAllListeners('request');
  assert.equal((await probeCdp(port)).status, 'unavailable');
  server.close();
  assert.equal((await probeCdp(port)).status, 'refused');
});

test('CDP 只重试一次握手，保留指定视窗，不泄露端点', async t => {
  const { port, profile, endpoint } = await fixture(t);
  let attempts = 0;
  const browser = {};
  const defaultViewport = { width: 1440, height: 1000 };
  const result = await attachBrowser({ port, profile, defaultViewport }, async opt => {
    if (++attempts === 1) throw new Error('cold start');
    assert.equal(opt.browserWSEndpoint, endpoint);
    assert.deepEqual(opt.defaultViewport, defaultViewport);
    return browser;
  });
  assert.equal(result, browser);
  assert.equal(attempts, 2);
  attempts = 0;
  await assert.rejects(attachBrowser({ port, profile }, async () => {
    attempts++;
    throw new Error(endpoint);
  }), e => e.message.includes('握手失败') && !e.message.includes(endpoint));
  assert.equal(attempts, 2);
});

test('CDP 实际 profile 与请求不同时断开，不重试，不泄露命令行', async t => {
  const { port, profile } = await fixture(t);
  const events = [];
  const session = {
    send: async () => ({ commandLine: `chrome --user-data-dir=${profile} --proxy-server=secret` }),
    detach: async () => events.push('detach'),
  };
  const connect = async () => ({
    target: () => ({ createCDPSession: async () => session }),
    disconnect: async () => events.push('disconnect'),
  });
  await assert.rejects(attachBrowser({ port, profile: profile + '-other' }, connect),
    e => e.message.includes('其他 profile') && !e.message.includes('secret'));
  assert.deepEqual(events, ['detach', 'disconnect']);
});

test('指定 profile 的 SingletonLock 端口冲突时给出提示，阻止自动切换或重复启动', {
  skip: !['darwin', 'linux'].includes(process.platform),
}, async t => {
  const { port, profile } = await fixture(t);
  const other = port === 9334 ? 9335 : 9334;
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 5000)', '--', 'chrome',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${other}`, '--proxy-server=secret']);
  t.after(() => child.kill());
  await once(child, 'spawn');
  fs.symlinkSync(`local-${child.pid}`, path.join(profile, 'SingletonLock'));
  const state = await inspectCdp({ port, profile });
  assert.equal(state.profilePort, other);
  assert.equal(state.profileConflict, true);
  assert.ok(state.error.includes(`XHS_PORT=${other}`));
  await assert.rejects(waitForCdp({ port, profile }), /指定 profile/);
  await assert.rejects(attachBrowser({ port, profile }), /指定 profile/);
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(__dirname, '../scripts/doctor.js')], {
    env: { ...process.env, XHS_PROFILE: profile, XHS_PORT: String(port) },
  });
  assert.equal(JSON.parse(stdout).ok, false);
  assert.ok(!stdout.includes('secret') && !stdout.includes('ws://'));
});

test('CDP 无可用创作页时不接管其他站点页面', async () => {
  const fresh = {};
  const chosen = await chooseWorkingPage({
    pages: async () => [{ url: () => 'https://example.org' }],
    newPage: async () => fresh,
  }, {});
  assert.equal(chosen, fresh);
});
