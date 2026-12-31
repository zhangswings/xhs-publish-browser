'use strict';

const { validId } = require('./identity');
const str = { type: 'string' };
const limit = { type: 'number' };
const target = { url: { type: 'string', description: '小红书笔记 HTTPS 链接或 xhslink.com 短链' },
  noteId: { type: 'string', description: '完整 24 位笔记 ID，与 url 二选一' } };

function tool(name, description, properties, required = [], readOnlyHint = true) {
  return { name, description, annotations: { readOnlyHint },
    inputSchema: { type: 'object', properties: { ...properties, port: { type:'number' } }, required } };
}
const strings = {type:'array',items:str};
const tools = [
  tool('xhs_identity','只读核对当前网页账号及本地绑定状态。',{}),
  tool('xhs_quality','离线检查文案、图片或视频，可选本地 OCR。',{title:str,content:str,topics:strings,images:strings,video:str,ocr:{type:'boolean'}}),
  tool('xhs_queue','本地查看草稿及版本，不上传、不提交。',{mode:{type:'string',enum:['list','show']},id:str,version:limit},['mode']),
  tool('xhs_verify_note', '按完整笔记 ID 回查管理页状态，未定位不代表未发布，不自动重发。',
    { noteId:str, title:str, maxPages:limit }, ['noteId']),
  tool('xhs_report', '本地保存看板快照，生成日报或周报。offline 仅使用已有快照。',
    { mode:{type:'string',enum:['snapshot','daily','weekly','health']}, offline:{type:'boolean'} }, ['mode'], false),
  tool('xhs_track_author', '采集作者公开主页样本，按笔记 ID 对比上次观测，保存本地基线。',
    { author:str, limit }, ['author'], false),
  tool('xhs_comment_todos', '列出本地评论待办。set 仅更新本地状态，不回复。',
    { mode:{type:'string',enum:['todos','set']}, noteId:str, commentId:str,
      status:{type:'string',enum:['pending','review','done','all']} }, ['mode'], false),
  tool('xhs_collect_todos', '读取指定笔记评论并更新本地待办，优先传完整分享 URL，不发送评论。',
    { ...target, limit }, [], false),
  tool('xhs_search', '搜索公开笔记，按可见指标做样本排行，可指定样本内 compareId 对比。',
    { keyword: str, limit, compareId: str }, ['keyword']),
  tool('xhs_unread', '检查评论和@、赞和收藏、新增关注的未读数，不打开通知页。', {}),
  tool('xhs_notifications', '查看通知列表，可能清除默认评论和@及目标分区未读。用户明确同意后才可传 markRead=true。',
    { tab: { type:'string', enum:['mentions','likes','connections'] }, limit, markRead: { type:'boolean' } }, ['markRead'], false),
  tool('xhs_read_comments', '读取笔记评论和洞察，url 与 noteId 二选一，limit 限制主评论数。',
    { ...target, limit, noReplies: { type:'boolean' }, noScroll: { type:'boolean' } }),
  tool('xhs_reply_comment', '单条评论回复。默认预览，先展示账号、目标和文案，逐条获明确同意后才可 send=true 并传入预览返回的 expectUserId，不重试未知结果。',
    { ...target, commentId: str, author: str, expect: str, content: str,
      expectUserId: { type: 'string', description: '预览返回的 24 位登录账号 ID；send=true 时必填，用于防止预览后切号误发' },
      send: { type:'boolean' } },
    ['commentId','content'], false),
];

