'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const { watchSubmission, matchCard, verifyNote } = require('../lib/verify-publish');
const id = 'a'.repeat(24), other = 'b'.repeat(24);
const title = '同名笔记';

function response(noteId, patch = {}) {
  return {
    url: () => 'https://edith.xiaohongshu.com/web_api/sns/capa/postgw/note/create',
    ok: () => true, request: () => ({ method: () => 'POST' }),
    json: async () => ({ success: true, code: 0, data: { note_id: noteId } }),
    ...patch,
  };
}

test('新建只读取本次提交的唯一成功响应 ID，忽略其他页面操作和错误响应', async () => {
  const page = new EventEmitter();
  const read = watchSubmission(page);
  for (const patch of [
    { url: () => 'https://example.com/web_api/sns/capa/postgw/note/create' },
    { url: () => 'https://edith.xiaohongshu.com/web_api/sns/capa/postgw/note/delete' },
    { request: () => ({method:'GET'}) }, { ok: () => false },
    { json: async () => ({ code: 0, success: false, data: { note_id: other } }) },
    { json: async () => { throw new Error('响应体不可用'); } },
  ]) page.emit('response', response(other,patch));
  page.emit('response',response(id));
  assert.equal(await read(),id);
  assert.equal(page.listenerCount('response'),0);
});

test('新建未拿到有效 ID 或多个 ID 时留空', async () => {
  for (const ids of [[], ['bad'], [id,other]]) {
    const page = new EventEmitter();
    const read = watchSubmission(page);
    for (const noteId of ids) page.emit('response',response(noteId));
    assert.equal(await read(),'');
  }
});

test('同标题只作候选，精确 ID 也须排除重复或标题冲突', () => {
  const card = { noteId:id,title,status:'published' };
  const noId = matchCard([card], { title });
  assert.equal(noId.found,false);
  assert.equal(noId.status,'unknown');
  assert.equal(noId.candidates.length,1);
  assert.equal(matchCard([card],{ noteId:other,title }).reason,'not_in_view');
  assert.equal(matchCard([card,card],{ noteId:id,title }).reason,'ambiguous');
  assert.equal(matchCard([card],{ noteId:id,title:'不同标题' }).reason,'title_mismatch');
  assert.equal(matchCard([card],{ noteId:id,title }).status,'published');
});

test('核验 CLI 未提供合法完整 ID 时不尝试连接', () => {
  for (const args of [[], ['--note-id','short'], ['--note-id',id,'--publish']]) {
    const result = spawnSync(process.execPath,['scripts/verify.js',...args],{encoding:'utf8'});
    assert.equal(result.status,1);
    assert.equal(JSON.parse(result.stdout).stage,'verify');
  }
});

test('仅信任目标 ID 的明确状态，未来定时和未知数字不能判为已发布', () => {
  const { cardStatus } = require('../lib/verify-publish');
  const posted = [{ id,tab_status:1 }];
  assert.equal(cardStatus([],posted,id),'published');
  assert.equal(cardStatus([],posted,other),'unknown');
  assert.equal(cardStatus([], [{ id,tab_status:2 }],id),'unknown');
  assert.equal(cardStatus([], [{ id,tab_status:1,schedule_post_time:Date.now()+60000 }],id),'unknown');
  assert.equal(cardStatus(['审核中'],posted,id),'reviewing');
  assert.equal(cardStatus(['未通过'],[],id),'rejected');
  assert.equal(cardStatus(['已发布','审核中'],posted,id),'unknown');
});

test('独立工作页回查同一 ID，页面失败不影响受理结果且只关闭自己的页面', async () => {
  let closed = 0;
  const page = {
    waitForResponse: async match => {
      const response = {
        url: () => 'https://creator.xiaohongshu.com/api/galaxy/v2/creator/note/user/posted?tab=0&page=0',
        ok: () => true, json: async () => ({code:0,data:{notes:[{id,tab_status:1}]}}),
      };
      assert.ok(match(response));
      return response;
    },
    goto: async () => {}, waitForSelector: async () => {},
    evaluate: async () => [{noteId:id,title,labels:[]}],
    close: async () => { closed++; },
  };
  const browser = {newPage:async () => page};
  assert.equal((await verifyNote(browser,{noteId:id})).status,'published');
  page.goto = async () => { throw new Error('offline'); };
  assert.equal((await verifyNote(browser,{noteId:id})).reason,'manager_unavailable');
  assert.equal(closed,2);
});
