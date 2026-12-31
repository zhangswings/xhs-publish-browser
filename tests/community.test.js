'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { command } = require('../lib/community-tools');
const { options, unread, selectItems } = require('../scripts/notifications');
const { verifyTarget } = require('../lib/comment-target');
const { locateTarget, parseArgs } = require('../scripts/reply-comments');
const id = 'a'.repeat(24), base = 'https://www.xiaohongshu.com/explore/';

test('未读检查独立运行，缺失不报零，清除未读需要显式同意', () => {
  assert.equal(options([]).mode, 'unread');
  assert.throws(() => options(['list']), /未读/);
  assert.throws(() => options(['unread','--mark-read']));
  assert.throws(() => options(['list','--mark-read','--tab','wrong']));
  assert.equal(options(['list','--mark-read','--tab','likes']).tab,'likes');
  assert.throws(() => unread({unread_count:0}));
  assert.equal(unread({unread_count:0,mentions:0,likes:0,connections:0}).hasUnread,false);
  assert.equal(unread({unread_count:1,mentions:1,likes:0,connections:0}).hasUnread,true);
});

test('通知列表过滤不可见内容，不输出访问令牌', () => {
  const r = selectItems({messageList:[
    {commentInfo:{illegalInfo:{illegalStatus:'REMOVED'}}},
    {id:'1',itemInfo:{type:'note_info',id,xsecToken:'secret'},commentInfo:{id:'2',content:'问'}},
    {id:'3'}]},1);
  assert.equal(r.filtered,1);
  assert.equal(r.items[0].noteId,id);
  assert.equal(r.hasMore,true);
  assert.ok(!JSON.stringify(r).includes('secret'));
});

test('评论读取与回复拒绝平台跳错笔记或跳出小红书', () => {
  assert.equal(verifyTarget('https://xhslink.com/o/xyz',base+id),id);
  assert.equal(verifyTarget(base+id,base.replace('explore','search_result')+id+'?a=1'),id);
  assert.throws(() => verifyTarget(base+id,base+'b'.repeat(24)));
  assert.throws(() => verifyTarget(base+id,'https://example.org/explore/'+id));
});

test('指定 ID 不存在不回退同名原文，重复 ID 也不点击', async t => {
  const el = {id:'comment-foo',querySelector:sel=>sel==='.author-wrapper'?
    {innerText:'同名',querySelector:()=>null}:{innerText:'同文'}};
  global.document = {querySelectorAll:sel=>sel==='.comment-item'?[el,el]:[]};
  t.after(()=>{delete global.document;});
  const page = { evaluate:(fn, args)=>fn(args) };
  const res = await locateTarget(page,{commentId:'no',author:'同名',expect:'同文'},'回复');
  assert.equal(res.status,'not_found');
  assert.equal((await locateTarget(page,{commentId:'foo'},'回复')).status,'ambiguous');
});

test('MCP 单条回复默认预览，回复正文不能变为发送参数', () => {
  const args = {noteId:id,commentId:'c1',content:'--send'};
  const parse = a => parseArgs(command('xhs_reply_comment',a)[1]);
  assert.equal(parse(args).content,'--send');
  assert.equal(parse(args).send,undefined);
  assert.throws(()=>command('xhs_reply_comment',{...args,send:true}),/expectUserId/);
  assert.throws(()=>command('xhs_reply_comment',{...args,send:true,expectUserId:'bad'}),/24/);
  assert.throws(()=>command('xhs_reply_comment',{...args,expectUserId:'bad'}),/24/);
  const sendParsed = parse({...args,send:true,expectUserId:id});
  assert.equal(sendParsed.send,true);
  assert.equal(sendParsed.expectUserId,id);
  assert.throws(()=>parse({...args,commentId:'comment-'}));
  assert.throws(()=>command('xhs_read_comments',{url:'https://example.org/'}));
});

test('MCP 暴露新工具，拒绝空定时和无授权的通知列表', () => {
  const calls = [['xhs_notifications',{markRead:false}],['xhs_reply_comment',{send:'true',url:'a',commentId:'c',content:'b'}],
    ['xhs_reply_comment',{send:true,noteId:id,commentId:'c1',content:'hi'}],
    ['xhs_publish_note',{schedule:''}],['xhs_publish_note',{editId:'  '}],['xhs_publish_note',{video:''}]];
  const input = [{jsonrpc:'2.0',id:1,method:'tools/list'},...calls.map(([name,args],i)=>({
    jsonrpc:'2.0',id:i+2,method:'tools/call',params:{name,arguments:args}}))].map(x=>JSON.stringify(x)).join('\n')+'\n';
  const proc = spawnSync(process.execPath,['scripts/mcp-server.js'],{input,encoding:'utf8'});
  const [list,...errors] = proc.stdout.trim().split('\n').map(JSON.parse).sort((a,b)=>a.id-b.id);
  for (const name of ['xhs_search','xhs_unread','xhs_notifications','xhs_read_comments','xhs_reply_comment'])
    assert.ok(list.result.tools.some(t=>t.name===name));
  assert.equal(errors.length,calls.length);
  assert.ok(errors.every(r=>r.result.isError));
});

test('通知分区只切换一次，按指定分区读取', async t => {
  const { readList } = require('../scripts/notifications');
  const selected = [];
  global.document = {querySelectorAll:()=>['评论和@','赞和收藏','新增关注'].map(innerText=>({innerText,getClientRects:()=>[{}],click:()=>selected.push(innerText)}))};
  global.getComputedStyle=()=>({visibility:'visible'});
  global.window = {__INITIAL_STATE__:{notification:{notificationMap:{likes:{hasMore:false,messageList:[{id:'only-like'}]}}}}};
  t.after(()=>{delete global.document;delete global.window;delete global.getComputedStyle;});
  const page = {goto:async()=>{},url:()=> 'https://www.xiaohongshu.com/notification/',
    waitForSelector:async()=>{},evaluate:async(fn,...args)=>fn(...args),
    waitForFunction:async(fn,opt,...args)=>{assert.equal(opt.polling,250);assert.ok(fn(...args));}};
  const r = await readList(page,{tab:'likes',limit:10});
  assert.deepEqual(selected,['赞和收藏']);
  assert.equal(r.items[0].id,'only-like');
});
