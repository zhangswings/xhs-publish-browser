'use strict';

const { ORIGIN, isCreatorPageUrl } = require('./session');
const { checkIdentity } = require('./identity');
const { newBackgroundPage } = require('./cdp');
const root = '/api/galaxy/creator/datacenter/';
const paths = {
  account: '/api/galaxy/v2/creator/datacenter/account/base',
  accountSources: '/api/galaxy/v2/creator/datacenter/audience/source/account',
  fans: '/api/galaxy/creator/data/fans/overall_new',
  audience: root + 'note/audience/source/detail',
  notes: root + 'note/analyze/list', note: root + 'note/base',
  sources: root + 'note/audience/source',
};
const count = n => Number.isFinite(n) && n >= 0 ? n : null;
const time = ms => Number.isFinite(ms) && ms > 0 ? new Date(ms + 8 * 3600000).toISOString().replace('Z', '+08:00') : null;
const fields = { impressions:'impl_count', views:'view_count', likes:'like_count',
  comments:'comment_count', saves:'collect_count', shares:'share_count', newFans:'rise_fans_count' };

function metrics(data, names) {
  return Object.fromEntries(Object.entries(names).map(([key, field]) => [key, count(data[field])]));
}

function trend(data, account) {
  return series(data, { impressions: account ? 'impl_count' : 'imp', views:'view', likes:'like',
    comments:'comment', saves:'collect', shares:'share', [account ? 'netFans' : 'newFans']:account ? 'net_rise_fans_count' : 'rise_fans' });
}

function series(data, names) {
  const rows = new Map();
  for (const [key, field] of Object.entries(names)) {
    const points = data?.[field + '_list'];
    if (!Array.isArray(points)) continue;
    for (const point of points) {
      const at = time(point?.date);
      if (!at) continue;
      if (!rows.has(at)) rows.set(at, { at });
      rows.get(at)[key] = key === 'netFans' && Number.isFinite(point.count) ? point.count : count(point.count);
    }
  }
  return [...rows.values()].sort((a,b) => a.at.localeCompare(b.at));
}

// 保留看板百分数与缺失值，榜单可能只展示部分来源或城市，不重新归一化。
function shares(items) {
  if (!Array.isArray(items)) return null;
  const rows = items.filter(item => typeof item?.title === 'string' && item.title.trim()).map(item => {
    const value = count(item.value_with_double ?? item.value);
    return { name:item.title, pct:value <= 100 ? value : null };
  });
  return rows.some(row => row.pct !== null) ? rows : null;
}

function fanStats(d) {
  if (!d || d.no_data) return null;
  const overview = metrics(d,{ total:'fans_count', newFans:'rise_fans_count', lostFans:'leave_fans_count' });
  const daily = series(d,{ total:'fans', newFans:'rise_fans', lostFans:'leave_fans' });
  if (!daily.length && Object.values(overview).every(v => v === null)) return null;
  return { firstDay:time(d.begin_time)?.slice(0,10) ?? null, lastDay:time(d.end_time)?.slice(0,10) ?? null,
    dailyFirstDay:daily[0]?.at.slice(0,10) ?? null, dailyLastDay:daily.at(-1)?.at.slice(0,10) ?? null,
    overview, daily };
}

function accountStats(data, days, source, fanData) {
  const period = days === 7 ? 'seven' : 'thirty';
  const d = data[period];
  if (!time(d?.begin_time) || !time(d.end_time) || d.end_time < d.begin_time || count(d.view_count) === null)
    throw new Error('账号统计周期或观看数据不可用');
  const names = { ...fields, coverClickPct:'cover_click_rate', avgSeconds:'avg_view_time',
    visitors:'home_view_count', published:'publish_note_num', lostFans:'loss_fans_count' };
  const overview = metrics(d, names);
  overview.netFans = Number.isFinite(d.net_rise_fans_count) ? d.net_rise_fans_count : null;
  const changePct = {};
  for (const [name, field] of Object.entries({ ...names, netFans:'net_rise_fans_count' })) {
    const key = name === 'coverClickPct' ? 'cover_click_cycle_rate' : field + '_rate';
    if (d[key + '_display'] === true && Number.isFinite(d[key])) changePct[name] = d[key];
  }
  const firstDay = time(d.begin_time).slice(0,10), lastDay = time(d.end_time).slice(0,10);
  const sources = source?.no_data ? null : shares(source?.[period]);
  const fans = fanStats(fanData?.[period]);
  const warnings = [];
  if (!sources) warnings.push('本周期账号观看来源不可用');
  if (!fans) warnings.push('本周期粉丝数据不可用');
  else if (!fans.daily.length) warnings.push('粉丝日趋势不可用');
  else if (fans.dailyFirstDay !== firstDay || fans.dailyLastDay !== lastDay)
    warnings.push('粉丝日趋势覆盖日期与账号概览不同，请按各自日期解读');
  return { days, firstDay, lastDay, overview, changePct, daily:trend(d,true),
    sources, sourcesFirstDay:time(source?.[period + '_begin_time'])?.slice(0,10) ?? null,
    sourcesLastDay:time(source?.[period + '_end_time'])?.slice(0,10) ?? null, fans, warnings };
}

