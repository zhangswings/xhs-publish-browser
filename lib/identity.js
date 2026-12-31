'use strict';
const fs = require('node:fs');
const path = require('node:path');

const validId = value => typeof value === 'string' && /^[0-9a-f]{24}$/.test(value);

function bindingPath(runtime) {
  return path.join(runtime.stateDir, 'identity.json');
}

function boundId(runtime) {
  let data;
  try { data = JSON.parse(fs.readFileSync(bindingPath(runtime), 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') return '';
    throw new Error('无法读取本地账号绑定，请核对 identity.json');
  }
  if (!validId(data?.userId)) throw new Error('本地账号绑定无效，请核对 identity.json');
  return data.userId;
}

// A successful login is a hint for offline work, never proof of the live account.
function lastIdentity(runtime) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(runtime.stateDir, 'last-login.json'), 'utf8'));
    if (!validId(data?.userId)) throw new Error('无效 ID');
    return data;
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error('最近登录记录无效，请重新运行 identity.js 核验账号');
  }
}

function remember(runtime, userId, nickname) {
  fs.mkdirSync(runtime.stateDir, { recursive:true, mode:0o700 });
  const file = path.join(runtime.stateDir, 'last-login.json');
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify({ userId, nickname, verifiedAt:new Date().toISOString() }) + '\n', { mode:0o600 });
  fs.renameSync(temp, file);
}

function bindIdentity(runtime, actual, requested) {
  if (!validId(requested) || actual.userId !== requested)
    throw new Error('指定 ID 与当前账号不符，未写入绑定');
  const old = boundId(runtime);
  if (old && old !== requested) throw new Error('该 profile 已绑定其他账号，请使用独立 profile');
  if (!old) {
    fs.mkdirSync(runtime.stateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(bindingPath(runtime), JSON.stringify({ userId: requested }) + '\n', { flag: 'wx', mode: 0o600 });
  }
  return { ...actual, bound: true };
}

// 仅取登录用户，绝不用笔记作者、访问的主页或昵称来推断当前身份。
async function pageIdentity() {
  if (location.origin === 'https://creator.xiaohongshu.com') {
    try {
      const response = await fetch('/api/galaxy/user/info', {
        signal: AbortSignal.timeout(5000), redirect: 'error', cache: 'no-store',
      });
      if (!response.ok) return null;
      const body = await response.json();
      if (body?.code !== 0 || body.success !== true || !/^[0-9a-f]{24}$/.test(body.data?.userId)) return null;
      return { userId: body.data.userId, nickname: String(body.data.userName || '') };
    } catch { return null; }
  }
  if (location.origin !== 'https://www.xiaohongshu.com') return null;
  const state = window.__INITIAL_STATE__?.user?.userInfo;
  const info = state?.value ?? state?._value ?? state;
  if (!info || info.guest) return null;
  const userId = info.userId || info.user_id;
  if (!/^[0-9a-f]{24}$/.test(userId)) return null;
  return { userId, nickname: String(info.nickname || '') };
}

async function checkIdentity(page, runtime, { required = false, expectedId = '' } = {}) {
  const saved = boundId(runtime);
  const current = await page.evaluate(pageIdentity);
  const userId = validId(current?.userId) ? current.userId : '';
  if (!userId && (required || saved || expectedId))
    throw Object.assign(new Error('无法确认当前登录账号 ID，已停止，请核对登录态'), {stage:'selfcheck'});
  if ((saved && saved !== userId) || (expectedId && expectedId !== userId))
    throw Object.assign(new Error('当前登录账号与绑定或先前核对的账号不一致，已停止'), {stage:'selfcheck'});
  if (userId) remember(runtime, userId, current.nickname || '');
  return { userId, nickname: current?.nickname || '', bound: !!saved };
}

module.exports = { validId, boundId, lastIdentity, bindIdentity, pageIdentity, checkIdentity };
