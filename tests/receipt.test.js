'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { postTime, inferCreated, readRecord, repairRecord } = require('../lib/receipt');
const { submissionBaseline, verifyNote } = require('../lib/verify-publish');
const { resolveRuntime } = require('../lib/config');

const userId = 'a'.repeat(24), noteId = 'b'.repeat(24), title = '离线核验';
const startedAt = '2026-12-31T12:51:11.000Z', ts = '2026-12-31T12:51:45.000Z';
const old = { noteId:'c'.repeat(24), title:'之前的笔记' };
const card = { noteId, title, labels:['审核中'], lines:[title,'2026-12-31 20:51'] };
const target = { userId, title, startedAt, baseline:{ userId, cards:[old] } };
const verified = { noteId, userId, title, status:'reviewing', postTime:postTime(card, []), found:true };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-receipt-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  return resolveRuntime({ profile:path.join(dir,'profile'), env:{} });
}

test('管理页时间以明确时间字段或北京时间卡片为准', () => {
  assert.equal(verified.postTime.ms, Date.parse('2026-12-31T12:51:00Z'));
  const posted = Date.parse(startedAt);
  assert.equal(postTime(card, [{id:noteId, post_time:posted/1000}]).ms, posted);
  assert.equal(postTime({ ...card, lines:['刚刚'] }, []), null);
});

test('仅允许同账号、同一提交时间范围内出现的唯一新增笔记', () => {
  const now = Date.parse(ts);
  assert.equal(inferCreated([old, verified], target, now), noteId);
  for (const cards of [[verified], [old], [old,verified,verified], [old,{...verified,status:'unknown'}],
    [old,{...verified,title:'其他'}], [old,{...verified,postTime:null}]])
    assert.equal(inferCreated(cards,target,now), '');
  for (const patch of [{userId:noteId}, {baseline:null}, {baseline:{userId,cards:[verified]}},
    {startedAt:'2026-12-31T12:52:00Z'}])
    assert.equal(inferCreated([old,verified],{ ...target,...patch },now),'');
});

test('提交前后两次只读核验账号，缺 ID 时可恢复，账号变化不认领', async t => {
  const runtime = fixture(t);
  let cards = [old], loggedIn = userId, closed = 0;
  const browser = { newPage:async () => ({
    waitForResponse:async () => null, goto:async () => {}, waitForFunction:async () => {},
    waitForSelector:async () => {}, close:async () => { closed++; },
    evaluate:async fn => fn.name === 'pageIdentity' ? {userId:loggedIn} :
      cards.map(row => ({labels:[], ...row})),
  }) };
  const baseline = await submissionBaseline(browser,runtime,userId);
  assert.deepEqual(baseline,target.baseline);
  cards = [old,card];
  const args = { ...target,runtime,baseline };
  t.mock.method(Date, 'now', () => Date.parse(ts));
  const result = await verifyNote(browser,args);
  assert.equal(result.source,'manager_delta');
  assert.equal(result.noteId,noteId);
  assert.equal(result.status,'reviewing');
  loggedIn = noteId;
  assert.equal((await verifyNote(browser,args)).found,false);
  assert.equal(closed,3);
});

test('明确指定账号、提交时间、标题和 ID 才能补全回执，未确认时不改文件', t => {
  const runtime = fixture(t);
  const row = {mode:'create',profile:runtime.profile,submissionStatus:'accepted',ts,startedAt,
    title,userId,noteId:'',verificationStatus:'unknown'};
  const before = JSON.stringify(row)+'\n';
  fs.writeFileSync(runtime.recordFile,before);
  for (const patch of [{found:false},{userId:noteId},{title:'other'},{noteId:userId},
    {status:'unknown'},{postTime:null},{postTime:{ms:Date.parse(ts)+2000,precision:1000}}])
    assert.throws(() => repairRecord(runtime,ts,noteId,title,{...verified,...patch}));
  assert.equal(fs.readFileSync(runtime.recordFile,'utf8'),before);
  repairRecord(runtime,ts,noteId,title,verified);
  const updated = readRecord(runtime,ts,title,noteId).row;
  assert.equal(updated.noteId,noteId);
  assert.equal(updated.verificationStatus,'reviewing');
  assert.throws(() => readRecord(runtime,ts,title,userId));
  for (const text of [before+before, JSON.stringify({...row,userId:undefined}), JSON.stringify({...row,profile:'other'})]) {
    fs.writeFileSync(runtime.recordFile,text);
    assert.throws(() => readRecord(runtime,ts,title,noteId));
  }
});
