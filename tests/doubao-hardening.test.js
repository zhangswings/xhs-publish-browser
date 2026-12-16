'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const base = path.join(__dirname, '..');
const { resolveRuntime } = require('../lib/config');
const DeleteFlow = require('../lib/delete-flow');
const Flow = require('../lib/flow');

// ---------- 迷你 DOM（仅覆盖 lib/delete-flow.js 用到的少量接口） ----------
class FakeEl {
  constructor(tag, opts = {}) {
    this.tag = tag;
    this.classes = opts.classes || [];
    this.attrs = Object.assign({}, opts.attrs || {});
    this.parent = null;
    this.children = [];
    this._text = opts.text !== undefined ? opts.text : undefined;
    this.visible = opts.visible !== false;
    this.onClick = null;
  }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter(x => x !== c); c.parent = null; }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  get innerText() {
    if (this._text !== undefined) return this._text;
    return this.children.map(c => c.innerText).filter(Boolean).join('\n');
  }
  set innerText(v) { this._text = v; }
  getBoundingClientRect() { return this.visible ? { width: 120, height: 40 } : { width: 0, height: 0 }; }
  querySelector(sel) { return queryAll(this, sel)[0] || null; }
  querySelectorAll(sel) { return queryAll(this, sel); }
}

function matchSimple(el, sel) {
  sel = sel.trim();
  if (!sel) return false;
  if (sel.startsWith('[')) {
    const m = sel.match(/^\[([^\]=]+)(?:=["']?([^\]"']*)["']?)?\]$/);
    if (!m) return false;
    if (m[2] === undefined) return Object.prototype.hasOwnProperty.call(el.attrs, m[1]);
    return el.attrs[m[1]] === m[2];
  }
  if (sel.startsWith('.')) return sel.slice(1).split('.').every(c => el.classes.includes(c));
  if (sel.startsWith('#')) return el.attrs.id === sel.slice(1);
  return el.tag === sel;
}

function queryAll(root, selector) {
  const groups = String(selector).split(',').map(s => s.trim()).filter(Boolean);
  const all = [];
  (function walk(n) { for (const c of n.children) { all.push(c); walk(c); } })(root);
  const out = [];
  for (const g of groups) {
    const parts = g.split(/\s+/);
    for (const el of all) {
      if (!matchSimple(el, parts[parts.length - 1])) continue;
      if (parts.length > 1) {
        let ok = false;
        for (let p = el.parent; p; p = p.parent) { if (matchSimple(p, parts[0])) { ok = true; break; } }
        if (!ok) continue;
      }
      if (!out.includes(el)) out.push(el);
    }
  }
  return out;
}

function makeDoc(state) {
  return {
    body: { get innerText() { return state.root.innerText + (state.toast ? '\n' + state.toast : ''); } },
    querySelectorAll: (sel) => queryAll(state.root, sel),
    querySelector: (sel) => queryAll(state.root, sel)[0] || null,
  };
}

function wrapHandle(el) {
  const h = {
    _el: el,
    asElement() { return wrapHandle(el); },
    async evaluate(fn, arg) { return fn(el, arg); },
    async evaluateHandle(fn, arg) { const result = await fn(el, arg); return result ? wrapHandle(result) : { asElement: () => null }; },
    async $(sel) { const f = queryAll(el, sel)[0]; return f ? wrapHandle(f) : null; },
    async click() { if (el.onClick) await el.onClick(); },
    async hover() {},
    async scrollIntoView() {},
  };
  return h;
}

