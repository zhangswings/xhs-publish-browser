'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const base = path.join(__dirname, '..');
const reply = require('../scripts/reply-comments.js');

function cli(args, extraEnv = {}, nodeArgs = []) {
  return spawnSync(process.execPath, [...nodeArgs, 'scripts/reply-comments.js', ...args], {
    cwd: base, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, XHS_EXPECT_USER_ID: '', ...extraEnv },
  });
}

function tmpFile(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-reply-test-'));
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
}

test('reply-comments: --help 输出用法且不连接浏览器', () => {
  const r = cli(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /dry-run/);
  assert.match(r.stdout, /--send/);
  assert.match(r.stdout, /安全边界/);
});

test('reply-comments: 未知参数、布尔取值非法与裸参数均按用法错误退出', () => {
  for (const args of [['--nope'], ['positional'], ['--send=maybe'], ['--port', 'abc'], ['--gap', '-5']]) {
    const r = cli(args);
    assert.equal(r.status, 2, `args=${args.join(' ')} stderr=${r.stderr}`);
  }
});

test('reply-comments: 缺少目标、缺少文案与文案为空在连接浏览器前被拒绝', () => {
  const missingTarget = cli(['--url', 'https://xhslink.com/o/xxxx', '--content', 'hi']);
  assert.equal(missingTarget.status, 2);
  assert.match(missingTarget.stderr, /commentId/);

  const noContent = cli(['--url', 'https://xhslink.com/o/xxxx', '--comment-id', 'abc']);
  assert.equal(noContent.status, 2);
  assert.match(noContent.stderr, /缺少回复内容/);

  const empty = cli(['--url', 'https://xhslink.com/o/xxxx', '--comment-id', 'abc', '--content', '  \n ']);
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /为空/);

  const both = cli(['--url', 'https://xhslink.com/o/xxxx', '--comment-id', 'abc', '--content', 'hi', '--content-file', tmpFile('r.txt', 'hi')]);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /只能给一个/);
});

test('reply-comments: 超长文案与非法 plan 被拒绝', () => {
  const long = cli(['--url', 'https://xhslink.com/o/xxxx', '--comment-id', 'abc', '--content', '字'.repeat(1001)]);
  assert.equal(long.status, 2);
  assert.match(long.stderr, /超过 1000 字/);

  const badJson = cli(['--url', 'https://xhslink.com/o/xxxx', '--plan', tmpFile('p.json', '{oops')]);
  assert.equal(badJson.status, 2);
  assert.match(badJson.stderr, /合法 JSON/);

  const notArray = cli(['--url', 'https://xhslink.com/o/xxxx', '--plan', tmpFile('p.json', '{"commentId":"a","text":"b"}')]);
  assert.equal(notArray.status, 2);
  assert.match(notArray.stderr, /非空数组/);

  const emptyArray = cli(['--url', 'https://xhslink.com/o/xxxx', '--plan', tmpFile('p.json', '[]')]);
  assert.equal(emptyArray.status, 2);
  assert.match(emptyArray.stderr, /非空数组/);

  const noText = cli(['--url', 'https://xhslink.com/o/xxxx', '--plan', tmpFile('p.json', JSON.stringify([{ commentId: 'a' }]))]);
  assert.equal(noText.status, 2);
  assert.match(noText.stderr, /缺少回复文案/);

  const incompleteLocator = cli(['--url', 'https://xhslink.com/o/xxxx', '--plan', tmpFile('p.json', JSON.stringify([{ author: '甲', text: 'hi' }]))]);
  assert.equal(incompleteLocator.status, 2);
  assert.match(incompleteLocator.stderr, /commentId/);

  const mixed = cli(['--url', 'https://xhslink.com/o/xxxx', '--plan', tmpFile('p.json', JSON.stringify([{ commentId: 'a', text: 'b' }])), '--content', 'hi']);
  assert.equal(mixed.status, 2);
  assert.match(mixed.stderr, /不能与/);
});

test('reply-comments: 缺少笔记地址按用法错误退出', () => {
  const r = cli(['--comment-id', 'abc', '--content', 'hi']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /缺少 --url/);
});

