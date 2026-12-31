'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { time } = require('../lib/stats');
const { resolveRuntime } = require('../lib/config');
const { captureSnapshot, saveSnapshot, saveReport, loadHistory, buildReport } = require('../lib/report');

const start = Date.parse('2026-12-01T09:00:00+08:00');
const at = hours => time(start + hours * 3600000);
function note(noteId, views, title = '上海地铁次卡？') {
  return { noteId, views, title, publishedAt:at(0), coverClickPct:views === 0 ? null : 10,
    interactions:views > 10 ? 5 : null, newFans:0 };
}
function snapshot(h, notes = [note('a',4), note('b',0)]) {
  return { fetchedAt:at(h),timeZone:'Asia/Shanghai', account:{
    firstDay:'2026-12-01',lastDay:'2026-12-07',overview:{views:200,likes:3,netFans:5},
    daily:[{at:at(144),views:101,likes:0,netFans:-1},{at:at(120),views:99,likes:3,netFans:6}],
    warnings:['粉丝日线日期有差异'],
  },sample:{count:notes.length,total:notes.length,partial:false,publishedFrom:at(-720),publishedThrough:at(h)},
  warnings:[],notes };
}

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'xhs-report-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('快照依次采集账号和笔记，保留截断与缺失警告',async () => {
  const calls = [];
  const snap = snapshot(168);
  const result = await captureSnapshot({}, async (_,o) => {
    calls.push(o);
    return o.mode === 'account' ? snap.account : { ...snap.sample, notes:snap.notes, total:12, partial:true, warnings:['分页失败'] };
  });
  assert.deepEqual(calls,[{ mode:'account', days:7 },{mode:'notes',limit:100}]);
  assert.equal(result.sample.partial,true);
  assert.equal(result.warnings.length,3);
  assert.ok(buildReport([result],'snapshot').markdown.includes('2/12'));
});

test('日报按平台末日而非数组位置，周报直接取平台概览，缺失不补零',() => {
  const snap = snapshot(168);
  const day = buildReport([snap],'daily');
  assert.equal(day.period.firstDay,'2026-12-07');
  assert.equal(day.overview.views,101);
  assert.equal(day.overview.likes,0);
  assert.equal(day.changePct.views,2.02);
  assert.equal(day.changePct.impressions,null);
  assert.equal(day.sources,null);
  assert.equal(day.overview.saves,null);
  assert.equal(day.overview.netFans,-1);
  assert.equal(day.growth,null);
  assert.equal(buildReport([snap],'weekly').overview.views,200);
  snap.account.daily.shift();
  const missing = buildReport([snap],'daily');
  assert.equal(missing.overview.views,null);
  assert.match(missing.markdown,/日线缺失/);
});

test('仅按可比时点和相同 ID 对比，保留负修订值与未知',() => {
  const history = [
    snapshot(0,[note('a',5)]), snapshot(143,[note('a',20)]), snapshot(144,[note('a',15)]),
    snapshot(168,[note('a',10),note('b',100)]),
  ];
  const day = buildReport(history,'daily');
  assert.equal(day.growth.hours,24);
  assert.equal(day.growth.count,1);
  assert.equal(day.growth.rows[0].views,-5);
  assert.equal(day.growth.rows[0].interactions,null);
  assert.equal(buildReport(history,'weekly').growth.rows[0].views,5);
  assert.equal(buildReport([snapshot(140),snapshot(168)],'daily').growth,null);
});

test('同龄比较每篇只保留最接近时点的样本，不补造错过的时点',() => {
  const history = [snapshot(0.8,[note('a',1)]),snapshot(1.05,[note('a',2)]),snapshot(27),snapshot(168)];
  const [h,d,w] = buildReport(history,'weekly').milestones;
  assert.equal(h.count,1);
  assert.equal(h.rows[0].ageHours,1.05);
  assert.equal(h.rows[0].views,2);
  assert.equal(d.count,0);
  assert.equal(d.medianViews,null);
  assert.equal(w.medianViews,2);
});

test('标题分组按篇去重，封面点击中位数只含有效值，首发时间按北京时间',() => {
  const snap = snapshot(168,[note('a',10,'地铁 地铁？'),note('b',0,'地铁 2'),note('c',12,'图书')]);
  const {patterns} = buildReport([snap],'weekly');
  assert.equal(patterns.topics.find(x=>x.label==='地铁').count,2);
  assert.equal(patterns.titleFeatures.find(x=>x.label==='含问号').count,1);
  assert.equal(patterns.medianCoverClickPct,10);
  assert.equal(patterns.clickCount,2);
  assert.equal(patterns.hours[0].label,'09时');
  assert.equal(patterns.top[0].noteId,'c');
});

test('同分钟重采只留末次，跨分钟保留，报告按平台末日落盘',t => {
  const dir = temp(t);
  assert.throws(()=>buildReport(loadHistory(dir),'weekly'), /没有历史快照/);
  saveSnapshot(dir,snapshot(144));
  saveSnapshot(dir,snapshot(168));
  saveSnapshot(dir,snapshot(168.01,[note('a',9)]));
  const history = loadHistory(dir);
  assert.equal(history.length,2);
  assert.equal(history.at(-1).notes.length,1);
  const r = buildReport(history,'daily');
  const file = saveReport(dir,r);
  assert.equal(path.basename(file),'daily-2026-12-07.md');
  assert.equal(fs.readFileSync(file,'utf8'),r.markdown);
});

test('离线命令仅使用指定 profile 的历史，stdout 是单一 JSON',t => {
  const dir = temp(t);
  const profile = path.join(dir,'demo');
  const env = {...process.env, XHS_ACCOUNT:'', XHS_PORT:'1'};
  const cli = (...args) => spawnSync(process.execPath,[path.join(__dirname,'../scripts/report.js'),...args,'--profile',profile],
    {encoding:'utf8',env});
  assert.equal(JSON.parse(cli('daily','--offline').stdout).ok,false);
  assert.equal(JSON.parse(cli('snapshot','--offline').stdout).ok,false);
  saveSnapshot(resolveRuntime({profile,env}).stateDir,snapshot(168));
  const run = cli('weekly','--offline');
  assert.equal(run.status,0,run.stdout);
  const data = JSON.parse(run.stdout);
  assert.equal(fs.readFileSync(data.reportPath,'utf8'),data.markdown);
});

test('没有首发时间不能把两个未知值当作同一首发时间',()=>{
  const n = {...note('a',10),publishedAt:null};
  const r = buildReport([snapshot(144,[n]),snapshot(168,[n])],'daily');
  assert.equal(r.growth.count,0);
});