function buildScenario(opts = {}) {
  const state = { root: new FakeEl('div'), toast: '', url: 'https://creator.xiaohongshu.com/new/note-manager', confirmClicks: 0, deleteClicks: 0, cancelClicks: 0, reloadCount: 0 };
  const pendingFile = opts.pendingFile;
  function removeModal(mask) { if (mask && mask.parent) mask.parent.removeChild(mask); }
  function openModal(card) {
    if (opts.modalMode === 'none') return;
    if (opts.modalMode === 'multi') {
      for (let i = 0; i < 2; i++) {
        const mask = new FakeEl('div', { classes: ['d-modal-mask'] });
        const modal = new FakeEl('div', { classes: ['d-modal'] });
        modal.appendChild(new FakeEl('div', { text: `删除笔记\n删除后将无法恢复，确定要删除《${card.title}》这篇笔记吗` }));
        mask.appendChild(modal); state.root.appendChild(mask);
      }
      return;
    }
    const mask = new FakeEl('div', { classes: ['d-modal-mask'] });
    const modal = new FakeEl('div', { classes: ['d-modal'] });
    const modalText = opts.modalText !== undefined
      ? opts.modalText
      : `删除笔记\n删除后将无法恢复，确定要删除《${card.title}》这篇笔记吗`;
    modal.appendChild(new FakeEl('div', { text: modalText }));
    const cancel = new FakeEl('button', { classes: opts.buttonClasses === false ? [] : ['cancel-button'], text: '取消' });
    cancel.onClick = async () => { state.cancelClicks++; if (opts.cancelFails) return; removeModal(mask); };
    const confirm = new FakeEl('button', { classes: opts.buttonClasses === false ? [] : ['confirm-button'], text: '确定' });
    confirm.onClick = async () => {
      state.confirmClicks++;
      if (opts.pendingFile) state.pendingExistedAtConfirm = fs.existsSync(opts.pendingFile);
      if (opts.confirmThrows) throw new Error('confirm click failed');
      if (opts.onConfirm) await opts.onConfirm(state, card);
      if (state.respond) state.respond(card);
    };
    modal.appendChild(cancel);
    modal.appendChild(confirm);
    mask.appendChild(modal);
    state.root.appendChild(mask);
    state.lastMask = mask;
  }

  const cardDefs = opts.cards || [{ noteId: '0123456789abcdef01234567', title: '豆包工作通路验收' }];
  for (const def of cardDefs) {
    const card = new FakeEl('div', { classes: ['note-card'], attrs: { 'data-impression': JSON.stringify({ noteTarget: { value: { noteId: def.noteId } } }) } });
    card.title = def.title;
    card.appendChild(new FakeEl('span', { classes: ['note-card__title'], text: def.title }));
    const del = new FakeEl('button', { classes: ['note-card__action-btn--del'] });
    del.onClick = async () => { state.deleteClicks++; if (!opts.noDeleteButton) openModal(card); };
    card.appendChild(del);
    state.root.appendChild(card);
  }

  const page = {
    async evaluate(fn, arg) {
      global.document = makeDoc(state);
      global.location = { href: state.url };
      try { return await fn(arg); } finally { delete global.document; delete global.location; }
    },
    async evaluateHandle(fn, arg) {
      global.document = makeDoc(state);
      global.location = { href: state.url };
      let el;
      try { el = await fn(arg); } finally { delete global.document; delete global.location; }
      return el ? { asElement: () => wrapHandle(el) } : { asElement: () => null };
    },
    keyboard: { press: async () => { state.escapePressed = true; } },
    screenshot: async () => {},
    waitForResponse(matches) {
      return new Promise((resolve, reject) => {
        state.respond = card => {
          const response = {
            url: () => 'https://edith.xiaohongshu.com/web_api/sns/capa/postgw/note/delete',
            request: () => ({ method: () => 'POST', postData: () => JSON.stringify({ note_id: JSON.parse(card.attrs['data-impression']).noteTarget.value.noteId }) }),
            status: () => 200,
            json: async () => ({ code: 0, success: true }),
            ...opts.response,
          };
          if (opts.response && matches(response)) resolve(response);
          else reject(new Error('timeout'));
        };
      });
    },
  };
  return { page, state };
}

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
const FAST_CFG = { modalAttempts: 2, modalSleep: 0, cancelAttempts: 2, cancelSleep: 0 };
const noSleep = async () => {};

function runOpts(dir, page, extra = {}) {
  return Object.assign({
    page, noteId: '0123456789abcdef01234567', title: '豆包工作通路验收',
    pendingFile: path.join(dir, 'xhs-delete-pending.json'),
    recordFile: path.join(dir, 'xhs-posts.jsonl'),
    sleep: noSleep, cfg: FAST_CFG,
  }, extra);
}

