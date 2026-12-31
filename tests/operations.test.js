'use strict';
const {snapshotHealth}=require("../lib/report");
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {resolveRuntime} = require('../lib/config');
const {archive,rowsFor} = require('../scripts/archive');
const {command} = require('../lib/community-tools');
const {spawnSync} = require('node:child_process');

test('命名账号隔离浏览器、发布记录、删除凭证和时间序列',()=>{
  const runtime = account => resolveRuntime({env:{HOME:'/test',XHS_ACCOUNT:account}});
  for (const field of ['profile','stateDir','recordFile','pendingFile'])
    assert.notEqual(runtime('alpha')[field],runtime('beta')[field]);
  assert.equal(runtime('alpha').source.profile,'account');
  assert.throws(()=>runtime('../user'));
  assert.throws(()=>resolveRuntime({env:{XHS_ACCOUNT:'alpha',XHS_PROFILE:'/other'}}));
  assert.equal(resolveRuntime({env:{HOME:'/test'}}).recordFile,require('node:path').join('/test','.workbuddy','xhs-posts.jsonl'));
});

test('归档默认离线，写入核对采集时间、字段、回执，不重试',()=>{
  const rows=rowsFor({mode:'snapshot',fetchedAt:'t',notes:[{noteId:'a',title:'文',views:0,likes:null}]},'alpha');
  assert.equal(rows[0].观看,0);
  assert.equal(rows[0].点赞,null);
  const opts={write:true,'base-token':'example','table-id':'tblExample','snapshot-at':'t'};
  const fail=()=>assert.fail('不应调用飞书');
  assert.equal(archive(rows,{},'t',fail).dryRun,true);
  assert.throws(()=>archive(rows,opts,'other',fail),/核对/);
  assert.throws(()=>archive(rows,opts,'t',()=>({fields:[]})),/缺少/);
  let writes=0;
  const run=args=>{
    if(args[0]==='+field-list')return {fields:Object.keys(rows[0]).map(name=>({name,type:'text'}))};
    assert.equal(args[0],'+record-batch-create');
    writes++;
    return {record_id_list:['recA'],ignored_fields:writes===1?[]:['曝光']};
  };
  assert.equal(archive(rows,opts,'t',run).count,1);
  assert.throws(()=>archive(rows,opts,'t',run),/回执/);
  assert.equal(writes,2);
});

test('前台监测拒绝过短间隔，不会拉起浏览器',()=>{
  const result=spawnSync(process.execPath,['scripts/monitor.js','--every-minutes','1'],{encoding:'utf8'});
  assert.equal(result.status,1);
  assert.match(JSON.parse(result.stdout).error,/间隔/);
});

test('新增 MCP 工具只暴露指定操作，不提供飞书写入和前台轮询',()=>{
  assert.deepEqual(command('xhs_report',{mode:'weekly',offline:true}),['report.js',['weekly','--offline']]);
  assert.equal(command('xhs_track_author',{author:'abc'})[0],'track.js');
  assert.ok(command('xhs_collect_todos',{noteId:'a'.repeat(24)})[1].includes('--to-todos'));
  const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n';
  const r=spawnSync(process.execPath,['scripts/mcp-server.js'],{input,encoding:'utf8'});
  const names=JSON.parse(r.stdout).result.tools.map(t=>t.name);
  assert.equal(names.length,20);
  assert.ok(!names.some(n=>/archive|monitor/.test(n)));
});
test('快照健康区分到期、已观测和缺失',()=>{
  const publishedAt='2026-12-01T00:00:00Z',start=Date.parse(publishedAt);
  const snap=h=>({fetchedAt:new Date(start+h*3600000).toISOString(),notes:[{noteId:'a',publishedAt}],sample:{}});
  assert.equal(snapshotHealth([]).count,0);
  assert.deepEqual(snapshotHealth([snap(0)],start+3600000).windows[0].due,['a']);
  const r=snapshotHealth([snap(0),snap(24)],start+25*3600000);
  assert.equal(r.windows[0].missed,1);
  assert.equal(r.windows[1].observed,1);
  assert.equal(r.comparisons[0].comparable,1);
  assert.equal(r.comparisons[1].baseline,null);
});
test('MCP 仅查看队列，文案不解析为额外选项',()=>{
  assert.throws(()=>command('xhs_queue',{mode:'submit'}));
  assert.deepEqual(command('xhs_quality',{content:'--ocr'}),['quality.js',['--content=--ocr']]);
});
