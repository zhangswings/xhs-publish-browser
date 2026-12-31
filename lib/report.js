'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { collect, time } = require('./stats');

const HOUR = 3600000;
const metrics = ['views', 'impressions', 'likes', 'comments', 'saves', 'shares', 'netFans'];
const number = value => Number.isFinite(value) ? value : null;
const diff = (a,b) => Number.isFinite(a) && Number.isFinite(b) ? a - b : null;
const show = value => number(value) === null ? '—' : value.toLocaleString('zh-CN');
const safe = text => String(text || '无标题').replace(/[\r\n|]/g, ' ').replace(/[<>]/g, '');
const formatPct = n => number(n) === null ? '—' : show(n) + '%';

async function captureSnapshot(page, read = collect) {
  const account = await read(page, { mode:'account', days:7 });
  const { notes, count, total, partial, publishedFrom, publishedThrough, warnings } =
    await read(page, { mode:'notes', limit:100 });
  return {
    fetchedAt:time(Date.now()), timeZone:'Asia/Shanghai', account,
    sample:{ count, total, partial, publishedFrom, publishedThrough }, notes,
    warnings:[...account.warnings, ...warnings, ...(partial ? ['列表只覆盖部分笔记，排行和增量均限于可见样本'] : [])],
  };
}

// 同一分钟内的重复运行只留最后一次，按北京时间文件名排序。
function saveSnapshot(stateDir, snapshot) {
  const dir = path.join(stateDir,'snapshots');
  fs.mkdirSync(dir, { recursive:true, mode:0o700 });
  const stamp = snapshot.fetchedAt.slice(0,16).replace(/[-:]/g,'');
  fs.writeFileSync(path.join(dir, stamp + '.json'), JSON.stringify(snapshot), { mode:0o600 });
}

function saveReport(stateDir, report) {
  const dir = path.join(stateDir,'reports');
  fs.mkdirSync(dir, { recursive:true, mode:0o700 });
  const file = path.join(dir, report.mode + '-' + report.period.lastDay + '.md');
  fs.writeFileSync(file,report.markdown,{ mode:0o600 });
  return file;
}

function loadHistory(stateDir) {
  const dir = path.join(stateDir,'snapshots');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => /^\d{8}T\d{4}\.json$/.test(name)).sort()
    .map(name => JSON.parse(fs.readFileSync(path.join(dir, name),'utf8')));
}

function median(data) {
  const nums = data.filter(Number.isFinite).sort((a,b) => a-b);
  if (!nums.length) return null;
  const i = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[i] : +((nums[i-1] + nums[i]) / 2).toFixed(3);
}

function summarize(rows) {
  const views = rows.map(n => n.views).filter(Number.isFinite);
  const clicks = rows.map(n => n.coverClickPct).filter(Number.isFinite);
  return { count:rows.length, viewCount:views.length, medianViews:median(views),
    clickCount:clicks.length, medianCoverClickPct:median(clicks) };
}

// 标题词仅用于发现重复选题，不推断封面画面或因果关系。
function patterns(notes) {
  const words = new Intl.Segmenter('zh-CN', { granularity:'word' });
  const skip = new Set('怎么 什么 如何 为什么 真的 竟然 自己 还是 这个 那个 可以 只要 是不是 你们 我们'.split(' '));
  const tags = notes.map(row => {
    const title = row.title || '';
    const terms = new Set();
    for (const {segment,isWordLike} of words.segment(title.toLowerCase())) {
      if (isWordLike && segment.length > 1 && /\p{L}/u.test(segment) && !skip.has(segment)) terms.add(segment);
    }
    const hour = row.publishedAt?.slice(11,13);
    return { row, terms, hour, features:title ? [/[?？]/.test(title) ? '含问号' : '无问号',
      /\d/.test(title) ? '含数字' : '无数字'] : [] };
  });
  const groups = key => {
    const bins = new Map();
    for (const item of tags) {
      for (const label of key(item)) {
        if (!bins.has(label)) bins.set(label,[]);
        bins.get(label).push(item.row);
      }
    }
    return [...bins].map(([label,rows]) => ({label, ...summarize(rows)}));
  };
  const topics = groups(t => t.terms).filter(g => g.viewCount >= 2)
    .sort((a,b) => b.medianViews-a.medianViews || b.count-a.count).slice(0,10);
  const top = notes.filter(n => n.views > 0).sort((a,b) => b.views-a.views).slice(0,3)
    .map(({noteId,title,views,publishedAt,coverClickPct}) => ({noteId,title,views,publishedAt,coverClickPct}));
  return { ...summarize(notes), top, topics, titleFeatures:groups(t => t.features),
    hours:groups(t => t.hour ? [t.hour + '时'] : []).sort((a,b) => a.label.localeCompare(b.label)) };
}