// ---------- 删除流程：模拟页面 ----------
test('删除：错误 ID 停止，不点击任何按钮', async () => {
  const dir = tmpDir('xhs-del-');
  const { page, state } = buildScenario({ cards: [{ noteId: 'aaaaaaaaaaaaaaaaaaaaaaaa', title: '别的笔记' }] });
  const r = await DeleteFlow.runDelete(runOpts(dir, page));
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'find');
  assert.equal(state.deleteClicks, 0);
  assert.equal(state.confirmClicks, 0);
});

test('删除：noteId 只做精确匹配，不做子串匹配', async () => {
  const dir = tmpDir('xhs-del-');
  const { page, state } = buildScenario({ cards: [{ noteId: '0123456789abcdef01234567extra', title: '豆包工作通路验收' }] });
  const r = await DeleteFlow.runDelete(runOpts(dir, page));
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'find');
  assert.equal(state.deleteClicks, 0);
});

test('删除：重复匹配多条同 ID 卡片时停止', async () => {
  const dir = tmpDir('xhs-del-');
  const { page, state } = buildScenario({ cards: [
    { noteId: '0123456789abcdef01234567', title: '豆包工作通路验收' },
    { noteId: '0123456789abcdef01234567', title: '豆包工作通路验收' },
  ] });
  const r = await DeleteFlow.runDelete(runOpts(dir, page));
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'match');
  assert.equal(state.deleteClicks, 0);
  assert.equal(state.confirmClicks, 0);
});

test('删除：标题不一致停止', async () => {
  const dir = tmpDir('xhs-del-');
  const { page, state } = buildScenario({});
  const r = await DeleteFlow.runDelete(runOpts(dir, page, { title: '不存在的标题' }));
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'verify');
  assert.equal(state.deleteClicks, 0);
});

test('删除：确认弹窗文案不符时停止并关闭弹窗，不发确认码', async () => {
  const dir = tmpDir('xhs-del-');
  const pendingFile = path.join(dir, 'xhs-delete-pending.json');
  const { page, state } = buildScenario({ modalText: '删除笔记\n确定要删除吗？' });
  const r = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile }));
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'modal-verify');
  assert.equal(r.confirmCode, undefined);
  assert.equal(state.confirmClicks, 0);
  assert.equal(state.cancelClicks, 1);
  assert.equal(fs.existsSync(pendingFile), false);
});

test('删除：真实换行文案和仅按文字识别的弹窗按钮可完成两步', async () => {
  const dir = tmpDir('xhs-del-real-copy-');
  const actualText = '删除笔记\n删除后将无法恢复，确定要删除《豆包工作通路验收》这篇笔\n记吗';
  const { page, state } = buildScenario({ buttonClasses: false, modalText: actualText, response: {} });
  const r1 = await DeleteFlow.runDelete(runOpts(dir, page));
  assert.equal(r1.ok, true, r1.error);
  assert.equal(r1.stage, 'confirm');
  assert.equal(state.cancelClicks, 1);
  assert.equal(state.confirmClicks, 0);
  assert.equal(state.lastMask.parent, null);
  const r2 = await DeleteFlow.runDelete(runOpts(dir, page, { confirmCode: r1.confirmCode }));
  assert.equal(r2.ok, true, r2.error);
  assert.equal(r2.deleted, true);
  assert.equal(state.confirmClicks, 1);
  assert.equal(state.cancelClicks, 1);
});

test('删除：取消未生效时不报告预览成功、不保存确认码', async () => {
  const dir = tmpDir('xhs-del-');
  const pendingFile = path.join(dir, 'xhs-delete-pending.json');
  const { page } = buildScenario({ cancelFails: true });
  const r = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile }));
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'cancel');
  assert.equal(r.confirmCode, undefined);
  assert.equal(fs.existsSync(pendingFile), false);
});

test('删除：确认码保存失败时不报告预览成功、不发确认码', async () => {
  const dir = tmpDir('xhs-del-');
  const blockingDir = path.join(dir, 'blocked');
  fs.mkdirSync(blockingDir); // 把待写入的 pending 路径指向目录，制造写入/重命名失败
  const { page, state } = buildScenario({});
  const r = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile: blockingDir }));
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'token-save');
  assert.equal(r.confirmCode, undefined);
  assert.equal(state.confirmClicks, 0);
  assert.equal(fs.statSync(blockingDir).isDirectory(), true);
});

