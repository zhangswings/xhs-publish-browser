'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { runDelete, loadPending } = require('../lib/delete-flow');

const title = '哈根达斯咖啡竟然只要9.9';
const prefix = '哈根达斯咖啡竟然只要';
const prompt = shown => `删除后将无法恢复，确定要删除《${shown}》这篇笔记吗`;

// 模拟唯一卡片和弹窗，覆盖预览、确认和点击前二次回读，绝不连接真实浏览器。
function scenario(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-modal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = { text: prompt(prefix), visible: false, cancels: 0, confirms: 0 };
  const card = {
    $: async () => ({ click: async () => { state.visible = true; } }),
  };
  const modal = {
    evaluate: async fn => fn({ innerText: state.text }),
    $: async selector => {
      if (selector === '.cancel-button') return { click: async () => { state.visible = false; state.cancels++; } };
      if (selector === '.confirm-button') {
        if (state.changedText) state.text = state.changedText;
        return { click: async () => { state.visible = false; state.confirms++; } };
      }
    },
  };
  const opts = {
    title, noteId: '0123456789abcdef01234567', sleep: async () => {},
    pendingFile: path.join(dir, 'pending.json'), recordFile: path.join(dir, 'records.jsonl'),
    page: {
      evaluate: async (_, id) => id ? { count: 1, title } : { count: Number(state.visible), text: state.text },
      evaluateHandle: async (_, id) => id ? card : modal,
      waitForResponse: async () => ({ status: () => 200, json: async () => ({ code: 0, success: true }) }),
    },
  };
  return { opts, state };
}

test('删除：弹窗只显示前十字时可预览与确认，确认码和风险提示仍使用完整标题', async t => {
  const { opts, state } = scenario(t);
  const preview = await runDelete(opts);
  assert.equal(preview.stage, 'confirm', preview.error);
  assert.equal(preview.deleted, false);
  assert.equal(preview.title, title);
  assert.ok(preview.risk.includes(title));
  assert.equal(loadPending(opts.pendingFile).title, title);
  assert.equal(state.cancels, 1);
  assert.equal(state.confirms, 0);

  const confirmed = await runDelete({ ...opts, confirmCode: preview.confirmCode });
  assert.equal(confirmed.deleted, true, confirmed.error);
  assert.equal(state.confirms, 1);
  assert.equal(loadPending(opts.pendingFile), null);
});

test('删除：卡片仍须完整标题，弹窗不接受过短、错误、任意长度前缀或缺失风险提示', async t => {
  const { opts, state } = scenario(t);
  assert.equal((await runDelete({ ...opts, title: prefix })).stage, 'verify');
  for (const text of [prompt(''), prompt('哈'), prompt('哈根达斯咖啡竟然只'), prompt('哈根达斯咖啡竟然只卖'),
    prompt(prefix + '9'), prompt(title + '元'), `确定要删除《${prefix}》这篇笔记吗`]) {
    state.text = text;
    assert.equal((await runDelete(opts)).stage, 'modal-verify', text);
    assert.equal(state.visible, false);
  }
  assert.equal(loadPending(opts.pendingFile), null);
  assert.equal(state.confirms, 0);
});

test('删除：确认前再次核对截断标题，文本变成其他标题时停止', async t => {
  const { opts, state } = scenario(t);
  const preview = await runDelete(opts);
  assert.ok(preview.confirmCode);
  state.changedText = prompt('哈根达斯咖啡竟然只卖');
  const result = await runDelete({ ...opts, confirmCode: preview.confirmCode });
  assert.equal(result.stage, 'modal-verify');
  assert.equal(state.confirms, 0);
});

test('删除确认码不能跨登录账号使用',async t=>{
  const {opts,state}=scenario(t);
  const first=await runDelete({...opts,userId:'a'.repeat(24)});
  const switched=await runDelete({...opts,userId:'b'.repeat(24),confirmCode:first.confirmCode});
  assert.equal(switched.stage,'confirm');
  assert.equal(state.confirms,0);
});