function growth(history, hours) {
  const latest = history.at(-1);
  const goal = Date.parse(latest.fetchedAt) - hours * HOUR;
  const distance = snap => Math.abs(Date.parse(snap.fetchedAt) - goal);
  const baseline = history.slice(0,-1).filter(s => distance(s) <= (hours === 24 ? 3 : 12) * HOUR)
    .sort((a,b) => distance(a)-distance(b))[0];
  if (!baseline) return null;
  const old = new Map(baseline.notes.map(n => [n.noteId,n]));
  const rows = [];
  for (const n of latest.notes) {
    const before = old.get(n.noteId);
    if (!before || !n.publishedAt || before.publishedAt !== n.publishedAt) continue;
    rows.push({ noteId:n.noteId, title:n.title, views:diff(n.views,before.views),
      interactions:diff(n.interactions,before.interactions), newFans:diff(n.newFans,before.newFans) });
  }
  rows.sort((a,b) => (b.views ?? -Infinity)-(a.views ?? -Infinity));
  return { from:baseline.fetchedAt, to:latest.fetchedAt, baselinePartial:baseline.sample.partial,
    hours:+((Date.parse(latest.fetchedAt)-Date.parse(baseline.fetchedAt))/HOUR).toFixed(2),
    count:rows.length, rows };
}

// 每篇、每个时点只取最接近的那次真实观测，不做线性插值。
function milestones(history) {
  const latest = new Map(history.at(-1).notes.map(n => [n.noteId,n]));
  return [[1,0.25],[24,2],[168,12]].map(([hours,toleranceHours]) => {
    const best = new Map();
    for (const snap of history) {
      for (const n of snap.notes) {
        if (!n.publishedAt || latest.get(n.noteId)?.publishedAt !== n.publishedAt) continue;
        const age = (Date.parse(snap.fetchedAt)-Date.parse(n.publishedAt))/HOUR;
        const error = Math.abs(age-hours);
        if (!(error <= toleranceHours) || error >= (best.get(n.noteId)?.error ?? Infinity)) continue;
        best.set(n.noteId,{ error, noteId:n.noteId, title:n.title, observedAt:snap.fetchedAt,
          ageHours:+age.toFixed(3), views:n.views, interactions:n.interactions, coverClickPct:n.coverClickPct });
      }
    }
    const rows = [...best.values()].map(({error,...r}) => r);
    return { hours, toleranceHours, ...summarize(rows), rows };
  });
}

function render(r) {
  const { period:p, overview:o, sample:s, patterns:f, growth:g } = r;
  const lines = [
    '# 小红书' + (r.mode === 'daily' ? '日报' : '周报') + ' · ' + p.lastDay,
    '', '账号看板 ' + p.firstDay + ' 至 ' + p.lastDay + '，北京时间。采集于 ' + r.fetchedAt.slice(0,16).replace('T',' ') + '。',
    '', '曝光 ' + show(o.impressions) + '，观看 ' + show(o.views) + '，净涨粉 ' + show(o.netFans) + '。',
    '赞 ' + show(o.likes) + '，评论 ' + show(o.comments) + '，收藏 ' + show(o.saves) + '，分享 ' + show(o.shares) + '。',
  ];
  if (r.changePct.views !== null || r.changePct.impressions !== null)
    lines.push((r.mode === 'daily' ? '较前一天' : '较上一周期') + '，曝光变化 ' +
      formatPct(r.changePct.impressions) + '，观看变化 ' + formatPct(r.changePct.views) + '。');
  if (r.sources?.length)
    lines.push('本周期观看来源为' + r.sources.map(x => safe(x.name) + ' ' + formatPct(x.pct)).join('、') + '。');
  lines.push('', '## 笔记增量');
  if (!g) lines.push('缺少可比快照，暂不计算增量。');
  else {
    lines.push('两次采集相隔 ' + g.hours + ' 小时，共匹配 ' + g.count + ' 篇，按累计观看差值列出增量最高的笔记。');
    const rising = g.rows.filter(x => x.views > 0).slice(0,3);
    if (!rising.length) lines.push('没有观察到正增长的可比笔记。');
    for (const n of rising) lines.push('- 《' + safe(n.title) + '》增加 ' + show(n.views) + ' 次观看。');
  }
  lines.push('', '## 发布后相近时点的表现', '', '| 发布后 | 观测篇数 | 有效观看篇数 | 观看中位数 |',
    '|---|---:|---:|---:|');
  for (const m of r.milestones) lines.push('| ' + m.hours + ' 小时 ± ' + m.toleranceHours + ' 小时 | ' +
    m.count + ' | ' + m.viewCount + ' | ' + show(m.medianViews) + ' |');
  lines.push('', '## 首发笔记的累计表现', '', '首发范围 ' + s.publishedFrom.slice(0,10) + ' 至 ' +
    s.publishedThrough.slice(0,10) + '，已读 ' + s.count + '/' + s.total + ' 篇。观看中位数 ' + show(f.medianViews) +
    '，封面点击率中位数 ' + formatPct(f.medianCoverClickPct) + '（' + f.clickCount + ' 篇有数据）。');
  for (const n of f.top) lines.push('- 《' + safe(n.title) + '》观看 ' + show(n.views) + '，封面点击率 ' + formatPct(n.coverClickPct) + '。');
  const groups = [...f.topics.slice(0,3), ...f.titleFeatures, ...f.hours.filter(h => h.viewCount >= 2)];
  if (groups.length) {
    lines.push('', '### 标题词、标题特征和首发小时', '', '| 分组 | 有效观看篇数 | 观看中位数 | 点击率有效篇数 | 封面点击率中位数 |','|---|---:|---:|---:|---:|');
    for (const g of groups) lines.push('| ' + safe(g.label) + ' | ' + g.viewCount + ' | ' + show(g.medianViews) +
      ' | ' + g.clickCount + ' | ' + formatPct(g.medianCoverClickPct) + ' |');
    lines.push('', '分组可能重叠，笔记上线时长不同。仅据标题分词和看板指标提出选题线索，不能据此推断因果或封面画面。');
  }
  if (r.warnings.length) lines.push('', '## 数据提示', ...r.warnings.map(msg => '- ' + safe(msg)));
  return lines.join('\n') + '\n';
}