test('删除：第一步成功才发放确认码，并能拦截过期/错码/重复使用', async () => {
  const dir = tmpDir('xhs-del-');
  const pendingFile = path.join(dir, 'xhs-delete-pending.json');
  const { page, state } = buildScenario({});
  const r1 = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile }));
  assert.equal(r1.ok, true);
  assert.equal(r1.stage, 'confirm');
  assert.equal(r1.deleted, false);
  assert.ok(r1.confirmCode);
  assert.match(r1.risk, /永久删除.*无法恢复/);
  assert.match(r1.needConfirm, /等待用户明确确认/);
  assert.equal(state.confirmClicks, 0);
  assert.ok(fs.existsSync(pendingFile));

  // 错码
  const wrong = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile, confirmCode: 'deadbeef0000' }));
  assert.equal(wrong.ok, false);
  assert.equal(wrong.stage, 'confirm');
  assert.equal(state.confirmClicks, 0);
  // 过期
  const p = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
  p.expiresAt = Date.now() - 1000;
  fs.writeFileSync(pendingFile, JSON.stringify(p));
  const expired = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile, confirmCode: r1.confirmCode }));
  assert.equal(expired.ok, false);
  assert.equal(expired.stage, 'confirm');
  assert.match(expired.error, /过期/);
  assert.equal(state.confirmClicks, 0);
});

test('删除：确认时拦截标题相似的其他弹窗，拒绝多弹窗', async () => {
  const dir = tmpDir('xhs-del-');
  const preview = await DeleteFlow.runDelete(runOpts(dir, buildScenario().page));
  for (const options of [{ modalText: '删除后将无法恢复，确定要删除《豆包工作通路验收第二篇》这篇笔记吗' }, { modalText: '删除后将无法恢复，确定要删除《豆包工作通路验收》第二篇》这篇笔记吗' }, { modalMode: 'multi' }]) {
    const { page, state } = buildScenario(options);
    const result = await DeleteFlow.runDelete(runOpts(dir, page, { confirmCode: preview.confirmCode }));
    assert.match(result.stage, /^modal/);
    assert.equal(state.confirmClicks, 0);
  }
});

test('删除：确认码不能跨浏览器配置复用', async () => {
  const dir = tmpDir('xhs-del-');
  const { page, state } = buildScenario();
  const preview = await DeleteFlow.runDelete(runOpts(dir, page, { port: 9333, profile: 'A' }));
  for (const runtime of [{ port: 9444, profile: 'A' }, { port: 9333, profile: 'B' }]) {
    const result = await DeleteFlow.runDelete(runOpts(dir, page, { ...runtime, confirmCode: preview.confirmCode }));
    assert.equal(result.stage, 'confirm');
    assert.equal(state.confirmClicks, 0);
  }
});

test('删除：第二步在执行确认前使确认码失效；仅认可目标笔记成功响应并写记录', async () => {
  const dir = tmpDir('xhs-del-');
  const pendingFile = path.join(dir, 'xhs-delete-pending.json');
  const recordFile = path.join(dir, 'xhs-posts.jsonl');
  const { page, state } = buildScenario({
    pendingFile,
    response: {},
  });
  const r1 = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile }));
  assert.equal(r1.ok, true);
  const r2 = await DeleteFlow.runDelete(runOpts(dir, page, {
    pendingFile, confirmCode: r1.confirmCode,
  }));
  assert.equal(r2.ok, true);
  assert.equal(r2.stage, 'deleted');
  assert.equal(r2.deleted, true);
  assert.equal(r2.evidence, 'delete-response');
  assert.equal(state.pendingExistedAtConfirm, false, '点击确定前确认码必须已失效');
  assert.equal(fs.existsSync(pendingFile), false);
  assert.equal(state.confirmClicks, 1);
  const rec = fs.readFileSync(recordFile, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rec.at(-1).result, 'deleted');

  // 重复使用同一确认码应被拒绝
  const r3 = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile, confirmCode: r1.confirmCode }));
  assert.equal(r3.ok, false);
  assert.equal(r3.stage, 'confirm');
  assert.equal(state.confirmClicks, 1);
});

