'use strict';

const { inspectQuality, qualityHistory } = require('./quality');

async function preflight(options, runtime) {
  const { title, content, topics, images, video } = options;
  return inspectQuality({ title, content, topics, images, video:video?.file || video || '',
    history:await qualityHistory(runtime) });
}
// Only block confirmed same-account matches. Legacy rows without an owner
// and near matches remain visible as quality warnings.
function assertNotPublished(runtime, userId, title) {
  if (!userId || !title?.trim()) return;
  const same = qualityHistory(runtime).some(row => row.userId === userId &&
    row.title?.trim() === title.trim() && row.mode === 'create' &&
    ['accepted','scheduled'].includes(row.submissionStatus) &&
    !['rejected','deleted'].includes(row.verificationStatus));
  if (same) throw Object.assign(new Error('此账号已有同标题提交记录，请先核对笔记管理，未重复提交'), {stage:'selfcheck'});
}
module.exports = { preflight, assertNotPublished };
