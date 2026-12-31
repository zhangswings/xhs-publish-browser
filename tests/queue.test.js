'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const queue=require('../lib/queue');
const {resolveRuntime}=require('../lib/config');
const input={title:'测试',content:'仅用于本地离线测试的正文',images:['docs/assets/social-preview.png']};
const {checkIdentity,lastIdentity,bindIdentity}=require('../lib/identity');
const login=(rt,userId,expectedId)=>checkIdentity({evaluate:async()=>({userId,nickname:'测试'})},rt,{required:true,expectedId});
const userId='a'.repeat(24);
const preview=async args=>{
  assert.ok(!args.includes('--publish'));
  return {ok:true,identity:{userId}};
};
async function setup(t){
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'queue-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const rt=resolveRuntime({profile:path.join(root,'profile')},{});
  await login(rt,userId);
  const {id}=await queue.save(rt,input,'.');
  return {rt,id};
}
test('版本保留，重复素材文案、外部链接、夹带提交参数被拒绝',async t=>{
  const {rt,id}=await setup(t);
  await assert.rejects(queue.save(rt,input,'.'),/已在队列/);
  assert.throws(()=>queue.normalize({...input,publish:true},'.'));
  assert.throws(()=>queue.normalize({...input,images:['https://example.org/a']},'.'));
  await queue.run(rt,id,'preview',null,preview);
  await queue.save(rt,{...input,title:'修订'},'.',id);
  assert.equal(queue.show(rt,id,1).draft.title,input.title);
  assert.equal(queue.show(rt,id).draft.title,'修订');
  await assert.rejects(queue.run(rt,id,'submit',1,preview),/预览/);
});
test('只提交已核对版本，离线检查不重置预览，提交未决不重发',async t=>{
  const {rt,id}=await setup(t);
  await queue.run(rt,id,'preview',null,preview);
  assert.equal((await queue.run(rt,id,'check')).item.status,'previewed');
  await assert.rejects(queue.run(rt,id,'submit',2,preview),/版本号/);
  const r=await queue.run(rt,id,'submit',1,async(args,expected)=>{
    assert.equal(expected,userId);
    assert.ok(args.includes('--publish'));
    return {submissionStatus:'unknown'};
  });
  assert.equal(r.item.status,'unknown');
  await assert.rejects(queue.run(rt,id,'submit',1,preview),/未决/);
});
test('提交前检测媒体副本被改动',async t=>{
  const {rt,id}=await setup(t);
  await queue.run(rt,id,'preview',null,preview);
  fs.appendFileSync(queue.show(rt,id).draft.images[0],'changed');
  await assert.rejects(queue.run(rt,id,'submit',1,preview),/变化/);
});
test('定时按钮缺失、自检失败和审核拒绝均不报成功',async t=>{
  const {rt,id}=await setup(t);
  const bad=await queue.run(rt,id,'online',null,async()=>({ok:true,identity:{userId},settingsReadback:{scheduleButtonReady:false}}));
  assert.equal(bad.ok,false);
  for(const [expected,result] of [['blocked',{stage:'selfcheck',published:false}],['rejected',{published:true,verification:{status:'rejected'}}]]){
    await queue.run(rt,id,'preview',null,preview);
    const r=await queue.run(rt,id,'submit',1,async()=>result);
    assert.equal(r.item.status,expected);
    assert.equal(r.ok,false);
  }
});
test('并行提交同一版本只调用一次执行器',async t=>{
  const {rt,id}=await setup(t);
  await queue.run(rt,id,'preview',null,preview);
  assert.equal(queue.assets(rt)[0].available,true);
  let calls=0;
  const submit=()=>queue.run(rt,id,'submit',1,async()=>{calls++;return {published:true};});
  const results=await Promise.allSettled([submit(),submit()]);
  assert.equal(calls,1);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
});

const noteId='b'.repeat(24);
const card={noteId,title:input.title,labels:['已发布']};
function manager(cards,login=userId) {
  return async()=>({
    newPage:async()=>({
      goto:async url=>assert.match(url,/\/new\/note-manager$/),
      waitForResponse:async()=>null,
      waitForSelector:async()=>{},
      evaluate:async fn=>fn.name==='pageIdentity'?{userId:login}:structuredClone(cards),
      close:async()=>{},
    }),
    disconnect:async()=>{},
  });
}
test('队列按精确 ID、标题和账号核验，未知结果或账号不符保留原状态',async t=>{
  const {rt,id}=await setup(t);
  await queue.run(rt,id,'preview',null,preview);
  const {item}=await queue.run(rt,id,'submit',1,async()=>({submissionStatus:'unknown',noteId,error:'未决'}));
  for(const cards of [[{...card,noteId:'c'.repeat(24)}],[card,card],[{...card,title:'同名疑似'}],[{...card,labels:[]}]]){
    const r=await queue.refresh(rt,id,1,manager(cards));
    assert.equal(r.ok,false);
    assert.deepEqual(queue.show(rt,id).item,item);
  }
  await assert.rejects(queue.refresh(rt,id,1,manager([card],'d'.repeat(24))),/不一致/);
  assert.deepEqual(queue.show(rt,id).item,item);
  for(const [label,status] of [['定时待发布','scheduled'],['审核中','reviewing'],['未通过','rejected'],['已发布','published']]){
    const r=await queue.refresh(rt,id,1,manager([{...card,labels:[label]}]));
    assert.equal(r.ok,status!=='rejected');
    assert.equal(queue.show(rt,id).item.status,status);
    assert.ok(r.item.verifiedAt);
    assert.equal(r.item.error,'');
    await assert.rejects(queue.run(rt,id,'submit',1,preview),/未决/);
  }
});
test('未提交、无 ID 或查询批次错误时不连接浏览器',async t=>{
  const {rt,id}=await setup(t);
  const never=()=>assert.fail('不应连接浏览器');
  await assert.rejects(queue.refresh(rt,id,1,never),/提交/);
  await queue.run(rt,id,'preview',null,preview);
  await queue.run(rt,id,'submit',1,async()=>({published:true,noteCandidates:[card]}));
  await assert.rejects(queue.refresh(rt,id,1,never),/笔记 ID/);
  const next=await queue.save(rt,{...input,title:'另一个标题'},'.');
  await queue.run(rt,next.id,'preview',null,preview);
  await queue.run(rt,next.id,'submit',1,async()=>({published:true,noteId}));
  await assert.rejects(queue.refresh(rt,next.id,11,never),/批次/);
});