test('删除：文本提示、错误接口、其他笔记和失败响应均不能判成功', async () => {
  for (const response of [undefined, { url: () => 'https://example.org/delete' },
    { request: () => ({ method: () => 'POST', postData: () => '{"note_id":"other"}' }) },
    { status: () => 403 }, { json: async () => ({ code: 0, success: false }) },
    { json: async () => ({ code: 1, success: true }) }]) {
    const dir = tmpDir('xhs-del-');
    const { page, state } = buildScenario({ response, onConfirm: async current => { current.toast = '删除成功'; } });
    state.root.appendChild(new FakeEl('div', { text: '笔记已删除' }));
    const preview = await DeleteFlow.runDelete(runOpts(dir, page));
    const result = await DeleteFlow.runDelete(runOpts(dir, page, { confirmCode: preview.confirmCode }));
    assert.equal(result.stage, 'unknown');
    assert.equal(result.deleted, null);
    assert.equal(state.confirmClicks, 1);
    assert.equal(fs.existsSync(runOpts(dir, page).pendingFile), false);
  }
});

test('删除：第二步提交后空白页或卡片消失均不能判成功', async () => {
  const dir = tmpDir('xhs-del-');
  const pendingFile = path.join(dir, 'xhs-delete-pending.json');
  const { page, state } = buildScenario({
    pendingFile,
    onConfirm: async (st) => {
      st.root.children = [];
      st.url = 'about:blank';
    },
  });
  const r1 = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile }));
  assert.equal(r1.ok, true);
  const r2 = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile, confirmCode: r1.confirmCode }));
  assert.equal(r2.ok, false);
  assert.equal(r2.stage, 'unknown');
  assert.equal(r2.deleted, null);
  assert.equal(state.confirmClicks, 1);
});

test('删除：点击后登录失效无法确认结果，返回结果未知且不重试', async () => {
  const dir = tmpDir('xhs-del-');
  const pendingFile = path.join(dir, 'xhs-delete-pending.json');
  const recordFile = path.join(dir, 'xhs-posts.jsonl');
  const { page, state } = buildScenario({
    pendingFile,
    onConfirm: async (st) => {
      st.url = 'https://creator.xiaohongshu.com/login';
      st.root.children = [];
    },
  });
  const r1 = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile }));
  assert.equal(r1.ok, true);
  const r2 = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile, confirmCode: r1.confirmCode }));
  assert.equal(r2.ok, false);
  assert.equal(r2.stage, 'unknown');
  assert.equal(r2.result, 'unknown');
  assert.equal(r2.deleted, null);
  assert.equal(state.confirmClicks, 1, '不能自动重试点击确定');
  const rec = fs.readFileSync(recordFile, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(rec.at(-1).result, 'unknown');
});

test('删除：点击确定时异常返回结果未知且不重试', async () => {
  const dir = tmpDir('xhs-del-');
  const pendingFile = path.join(dir, 'xhs-delete-pending.json');
  const { page, state } = buildScenario({ pendingFile, confirmThrows: true });
  const r1 = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile }));
  const r2 = await DeleteFlow.runDelete(runOpts(dir, page, { pendingFile, confirmCode: r1.confirmCode }));
  assert.equal(r2.ok, false);
  assert.equal(r2.stage, 'unknown');
  assert.equal(r2.result, 'unknown');
  assert.equal(state.confirmClicks, 1);
});

test('删除 CLI 拒绝 --yes 与缺少 --title，且不触发浏览器', () => {
  const a = spawnSync(process.execPath, ['scripts/delete.js', '0123456789abcdef01234567', '--title', '豆包工作通路验收', '--yes'], { cwd: base, encoding: 'utf8' });
  assert.equal(JSON.parse(a.stdout).stage, 'args');
  const b = spawnSync(process.execPath, ['scripts/delete.js', '0123456789abcdef01234567'], { cwd: base, encoding: 'utf8' });
  assert.equal(JSON.parse(b.stdout).stage, 'args');
});

