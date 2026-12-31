'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { options, readCount, normalizeCard, analyze, snapshot, search } = require('../lib/search');
const { insights } = require('../lib/comment-insights');

const id = 'a'.repeat(24), other = 'b'.repeat(24);
const card = { id, title: '地铁月票怎么买', likedCount: '12', commentCount: '0', collectedCount: '2', sharedCount: '1' };

test('搜索参数和评论数量在连接前校验', () => {
  assert.deepEqual(options({ keyword: ' 月票 ', 'compare-id': id }), { keyword: '月票', compareId: id, limit: 20 });
  for (const values of [{}, { keyword: ' ' }, { keyword: 'a', limit: '101' }, { keyword: 'a', 'compare-id': 'abc' }])
    assert.throws(() => options(values), /用法/);
  for (const script of ['search.js', 'read-comments.js']) {
    const run = spawnSync(process.execPath, [path.join(__dirname, '../scripts', script), '--limit', '0'], { encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    assert.match(run.stdout + run.stderr, /limit/);
  }
});

test('页面数字保留零值，标注近似值，未知值不当零', () => {
  assert.deepEqual(['0','1.2万','2亿','1,234','99+','1.2','赞','-','1,2',null].map(readCount),
    [0,12000,200000000,1234,99,null,null,null,null,null]);
  const row = normalizeCard({ ...card, likedCount: '1万+', sharedCount: undefined });
  assert.deepEqual(row.approximate, ['likes']);
  assert.equal(row.interactions, null);
  assert.equal(row.comments, 0);
});

test('竞品只与可比样本比较，排除自身，按相同名次处理并列值', () => {
  const rows = [normalizeCard(card), normalizeCard({ ...card, id: other, likedCount: '20', sharedCount: null }),
    normalizeCard({ ...card, id: 'c'.repeat(24) })];
  const { metrics, comparison } = analyze(rows, id);
  assert.equal(metrics.likes.median, 12);
  assert.equal(metrics.interactions.median, 15);
  assert.equal(metrics.interactions.coverage, 2);
  assert.equal(metrics.likes.top[0].noteId, other);
  assert.deepEqual(comparison.metrics.likes, { value: 12, peerCount: 2, peerMedian: 16, rank: 2, delta: -4 });
  assert.equal(analyze(rows, 'd'.repeat(24)).comparison.found, false);
  assert.equal(analyze(rows.slice(0,1), id).comparison.metrics.likes.delta, null);
});

test('页面提取过滤热词与直播、拒绝错词和验证页、不含令牌', () => {
  const feed = { modelType: 'note', id, xsecToken: 'secret', noteCard: {
    type: 'video', displayTitle: '地铁', user: { nickName: '作者' }, interactInfo: { likedCount: '9' },
  } };
  const search = { searchContext: { value: { keyword: '地铁' } },
    feeds: { _value: [{ modelType: 'live_v2' }, { modelType: 'hot_query' }, feed] } };
  const ctx = { URL, location: { href: 'https://www.xiaohongshu.com/search_result?keyword=地铁' },
    document: { querySelector: () => null }, window: { __INITIAL_STATE__: { search } } };
  const read = () => vm.runInNewContext('(' + snapshot.toString() + ')("地铁")', ctx);
  assert.equal(read().cards.length, 1);
  ctx.location.href = 'https://www.xiaohongshu.com/search_result/?keyword=地铁';
  assert.equal(read().cards[0].author, '作者');
  assert.ok(!JSON.stringify(read()).includes('secret'));
  search.searchContext.value.keyword = '其他';
  assert.equal(read(), null);
  ctx.location.href = 'https://www.xiaohongshu.com/website-login/captcha';
  assert.match(read().error, /登录/);
});

test('搜索正确编码关键词，去重后限制样本并区分空结果和访问失败', async () => {
  const opt = options({ keyword: '地铁 & 退款 + #', limit: '2' });
  let url;
  const page = {
    goto: async value => { url = value; },
    evaluate: async () => ({ cards: [card, card, { ...card, id: other }] }),
  };
  const data = await search(page, opt);
  assert.equal(new URL(url).searchParams.get('keyword'), opt.keyword);
  assert.equal(data.count, 2);
  assert.equal(data.stop, 'limit');
  page.evaluate = async () => ({ cards: [], empty: true });
  assert.equal((await search(page, opt)).count, 0);
  page.evaluate = async () => ({ error: '要求登录' });
  await assert.rejects(search(page, opt), /要求登录/);
});

test('洞察按非作者样本去重，区分疑问、作者回复、常见词与高赞', () => {
  const input = [
    { id: '1', text: '地铁 地铁 票价多少？', likes: '2',
      replies: [{ id: '2', text: '原价', isAuthor: true, likes: '9000' }] },
    { id: '3', text: '地铁 能退吗', likes: '0', replies: [
      { id: '4', text: '听说可以', likes: '1.2万' }, { id: '4', text: '听说可以', likes: '1.2万' }] },
    { id: '5', text: '地铁', likes: '0' },
    { id: '6', text: '作者自己的疑问？', isAuthor: true, likes: 100 },
  ];
  const summary = insights(input);
  assert.equal(summary.audienceComments, 4);
  assert.equal(summary.questionThreads, 2);
  assert.equal(summary.threadsWithAuthorReply, 1);
  assert.equal(summary.questionsWithoutObservedAuthorReply, 1);
  assert.equal(summary.questionsToReview[0].commentId, '3');
  assert.equal(summary.mostLiked[0].commentId, '4');
  assert.deepEqual(summary.recurringTerms[0], { word: '地铁', comments: 3 });
  assert.deepEqual(insights([]).questionsToReview, []);
});