function command(name, args) {
  const cli = [];
  if (name === 'xhs_quality') {
    for (const k of ['title','content','video']) if (args[k]) cli.push('--'+k+'='+args[k]);
    if (args.topics?.length) cli.push('--topics='+args.topics.join(','));
    if (args.images?.length) cli.push('--images',...args.images);
    if (args.ocr) cli.push('--ocr');
    return ['quality.js',cli];
  }
  if (name === 'xhs_queue') {
    if (args.mode === 'list') return ['queue.js',['list']];
    if (args.mode !== 'show' || !args.id) throw new Error('查看版本需要草稿 ID');
    return ['queue.js',['show','--id',args.id,...(args.version===undefined?[]:['--version',String(args.version)])]];
  }
  if (args.port !== undefined) cli.push('--port', String(args.port));
  if (name === 'xhs_identity') return ['identity.js',cli];
  if (args.maxPages !== undefined) cli.push('--max-pages',String(args.maxPages));
  if (args.limit !== undefined) {
    const max = name === 'xhs_read_comments' ? 1000 : 100;
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > max) throw new Error('limit 超出范围 1-' + max);
    cli.push('--limit', String(args.limit));
  }
  if (name === 'xhs_verify_note') {
    if (args.title !== undefined) cli.push('--title',args.title);
    return ['verify.js', ['--note-id',args.noteId,...cli]];
  }
  if (name === 'xhs_report') {
    if (args.offline) cli.push('--offline');
    return ['report.js',[args.mode,...cli]];
  }
  if (name === 'xhs_track_author') return ['track.js',['author','--author',args.author,...cli]];
  if (name === 'xhs_comment_todos') {
    if (args.noteId !== undefined) cli.push('--note-id',args.noteId);
    if (args.commentId !== undefined) cli.push('--comment-id',args.commentId);
    if (args.status !== undefined) cli.push('--status',args.status);
    return ['track.js',[args.mode,...cli]];
  }
  if (name === 'xhs_unread') return ['notifications.js', ['unread', ...cli]];
  if (name === 'xhs_notifications') {
    if (args.markRead !== true) throw new Error('查看列表可能清除未读标记，请先获得用户同意');
    return ['notifications.js', ['list', '--mark-read', '--tab', args.tab || 'mentions', ...cli]];
  }
  if (name === 'xhs_search') {
    if (args.compareId !== undefined) cli.push('--compare-id', args.compareId);
    return ['search.js', ['--keyword', args.keyword, ...cli]];
  }
  if (!!args.url === !!args.noteId) throw new Error('请指定 url 或 noteId 其中一个');
  if (args.url) {
    const url = new URL(args.url);
    const short = ['xhslink.com','www.xhslink.com'].includes(url.hostname) && url.pathname.length > 1;
    const note = ['www.xiaohongshu.com','xiaohongshu.com'].includes(url.hostname) &&
      /^\/(?:explore|discovery\/item|search_result)\/[a-f0-9]{24}\/?$/.test(url.pathname);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !(short || note))
      throw new Error('请提供小红书 HTTPS 笔记链接');
    cli.push('--url', url.href);
  } else {
    if (!/^[a-f0-9]{24}$/.test(args.noteId)) throw new Error('笔记 ID 无效');
    cli.push('--note-id', args.noteId);
  }
  cli.push('--json');
  if (name === 'xhs_collect_todos') return ['read-comments.js',[...cli,'--to-todos']];
  if (name === 'xhs_read_comments') {
    if (args.noReplies) cli.push('--no-replies');
    if (args.noScroll) cli.push('--no-scroll');
    return ['read-comments.js', cli];
  }
  if (!args.commentId.trim().replace(/^comment-/, '') || !args.content.trim()) throw new Error('评论 ID 和回复内容不能为空');
  cli.push('--comment-id', args.commentId, '--content=' + args.content);
  if (args.author) cli.push('--author', args.author);
  if (args.expect) cli.push('--expect', args.expect);
  if (args.expectUserId !== undefined) {
    const uid = args.expectUserId.trim();
    if (!validId(uid)) throw new Error('expectUserId 须为 24 位小红书账号 ID');
    cli.push('--expect-user-id', uid);
  }
  if (args.send === true) {
    if (!args.expectUserId || !validId(args.expectUserId.trim()))
      throw new Error('发送回复必须传入预览返回的 24 位 expectUserId，核对账号后才可发送');
    cli.push('--send');
  }
  return ['reply-comments.js', cli];
}

module.exports = { tools, command };