// ---------- 话题探测 ----------
test('话题探测：恢复校验必须比较完整内容，不仅是长度', () => {
  const before = '第一段正文。\n#流星雨';
  const sameLenDifferent = '第一段正文。\n#流星雪'; // 长度相同、内容不同
  assert.equal(before.length, sameLenDifferent.length);
  const bad = Flow.verifyProbeRestore(before, sameLenDifferent);
  assert.equal(bad.restored, false);
  assert.match(bad.error, /未完全恢复/);
  assert.equal(Flow.verifyProbeRestore(before, before).restored, true);
  assert.equal(Flow.verifyProbeRestore(before, null).restored, false);
});

test('话题探测：单独 --probe-topics 不自动借用最近笔记，必须显式 --edit 或 --images', () => {
  const r = spawnSync(process.execPath, ['scripts/publish.js', '--probe-topics', '流星雨'], { cwd: base, encoding: 'utf8' });
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.equal(out.stage, 'arguments');
  assert.match(out.error, /--edit|--images/);
});

// ---------- 配置解析 ----------
test('配置：默认目录保持其它客户端不变，XHS_PROFILE/XHS_PORT 显式选择豆包环境', () => {
  const env1 = { HOME: '/Users/alice' };
  const r1 = resolveRuntime({ env: env1 });
  assert.equal(r1.port, 9333);
  assert.equal(r1.profile, path.resolve('/Users/alice/.workbuddy/xhs-profile'));
  assert.equal(r1.source.port, 'default');
  assert.equal(r1.source.profile, 'default');

  const env2 = { HOME: '/Users/alice', XHS_PROFILE: '/opt/doubao/profile-dir/xhs-profile', XHS_PORT: '9444' };
  const r2 = resolveRuntime({ env: env2 });
  assert.equal(r2.port, 9444);
  assert.equal(r2.profile, path.resolve('/opt/doubao/profile-dir/xhs-profile'));
  assert.equal(r2.dataDir, path.resolve('/opt/doubao/profile-dir'));
  assert.equal(r2.recordFile, path.resolve('/opt/doubao/profile-dir/xhs-posts.jsonl'));
  assert.equal(r2.pendingFile, path.resolve('/opt/doubao/profile-dir/xhs-delete-pending.json'));
  assert.equal(r2.source.port, 'env');
  assert.equal(r2.source.profile, 'env');
});

test('配置：--profile/--port 覆盖环境变量，数据文件跟随实际选中的 profile', () => {
  const env = { HOME: '/Users/alice', XHS_PROFILE: '/env/xhs-profile', XHS_PORT: '9444' };
  const r = resolveRuntime({ env, profile: '/custom/data/my-profile', port: 9555 });
  assert.equal(r.port, 9555);
  assert.equal(r.profile, path.resolve('/custom/data/my-profile'));
  assert.equal(r.recordFile, path.resolve('/custom/data/xhs-posts.jsonl'));
  assert.equal(r.pendingFile, path.resolve('/custom/data/xhs-delete-pending.json'));
  assert.equal(r.source.profile, 'arg');
  assert.equal(r.source.port, 'arg');
});

test('配置：非法端口被拒绝', () => {
  assert.throws(() => resolveRuntime({ env: { XHS_PORT: 'abc' } }), /无效端口/);
  assert.throws(() => resolveRuntime({ env: { XHS_PORT: '70000' } }), /无效端口/);
});

test('删除 CLI 拒绝重复目标、空确认码及无效确认码', () => {
  for (const args of [['--note-id', 'other'], ['--confirm'], ['--confirm', 'test']]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/delete.js'), 'example', '--title', 'example', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stdout).stage, 'args');
  }
});


test('话题探测拒绝空列表及同时发布', () => {
  for (const args of [['--probe-topics', ',', '--edit', 'fake'], ['--probe-topics', '测试', '--edit', 'fake', '--publish']]) {
    const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/publish.js'), ...args], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.equal(JSON.parse(result.stdout).stage, 'arguments');
  }
});
