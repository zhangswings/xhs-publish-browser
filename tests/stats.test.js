'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { summarize, noteStats, accountStats, collect } = require('../lib/stats');
const id = 'a'.repeat(24), other = 'b'.repeat(24);
const row = { id, read_count:20, like_count:1, fav_count:1, comment_count:0, share_count:2, coverClickRate:0.115 };

test('汇总按 ID 去重，缺失值不计零，点击率从小数转百分数', () => {
  const r = summarize([row,row,{id:other,read_count:0,imp_count:-1}],3);
  assert.equal(r.count,2);
  assert.equal(r.partial,true);
  assert.equal(r.totals.views,20);
  assert.equal(r.medianViews,10);
  assert.equal(r.topViewSharePct,100);
  assert.equal(r.notes[0].coverClickPct,11.5);
  assert.equal(r.notes[0].interactionsPer100Views,20);
  assert.equal(r.notes[1].interactionsPer100Views,null);
  assert.equal(r.coverage.interactions,1);
  assert.equal(r.totals.impressions,null);
  assert.equal(r.coverage.comments,1);
  assert.equal(summarize([],0).partial,false);
  assert.throws(() => summarize([{id}],1));
});

test('账号周期、负净涨粉、负环比和日期排序', () => {
  const d = { begin_time:1000,end_time:2000,view_count:4,net_rise_fans_count:-1,
    view_count_rate_display:true,view_count_rate:-10, like_count_rate:30,
    view_list:[{date:2000,count:4},{date:1000,count:0}] };
  const result = accountStats({thirty:d},30);
  assert.equal(result.overview.netFans,-1);
  assert.deepEqual(result.changePct,{ views:-10 });
  assert.equal(result.daily[0].views,0);
  assert.throws(() => accountStats({thirty:d},7));
});

test('单篇详情严格核对 ID，保留平台百分数与不可用状态', () => {
  const d = {note_info:{id},view_count:80,impl_count:-1,cover_click_rate:12};
  assert.throws(() => noteStats(d,other));
  const r = noteStats(d,id,{no_data:true});
  assert.equal(r.core.impressions,null);
  assert.equal(r.core.coverClickPct,12);
  assert.equal(r.sources,null);
});

test('翻页仅接受同源、同范围、对应页号的看板数据；页面异常标注不完整', async () => {
  let n = 0;
  const page = {
    goto:async () => {}, url:() => 'https://creator.xiaohongshu.com/statistics/data-analysis',
    waitForFunction:async () => {}, evaluate:async () => {},
    waitForResponse:async match => {
      n++;
      const url = 'https://creator.xiaohongshu.com/api/galaxy/creator/datacenter/note/analyze/list?post_begin_time=1000&post_end_time=2000&page_num=' + n;
      const r = {url:() => url,ok:() => true,json:async () => ({code:0,data:{total:2,note_infos:[{...row,id:n===1?id:other}]}})};
      if (!match(r) || match({url:() => url.replace('creator.','fake.')})) throw new Error('响应匹配错误');
      return r;
    },
  };
  const opts = {mode:'notes',limit:20};
  assert.equal((await collect(page,opts)).count,2);
  n=0;
  page.evaluate = async () => { throw new Error('missing'); };
  const partial = await collect(page,opts);
  assert.equal(partial.partial,true);
  assert.match(partial.warnings[0],/missing/);
});

test('统计命令在连接前拒绝非法范围、参数混用与错误 ID', () => {
  for (const args of [['notes','--limit','0'],['account','--days','12'],['note','--note-id','abc'],['notes','--days','7']]) {
    const r = spawnSync(process.execPath,['scripts/stats.js',...args],{encoding:'utf8'});
    assert.equal(r.status,1);
    assert.match(JSON.parse(r.stdout).error,/用法/);
  }
});

test('北京时间按看板自然日输出，列表更新时间与统计时点区分', () => {
  const d = {begin_time:1797004800000,end_time:1797523200000,view_count:1};
  const stats = accountStats({seven:d},7);
  assert.equal(stats.firstDay,'2026-12-12');
  assert.equal(stats.lastDay,'2026-12-18');
  assert.equal(summarize([{...row,update_time:d.begin_time}],1).notes[0].noteUpdatedAt,'2026-12-12T00:00:00.000+08:00');
});

test('MCP 禁止无效端口回退默认浏览器', () => {
  const input = JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'xhs_stats',arguments:{mode:'notes',port:0}}});
  const r = spawnSync(process.execPath,['scripts/mcp-server.js'],{input:input+'\n',encoding:'utf8'});
  assert.match(JSON.parse(r.stdout).result.content[0].text,/65535/);
});

