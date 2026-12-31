'use strict';
/**
 * 会话与页面工具层：CDP 连接、登录态判定、浮层关闭、状态读取。
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const S = require('./selectors');
const H = require('./humanize');
const { resolveRuntime } = require('./config');
const { probeCdp, inspectCdp, attachBrowser, waitForCdp } = require('./cdp');

const ORIGIN = 'https://creator.xiaohongshu.com';
const CREATOR = ORIGIN + '/publish/publish?source=official';
const MOD_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';

/** 默认使用原有 profile；其他运行环境可通过 XHS_PROFILE 显式指定。 */
function defaultProfile() {
  return process.env.XHS_PROFILE || path.join(process.env.HOME || process.env.USERPROFILE || '.', '.workbuddy', 'xhs-profile');
}

function detectChromeBin() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const candidates = process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']
    : process.platform === 'win32'
      ? [
          path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
          path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
        ]
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];
  return candidates.find(p => p && fs.existsSync(p)) || candidates[0];
}
const CHROME_BIN = detectChromeBin();

// Publishing owns cleanup in finally. Other legacy CLI entry points still exit directly.
let throwFailures = false;
function useExceptions() { throwFailures = true; }
function fail(stage, error, extra) {
  if (throwFailures) throw Object.assign(new Error(error), {stage, extra});
  console.log(JSON.stringify(Object.assign({ ok: false, stage, error }, extra || {})));
  process.exit(1);
}

/**
 * 组装 Chrome 启动参数。
 * 云端实测（Muse VM，2026-12-16）：出网须经平台代理，Chrome 直连代理 CONNECT
 * 失败，需本机回环中继并以 --proxy-server 指向中继；另需 --disable-http2
 * --disable-quic 登录页才完整渲染。把这类环境差异收进环境变量，避免写死：
 *   XHS_PROXY_SERVER  如 http://127.0.0.1:18080
 *   XHS_CHROME_ARGS   额外参数，空格分隔，如 "--disable-http2 --disable-quic"
 * 沙箱：root 运行 Chrome 必须 --no-sandbox；非 root 默认保留沙箱，
 * 仅在 XHS_NO_SANDBOX=1 时显式关闭（云端 VM 实测非 root 沙箱不可用：
 * AppArmor 限制 unprivileged user namespace 且 chrome_sandbox 非 setuid，
 * 详见 docs/muse-p0-cloud-verify.md）。
 */
function buildChromeArgs(opt, env = process.env) {
  const headless = env.XHS_HEADLESS === '1';
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const args = [
    ...(headless ? ['--headless=new'] : []),
    `--user-data-dir=${opt.profile}`,
    '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${opt.port}`,
    ...(isRoot || env.XHS_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
    '--disable-gpu', '--disable-software-rasterizer',
    '--no-first-run', '--no-default-browser-check',
  ];
  if (env.XHS_PROXY_SERVER) args.push(`--proxy-server=${env.XHS_PROXY_SERVER}`);
  if (env.XHS_CHROME_ARGS) args.push(...env.XHS_CHROME_ARGS.split(/\s+/).filter(Boolean));
  args.push(CREATOR);
  return args;
}

/**
 * 登录状态分类。
 *
 * ip_risk 只认明确证据：error_code=300012，或 URL/页面文本明确出现
 * "IP at risk"（云端实测：点击扫码入口后跳转 website-login/error，
 * 二维码不展示；此时应明确报告并停止，不绕过风控）。其他登录错误
 * （如 website-login/error 带别的错误码）不能一律归类为 IP 风控，
 * 落入 unknown，由上层按无法确认处理。
 *
 * ready / login_required 只认预期创作平台页面：URL 必须属于
 * creator.xiaohongshu.com。停留在其他页面（旧页面、错误页、about:blank）
 * 即使文本里恰好有就绪文案，也不能判定登录就绪。
 */
function classifyLoginState(st) {
  let parsed;
  try { parsed = new URL(st?.url); } catch { return 'unknown'; }
  if (parsed.protocol === 'chrome-error:') return 'unavailable';
  if (parsed.origin !== ORIGIN && parsed.origin !== 'https://www.xiaohongshu.com') return 'unknown';
  const login = /^\/login(?:\/|$)/.test(parsed.pathname);
  const loginError = /^\/website-login\/error\/?$/.test(parsed.pathname);
  if (parsed.searchParams.get('error_code') === '300012' ||
      ((login || loginError) && (/\bIP at risk\b/i.test(parsed.searchParams.get('error_msg')) || /\bIP at risk\b/i.test(st.text))))
    return 'ip_risk';
  if (parsed.origin !== ORIGIN) return 'unknown';
  if (login) return 'login_required';
  if (/^\/publish\/publish\/?$/.test(parsed.pathname) && st.ready) return 'ready';
  return 'unknown';
}

function decideLoginOutcome(navError, beforeOrigin, st) {
  if (navError) {
    if (navError.name !== 'TimeoutError' || !st?.url || st.url === 'about:blank') return 'unavailable';
    if (!Number.isFinite(beforeOrigin) || !Number.isFinite(st.timeOrigin) || st.timeOrigin === beforeOrigin)
      return 'unavailable';
  }
  return classifyLoginState(st);
}

async function pingPort(port) {
  return (await probeCdp(Number(port))).status === 'ready';
}

/** 清理已死 PID 留下的 Chrome Singleton 锁，避免新实例拉不起来 */
function cleanStaleLock(profileDir) {
  const lockPath = path.join(profileDir, 'SingletonLock');
  let target = '';
  try { target = fs.readlinkSync(lockPath); } catch { return; }
  const m = target.match(/-(\d+)$/);
  if (!m) return;
  const pid = Number(m[1]);
  try {
    process.kill(pid, 0);
    return; // 进程仍在运行，不清理
  } catch (e) {
    if (e.code !== 'ESRCH') return;
  }
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try { fs.unlinkSync(path.join(profileDir, name)); } catch {}
  }
}