test('同一 profile 的最近账号可更新，核对失败不覆盖最近记录，旧草稿不能换号预览或提交',async t=>{
  const {rt,id}=await setup(t);
  const next='e'.repeat(24);
  await queue.run(rt,id,'preview');
  await assert.rejects(login(rt,next,userId),/不一致/);
  assert.equal(lastIdentity(rt).userId,userId);
  await login(rt,next);
  assert.equal(lastIdentity(rt).userId,next);
  assert.equal(queue.list(rt).length,0);
  assert.deepEqual(queue.assets(rt),[]);
  const never=()=>assert.fail('不能用新账号上传旧草稿');
  for (const action of ['online','preview','submit'])
    await assert.rejects(queue.run(rt,id,action,1,never),/其他账号/);
  await assert.rejects(queue.save(rt,input,'.',id),/其他账号/);
  await login(rt,userId);
  await queue.run(rt,id,'online',undefined,async(args,expected)=>{
    assert.equal(expected,userId);
    return preview(args);
  });
  bindIdentity(rt,{userId},userId);
  await assert.rejects(login(rt,next),/不一致/);
  assert.equal(lastIdentity(rt).userId,userId);
});

test('未登录可离线审稿，首次核验后本地确认版本只执行一次线上上传',async t=>{
  const {rt}=await setup(t);
  const empty=resolveRuntime({profile:path.join(rt.dataDir,'offline'),env:{}});
  assert.equal(lastIdentity(empty),null);
  const content='第一行\n第二行 <script>alert(1)</script>';
  const {id}=await queue.save(empty,{...input,content},'.');
  const never=()=>assert.fail('不得上传');
  const first=await queue.run(empty,id,'preview',undefined,never);
  assert.ok(first.offline&&first.needIdentity);
  assert.equal(first.draft.content,content);
  assert.match(fs.readFileSync(first.file,'utf8'),/第一行\n第二行 &lt;script&gt;/);
  await assert.rejects(queue.run(empty,id,'submit',1,never),/预览/);
  await login(empty,userId);
  const local=await queue.run(empty,id,'preview',undefined,never);
  assert.equal(local.item.userId,userId);
  let uploads=0;
  const submitted=await queue.run(empty,id,'submit',1,async(args,expected)=>{
    assert.equal(expected,userId);
    assert.ok(args.includes('--publish'));
    uploads++;
    return {published:true,noteId};
  });
  assert.equal(submitted.item.status,'accepted');
  assert.equal(uploads,1);
});

test('命令行默认生成离线 HTML 预览，不连接浏览器',async t=>{
  const {rt,id}=await setup(t);
  const {spawnSync}=require('node:child_process');
  const result=spawnSync(process.execPath,['scripts/queue.js','preview','--id',id,'--profile',rt.profile],
    {encoding:'utf8',env:{...process.env,XHS_ACCOUNT:'',XHS_PROFILE:''}});
  assert.equal(result.status,0,result.stdout+result.stderr);
  const json=JSON.parse(result.stdout);
  assert.ok(json.offline);
  assert.equal(json.item.status,'previewed');
  assert.match(fs.readFileSync(json.file,'utf8'),/1\/social-preview.png/);
});

test('编辑页重建与提交分开，未决状态禁止重新上传',async t=>{
  const {rt,id}=await setup(t);
  await queue.run(rt,id,'restart',null,async(args,expected)=>{
    assert.equal(expected,userId);
    assert.ok(args.includes('--restart-editor'));
    return preview(args);
  });
  await queue.run(rt,id,'submit',1,async args=>{
    assert.ok(!args.includes('--restart-editor'));
    return {submissionStatus:'unknown'};
  });
  await assert.rejects(queue.run(rt,id,'restart',null,()=>assert.fail('不得上传')),/未决/);
});

test('地点及地址提示随已确认版本传递，拒绝孤立提示',async t=>{
  const {rt,id}=await setup(t);
  assert.throws(()=>queue.normalize({...input,locationHint:'东门'},'.'));
  const item=await queue.save(rt,{...input,location:'图书馆',locationHint:'东门'},'.',id);
  const local=await queue.run(rt,id,'preview');
  assert.match(fs.readFileSync(local.file,'utf8'),/图书馆 · 东门/);
  await queue.run(rt,id,'submit',item.revision,async args=>{
    assert.equal(args[args.indexOf('--location')+1],'图书馆');
    assert.equal(args[args.indexOf('--location-hint')+1],'东门');
    return {published:true};
  });
});