function noteStats(data, id, source, details) {
  const info = data.note_info;
  if (!id || info?.id !== id) throw new Error('详情返回的笔记 ID 不匹配');
  const core = metrics(data, { ...fields, coverClickPct:'cover_click_rate', avgSeconds:'view_time_avg',
    completionPct:'full_view_rate', exit2sPct:'exit_view2s_rate', platformInteractionPct:'interaction_rate' });
  if (Object.values(core).every(v => v === null)) throw new Error('单篇核心数据不可用');
  const sources = source?.no_data ? null : shares(source?.source);
  const groups = Object.fromEntries(['gender','age','city','interest'].map(key => [key, shares(details?.[key])]));
  const audience = !details?.no_data && Object.values(groups).some(Boolean) ? groups : null;
  const warnings = [];
  if (!sources) warnings.push('单篇观看来源不可用');
  if (!audience) warnings.push('单篇受众画像不可用');
  return { noteId:id, title:info.title || info.desc, publishedAt:time(info.post_time),
    updatedAt:time(data.data_last_update_time), core, daily:trend(data.day), hourly:trend(data.hour),
    sources, audience, audienceUpdatedAt:time(details?.last_update_time), audienceTip:details?.no_data_tip_msg || null, warnings,
    sourcesUpdatedAt:time(source?.last_update_time), sourceTip:source?.no_data_tip_msg || null,
    comparisons:(data.analyse_infos || []).map(({ quota, count:value, median, summary }) =>
      ({ metric:quota, value:count(value), median:count(median), summary })) };
}

function row(d) {
  if (!/^[a-f0-9]{24}$/.test(d.id)) throw new Error('数据列表缺少有效笔记 ID');
  const stats = metrics(d, { ...fields, impressions:'imp_count', views:'read_count', saves:'fav_count',
    newFans:'increase_fans_count', avgSeconds:'view_time_avg' });
  const values = [stats.likes, stats.comments, stats.saves, stats.shares];
  const interactions = values.includes(null) ? null : values.reduce((a,b) => a+b,0);
  return { noteId:d.id, title:d.title, publishedAt:time(d.post_time), noteUpdatedAt:time(d.update_time), ...stats,
    coverClickPct:count(d.coverClickRate) === null ? null : +(100*d.coverClickRate).toFixed(3),
    interactions, interactionsPer100Views:stats.views && interactions !== null ? +(100*interactions/stats.views).toFixed(2) : null };
}

function summarize(items, total) {
  const notes = [...new Map(items.map(d => [d.id,row(d)])).values()];
  const totals = {}, coverage = {}, top = {};
  for (const key of [...Object.keys(fields),'interactions']) {
    const valid = notes.filter(n => n[key] !== null).sort((a,b) => b[key]-a[key]);
    coverage[key] = valid.length;
    totals[key] = valid.length ? valid.reduce((sum,n) => sum+n[key],0) : null;
    top[key] = valid.filter(n => n[key] > 0).slice(0,3).map(n => ({ noteId:n.noteId,title:n.title,value:n[key] }));
  }
  if (notes.length && !Object.keys(fields).some(k => coverage[k])) throw new Error('笔记指标不可用');
  const views = notes.map(n => n.views).filter(v => v !== null).sort((a,b) => a-b);
  const middle = Math.floor(views.length / 2);
  const medianViews = !views.length ? null : views.length % 2 ? views[middle] : (views[middle-1] + views[middle]) / 2;
  const topViewSharePct = totals.views ? +(100*views.at(-1)/totals.views).toFixed(2) : null;
  return { medianViews, topViewSharePct, total, count:notes.length, partial:notes.length !== total || notes.length !== items.length,
    totals, coverage, top, notes };
}

// 只接收本标签页加载的创作平台响应，不重放请求。
async function capture(page, kind, match = () => true) {
  const response = await page.waitForResponse(r => {
    const u = new URL(r.url());
    return u.origin === ORIGIN && u.pathname === paths[kind] && match(u.searchParams);
  }, { timeout:18000 });
  const data = checkedData(response.ok(),await response.json());
  return { data, query:new URL(response.url()).searchParams };
}

function checkedData(ok,json) {
  if (!ok || json?.code !== 0 || json.success === false || !json.data || json.data.result?.success === false)
    throw new Error('数据看板未返回成功结果，请核对账号权限');
  return json.data;
}

