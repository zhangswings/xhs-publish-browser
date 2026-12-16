'use strict';
/**
 * 运行时配置解析（端口 / profile / 数据文件目录）。
 *
 * 约定：
 * - 其他客户端（WorkBuddy 等）的默认登录目录保持不变：仍是 ~/.workbuddy/xhs-profile。
 * - 豆包工作等独立环境通过环境变量显式指定：XHS_PROFILE / XHS_PORT。
 * - 命令行 --profile / --port 优先级高于环境变量。
 * - 删除确认码、发布/删除记录等数据文件一律跟随“实际选中的 profile”所在目录，
 *   包含通过 --profile 指定的情况，避免写到默认 profile 目录造成串号。
 */
const path = require('path');

const DEFAULT_PORT = 9333;

function resolveRuntime(opt = {}) {
  const env = opt.env || process.env;
  const home = env.HOME || env.USERPROFILE || '.';

  const rawPort = (opt.port !== undefined && opt.port !== null && opt.port !== '')
    ? opt.port
    : ((env.XHS_PORT !== undefined && env.XHS_PORT !== '') ? env.XHS_PORT : DEFAULT_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`无效端口：${rawPort}（来自 ${opt.port !== undefined && opt.port !== '' && opt.port !== null ? '--port' : 'XHS_PORT'}，应为 1-65535 整数）`);
  }

  const rawProfile = (opt.profile && String(opt.profile).trim())
    ? String(opt.profile).trim()
    : ((env.XHS_PROFILE && String(env.XHS_PROFILE).trim())
      ? String(env.XHS_PROFILE).trim()
      : path.join(home, '.workbuddy', 'xhs-profile'));
  const profile = path.resolve(rawProfile);
  const dataDir = path.dirname(profile);

  return {
    port,
    profile,
    dataDir,
    recordFile: path.join(dataDir, 'xhs-posts.jsonl'),
    pendingFile: path.join(dataDir, 'xhs-delete-pending.json'),
    source: {
      port: (opt.port !== undefined && opt.port !== null && opt.port !== '') ? 'arg' : ((env.XHS_PORT !== undefined && env.XHS_PORT !== '') ? 'env' : 'default'),
      profile: (opt.profile && String(opt.profile).trim()) ? 'arg' : ((env.XHS_PROFILE && String(env.XHS_PROFILE).trim()) ? 'env' : 'default'),
    },
  };
}

module.exports = { resolveRuntime, DEFAULT_PORT };