test('reply-comments: parseArgs 支持布尔显式取值与 = 形式', () => {
  const a = reply.parseArgs(['--url', 'u', '--send=0', '--force=true', '--gap=100', '--plan', 'p.json', '--no-reload-verify']);
  assert.equal(a.send, false);
  assert.equal(a.force, true);
  assert.equal(a.gap, '100');
  assert.equal(a.plan, 'p.json');
  assert.equal(a.noReloadVerify, true);
  assert.equal(reply.parseArgs(['--send']).send, true);
});

test('reply-comments: loadPlan 归一化 id/content 别名、单行化文案并去掉 comment- 前缀', () => {
  const plan = tmpFile('plan.json', JSON.stringify([
    { id: 'comment-aaaaaaaaaaaaaaaaaaaaaaaa', author: '甲', expect: '原文', content: '第一行\n\n第二行  ' },
    { commentId: 'comment-bbbbbbbbbbbbbbbbbbbbbbbb', text: '  直接给文案  ' },
  ]));
  const targets = reply.loadPlan({ plan });
  assert.equal(targets.length, 2);
  assert.equal(targets[0].commentId, 'aaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(targets[0].author, '甲');
  assert.equal(targets[0].expect, '原文');
  assert.equal(targets[0].text, '第一行 第二行');
  assert.equal(targets[1].commentId, 'bbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(targets[1].text, '直接给文案');
});

test('reply-comments: loadPlan 单条模式读取 content-file 并保留空白折叠', () => {
  const file = tmpFile('reply.txt', '  第一句\n第二句\u00a0  \n');
  const targets = reply.loadPlan({ contentFile: file, commentId: 'comment-abc', author: '甲', expect: '原文' });
  assert.equal(targets.length, 1);
  assert.equal(targets[0].commentId, 'abc');
  assert.equal(targets[0].text, '第一句 第二句');
});

test('reply-comments: buildUrl 透传短链并按 noteId 构造探索页地址', () => {
  assert.equal(reply.buildUrl({ url: 'https://xhslink.com/o/xxxx' }), 'https://xhslink.com/o/xxxx');
  assert.equal(reply.buildUrl({ noteId: 'cccccccccccccccccccccccc' }), 'https://www.xiaohongshu.com/explore/cccccccccccccccccccccccc');
  assert.equal(
    reply.buildUrl({ noteId: 'abc', xsecToken: 'a+b/c=' }),
    'https://www.xiaohongshu.com/explore/abc?xsec_token=a%2Bb%2Fc%3D&xsec_source=pc_share'
  );
  assert.equal(reply.buildUrl({}), null);
});

test('reply-comments: oneLine 与 squeeze 处理换行、全角空格与零宽字符', () => {
  assert.equal(reply.oneLine('a\r\n\r\n  b\t c\u00a0'), 'a b c');
  assert.equal(reply.squeeze('你 好\u200b\n世界'), '你好世界');
});

test('reply-comments: resolveExpectedUserId 与 --send 账号校验在连接前执行', () => {
  const a = 'a'.repeat(24), b = 'b'.repeat(24);
  assert.equal(reply.resolveExpectedUserId({}, {}), '');
  assert.equal(reply.resolveExpectedUserId({ send: false }, {}), '');
  assert.equal(reply.resolveExpectedUserId({ send: true, expectUserId: a }, {}), a);
  assert.equal(reply.resolveExpectedUserId({ send: true }, { XHS_EXPECT_USER_ID: a }), a);
  assert.throws(() => reply.resolveExpectedUserId({ send: true }, {}), /expect-user-id/);
  assert.throws(() => reply.resolveExpectedUserId({ expectUserId: 'bad' }, {}), /24/);
  assert.throws(() => reply.resolveExpectedUserId({}, { XHS_EXPECT_USER_ID: 'bad' }), /24/);
  assert.throws(() => reply.resolveExpectedUserId({ send: true, expectUserId: a }, { XHS_EXPECT_USER_ID: b }), /不一致/);

  const missing = cli(['--note-id', a, '--comment-id', 'c1', '--content', 'hi', '--send']);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /--expect-user-id/);

  const invalidArg = cli(['--note-id', a, '--comment-id', 'c1', '--content', 'hi', '--expect-user-id', 'bad']);
  assert.equal(invalidArg.status, 2);
  assert.match(invalidArg.stderr, /24/);

  const invalidEnv = cli(['--note-id', a, '--comment-id', 'c1', '--content', 'hi', '--send'], { XHS_EXPECT_USER_ID: 'bad' });
  assert.equal(invalidEnv.status, 2);
  assert.match(invalidEnv.stderr, /24/);

  const mismatch = cli(['--note-id', a, '--comment-id', 'c1', '--content', 'hi', '--send', '--expect-user-id', a], { XHS_EXPECT_USER_ID: b });
  assert.equal(mismatch.status, 2);
  assert.match(mismatch.stderr, /不一致/);
});

test('reply-comments: 预览记录账号 A，切换至账号 B 后 --send 在点击前中止', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-reply-acct-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const profile = path.join(dir, 'profile');
  const preload = path.join(dir, 'mock-cdp.cjs');
  const clicksFile = path.join(dir, 'clicks.log');
  const noteId = 'c'.repeat(24), userA = 'a'.repeat(24), userB = 'b'.repeat(24);
  const noteUrl = `https://www.xiaohongshu.com/explore/${noteId}`;

  fs.writeFileSync(preload, `
    'use strict';
    const fs = require('node:fs');
    const cdp = require(${JSON.stringify(path.join(base, 'lib/cdp.js'))});
    const clicksFile = process.env.MOCK_CLICKS_FILE;
    const recordClick = label => fs.appendFileSync(clicksFile, label + '\\n');
    const mockPage = {
      url: () => process.env.MOCK_NOTE_URL,
      goto: async () => {},
      waitForSelector: async () => {},
      close: async () => {},
      mouse: { move: async () => {}, wheel: async () => {}, click: async () => recordClick('submit') },
      keyboard: { type: async () => {} },
      evaluate: async (fn, arg) => {
        const src = fn.toString();
        if (fn.name === 'pageIdentity') return { userId: process.env.MOCK_USER_ID, nickname: '模拟账号' };
        if (src.includes('__xhsReplyExpanded')) return 0;
        if (src.includes('note-scroller') && src.includes('dispatchEvent')) return { cnt: 1, top: 100, h: 100, ch: 100 };
        if (src.includes('note-scroller') && src.includes('clientHeight')) return { cnt: 1, top: 100, h: 100, ch: 100 };
        if (src.includes('#detail-title')) return { url: process.env.MOCK_NOTE_URL, noteId: '${noteId}', title: '测试笔记', author: '作者', commentCountShown: '1' };
        if (src.includes('matchedBy')) {
          return {
            ok: true, matchedBy: 'id', isSub: false,
            target: { id: 'c1', author: '评论者', authorId: 'd'.repeat(24), isAuthor: false, text: '你好', date: '今天' },
            existing: null, replyIds: [], uncertain: false, hasThread: true,
          };
        }
        if (src.includes('draft_present')) { recordClick('reply'); return 'reply_box_missing'; }
        return 0;
      },
    };
    const mockBrowser = { newPage: async () => mockPage, disconnect: async () => {} };
    cdp.attachBrowser = async () => mockBrowser;
    cdp.newBackgroundPage = async () => mockPage;
  `);

  const common = ['--url', noteUrl, '--comment-id', 'c1', '--content', '谢谢', '--no-scroll', '--json'];
  const baseEnv = { XHS_ACCOUNT: '', XHS_PROFILE: profile, MOCK_NOTE_URL: noteUrl, MOCK_CLICKS_FILE: clicksFile };
  fs.writeFileSync(clicksFile, '');

  const preview = cli(common, { ...baseEnv, MOCK_USER_ID: userA }, ['-r', preload]);
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  const previewOut = JSON.parse(preview.stdout);
  assert.equal(previewOut.ok, true);
  assert.equal(previewOut.dryRun, true);
  assert.equal(previewOut.identity.userId, userA);
  assert.equal(previewOut.results[0].status, 'preview');
  assert.equal(fs.readFileSync(clicksFile, 'utf8'), '');
  const lastLoginPath = path.join(profile + '.xhs-state', 'last-login.json');
  assert.equal(JSON.parse(fs.readFileSync(lastLoginPath, 'utf8')).userId, userA);

  const send = cli([...common, '--send', '--expect-user-id', userA], { ...baseEnv, MOCK_USER_ID: userB }, ['-r', preload]);
  assert.equal(send.status, 1, send.stdout + send.stderr);
  assert.match(send.stderr, /不一致/);
  assert.equal(fs.readFileSync(clicksFile, 'utf8'), '');
  assert.equal(JSON.parse(fs.readFileSync(lastLoginPath, 'utf8')).userId, userA);
});
