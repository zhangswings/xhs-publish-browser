'use strict';
// WorkBuddy 客户端环境适配检查（scripts/workbuddy-env-check.js）的纯逻辑测试。
// 只覆盖适配层，不触碰发布/删除公共逻辑，不启动浏览器、不联网。
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromeCandidates, pickChrome, classifyEnv } = require('../scripts/workbuddy-env-check');

const base = path.join(__dirname, '..');
const readyFacts = {
  chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  cdpReachable: true,
  sharedDefaultProfile: false,
  profileExists: true,
  uid: 501,
  startChromeExecutable: true,
};

test('WorkBuddy 适配：独立 profile 且 CDP 可达时前提齐备，但仍声明未证明项', () => {
  const v = classifyEnv(readyFacts);
  assert.equal(v.prerequisitesMet, true);
  assert.deepEqual(v.limitations, []);
  assert.ok(v.notProven.some(s => s.includes('登录')));
  assert.ok(v.notProven.some(s => s.includes('不发布预览')));
});

test('WorkBuddy 适配：CDP 不可达时提示由用户终端启动，不假定可自动拉起', () => {
  const v = classifyEnv({ ...readyFacts, cdpReachable: false });
  assert.equal(v.prerequisitesMet, false);
  assert.ok(v.limitations.some(s => s.includes('用户终端') && s.includes('start-chrome.sh')));
});

test('WorkBuddy 适配：共用默认 profile 时提示草稿缓存与隔离方式', () => {
  const v = classifyEnv({ ...readyFacts, sharedDefaultProfile: true });
  assert.equal(v.prerequisitesMet, false);
  assert.ok(v.limitations.some(s => s.includes('XHS_PROFILE') && s.includes('XHS_PORT')));
  assert.ok(v.limitations.some(s => s.includes('草稿')));
});

test('WorkBuddy 适配：缺少 Chrome、首次未建 profile、可执行位或 root 逐项报告', () => {
  const v = classifyEnv({ ...readyFacts, chrome: null, profileExists: false, startChromeExecutable: false, uid: 0 });
  assert.equal(v.prerequisitesMet, false);
  assert.ok(v.limitations.some(s => s.includes('CHROME_BIN')));
  assert.ok(v.limitations.some(s => s.includes('首次启动')));
  assert.ok(v.limitations.some(s => s.includes('100755')));
  assert.ok(v.limitations.some(s => s.includes('--no-sandbox')));
  // 非 root 不报沙箱限制
  assert.ok(!classifyEnv(readyFacts).limitations.some(s => s.includes('--no-sandbox')));
});

test('WorkBuddy 适配：Chrome 候选 CHROME_BIN 优先，macOS 下其次 /Applications', () => {
  const env = { CHROME_BIN: '/custom/chrome' };
  const list = chromeCandidates(env);
  assert.equal(list[0], '/custom/chrome');
  if (process.platform === 'darwin') {
    assert.ok(list.includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'));
    assert.equal(pickChrome(env, p => p.startsWith('/Applications/')), '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  }
  assert.equal(pickChrome(env, p => p === '/custom/chrome'), '/custom/chrome');
  assert.equal(pickChrome({}, () => false), null);
});

test('WorkBuddy 适配：检查脚本只输出结构化 JSON，不输出敏感环境值', () => {
  const secret = 'http://user:pass@127.0.0.1:18080';
  const r = spawnSync(process.execPath, ['scripts/workbuddy-env-check.js'], {
    cwd: base,
    encoding: 'utf8',
    env: { ...process.env, XHS_PROXY_SERVER: secret },
  });
  const out = JSON.parse(r.stdout);
  assert.equal(out.client, 'workbuddy-macos');
  assert.equal(out.loginChecked, false);
  assert.ok(Array.isArray(out.limitations));
  assert.ok(!r.stdout.includes('pass'));
  assert.ok(!r.stdout.includes('18080'));
});