test('账号观看来源与粉丝趋势独立使用请求周期，按日期合并且缺项不补零', () => {
  const begin = 1797004800000, end = 1797523200000;
  const d = {begin_time:begin,end_time:end,view_count:12};
  const source = {seven:[{title:'搜索',value:9}], thirty:[{title:'搜索',value:20},{title:'推荐',value:0}],
    thirty_begin_time:begin,thirty_end_time:end};
  const fans = {seven:{fans_count:1},thirty:{fans_count:10, rise_fans_count:0, leave_fans_count:-1,
    fans_list:[{date:end,count:10},{date:begin,count:11}], leave_fans_list:[{date:end,count:1}]}};
  const result = accountStats({thirty:d},30,source,fans);
  assert.deepEqual(result.sources,[{name:'搜索',pct:20},{name:'推荐',pct:0}]);
  assert.equal(result.sourcesFirstDay,'2026-12-12');
  assert.equal(result.sourcesLastDay,'2026-12-18');
  assert.deepEqual(result.fans.overview,{total:10,newFans:0,lostFans:null});
  assert.equal(result.fans.firstDay,null);
  assert.deepEqual(result.fans.daily,[
    {at:'2026-12-12T00:00:00.000+08:00',total:11},
    {at:'2026-12-18T00:00:00.000+08:00',total:10,lostFans:1},
  ]);
  const missing = accountStats({seven:d},7,{thirty:source.thirty},{thirty:fans.thirty});
  assert.equal(missing.fans,null);
  assert.equal(missing.sources,null);
  assert.equal(missing.warnings.length,2);
});

test('单篇按独立来源和画像返回更新时间，低样本提示与无数据不会被误读', () => {
  const d = {note_info:{id},view_count:20};
  const source = {source:[{title:'推荐',value:92,value_with_double:92.2}]};
  const details = {gender:[{title:'女性',value:62}],age:[],city:[{title:'上海',value:11}],
    interest:[{title:'生活记录',value:-1}],last_update_time:1797523200000};
  const result = noteStats(d,id,source,details);
  assert.deepEqual(result.sources,[{name:'推荐',pct:92.2}]);
  assert.deepEqual(result.audience,{gender:[{name:'女性',pct:62}],age:null,city:[{name:'上海',pct:11}],interest:null});
  assert.equal(result.audienceUpdatedAt,'2026-12-18T00:00:00.000+08:00');
  const missing = noteStats(d,id,source,{...details,no_data:true,no_data_tip_msg:'数据不足'});
  assert.equal(missing.audience,null);
  assert.equal(missing.audienceTip,'数据不足');
  assert.equal(missing.core.views,20);
});

function statsPage(payloads) {
  let url = '';
  return {
    url:() => url, goto:async target => { url = target; },
    waitForResponse:async match => {
      for (const [path,data] of Object.entries(payloads)) {
        const r = {url:() => 'https://creator.xiaohongshu.com/api/galaxy/' + path,
          ok:() => true,json:async () => ({code:0,data})};
        if (match(r)) return r;
      }
      throw new Error('没有匹配的响应');
    },
  };
}

test('账号统计另读粉丝页，无法访问时保留核心数据和账号来源', async () => {
  const page = statsPage({
    'v2/creator/datacenter/account/base':{seven:{begin_time:1000,end_time:2000,view_count:100}},
    'v2/creator/datacenter/audience/source/account':{seven:[{title:'搜索',value:8}]},
    'creator/data/fans/overall_new':{seven:{fans_count:6}},
  });
  const result = await collect(page,{mode:'account',days:7});
  assert.equal(result.fans.overview.total,6);
  assert.ok(page.url().endsWith('/statistics/fans-data'));
  const goto = page.goto;
  page.goto = async url => {
    if (url.endsWith('/fans-data')) throw new Error('粉丝看板不可用');
    await goto(url);
  };
  const partial = await collect(page,{mode:'account',days:7});
  assert.equal(partial.fans,null);
  assert.equal(partial.overview.views,100);
  assert.equal(partial.sources[0].pct,8);
});

test('独立校验来源与受众画像响应的笔记 ID，不采纳其他笔记数据', async () => {
  const page = statsPage({
    ['creator/datacenter/note/base?note_id='+id]:{note_info:{id},view_count:5},
    ['creator/datacenter/note/audience/source?note_id='+other]:{source:[{title:'搜索',value:80}]},
    ['creator/datacenter/note/audience/source/detail?note_id='+other]:{city:[{title:'广州',value:60}]},
    ['creator/datacenter/note/audience/source/detail?note_id='+id]:{city:[{title:'上海',value:10}]},
  });
  const result = await collect(page,{mode:'note',noteId:id});
  assert.equal(result.sources,null);
  assert.deepEqual(result.audience.city,[{name:'上海',pct:10}]);
});

test('粉丝日线可能滞后，实际覆盖日期、概览和账号周期分别返回', () => {
  const begin = 1797004800000, end = 1797523200000, day = 86400000;
  const result = accountStats({seven:{begin_time:begin,end_time:end,view_count:12}},7,null,
    {seven:{fans_count:7,fans_list:[{date:begin-day,count:4},{date:end-day,count:6}]}});
  assert.equal(result.fans.firstDay,null);
  assert.equal(result.fans.dailyFirstDay,'2026-12-11');
  assert.equal(result.fans.dailyLastDay,'2026-12-17');
  assert.equal(result.firstDay,'2026-12-12');
  assert.equal(result.lastDay,'2026-12-18');
  assert.equal(result.fans.overview.total,7);
  assert.equal(result.fans.daily.at(-1).total,6);
  assert.ok(result.warnings.some(w => w.includes('覆盖日期')));
});