// 只在创作平台同源上下文发起已验证的粉丝查询。不会借用标签页导航，也不会提取身份凭据。
async function fetchFans(origin,path) {
  if (location.origin !== origin) return null;
  const response = await fetch(path,{
    mode:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000),
  });
  if (!response.ok) return null;
  return response.json();
}

async function readStats(browser,runtime,options) {
  const {mode,days} = options;
  const existing = mode === 'fans' && (await browser.defaultBrowserContext().pages()).find(p =>
    isCreatorPageUrl(p.url()) && !new URL(p.url()).pathname.startsWith('/login'));
  const page = existing || await newBackgroundPage(browser);
  try {
    if (mode !== 'fans') {
      const result = await collect(page,options);
      await checkIdentity(page,runtime);
      return {...result,transport:'page',reusedPage:false};
    }
    if (!existing) {
      await page.goto(ORIGIN+'/statistics/fans-data',{waitUntil:'domcontentloaded',timeout:30000});
    }
    await checkIdentity(page,runtime,{required:true});
    const response = await page.evaluate(fetchFans,ORIGIN,paths.fans)
      .catch(() => { throw new Error('粉丝接口读取失败，请核对创作平台登录状态和权限'); });
    const data = checkedData(!!response,response);
    const fans = fanStats(data[days === 7 ? 'seven' : 'thirty']);
    if (!fans) throw new Error('本周期粉丝数据不可用');
    return {days,fans,transport:'session-api',reusedPage:!!existing};
  } finally {
    if (!existing) await page.close().catch(() => {});
  }
}

async function collect(page, { mode, days, noteId, limit }) {
  const route = { account:'account', notes:'data-analysis', note:'note-detail?noteId=' + noteId }[mode];
  const url = ORIGIN + '/statistics/' + route;
  const matches = q => mode === 'note' ? q.get('note_id') === noteId : mode !== 'notes' || q.get('page_num') === '1';
  const first = capture(page,mode,matches).catch(e => ({ error:e }));
  // 来源和画像均为补充数据，不能因超时或无权限丢掉已经有效的核心统计。
  const optional = kind => capture(page,kind,matches).then(r => r.data).catch(() => null);
  const source = mode === 'note' ? optional('sources') : mode === 'account' ? optional('accountSources') : null;
  const audience = mode === 'note' ? optional('audience') : null;
  await page.goto(url,{ waitUntil:'domcontentloaded',timeout:30000 });
  const response = await first;
  if (response.error || !page.url().startsWith(ORIGIN + '/statistics/'))
    throw new Error('未能读取数据看板，请核对登录态、验证提示和数据权限。' + (response.error?.message || ''));
  const { data, query } = response;
  if (mode === 'account') {
    const sources = await source;
    const fans = optional('fans');
    const fansUrl = ORIGIN + '/statistics/fans-data';
    const loaded = await page.goto(fansUrl,{ waitUntil:'domcontentloaded',timeout:30000 }).then(() =>
      page.url().split(/[?#]/)[0] === fansUrl).catch(() => false);
    return accountStats(data,days,sources,loaded ? await fans : null);
  }
  if (mode === 'note') return noteStats(data,noteId,await source,await audience);
  const start = Number(query.get('post_begin_time')), end = Number(query.get('post_end_time'));
  if (!time(start) || !time(end) || start > end || !Number.isInteger(data.total) || data.total < 0 ||
      (data.total && !Array.isArray(data.note_infos))) throw new Error('笔记列表或首发时间范围无效');
  const items = [...(data.note_infos || [])];
  const warnings = [];
  for (let n=2; items.length < Math.min(limit,data.total); n++) {
    try {
      const next = capture(page,'notes',q => q.get('page_num') === String(n) &&
        ['post_begin_time','post_end_time','type','page_size'].every(k => q.get(k) === query.get(k))).catch(e => ({ error:e }));
      await page.waitForFunction(num => [...document.querySelectorAll('.d-pagination-page-content')]
        .some(el => el.innerText.trim() === num), { timeout:5000, polling:250 }, String(n));
      await page.evaluate(num => [...document.querySelectorAll('.d-pagination-page-content')]
        .find(el => el.innerText.trim() === num)?.closest('.d-pagination-page')?.click(), String(n));
      const result = await next;
      if (!result.data?.note_infos?.length || result.data.total !== data.total) throw new Error('分页内容为空或总数变化');
      items.push(...result.data.note_infos);
    } catch (e) { warnings.push('第' + n + '页读取中止：' + e.message); break; }
  }
  return { publishedFrom:time(start), publishedThrough:time(end), warnings, ...summarize(items.slice(0,limit),data.total) };
}

module.exports = { time, readStats, collect, summarize, noteStats, accountStats };
