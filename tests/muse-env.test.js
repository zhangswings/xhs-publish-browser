'use strict';
// Muse 云端环境适配检查（scripts/muse-cloud-check.js）的纯逻辑测试。
// 只覆盖适配层，不触碰发布/删除公共逻辑，不启动浏览器、不联网。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { chromeCandidates, pickChrome, classifyEnv } = require('../scripts/muse-cloud-check');

const readyFacts = {
  uid: 1000, display: true, headlessRequested: false,
  chrome: '/opt/chrome/chrome', proxyConfigured: true, egressCaAnchor: true,
  disableHttp2: true, startChromeExecutable: true,
};

test('Muse 适配：前提齐备时 limitations 为空，但仍声明未证明项', () => {
  const v = classifyEnv(readyFacts);
  assert.equal(v.prerequisitesMet, true);
  assert.deepEqual(v.limitations, []);
  assert.ok(v.notProven.some(s => s.includes('登录')));
  assert.ok(v.notProven.some(s => s.includes('托管浏览器')));
});

test('Muse 适配：root + 无显示 + 无代理时逐项报告限制', () => {
  const v = classifyEnv({ ...readyFacts, uid: 0, display: false, proxyConfigured: false, disableHttp2: false });
  assert.equal(v.prerequisitesMet, false);
  assert.ok(v.limitations.some(s => s.includes('--no-sandbox')));
  assert.ok(v.limitations.some(s => s.includes('XHS_HEADLESS')));
  assert.ok(v.limitations.some(s => s.includes('XHS_PROXY_SERVER')));
  assert.ok(v.limitations.some(s => s.includes('--disable-http2')));
});

test('Muse 适配：无显示但显式 headless 不报显示限制', () => {
  const v = classifyEnv({ ...readyFacts, display: false, headlessRequested: true });
  assert.ok(!v.limitations.some(s => s.includes('XHS_HEADLESS')));
});

test('Muse 适配：Chrome 候选优先 CHROME_BIN，其次工作目录独立浏览器', () => {
  const env = { CHROME_BIN: '/custom/chrome', HOME: '/home/u' };
  assert.deepEqual(chromeCandidates(env), [
    '/custom/chrome',
    path.join('/home/u', 'workspace', 'xhs-browser', 'chrome-linux64', 'chrome'),
  ]);
  assert.equal(pickChrome(env, p => p === '/custom/chrome'), '/custom/chrome');
  assert.equal(
    pickChrome(env, p => p.endsWith(path.join('chrome-linux64', 'chrome'))),
    path.join('/home/u', 'workspace', 'xhs-browser', 'chrome-linux64', 'chrome'));
  assert.equal(pickChrome({}, () => false), null);
});

test('Muse 适配：代理已配置但出口 CA 锚点缺失时报告限制', () => {
  const v = classifyEnv({ ...readyFacts, egressCaAnchor: false });
  assert.equal(v.prerequisitesMet, false);
  assert.ok(v.limitations.some(s => s.includes('CA 锚点')));
  // 非 Linux / 未知（null）不误报
  const v2 = classifyEnv({ ...readyFacts, egressCaAnchor: null });
  assert.ok(!v2.limitations.some(s => s.includes('CA 锚点')));
});

test('Muse 适配：检查输出不包含代理地址等敏感值', () => {
  // classifyEnv 只接收布尔事实；即便环境里有带凭据的代理地址，
  // 结论对象也不应出现该字符串。
  const secret = 'http://user:pass@127.0.0.1:18080';
  const v = classifyEnv({ ...readyFacts, proxyConfigured: !!secret });
  assert.ok(!JSON.stringify(v).includes('pass'));
  assert.ok(!JSON.stringify(v).includes('127.0.0.1'));
});
