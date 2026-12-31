'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const { resolveRuntime } = require('./config');

// 只有明确拒绝连接才可尝试启动。超时不代表端口空闲，HTTP 200 也不代表 CDP。
async function probeCdp(port) {
  const occupied = { status: 'occupied', error: `端口 ${port} 已占用，未返回有效的本机 Chrome CDP 端点` };
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      redirect: 'manual', signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return occupied;
    const info = await response.json();
    if (!/^(?:HeadlessChrome|Chrome|Chromium)\//.test(info?.Browser)) return occupied;
    const ws = new URL(info.webSocketDebuggerUrl);
    if (ws.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(ws.hostname)
      || Number(ws.port || 80) !== port || ws.username || ws.password
      || !/^\/devtools\/browser\/[\w-]+$/.test(ws.pathname)) return occupied;
    return { status: 'ready', endpoint: `ws://127.0.0.1:${port}${ws.pathname}`, browser: info.Browser };
  } catch (e) {
    if (e.cause?.code === 'ECONNREFUSED') return { status: 'refused', error: `端口 ${port} 未启动 CDP` };
    if (response && e.name !== 'TimeoutError') return occupied;
    return { status: 'unavailable', error: `端口 ${port} 探测超时或不可用，请检查独立 Chrome` };
  }
}

// 只处理可确认的绝对目录，兼容空格、软链接和 macOS 的 /tmp → /private/tmp。
// 命令行可能含代理凭证，始终在本地解析，不写入诊断或异常。
function matchesProfile(command, profile) {
  const raw = command?.match(/(?:^|\s)"?--user-data-dir=(.+?)(?=\s+--|$)/)?.[1]?.replace(/^"|"$/g, '');
  if (!raw || !path.isAbsolute(raw)) return null;
  try { return fs.realpathSync(raw) === fs.realpathSync(profile); }
  catch { return fs.existsSync(raw) && !fs.existsSync(profile) ? false : null; }
}

function profilePort(profile) {
  if (!['darwin', 'linux'].includes(process.platform)) return null;
  try {
    const pid = fs.readlinkSync(path.join(profile, 'SingletonLock')).match(/-(\d+)$/)?.[1];
    if (!pid) return null;
    const command = execFileSync('ps', ['-ww', '-p', pid, '-o', 'command='], {
      encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!/chrome|chromium/i.test(command) || !matchesProfile(command, profile)) return null;
    const port = Number(command.match(/(?:^|\s)--remote-debugging-port=(\d+)(?:\s|$)/)?.[1]);
    return port > 0 && port <= 65535 ? port : null;
  } catch { return null; }
}

async function inspectCdp({ port, profile }) {
  const state = await probeCdp(port);
  const active = profilePort(profile);
  const profileConflict = active !== null && active !== port;
  if (profileConflict) state.error = `指定 profile 已在端口 ${active} 运行，与请求端口 ${port} 不同。请核对账号并设置 XHS_PORT=${active}，或使用独立 profile`;
  return { ...state, profilePort: active, profileConflict };
}

async function waitForCdp(runtime) {
  const deadline = Date.now() + 14000;
  do {
    const state = await inspectCdp(runtime);
    if (state.profileConflict || state.status === 'occupied') throw new Error(state.error);
    if (state.status === 'ready') return;
    await sleep(400);
  } while (Date.now() < deadline);
  throw new Error(`Chrome 未能在 ${runtime.port} 端口就绪，请检查 profile 占用及启动日志`);
}

async function checkProfile(browser, profile) {
  let session;
  try {
    session = await browser.target().createCDPSession();
    const { commandLine } = await session.send('SystemInfo.getInfo', {}, { timeout: 3000 });
    return matchesProfile(commandLine, profile);
  } catch { return null; } // 部分浏览器不提供命令行
  finally { if (session) await session.detach().catch(() => {}); }
}

// 只重试连接，绝不在这里打开业务页面或重放提交。
async function attachBrowser(opt = {}, connect = require('puppeteer-core').connect) {
  const runtime = resolveRuntime(opt);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await sleep(350);
    const state = await inspectCdp(runtime);
    if (state.profileConflict || state.status === 'occupied') throw new Error(state.error);
    if (state.status !== 'ready') {
      if (!attempt) continue;
      throw new Error(state.error);
    }
    let browser;
    try {
      browser = await connect({
        browserWSEndpoint: state.endpoint, defaultViewport: opt.defaultViewport ?? null,
        protocolTimeout: 300000, // 保留重型编辑器的指令超时
      });
    } catch {
      if (!attempt) continue;
      throw new Error(`端口 ${runtime.port} 的 CDP 握手失败，请检查 Chrome 是否响应`);
    }
    const profileMatch = await checkProfile(browser, runtime.profile);
    if (profileMatch === false || (runtime.account && profileMatch === null && state.profilePort !== runtime.port)) {
      await browser.disconnect().catch(() => {});
      if (profileMatch === null) throw new Error('未能核实名下独立 profile，已停止连接，请核对 XHS_ACCOUNT 和端口');
      throw new Error(`端口 ${runtime.port} 的 Chrome 使用了其他 profile，请核对 XHS_PROFILE 与 XHS_PORT`);
    }
    return browser;
  }
}

// 用独立后台标签保留正常视口。隐藏目标在 Chrome 159 中的视口为 0×0。
// 建页失败就停止，避免自动打开前台页面。调用方负责关闭自己的工作页。
async function newBackgroundPage(browser) {
  if (typeof browser.target !== 'function') return browser.newPage({ background:true });
  const session = await browser.target().createCDPSession();
  const url = 'about:blank#xhs-' + randomUUID();
  let targetId;
  try {
    ({ targetId } = await session.send('Target.createTarget', { url, background:true, focus:false }));
    const target = await browser.waitForTarget(t => t.type() === 'page' && t.url() === url, { timeout:5000 });
    const page = await target.page();
    if (!page) throw new Error('后台页面不可用');
    return page;
  } catch {
    if (targetId) await session.send('Target.closeTarget', { targetId }).catch(() => {});
    throw new Error('无法创建后台页面，请检查独立 Chrome 版本与连接');
  } finally {
    await session.detach().catch(() => {});
  }
}

module.exports = { probeCdp, inspectCdp, waitForCdp, attachBrowser, newBackgroundPage };

// start-chrome.sh：仅退出码 2 表示端口明确空闲，可以启动。
if (require.main === module) {
  (async () => {
    const runtime = resolveRuntime();
    if (process.argv[2] === '--wait') return waitForCdp(runtime);
    const state = await inspectCdp(runtime);
    if (!state.profileConflict && state.status === 'refused') { process.exitCode = 2; return; }
    if (state.error) throw new Error(state.error);
  })().catch(e => { console.error(e.message); process.exitCode = 1; });
}
