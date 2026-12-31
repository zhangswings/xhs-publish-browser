#!/usr/bin/env node
'use strict';
/**
 * Muse 云端环境适配检查（只读）。
 *
 * 只报告本客户端环境的适配前提是否齐备：浏览器候选、CDP 可达性、
 * 代理/额外参数是否已配置（只报布尔，绝不输出代理地址或凭据）、
 * profile/端口解析、沙箱与显示限制。
 *
 * 本检查不打开页面、不登录、不发布、不删除；「前提齐备」不证明
 * 独立 Chrome 自动化流程可用。登录与真实页面验证结论见
 * docs/muse-p0-cloud-verify.md 与 docs/muse-env-adaptation.md。
 */
const fs = require('fs');
const path = require('path');
const { resolveRuntime } = require('../lib/config');

// Muse 云端 VM 无系统 Chrome；官方 Chrome for Testing 装在工作目录。
// 候选路径相对于 HOME 推导，其他客户端环境不存在时自动跳过，
// 不改变其他客户端的默认浏览器选择（doctor.js 的候选表不变）。
function chromeCandidates(env = process.env) {
  const list = [];
  if (env.CHROME_BIN) list.push(env.CHROME_BIN);
  if (env.HOME) list.push(path.join(env.HOME, 'workspace', 'xhs-browser', 'chrome-linux64', 'chrome'));
  return list;
}

function pickChrome(env = process.env, exists = p => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }) {
  return chromeCandidates(env).find(exists) || null;
}

// 纯函数：由环境事实推导适配检查结果与限制，便于测试。
function classifyEnv(facts) {
  const limitations = [];
  if (facts.uid === 0) limitations.push('root 运行：Chrome 必须 --no-sandbox，沙箱关闭，不是正式部署方案');
  if (!facts.display && !facts.headlessRequested) limitations.push('无图形显示且未设置 XHS_HEADLESS=1：start-chrome.sh 会停止');
  if (!facts.chrome) limitations.push('未找到可用 Chrome：设置 CHROME_BIN 指向独立浏览器');
  if (!facts.proxyConfigured) limitations.push('未配置 XHS_PROXY_SERVER：云端直连外网被挡，需本机回环中继转发平台代理');
  if (facts.proxyConfigured && facts.egressCaAnchor === false) limitations.push('平台出口 CA 锚点不存在：隔离 NSS 库无法导入当前 CA，子资源会证书校验失败');
  if (!facts.disableHttp2) limitations.push('XHS_CHROME_ARGS 未含 --disable-http2：云端实测登录页子资源加载不完整');
  if (!facts.startChromeExecutable) limitations.push('scripts/start-chrome.sh 无可执行权限：chmod +x（仓库中应为 100755）');
  return {
    // 前提齐备只表示可以尝试启动与连接，不证明登录/发布/删除可用。
    prerequisitesMet: limitations.length === 0,
    limitations,
    notProven: [
      '独立 Chrome 登录（扫码受出口 IP 风控限制，见验证记录）',
      '独立 Chrome 路径 dry-run 预览、真实发布、删除预览与真实删除',
      '托管浏览器登录态不能迁移到独立 Chrome，两者不共享会话',
    ],
  };
}

async function main() {
  const env = process.env;
  let runtime;
  try { runtime = resolveRuntime(); } catch (e) {
    console.log(JSON.stringify({ ok: false, stage: 'args', error: e.message }));
    process.exit(1);
  }
  const chrome = pickChrome(env);
  const startChrome = path.join(__dirname, 'start-chrome.sh');
  let startChromeExecutable = null;
  try { fs.accessSync(startChrome, fs.constants.X_OK); startChromeExecutable = true; }
  catch { startChromeExecutable = process.platform === 'win32' ? null : false; }
  const state = await require('../lib/cdp').inspectCdp(runtime);
  const cdpReachable = state.status === 'ready' && !state.profileConflict;
  const facts = {
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    display: process.platform !== 'linux' || !!(env.DISPLAY || env.WAYLAND_DISPLAY),
    headlessRequested: env.XHS_HEADLESS === '1',
    chrome,
    proxyConfigured: !!env.XHS_PROXY_SERVER,
    // 平台出口 CA 锚点（TLS 中间人根证书）是否存在；锚点会轮换，
    // 隔离 NSS 库中的旧 CA 必须刷新，否则登录页子资源证书校验失败白屏。
    egressCaAnchor: process.platform === 'linux'
      ? fs.existsSync('/usr/local/share/ca-certificates/hatch-egress-ca.crt') : null,
    disableHttp2: /(^|\s)--disable-http2(\s|$)/.test(env.XHS_CHROME_ARGS || ''),
    startChromeExecutable: startChromeExecutable !== false,
  };
  const verdict = classifyEnv(facts);
  console.log(JSON.stringify({
    ok: verdict.prerequisitesMet && !state.profileConflict && ['ready', 'refused'].includes(state.status),
    cdpStatus: state.status, cdpError: state.error, profilePort: state.profilePort, profileConflict: state.profileConflict,
    client: 'muse-cloud',
    platform: process.platform, arch: process.arch, node: process.version,
    chrome, browserAvailable: !!chrome,
    cdpReachable, port: runtime.port,
    profile: runtime.profile, profileExists: fs.existsSync(runtime.profile),
    configSource: runtime.source,
    display: facts.display, headlessRequested: facts.headlessRequested,
    uid: facts.uid, runningAsRoot: facts.uid === 0,
    proxyConfigured: facts.proxyConfigured,
    egressCaAnchor: facts.egressCaAnchor,
    extraChromeArgs: !!env.XHS_CHROME_ARGS, disableHttp2: facts.disableHttp2,
    startChromeExecutable,
    prerequisitesMet: verdict.prerequisitesMet,
    limitations: verdict.limitations,
    notProven: verdict.notProven,
    loginChecked: false,
    note: '只读适配检查：不证明登录、预览、发布或删除可用；结论见 docs/muse-env-adaptation.md。',
  }, null, 2));
}

if (require.main === module) main();
module.exports = { chromeCandidates, pickChrome, classifyEnv };
