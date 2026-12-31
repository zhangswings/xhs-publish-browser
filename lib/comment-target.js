'use strict';

function noteIdOf(link) {
  const url = new URL(link);
  if (!['https://www.xiaohongshu.com','https://xiaohongshu.com'].includes(url.origin)) return '';
  return url.pathname.match(/^\/(?:explore|search_result|discovery\/item)\/([a-f0-9]{24})\/?$/)?.[1] || '';
}

// 缺少分享参数的链接可能跳转到另一篇。短链首次解析后也锁定最终 ID。
function verifyTarget(requested, current) {
  const expected = noteIdOf(requested);
  const id = noteIdOf(current);
  const short = ['xhslink.com','www.xhslink.com'].includes(new URL(requested).hostname);
  if (!id || (!expected && !short) || (expected && expected !== id))
    throw new Error('未进入指定笔记，请使用平台复制的完整分享链接');
  return id;
}

module.exports = { verifyTarget };
