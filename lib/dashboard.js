'use strict';
const { buildReport, snapshotHealth } = require('./report');

const escape = text => String(text ?? '').replace(/[&<>"']/g, ch => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
})[ch]);
const fmt = (value, suffix='') => Number.isFinite(value) ? value.toLocaleString('zh-CN') + suffix : '—';
const date = iso => escape(iso?.slice(0,10) || '—');
const stamp = iso => escape(iso?.slice(0,16).replace('T',' ') || '—');
const panel = (title, body) => `<section><h2>${title}</h2>${body}</section>`;
const table = (headers, rows) => `<div class="scroll"><table><thead><tr>${headers.map(h=>'<th>'+h+'</th>').join('')}</tr></thead>
<tbody>${rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`;

function daysInPeriod({firstDay,lastDay,daily}) {
  const days = new Map(daily.map(d=>[d.at.slice(0,10),d]));
  const result = [];
  for (let ms=Date.parse(firstDay); ms<=Date.parse(lastDay); ms+=86400000) {
    const day = new Date(ms).toISOString().slice(0,10);
    result.push({...days.get(day),day});
  }
  return result;
}

// 每日独立绘制，负数在零线下方，缺失值不连线、不补零。
function chart(days, key, label) {
  const values = days.map(d=>d[key]).filter(Number.isFinite);
  const high = Math.max(0,...values), low = Math.min(0,...values);
  const y = n => 4+92*(high-n)/(high-low||1);
  const bars = days.map(d=>{
    const n = d[key];
    const rect = Number.isFinite(n) ? `<rect x="20" width="60" y="${Math.min(y(n),y(0))}" height="${Math.abs(y(n)-y(0))}" fill="${n<0?'#be503c':'currentColor'}"/>` : '';
    return `<div><b>${fmt(n)}</b><svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none"><path d="M0 ${y(0)} H100" stroke="#aabdb8"/>${rect}</svg>${escape(d.day.slice(5).replace('-','/'))}</div>`;
  });
  return panel(label,`<div class="bars">${bars.join('')}</div>`);
}

function groups(title,rows) {
  return panel(title,rows.length ? table(['分组','观看样本','观看中位数','点击样本','点击率中位数'],
    rows.map(r=>[escape(r.label),fmt(r.viewCount),fmt(r.medianViews),fmt(r.clickCount),fmt(r.medianCoverClickPct,'%')])) :
    '<p>暂无至少两篇有观看数据的分组。</p>');
}

function notesTable(notes, day, week) {
  const growth = report => new Map(report.growth?.rows.map(n=>[n.noteId,n.views]));
  const daily=growth(day),weekly=growth(week);
  const columns=['累计观看','互动','涨粉','封面点击率','约 24 小时增量','约 7 天增量'];
  const rows=[...notes].sort((a,b)=>(b.views??-Infinity)-(a.views??-Infinity)).map(n=>{
    const values=[n.views,n.interactions,n.newFans,n.coverClickPct,daily.get(n.noteId),weekly.get(n.noteId)];
    return [`<strong>${escape(n.title || '无标题')}</strong><small>${stamp(n.publishedAt)}</small>`,
      ...values.map((v,i)=>`<span data-value="${Number.isFinite(v)?v:''}">${fmt(v,i===3?'%':'')}</span>`)];
  });
  const controls = '<label>按标题筛选 <input type="search" id="search"></label><label>降序排列 <select id="order">'+
    columns.map(c=>'<option>'+c+'</option>').join('')+'</select></label><output id="count" aria-live="polite">'+rows.length+' 篇</output>';
  const coverage = (r,label) => r.growth ? label+'实际相隔 '+fmt(r.growth.hours)+' 小时，匹配 '+r.growth.count+' 篇'+(r.growth.baselinePartial?'（基线为部分样本）':'') : label+'缺少基线';
  return panel('笔记表现',`<p>首发于 ${date(week.sample.publishedFrom)} 至 ${date(week.sample.publishedThrough)} · 读取 ${fmt(week.sample.count)} / ${fmt(week.sample.total)} 篇</p>
  <p>观看中位数 ${fmt(week.patterns.medianViews)} · 封面点击率中位数 ${fmt(week.patterns.medianCoverClickPct,'%')}（${week.patterns.clickCount} 篇有效）</p>
  <p>增量为两次快照的累计观看差值。日对比${coverage(day,'')}，周对比${coverage(week,'')}。</p>
  <div class="controls">${controls}</div><div id="notes">${table(['标题与发布时间',...columns],rows)}</div>`);
}

