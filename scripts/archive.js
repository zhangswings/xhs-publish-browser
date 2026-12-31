#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { spawnSync } = require('node:child_process');
const { resolveRuntime } = require('../lib/config');
const { loadHistory, buildReport } = require('../lib/report');

const counters = { '曝光':'impressions', '观看':'views', '点赞':'likes', '评论':'comments', '收藏':'saves', '分享':'shares' };
function rowsFor(report, account) {
  const common = { 账号: account, 采集时间: report.fetchedAt };
  const metrics = row => Object.fromEntries(Object.entries(counters).map(([name,k]) => [name,row[k] ?? null]));
  if (report.mode === 'snapshot') return report.notes.map(n => ({
    标题:n.title || '无标题', ...common, 笔记ID:n.noteId, 首发时间:n.publishedAt, ...metrics(n),
    涨粉:n.newFans, '封面点击率(%)':n.coverClickPct,
  }));
  return [{ 标题:(report.mode === 'daily' ? '日报 ' : '周报 ') + report.period.lastDay, ...common,
    统计开始:report.period.firstDay, 统计结束:report.period.lastDay, ...metrics(report.overview),
    净涨粉:report.overview.netFans, 复盘:report.markdown }];
}

function lark(args) {
  const r = spawnSync('lark-cli', ['base',...args,'--as','user','--format','json'], {encoding:'utf8',timeout:45000});
  if (r.status === 10) throw new Error('飞书要求额外写入确认，已停止，不自动重试');
  if (r.error?.code === 'ENOENT') throw new Error('未安装 lark-cli');
  let result;
  try { result = JSON.parse(r.stdout); } catch {}
  if (r.status !== 0 || result?.ok !== true) throw new Error('飞书未返回成功，请核对授权、表结构与实际写入结果，勿直接重试');
  return result.data;
}

function archive(rows, opts, fetchedAt, run = lark) {
  if (!rows.length) throw new Error('无可归档的数据');
  const payload = { create_records:rows };
  if (!opts.write) return { ok:true, dryRun:true, fetchedAt, count:rows.length, ...payload };
  if (!opts['base-token'] || !opts['table-id'] || opts['snapshot-at'] !== fetchedAt)
    throw new Error('请核对目标表并传入与预览一致的 --snapshot-at、--base-token 和 --table-id');
  const target = ['--base-token',opts['base-token'],'--table-id',opts['table-id']];
  const schema = run(['+field-list',...target]);
  const fields = schema?.fields ?? schema?.items ?? schema?.field_list ?? schema;
  if (!Array.isArray(fields)) throw new Error('未识别字段列表，未写入');
  const missing = Object.keys(rows[0]).filter(key => !fields.some(f =>
    (f.name ?? f.field_name) === key && !['formula','lookup','auto_number','created_at','updated_at','created_by','updated_by'].includes(f.type)));
  if (missing.length) throw new Error('目标表缺少可写列：' + missing.join('、'));
  const response = run(['+record-batch-create',...target,'--json',JSON.stringify(payload)]);
  if (response?.record_id_list?.length !== rows.length || Object.keys(response?.ignored_fields || {}).length)
    throw new Error('写入回执不完整，请检查飞书，勿重复追加');
  return { ok:true, dryRun:false, fetchedAt, count:rows.length, recordIds:response.record_id_list };
}

function main() {
  const { values,positionals } = parseArgs({ allowPositionals:true, options:{
    ...Object.fromEntries(['base-token','table-id','snapshot-at','profile'].map(k=>[k,{type:'string'}])),
    write:{type:'boolean'},
  } });
  if (positionals.length !== 1 || !['daily','weekly','snapshot'].includes(positionals[0]))
    throw new Error('用法：archive.js daily|weekly|snapshot，默认本地预览');
  const runtime = resolveRuntime(values);
  const report = buildReport(loadHistory(runtime.stateDir),positionals[0]);
  const label = runtime.account || require('node:path').basename(runtime.profile);
  console.log(JSON.stringify(archive(rowsFor(report,label),values,report.fetchedAt)));
}
module.exports = { rowsFor,archive };
if (require.main === module) {
  try { main(); } catch (e) {
    console.log(JSON.stringify({ ok:false,stage:'archive',error:e.message }));
    process.exitCode = 1;
  }
}
