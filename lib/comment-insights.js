'use strict';

const { readCount } = require('./search');
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const common = new Set('这个 那个 你们 我们 他们 可以 就是 还有 怎么 什么 为什么 真的 但是 一个 已经 还是 现在 自己 觉得 回复 作者 谢谢 请问'.split(' '));
const question = /[?？]|(?:吗|么|嘛)[呀啊哈呢！!。\s]*$|怎么|怎样|如何|请问|求问|什么|多少|哪里|哪儿|能否|能不能|可不可以|有没有|是否/;

// 只描述实际读取的非作者发言。未展开、未加载的回复可能改变观察结果。
function insights(threads) {
  const seen = new Set(), terms = new Map();
  const comments = [], questions = [];
  let withAuthorReply = 0;
  for (const thread of threads) {
    const replies = thread.replies || [];
    const authorReplySeen = replies.some(r => r.isAuthor);
    if (authorReplySeen) withAuthorReply++;
    for (const item of [thread, ...replies]) {
      const text = String(item.text || '').trim();
      if (item.isAuthor || !text || (item.id && seen.has(item.id))) continue;
      if (item.id) seen.add(item.id);
      const entry = { commentId: item.id, threadId: thread.id, text, likes: readCount(item.likes) };
      comments.push(entry);
      if (item === thread && question.test(text)) questions.push({ ...entry, authorReplySeen });

      const words = new Set();
      for (const { segment, isWordLike } of segmenter.segment(text.toLowerCase())) {
        if (isWordLike && segment.length > 1 && /\p{L}/u.test(segment) && !common.has(segment)) words.add(segment);
      }
      for (const word of words) terms.set(word, (terms.get(word) || 0) + 1);
    }
  }
  const mostLiked = (a, b) => (b.likes ?? -1) - (a.likes ?? -1);
  const noAuthorReplySeen = questions.filter(q => !q.authorReplySeen);
  return {
    scope: '仅限已读取的评论样本，疑问按文字规则识别，未见作者回复不代表尚未答复',
    audienceComments: comments.length,
    threadsWithAuthorReply: withAuthorReply,
    questionThreads: questions.length,
    questionsWithoutObservedAuthorReply: noAuthorReplySeen.length,
    questionsToReview: noAuthorReplySeen.sort(mostLiked).slice(0, 10),
    mostLiked: comments.filter(c => c.likes > 0).sort(mostLiked).slice(0, 5),
    recurringTerms: [...terms].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1])
      .slice(0, 10).map(([word, comments]) => ({ word, comments })),
  };
}

module.exports = { insights };
