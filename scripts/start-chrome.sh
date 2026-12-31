#!/usr/bin/env bash
# 启动调试用 Chrome（独立 profile），供 xhs-publish-browser 通过 CDP 连接。
#
#   ./scripts/start-chrome.sh          # 默认 9333 端口
#   XHS_PORT=9444 ./scripts/start-chrome.sh
#
# 必须由**你自己的终端**执行：自动化环境里起的进程会随任务回收被 SIGKILL，
# 浏览器一死，后续所有发布/编辑都会报端口拒绝连接。
set -euo pipefail

CONFIG="$(cd "$(dirname "$0")" && pwd)/../lib/config.js"
PROFILE="$(node -e 'process.stdout.write(require(process.argv[1]).resolveRuntime().profile)' "$CONFIG")"
PORT="${XHS_PORT:-9333}"
CHROME="${CHROME_BIN:-}"
if [ -z "$CHROME" ]; then
  for candidate in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" /usr/bin/google-chrome /usr/bin/chromium /usr/bin/chromium-browser; do
    if [ -x "$candidate" ]; then CHROME="$candidate"; break; fi
  done
fi
LOG="${XHS_CHROME_LOG:-/tmp/xhs-chrome.log}"

if [ ! -x "$CHROME" ]; then
  echo "找不到 Chrome：$CHROME（可用 CHROME_BIN 指定）" >&2
  exit 1
fi

# 非正常退出会留下指向已死 PID 的锁，新实例会起不来
# Profile locks are handled by Chrome; do not remove locks of a running session.

CDP="$(cd "$(dirname "$0")" && pwd)/../lib/cdp.js"
if node "$CDP"; then
  echo "端口 $PORT 上已有 Chrome CDP，连接时将再核对 profile。"
  exit 0
else
  status=$?
  if [ "$status" != 2 ]; then exit "$status"; fi
fi

# --disable-gpu / --disable-software-rasterizer：
# 部分环境（无 GPU 访问权限）不加这几个参数会以
# "FATAL: GPU process isn't usable. Goodbye." 直接退出。
# 沙箱：root 必须 --no-sandbox；非 root 默认保留沙箱，
# 仅 XHS_NO_SANDBOX=1 时显式关闭（云端沙箱限制见 docs/muse-p0-cloud-verify.md）。
# XHS_PROXY_SERVER / XHS_CHROME_ARGS：云端代理与额外参数注入，见 lib/session.js。
set --
if [ "${XHS_HEADLESS:-0}" = 1 ]; then set -- --headless=new; fi
if [ "$(id -u)" = 0 ] || [ "${XHS_NO_SANDBOX:-0}" = 1 ]; then set -- "$@" --no-sandbox; fi
if [ -n "${XHS_PROXY_SERVER:-}" ]; then set -- "$@" "--proxy-server=$XHS_PROXY_SERVER"; fi
# shellcheck disable=SC2086
if [ -n "${XHS_CHROME_ARGS:-}" ]; then set -- "$@" $XHS_CHROME_ARGS; fi
if [ "$(uname -s)" = Linux ] && [ "${XHS_HEADLESS:-0}" != 1 ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
  echo "没有图形显示；请配置显示环境或显式设置 XHS_HEADLESS=1（登录能力需验证）" >&2
  exit 1
fi
nohup "$CHROME" "$@" \
  --user-data-dir="$PROFILE" \
  --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port="$PORT" \
  --no-first-run --no-default-browser-check \
  --disable-gpu --disable-software-rasterizer \
  about:blank >"$LOG" 2>&1 &

PID=$!
if node "$CDP" --wait; then
  echo "Chrome 已就绪：pid=$PID 端口=$PORT 日志=$LOG"
  exit 0
fi

echo "Chrome 未能在 $PORT 就绪，看日志：$LOG" >&2
exit 1
