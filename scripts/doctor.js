#!/usr/bin/env node
'use strict';
// Read-only capability check. Does not open a browser or log in.
const fs = require('fs');
const path = require('path');
const { resolveRuntime } = require('../lib/config');
const { inspectCdp } = require('../lib/cdp');
const candidates = process.env.CHROME_BIN ? [process.env.CHROME_BIN] : process.platform === 'darwin'
  ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium']
  : process.platform === 'win32' ? [path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe')]
  : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];
const chrome = candidates.find(p => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }) || null;
let runtime;
try { runtime = resolveRuntime(); } catch (e) { console.log(JSON.stringify({ ok: false, stage: 'args', error: e.message })); process.exit(1); }
const port = runtime.port;
// start-chrome.sh 须保持可执行权限（README/SKILL 以 ./scripts/start-chrome.sh 启动）；
// snapshot 类推送容易丢失执行位，这里显式报告，避免静默失效。
const startChrome = path.join(__dirname, 'start-chrome.sh');
let startChromeExecutable = null;
try { fs.accessSync(startChrome, fs.constants.X_OK); startChromeExecutable = true; }
catch { startChromeExecutable = process.platform === 'win32' ? null : false; }
(async () => {
  const state = await inspectCdp(runtime);
  const cdp = state.status === 'ready';
  const display = process.platform !== 'linux' || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const canStart = state.status === 'refused' && !!chrome && (display || process.env.XHS_HEADLESS === '1');
  console.log(JSON.stringify({ ok: !state.profileConflict && (cdp || canStart),
    cdpStatus: state.status, cdpError: state.error, profilePort: state.profilePort, profileConflict: state.profileConflict,
    platform: process.platform, arch: process.arch, node: process.version, chrome, browserAvailable: !!chrome, cdp, cdpReachable: cdp, port,
    account: runtime.account, stateDir: runtime.stateDir, profile: runtime.profile, profileExists: fs.existsSync(runtime.profile), loginChecked: false, dataDir: runtime.dataDir, configSource: runtime.source, display,
    headlessRequested: process.env.XHS_HEADLESS === '1',
    uid, runningAsRoot: uid === 0,
    sandboxNote: uid === 0
      ? 'root 运行 Chrome 必须 --no-sandbox（沙箱关闭）；非 root 沙箱是否可用需在目标环境实测'
      : '非 root：默认保留 Chrome 沙箱；如启动报 No usable sandbox，见 docs/muse-p0-cloud-verify.md',
    proxyConfigured: !!process.env.XHS_PROXY_SERVER,
    extraChromeArgs: !!process.env.XHS_CHROME_ARGS,
    startChromeExecutable,
    ...(startChromeExecutable === false
      ? { startChromeNote: 'scripts/start-chrome.sh 无可执行权限：chmod +x scripts/start-chrome.sh（仓库中应为 100755）' }
      : {}),
    note: '检测不证明登录、浏览器可交互或 Muse 支持独立浏览器；请在目标环境实测。' }));
})();