function initFilter() {
  const search = document.querySelector('#search');
  const select = document.querySelector('#order');
  const body = document.querySelector('#notes tbody');
  const rows = [...body.rows];
  function update(){
    const value = row => row.cells[select.selectedIndex+1].firstElementChild.dataset.value || '-Infinity';
    rows.sort((a,b)=>Number(value(b))-Number(value(a)));
    const keyword = search.value.trim().toLocaleLowerCase();
    let count=0;
    for(const row of rows) {
      row.hidden=!row.querySelector('strong').textContent.toLocaleLowerCase().includes(keyword);
      if(!row.hidden) count++;
      body.appendChild(row);
    }
    document.querySelector('#count').textContent=count+' 篇';
  }
  search.addEventListener('input',update);
  select.addEventListener('change',update);
}

function renderDashboard(history,now=Date.now()) {
  if (new Set(history.map(s=>s.userId).filter(Boolean)).size>1) throw new Error('快照包含不同账号，请先按账号分开');
  const week=buildReport(history,'weekly'),day=buildReport(history,'daily');
  const health=snapshotHealth(history,now);
  const {overview,period,patterns}=week;
  const days=daysInPeriod(history.at(-1).account);
  const metrics=Object.entries({impressions:'曝光',views:'观看',netFans:'净涨粉',likes:'点赞',comments:'评论',saves:'收藏',shares:'分享'})
    .map(([key,name])=>`<div>${name}<b>${fmt(overview[key])}</b></div>`).join('');
  const sources=week.sources?.length ? week.sources.map(s=>`<div class="source"><span>${escape(s.name)}</span><div><i style="width:${Math.max(0,Math.min(100,s.pct||0))}%"></i></div>${fmt(s.pct,'%')}</div>`).join('') :
    '<p>当前周期缺少日期一致的来源数据。</p>';
  const milestones=week.milestones.map((m,i)=>{
    const w=health.windows[i];
    return [m.hours+' 小时 ± '+m.toleranceHours+' 小时',m.count,m.viewCount,fmt(m.medianViews),w.due.length,w.missed];
  });
  const warnings=[...new Set([...day.warnings,...health.warnings])].map(escape);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>小红书运营复盘 · ${date(period.lastDay)}</title><style>${styles}</style></head><body><main>
<header>小红书　 /　账号周报 <span>本地快照 · ${health.count} 份</span></header>
<h1>运营复盘</h1><p>账号周期　${date(period.firstDay)} 至 ${date(period.lastDay)}　 ·　最新采集 ${stamp(week.fetchedAt)}（北京时间）</p>
<div class="metrics">${metrics}</div>
<div class="grid">${chart(days,'views','每日观看')}${chart(days,'netFans','每日净涨粉')}</div>
<div class="grid">${panel('观看来源',sources+'<p>按平台展示的占比，可能只包含部分来源。</p>')}
${panel('数据完整性','<p>“—” 表示数据缺失或不可比。零值按 0 展示。</p>'+ (warnings.length?'<ul><li>'+warnings.join('</li><li>')+'</li></ul>':'<p>本次采集没有额外提示。</p>'))}</div>
${panel('发布后相近时点的表现',table(['观测窗口','已观测','观看有效','观看中位数','待采集','已错过'],milestones)+'<p>每篇取窗口内最接近目标时点的一次观测。已错过包含首次采集前就超过窗口的笔记。</p>')}
${notesTable(week.notes,day,week)}
<h2>选题线索</h2><p>按最新快照的累计表现分组，分组可以重叠。上线时长不同，不能据此推断因果。</p>
${groups('重复标题词',patterns.topics)}
${groups('标题特征',patterns.titleFeatures)}
${groups('首发时段',patterns.hours.filter(h=>h.viewCount>=2))}
</main><script>(${initFilter.toString()})();</script></body></html>`;
}

const styles=`
*{box-sizing:border-box}body{margin:0;background:#f3f5f3;color:#182e2d;font:15px/1.55 system-ui,"PingFang SC",sans-serif;font-variant-numeric:tabular-nums}
main{max-width:1160px;margin:auto;padding:32px 24px 70px}header{display:flex;justify-content:space-between;color:#09685e;font-weight:650;border-bottom:2px solid;padding-bottom:16px}
h1{font-size:38px;letter-spacing:.04em;margin:24px 0 0}h2{font-size:19px;margin:0 0 10px}main>h2{margin-top:36px;font-size:26px}
p,small{color:#506561;margin:5px 0;font-size:14px}small{display:block;font-size:12px}
section,.metrics{border:1px solid #d8e3de;border-radius:15px;padding:22px;background:white;margin-top:16px;min-width:0}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}.metrics{background:#173e39;color:#e2eeea;display:flex;flex-wrap:wrap;gap:18px;justify-content:space-between}
.metrics b{display:block;color:white;font-size:clamp(20px,2.1vw,28px)}.bars{display:flex;text-align:center;font-size:12px;color:#506561}
.bars div{flex:1 1 0;min-width:0;overflow-wrap:anywhere}.bars b{color:#182e2d}.bars svg{display:block;color:#098574;height:115px;width:100%;margin:6px 0}
.source{display:grid;grid-template-columns:25% 1fr 20%;align-items:center;text-align:right;gap:8px;margin:12px 0}.source span{text-align:left;overflow-wrap:anywhere}
.source div,.source i{background:#e6efed;border-radius:6px;height:9px;display:block}.source i{background:#098574}ul{padding-left:20px;margin:5px 0;color:#864722}
.scroll{overflow:auto}table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:right;white-space:nowrap;padding:10px 8px;border-bottom:1px solid #e2eae7}
th{font-weight:500;color:#42615a;background:#f3f7f5}td:first-child,th:first-child{text-align:left;min-width:115px;white-space:normal;overflow-wrap:anywhere}
#notes td:first-child{min-width:200px}tbody tr:hover{background:#f1faf7}.controls{display:flex;align-items:center;flex-wrap:wrap;gap:12px;margin:18px 0}
input,select{max-width:175px;border:1px solid #baccc8;border-radius:6px;background:white;color:inherit;font:inherit;padding:6px}
@media(max-width:800px){.grid{display:block}main{padding:16px}section,.metrics{padding:14px}.metrics div{min-width:25%}.bars{font-size:10px}h1{font-size:30px}}
@media print{@page{size:A4;margin:12mm}main,body{background:white;padding:0;font-size:10pt}section,.metrics{padding:8px;margin-top:9px;border-radius:0;break-inside:avoid}
section:has(#notes){break-inside:auto}.controls{display:none}.metrics,.metrics b{background:white;color:#182e2d}.metrics b{font-size:13pt}.metrics{gap:5px;display:flex}
.grid{display:grid;gap:8px}.scroll{overflow:visible}tr{break-inside:avoid}table{table-layout:fixed}td,th,small,p{font-size:9pt;white-space:normal;overflow-wrap:anywhere;padding:4px}
td:first-child,th:first-child,#notes td:first-child{min-width:0;width:26%}.source i{print-color-adjust:exact}.bars{font-size:8pt}.bars svg{height:70px}}
`;
module.exports={renderDashboard};