// 不调用 bringToFront，避免在已登录的发布页卡住。仅在连接被拒且没有
// profile 冲突时启动，避免向其他服务或其他账号的 Chrome 发送业务指令。
async function connect(opt = {}) {
  const runtime = resolveRuntime(opt);
  const state = await inspectCdp(runtime);
  if (state.profileConflict || state.status === 'occupied') fail('chrome', state.error);
  let started = 'attached';
  if (state.status === 'refused' && opt.resumeToken) fail('chrome', '原浏览器未连接，未重新上传。核对草稿后可加 --restart-editor 单独预览');
  if (state.status === 'refused') {
    if (!fs.existsSync(CHROME_BIN)) fail('chrome', `找不到 Chrome：${CHROME_BIN}（可用 CHROME_BIN 指定）`);
    const headless = process.env.XHS_HEADLESS === '1';
    if (process.platform === 'linux' && !headless && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
      fail('runtime', '无图形显示环境；请配置可交互显示，或显式设置 XHS_HEADLESS=1 并自行验证登录');
    cleanStaleLock(runtime.profile);
    const child = spawn(CHROME_BIN, buildChromeArgs(runtime), { detached: true, stdio: 'ignore' });
    const spawnFailed = new Promise((_, reject) => child.once('error', reject));
    child.unref();
    try { await Promise.race([waitForCdp(runtime), spawnFailed]); }
    catch (e) { fail('chrome', e.message); }
    started = 'spawned';
  }

  let browser, page;
  try {
    browser = await attachBrowser(runtime);
    page = await chooseWorkingPage(browser, opt);
    if (!page) throw new Error('没有可用的浏览器标签页');
    if (opt.freshPage) {
      page.on('dialog', d => {
        if (d.type() === 'beforeunload') d.accept().catch(() => {});
      });
    }
    // 冷启动时主框架可能尚未建立，短暂等待后再检查同一页。失败不交给业务层。
    try { await page.waitForFunction('document.readyState !== "loading"', { timeout: 15000 }); }
    catch (e) {
      if (!/main frame too early|Execution context was destroyed/i.test(e.message)) throw e;
      await H.sleep(500);
      await page.waitForFunction('document.readyState !== "loading"', { timeout: 15000 });
    }
    return { browser, page, started };
  } catch (e) {
    if (page && opt.freshPage && !opt.resumeToken) await page.close().catch(() => {});
    if (browser) await browser.disconnect().catch(() => {});
    fail('chrome', e.message);
  }
}

/** 只接受创作平台的精确 origin，不能用字符串包含判断主机名。 */
function isCreatorPageUrl(value) {
  try { return new URL(value).origin === ORIGIN; }
  catch { return false; }
}

/**
 * 选择本次运行的工作页。默认复用已有创作页；freshPage 为真时新建标签页，
 * 避免把上一轮草稿、输入状态或旧页面带回下一次运行。
 */
async function chooseWorkingPage(browser, opt) {
  if (opt.resumeToken) return require('./resume').findEditor(browser, opt.resumeToken);
  if (!opt.freshPage) {
    const existing = (await browser.pages()).find(p => isCreatorPageUrl(p.url()));
    if (existing) return existing;
  }
  // 没有合适的创作页时新建，绝不退回到用户的其他标签页。
  return browser.newPage();
}

async function ensureLoggedIn(page, opt) {
  const beforeOrigin = await page.evaluate(() => performance.timeOrigin).catch(() => null);
  let navError = null;
  try {
    await page.goto(CREATOR, { waitUntil: 'domcontentloaded', timeout: 60000 });
  } catch (e) {
    if (e.name !== 'TimeoutError') fail('login', '导航到创作平台失败', { loginStatus: 'unavailable', detail: e.message });
    navError = e;
  }
  const check = () => page.evaluate((readyText) => ({
    url: location.href,
    timeOrigin: performance.timeOrigin,
    ready: !!document.body && document.body.innerText.includes(readyText),
    text: document.body && /^\/(?:login|website-login)(?:\/|$)/.test(location.pathname) ? document.body.innerText.slice(0, 2000) : '',
  }), S.READY_TEXT);
  // 轮询等待页面落定：登录页 / 已登录就绪 / IP 风控错误页，任一出现即判定。
  // 云端登录页完整渲染实测约 15s，固定 sleep 3.5s 不够。导航已失败时
  // 只给短窗口等待新文档渲染，避免在旧页面上空等。
  let st = null;
  let cls = 'unknown';
  const settleDeadline = Date.now() + (navError ? 15000 : 60000);
  while (Date.now() < settleDeadline) {
    st = await check().catch(() => null);
    cls = decideLoginOutcome(navError, beforeOrigin, st);
    if (cls !== 'unknown') break;
    await H.sleep(2000);
  }
  if (!st || cls === 'unavailable' || (navError && cls === 'unknown'))
    fail('login', '无法读取创作平台页面', { loginStatus: 'unavailable', url: st?.url, detail: navError && navError.message });
  if (cls === 'ready') return 'already';
  if (cls === 'ip_risk')
    fail('login', '小红书风控拦截：当前出口 IP 被判定有风险（error_code=300012 / IP at risk），二维码不展示。请更换网络环境后重试，不要反复尝试登录', { loginStatus: 'ip_risk', url: st.url });
  if (opt.loginWait <= 0) {
    fail('login', cls === 'login_required' ? '创作平台尚未登录，请在此运行环境的浏览器中扫码或短信登录'
      : '无法确认登录状态，请检查创作平台页面',
      { loginStatus: cls, url: st.url, detail: navError && navError.message });
  }
  console.error('等待登录：请在当前运行环境的浏览器中完成登录；本机和云端登录态不共享。');
  const deadline = Date.now() + opt.loginWait * 1000;
  while (Date.now() < deadline) {
    await H.sleep(3000);
    st = await check().catch(() => st);
    const c = decideLoginOutcome(navError, beforeOrigin, st);
    if (c === 'unavailable') fail('login', '无法加载创作平台页面', { loginStatus: c, url: st.url });
    if (c === 'ready') return 'logged-in-now';
    if (c === 'ip_risk')
      fail('login', '小红书风控拦截：当前出口 IP 被判定有风险（error_code=300012 / IP at risk），二维码不展示。请更换网络环境后重试，不要反复尝试登录', { loginStatus: 'ip_risk', url: st.url });
  }
  fail('login', `等待登录超时（${opt.loginWait}s）。请完成登录后重试`, { loginStatus: decideLoginOutcome(navError, beforeOrigin, st), url: st.url });
}

/**
 * 关掉挡住发布 tab 的浮层：Esc → 点空白 → 摘节点（参考项目三级降级）。
 * 实测"加载中"弹窗会污染输入，发布前必须先清场。
 */
async function dismissOverlay(page) {
  await page.keyboard.press('Escape');
  await H.sleep(250);
  const has = () => page.evaluate(sel => !!document.querySelector(sel), S.POPOVER).catch(() => false);
  if (!(await has())) return false;
  await page.mouse.click(380 + Math.floor(Math.random() * 100), 20 + Math.floor(Math.random() * 60));
  await H.sleep(250);
  if (!(await has())) return true;
  await page.evaluate(sel => document.querySelectorAll(sel).forEach(e => e.remove()), S.POPOVER).catch(() => {});
  return true;
}

async function switchToImageTab(page) {
  await dismissOverlay(page);
  const ok = await page.evaluate((sels, readyText) => {
    for (const sel of sels) {
      const tab = Array.from(document.querySelectorAll(sel))
        .find(e => (e.innerText || '').includes(readyText));
      if (tab) { tab.click(); return true; }
    }
    return false;
  }, S.IMAGE_TAB, S.READY_TEXT);
  if (!ok) fail('tab', '未找到「上传图文」标签页，页面结构可能已变化');
  await H.delay('after_click');
}

/** 读取页面状态用于 dry-run 自查 / 发布校验 */
async function readState(page) {
  return page.evaluate((S) => {
    const q = sels => {
      for (const s of sels) { const e = document.querySelector(s); if (e) return e; }
      return null;
    };
    const titleEl = q(S.TITLE_INPUT);
    // 编辑器定位与 Flow.pickEditorSel 保持同一套 5 级选择器 + placeholder 兜底
    let ed = q(S.EDITOR);
    if (!ed) {
      const hint = document.querySelector(`[data-placeholder="${S.EDITOR_PLACEHOLDER}"]`);
      ed = hint ? (hint.closest('[role="textbox"]') || hint.parentElement) : null;
    }
    const body = ed ? ed.innerText : '';
    // 去重取并集：TOPIC_NODE 里两个选择器命中同一批节点，旧版 reduce 相加会让计数翻倍
    const topicSet = new Set();
    if (ed) for (const sel of S.TOPIC_NODE) ed.querySelectorAll(sel).forEach(e => topicSet.add(e));
    const topicCount = topicSet.size;
    return {
      title: titleEl ? titleEl.value : '',
      bodyText: ed ? body : null,
      bodyLength: body.length,
      paragraphs: body.split('\n').filter(l => l.trim()).length,
      topicCount,
      imageCounter: (document.body.innerText.match(/\d+\s*\/\s*18/) || [''])[0],
      lengthError: (document.querySelector(S.LENGTH_ERROR) || {}).innerText || '',
      hasError: /未通过|违规|请填写|不能为空|超过最大字数/.test(document.body.innerText),
      url: location.href,
    };
  }, S);
}

/**
 * 笔记管理页：读最近 N 条笔记。noteId 藏在卡片的 data-impression JSON 里。
 * 只读，不点任何按钮 —— 用于取 noteId 去编辑、或确认某条是否真的发出去了。
 */
async function listNotes(page, limit = 10) {
  return page.evaluate((cardSel, titleSel, limit) => {
    const cards = [...document.querySelectorAll(cardSel)].slice(0, limit);
    return cards.map(c => {
      const imp = c.getAttribute('data-impression') || '';
      const m = imp.match(/"noteId":"([0-9a-f]+)"/);
      const t = c.querySelector(titleSel);
      const lines = (c.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
      return { noteId: m ? m[1] : '', title: t ? t.innerText.trim() : (lines[0] || ''), lines: lines.slice(0, 4) };
    });
  }, S.NOTE_CARD, S.NOTE_TITLE, limit).catch(() => []);
}

/** 取笔记管理页第一张卡片的 noteId（发布成功后回填发布记录） */
async function readFirstNoteId(page) {
  const list = await listNotes(page, 1);
  return list.length ? list[0].noteId : '';
}

module.exports = {
  ORIGIN, CREATOR, CHROME_BIN, MOD_KEY, fail, useExceptions, connect, defaultProfile, ensureLoggedIn, dismissOverlay,
  switchToImageTab, readState, pingPort, listNotes, readFirstNoteId, chooseWorkingPage, isCreatorPageUrl,
  buildChromeArgs, classifyLoginState, decideLoginOutcome,
};
