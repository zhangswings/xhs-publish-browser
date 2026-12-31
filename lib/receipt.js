'use strict';

const fs = require('node:fs');

const visible = new Set(['published', 'reviewing', 'rejected']);
const validId = id => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id);

// 创作页展示北京时间。只接受管理页的明确时间，不从笔记 ID 猜测。
function postTime(card, rows) {
  const matching = rows.filter(row => row.id === card.noteId);
  if (matching.length > 1) return null;
  const raw = Number(matching[0]?.post_time);
  if (Number.isSafeInteger(raw) && raw > 0)
    return { ms:raw < 1e12 ? raw * 1000 : raw, precision:1000 };
  const dates = (card.lines || []).filter(line => line !== card.title &&
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(line));
  if (dates.length !== 1) return null;
  const ms = Date.parse(dates[0].replace(' ', 'T') + ':00+08:00');
  return Number.isFinite(ms) ? { ms, precision:60000 } : null;
}

function within(time, startedAt, end) {
  const start = Date.parse(startedAt);
  return !!time && start <= end && time.ms <= end && time.ms + time.precision > start;
}

// 仅在平台已受理且同账号前后快照可比时使用。列表换批、多条新增、同名等均留待核实。
function inferCreated(cards, { baseline, userId, title, startedAt }, now = Date.now()) {
  if (!title || !validId(userId) || baseline?.userId !== userId ||
      !Array.isArray(baseline.cards) || baseline.cards.some(c => c.title === title)) return '';
  const old = new Set(baseline.cards.map(c => c.noteId));
  if (old.size && !cards.some(c => old.has(c.noteId))) return '';
  const added = cards.filter(c => !old.has(c.noteId));
  if (added.length !== 1) return '';
  const [card] = added;
  if (card.title !== title || !validId(card.noteId) || !visible.has(card.status) ||
      !within(card.postTime, startedAt, now)) return '';
  return card.noteId;
}

function readRecord(runtime, ts, title, noteId) {
  const text = fs.readFileSync(runtime.recordFile, 'utf8');
  const lines = text.split('\n');
  const records = lines.map(line => line.trim() ? JSON.parse(line) : null);
  const matches = records.filter(r => r?.profile === runtime.profile && r.ts === ts);
  const [row] = matches;
  if (matches.length !== 1 || row.mode !== 'create' || !validId(row.userId) || !validId(noteId) ||
      !title || row.title !== title || row.submissionStatus !== 'accepted' || row.publishAt ||
      !Number.isFinite(Date.parse(ts)) || !Number.isFinite(Date.parse(row.startedAt)) ||
      (row.noteId && row.noteId !== noteId) || records.some(r => r && r !== row &&
        r.mode === 'create' && r.noteId === noteId && r.profile === runtime.profile))
    throw new Error('无法确认唯一的本地新建记录、账号或提交时间，未修改记录，请勿重发');
  return { row, text, lines, index:records.indexOf(row) };
}

// 只修复指定记录。提交后缺失 ID 的旧日志若没有账号和点击时间，不能安全补全。
function repairRecord(runtime, ts, noteId, title, verified) {
  const { row, text, lines, index } = readRecord(runtime, ts, title, noteId);
  if (!verified.found || verified.noteId !== noteId || verified.title !== title ||
      verified.userId !== row.userId || !visible.has(verified.status) ||
      !within(verified.postTime, row.startedAt, Date.parse(row.ts)))
    throw new Error('管理页未确认同一笔记、账号、发布时间及状态，未修改记录，请勿重发');
  lines[index] = JSON.stringify({ ...row, noteId, verificationStatus:verified.status,
    verifiedAt:new Date().toISOString() });
  const tmp = runtime.recordFile + '.repair-' + process.pid;
  fs.writeFileSync(tmp, lines.join('\n'), { flag:'wx', mode:0o600 });
  try {
    if (fs.readFileSync(runtime.recordFile, 'utf8') !== text)
      throw new Error('本地记录已更新，请重新核验');
    fs.renameSync(tmp, runtime.recordFile);
  } finally {
    fs.rmSync(tmp, { force:true });
  }
}

module.exports = { postTime, inferCreated, readRecord, repairRecord };