function buildReport(history, mode) {
  const snap = history.at(-1);
  if (!snap) throw new Error('当前 profile 没有历史快照，请先运行 report.js snapshot');
  const { account, ...base } = snap;
  if (mode === 'snapshot') return { ok:true, mode, ...base,
    markdown:'已保存 ' + snap.fetchedAt + ' 的看板快照，覆盖 ' + snap.sample.count + '/' + snap.sample.total + ' 篇。' };
  const daily = mode === 'daily';
  const period = { firstDay:daily ? account.lastDay : account.firstDay, lastDay:account.lastDay };
  const source = daily ? account.daily.find(day => day.at.slice(0,10) === period.lastDay) : account.overview;
  const overview = Object.fromEntries(metrics.map(key => [key,number(source?.[key])]));
  const previousDay = time(Date.parse(period.lastDay + 'T00:00:00+08:00') - 24*HOUR).slice(0,10);
  const previous = account.daily.find(day => day.at.slice(0,10) === previousDay);
  const changePct = {};
  for (const key of ['impressions','views']) {
    const baseline = number(previous?.[key]);
    changePct[key] = !daily ? number(account.changePct?.[key]) :
      baseline > 0 && overview[key] !== null ? +((overview[key]/baseline-1)*100).toFixed(2) : null;
  }
  const sources = !daily && account.sourcesFirstDay === period.firstDay && account.sourcesLastDay === period.lastDay
    ? account.sources : null;
  const warnings = [...snap.warnings];
  if (daily && !source) warnings.push('账号末日的日线缺失，不用周期合计代替');
  if (daily && account.lastDay < time(Date.parse(snap.fetchedAt)-24*HOUR).slice(0,10))
    warnings.push('看板更新滞后，日报按平台末日展示');
  const report = { ok:true, mode, ...base, period, overview, changePct, sources, warnings, growth:growth(history,daily ? 24 : 168),
    milestones:milestones(history), patterns:patterns(snap.notes) };
  report.markdown = render(report);
  return report;
}

function snapshotHealth(history, now = Date.now()) {
  const latest = history.at(-1);
  if (!latest) return {ok:true, count:0, warnings:['还没有快照，请先运行 report.js snapshot']};
  const ageHours = +((now-Date.parse(latest.fetchedAt))/HOUR).toFixed(2);
  const warnings = [];
  if (ageHours > 24) warnings.push('最新快照已超过 24 小时');
  const comparisons = [24,168].map(hours => {
    const result = growth(history,hours);
    if (!result?.count) warnings.push(hours+' 小时'+(result?'没有可比笔记':'缺少基线快照'));
    return {hours, baseline:result?.from || null, comparable:result?.count || 0};
  });
  const windows = milestones(history).map(({hours,toleranceHours,rows}) => {
    const seen = new Set(rows.map(r=>r.noteId));
    const due = [];
    let missed = 0;
    for (const n of latest.notes) {
      if (seen.has(n.noteId)) continue;
      const target = Date.parse(n.publishedAt)+hours*HOUR;
      if (now > target+toleranceHours*HOUR) missed++;
      else if (now >= target-toleranceHours*HOUR) due.push(n.noteId);
    }
    if (due.length) warnings.push(hours+' 小时观测窗口内有 '+due.length+' 篇待采集');
    return {hours, toleranceHours, observed:rows.length, missed, due};
  });
  return {ok:true,count:history.length,latest:latest.fetchedAt,ageHours,comparisons,windows,warnings};
}

module.exports = { snapshotHealth, captureSnapshot, saveSnapshot, saveReport, loadHistory, buildReport };
