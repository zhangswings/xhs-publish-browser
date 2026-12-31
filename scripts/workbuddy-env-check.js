#!/usr/bin/env node
'use strict';
/**
 * WorkBuddy 客户端（macOS 本地工作区）环境适配检查（只读）。
 *
 * 只报告本客户端环境的适配前提：Chrome 候选、CDP 可达性、
 * profile/端口解析（是否与其他本机客户端共用默认 profile）、
 * 以及 WorkBuddy 代理环境特有的启动限制。
 *
 * 不打开页面、不登录、不发布、不删除，也不读取本地草稿缓存
 * （IndexedDB/localStorage）或任何凭据。结论见
 * docs/workbuddy-env-adaptation.md；不证明登录、预览或发布可用。
 */
const fs = require('fs');
const path = require('path');
const { resolveRuntime } = require('../lib/config');

// WorkBuddy 实测环境为 macOS（/Applications 下的独立 Chrome）。
// 候选顺序与 doctor.js 的 darwin 分支一致，CHROME_BIN 优先；
// 其他平台返回空表，不改变其他客户端的浏览器选择。
function chromeCandidates(env = process.env) {
  const list = [];
  if (env.CHROME_BIN) list.push(env.CHROME_BIN);
  if (process.platform === 'darwin') {
    list.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  }
  return list;
}

function pickChrome(env = process.env, exists = p => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }) {
  return chromeCandidates(env).find(exists) || null;
}

// 纯函数：由环境事实推导适配检查结果与限制，便于测试。
function classifyEnv(facts) {
  const limitations = [];
  if (!facts.chrome) limitations.push('未找到可用 Chrome：macOS 需安装 Chrome，或用 CHROME_BIN 指定路径');
  if (!facts.cdpReachable) {
    limitations.push('CDP 端口不可达：WorkBuddy 代理环境里由脚本自动拉起的 Chrome 可能随任务回收被终止（见 scripts/start-chrome.sh 注释），请先在用户终端执行 ./scripts/start-chrome.sh 并按提示登录');
  }
  if (facts.sharedDefaultProfile) {
    limitations.push('正在使用与其他本机客户端共用的默认 profile/端口（~/.workbuddy/xhs-profile、9333）：共享登录态与本地图文草稿缓存，上一轮验证遗留的草稿可能在新笔记上传后恢复进编辑器（本轮实测图片计数被占用）。需要隔离验证时显式设置 XHS_PROFILE 与未占用端口 XHS_PORT');
  }
  if (facts.profileExists === false) limitations.push('profile 目录不存在：首次启动后需在浏览器窗口完成扫码或短信登录');
  if (facts.uid === 0) limitations.push('root 运行：Chrome 必须 --no-sandbox，沙箱关闭，不是本机正常配置');
  if (facts.startChromeExecutable === false) limitations.push('scripts/start-chrome.sh 无可执行权限：chmod +x（仓库中应为 100755）');
  return {
    // 前提齐备只表示可以尝试连接已登录的独立 Chrome，不证明登录/预览/发布/删除可用。
    prerequisitesMet: limitations.length === 0,
    limitations,
    notProven: [
      '登录态与账号权限（只读检查不验证）',
      '真实页面不发布预览（dry-run）稳定通过：本轮在共享 profile 下被遗留草稿与页面跳转阻塞',
      '真实发布、删除预览与真实删除（未获针对具体笔记的授权，未执行）',
      '共用 profile 的本地草稿恢复行为：公共逻辑尚未处理，仍需独立 profile 或人工清空',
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
    chrome,
    cdpReachable,
    sharedDefaultProfile: runtime.source.profile === 'default' && runtime.source.port === 'default',
    profileExists: fs.existsSync(runtime.profile),
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    startChromeExecutable: startChromeExecutable !== false,
  };
  const verdict = classifyEnv(facts);
  console.log(JSON.stringify({
    ok: verdict.prerequisitesMet && !state.profileConflict && ['ready', 'refused'].includes(state.status),
    cdpStatus: state.status, cdpError: state.error, profilePort: state.profilePort, profileConflict: state.profileConflict,
    client: 'workbuddy-macos',
    platform: process.platform, arch: process.arch, node: process.version,
    chrome, browserAvailable: !!chrome,
    cdpReachable, cdpBrowser: state.browser || null, port: runtime.port,
    profile: runtime.profile, profileExists: facts.profileExists,
    dataDir: runtime.dataDir, configSource: runtime.source,
    sharedDefaultProfile: facts.sharedDefaultProfile,
    uid: facts.uid, runningAsRoot: facts.uid === 0,
    startChromeExecutable,
    prerequisitesMet: verdict.prerequisitesMet,
    limitations: verdict.limitations,
    notProven: verdict.notProven,
    loginChecked: false,
    note: '只读适配检查：不证明登录、预览、发布或删除可用；结论见 docs/workbuddy-env-adaptation.md。',
  }, null, 2));
}

if (require.main === module) main();
module.exports = { chromeCandidates, pickChrome, classifyEnv };
