'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { profile, profileCards, collectAuthor, trackAuthor, importComments, todos } = require('../lib/tracking');
const { normalizeCard } = require('../lib/search');

const authorId = 'a'.repeat(24), noteId = 'b'.repeat(24), second = 'c'.repeat(24);
function folder(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-track-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  return tmp;
}
const comment = { id: 'one', text: '票价多少？', author: '甲', likes: '4' };
const input = { meta: { noteId, title: '票价' }, threads: [comment] };

test('作者 URL 只保留访问必需参数，拒绝外站和错路径', () => {
  const url = 'https://www.xiaohongshu.com/user/profile/' + authorId;
  assert.equal(profile(authorId).url, url);
  assert.equal(profile(url + '/?xsec_token=abc&tab=fav&other=1').url, url + '?xsec_token=abc');
  for (const v of [url.replace('www.', 'www.fake.'), url.replace('https:', 'http:'), url + '/notes', '短ID'])
    assert.throws(() => profile(v), /主页/);
});

test('作者页只认指定笔记分区和对应作者，不带令牌', async () => {
  const feed = { id:noteId, xsecToken:'secret', noteCard:{user:{userId:authorId},interactInfo:{likedCount:'0'}} };
  const user = {activeTab:{value:{index:0,query:'note'}},notes:{_value:[[feed, feed], [{id:second}]]}};
  const ctx = {window:{__INITIAL_STATE__:{user}},document:{querySelector:()=>null},
    location:new URL(profile(authorId).url)};
  const page = {goto:async()=>{},evaluate:async fn=>vm.runInNewContext('('+fn.toString()+')("'+authorId+'")',ctx)};
  const run = () => collectAuthor(page,profile(authorId),1);
  const notes = await run();
  assert.equal(notes[0].likes,0);
  assert.ok(!JSON.stringify(notes).includes('secret'));
  feed.noteCard.user.userId = second;
  await assert.rejects(run(),/作者/);
  user.activeTab.value.query = 'fav';
  await assert.rejects(run(),/分区/);
  ctx.location = new URL(profile(second).url);
  await assert.rejects(run(),/主页/);
});

test('基线不报新增，隔次再见仍按最后一次观测求差，不把缺失算作零', t => {
  const dir = folder(t);
  const row = normalizeCard({id:noteId,likedCount:'1万',sharedCount:'1'});
  const first = trackAuthor(dir,authorId,[row],2,'t1');
  assert.equal(first.baseline,true);
  assert.deepEqual(first.newlySeen,[]);
  assert.equal(first.partial,true);
  const next = trackAuthor(dir,authorId,[normalizeCard({id:second})],1,'t2');
  assert.deepEqual(next.newlySeen,[second]);
  const again = trackAuthor(dir,authorId,[normalizeCard({id:noteId,likedCount:'9999',commentCount:'99'})],1,'t3');
  assert.deepEqual(again.newlySeen,[]);
  assert.equal(again.notes[0].delta.likes,-1);
  assert.equal(again.notes[0].delta.comments,null);
  assert.equal(again.notes[0].previousAt,'t1');
  assert.deepEqual(again.notes[0].previousApproximate,['likes']);
  assert.equal(trackAuthor(dir,second,[row],1).baseline,true);
});

test('评论按笔记及评论 ID 去重，复查保留处理状态、未出现的评论和历史作者回复', t => {
  const dir = folder(t);
  const first = importComments(dir,{meta:input.meta,threads:[comment,comment,{...comment,id:'owner',isAuthor:true},{...comment,id:''}]});
  assert.equal(first.added,1);
  assert.equal(first.skipped,3);
  importComments(dir,{...input,meta:{noteId:second}});
  assert.equal(todos(dir,{}).count,2);
  const replies = [{isAuthor:true,text:'已回复'}];
  const reviewed = importComments(dir,{...input,threads:[{...comment,replies}]});
  assert.equal(reviewed.movedToReview,1);
  importComments(dir,input);
  assert.equal(todos(dir,{status:'review'}).items[0].authorReplySeen,true);
  todos(dir,{noteId,commentId:comment.id,status:'done'},true);
  importComments(dir,{...input,threads:[{...comment,replies}]});
  assert.equal(todos(dir,{}).count,1);
  assert.equal(todos(dir,{status:'done',noteId}).count,1);
  assert.equal(todos(dir,{status:'all'}).count,2);
  assert.throws(()=>todos(dir,{noteId,commentId:'missing',status:'done'},true),/匹配/);
  assert.throws(()=>importComments(dir,{...input,meta:{noteId,url:'https://www.xiaohongshu.com/explore/'+second}}),/指定笔记/);
});

test('CLI 离线导入和状态变更按 profile 隔离，无需连接 Chrome', t => {
  const tmp = folder(t), file = path.join(tmp,'sample.json');
  fs.writeFileSync(file,JSON.stringify(input));
  const invoke = (slot,...args) => {
    const run = spawnSync(process.execPath,[path.join(__dirname,'../scripts/track.js'),...args,
      '--profile',path.join(tmp,slot)],{encoding:'utf8',env:{...process.env,XHS_ACCOUNT:''}});
    return JSON.parse(run.stdout);
  };
  assert.equal(invoke('a','import','--file',file).added,1);
  assert.equal(invoke('b','todos').count,0);
  assert.equal(invoke('a','set','--note-id',noteId,'--comment-id',comment.id,'--status','review').item.status,'review');
  assert.equal(invoke('a','todos','--status','review').count,1);
  assert.equal(invoke('a','todos','--status','send').ok,false);
  assert.equal(invoke('a','author','--author',authorId,'--limit','0').ok,false);
});
