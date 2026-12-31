'use strict';
/**
 * 删除笔记流程（可测试，不直接依赖真实浏览器细节，只依赖 puppeteer 风格的 page/handle 接口）。
 *
 * 安全约束：
 * 1) noteId 必须与 data-impression 中的 noteTarget.value.noteId 精确相等且唯一；
 *    0 条或多条都停止。
 * 2) 删除按钮只在已核对的卡片句柄内查找；取消/确定按钮只在已核对的确认弹窗句柄内查找。
 * 3) 第一步必须确认弹窗已真正关闭、确认码已落盘并回读一致，才报告成功并返回确认码。
 * 4) 第二步在点击确认前先让确认码失效；提交后若无法确认结果，返回“结果未知”，绝不自动重试。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TOKEN_TTL_MS = 30 * 60 * 1000;
const DEFAULT_CFG = {
  modalAttempts: 12, modalSleep: 250,
  cancelAttempts: 12, cancelSleep: 200,
  responseTimeout: 15000,
};

class FlowError extends Error {
  constructor(stage, message) { super(message); this.stage = stage; }
}

/** 精确读取 data-impression 中的 noteId（不做子串/前缀/包含匹配） */
function readImpressionNoteId(raw) {
  try {
    const j = JSON.parse(raw || '{}');
    return String(((((j || {}).noteTarget || {}).value) || {}).noteId || '');
  } catch (_) { return ''; }
}

async function inspectExactCards(page, noteId) {
  return page.evaluate((id) => {
    const cards = [...document.querySelectorAll('[data-impression]')];
    const exact = [];
    for (const c of cards) {
      let nid = '';
      try {
        const j = JSON.parse(c.getAttribute('data-impression') || '{}');
        nid = String(((((j || {}).noteTarget || {}).value) || {}).noteId || '');
      } catch (_) {}
      if (nid === id) exact.push(c);
    }
    if (exact.length !== 1) return { count: exact.length, title: '' };
    const t = exact[0].querySelector('.note-card__title');
    return { count: 1, title: t ? String(t.innerText || '').trim() : '' };
  }, noteId);
}

async function getUniqueCardHandle(page, noteId) {
  const handle = await page.evaluateHandle((id) => {
    const cards = [...document.querySelectorAll('[data-impression]')];
    const exact = [];
    for (const c of cards) {
      let nid = '';
      try {
        const j = JSON.parse(c.getAttribute('data-impression') || '{}');
        nid = String(((((j || {}).noteTarget || {}).value) || {}).noteId || '');
      } catch (_) {}
      if (nid === id) exact.push(c);
    }
    return exact.length === 1 ? exact[0] : null;
  }, noteId);
  if (!handle) return null;
  const el = handle.asElement ? handle.asElement() : handle;
  return el || null;
}

async function visibleModalInfo(page) {
  return page.evaluate(() => {
    const modals = [...document.querySelectorAll('.d-modal-mask .d-modal, .d-modal')]
      .filter((m) => { const r = m.getBoundingClientRect(); return r && r.width > 0 && r.height > 0; });
    return { count: modals.length, text: modals.length === 1 ? String(modals[0].innerText || '').trim() : '' };
  });
}

async function getVisibleModalHandle(page) {
  const handle = await page.evaluateHandle(() => {
    const modals = [...document.querySelectorAll('.d-modal-mask .d-modal, .d-modal')]
      .filter((m) => { const r = m.getBoundingClientRect(); return r && r.width > 0 && r.height > 0; });
    return modals.length === 1 ? modals[0] : null;
  });
  if (!handle) return null;
  const el = handle.asElement ? handle.asElement() : handle;
  return el || null;
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function matchesModal(text, title) {
  // 卡片已按唯一 ID 和完整标题核对。弹窗另见只显示前 10 字的样本，不能任意缩短。
  const compact = value => normalizeText(value).replace(/\s+/g, '');
  const normalized = compact(text);
  const shown = normalized.match(/确定要删除《(.+)》这篇笔记吗/)?.[1];
  if (!shown || !normalized.includes('删除后将无法恢复')) return false;
  return shown === compact(title) || shown === compact([...title].slice(0, 10).join(''));
}

async function findModalButton(modalHandle, selectors, label) {
  for (const selector of selectors) {
    const button = await modalHandle.$(selector);
    if (button) return button;
  }
  // 不同页面版本的按钮类名可能不同；只在已核对的唯一弹窗内按精确可见文字查找。
  if (typeof modalHandle.evaluateHandle !== 'function') return null;
  const handle = await modalHandle.evaluateHandle((root, expected) => {
    const buttons = [...root.querySelectorAll('button, [role="button"]')].filter((button) => {
      const rect = button.getBoundingClientRect();
      return rect && rect.width > 0 && rect.height > 0;
    });
    const exact = buttons.filter(button => String(button.innerText || button.textContent || '').replace(/\s+/g, '') === expected);
    return exact.length === 1 ? exact[0] : null;
  }, label);
  const element = handle && handle.asElement ? handle.asElement() : handle;
  return element || null;
}

async function waitForDeleteResult(page, noteId, timeout) {
  try {
    const response = await page.waitForResponse(candidate => {
      const url = new URL(candidate.url());
      if (url.origin !== 'https://edith.xiaohongshu.com' || url.pathname !== '/web_api/sns/capa/postgw/note/delete') return false;
      const request = candidate.request();
      if (request.method() !== 'POST') return false;
      try { return JSON.parse(request.postData()).note_id === noteId; }
      catch { return false; }
    }, { timeout });
    if (response.status() !== 200) return false;
    const result = await response.json();
    return result.code === 0 && result.success === true;
  } catch { return false; }
}

function savePendingVerified(file, data) {
  const dir = path.dirname(file);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw new FlowError('token-save', `确认码保存失败：${e.message}`);
  }
  let back;
  try { back = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { throw new FlowError('token-save', `确认码保存后回读失败：${e.message}`); }
  if (!back || back.token !== data.token || back.noteId !== data.noteId || back.title !== data.title || back.expiresAt !== data.expiresAt) {
    throw new FlowError('token-save', '确认码保存后回读内容不一致');
  }
  return true;
}

function loadPending(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function invalidatePending(file) {
  try { fs.unlinkSync(file); } catch (e) { throw new FlowError('token-invalidate', `确认码失效失败：${e.message}`); }
  if (fs.existsSync(file)) throw new FlowError('token-invalidate', '确认码文件仍然存在，未能在确认前失效');
  return true;
}

function appendRecord(file, entry) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', { encoding: 'utf8' });
  } catch (_) { /* 记录失败不影响结果判定，但不应据此报告成功 */ }
}

/**
 * 执行删除流程。
 * opts: { page, noteId, title, confirmCode?, pendingFile, recordFile, shot?, sleep?, now?, cfg? }
 * 返回 JSON-ready 结果对象；任何异常都转换为 { ok:false, stage, error }，不会抛出。
 */
async function runDelete(opts) {
  const {
    page, noteId, title, pendingFile, recordFile, shot, profile, port,
    confirmCode = '',
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = () => Date.now(),
  } = opts;
  const cfg = Object.assign({}, DEFAULT_CFG, opts.cfg || {});

  try {
    if (!noteId) throw new FlowError('args', '缺少 noteId');
    if (!title) throw new FlowError('args', '缺少 --title');

    // 1) 精确匹配唯一卡片
    const card = await inspectExactCards(page, noteId);
    if (!card || card.count === 0) throw new FlowError('find', `笔记管理页没有 noteId=${noteId} 的笔记（可能不在列表首屏或已删除），已停止`);
    if (card.count > 1) throw new FlowError('match', `noteId=${noteId} 匹配到 ${card.count} 张卡片（应唯一），已停止`);
    if (card.title !== title) throw new FlowError('verify', `标题不一致，已停止：页面为「${card.title}」，期望「${title}」`);

    // 2) 第二步：先校验确认码（此时不消费），无效/过期直接停止
    let pending = null;
    if (confirmCode) {
      pending = loadPending(pendingFile);
      if (!pending || pending.token !== confirmCode || pending.noteId !== noteId || pending.title !== card.title || pending.profile !== profile || pending.port !== port || pending.userId !== opts.userId) {
        throw new FlowError('confirm', '确认码无效或与笔记、浏览器配置不匹配，已停止。请先重新执行第一步预览。');
      }
      if (!Number.isFinite(pending.expiresAt) || now() >= pending.expiresAt) {
        throw new FlowError('confirm', '确认码已过期（30 分钟有效），已停止。请重新执行第一步预览。');
      }
    }

    // 3) 卡片句柄 + 卡片内删除按钮
    const cardHandle = await getUniqueCardHandle(page, noteId);
    if (!cardHandle) throw new FlowError('find', '未能唯一定位到该笔记卡片');
    if (typeof cardHandle.scrollIntoView === 'function') await cardHandle.scrollIntoView().catch(() => {});
    if (typeof cardHandle.hover === 'function') await cardHandle.hover().catch(() => {});
    await sleep(300);
    const delBtn = await cardHandle.$('.note-card__action-btn--del');
    if (!delBtn) throw new FlowError('find', '已核对卡片内找不到删除按钮，页面结构可能已改版');
    await delBtn.click();

    // 4) 等待唯一确认弹窗，且必须包含该笔记标题与不可恢复提示
    let modalInfo = { count: 0, text: '' };
    let modalHandle = null;
    for (let i = 0; i < cfg.modalAttempts; i++) {
      await sleep(cfg.modalSleep);
      modalInfo = await visibleModalInfo(page);
      if (modalInfo.count > 0) break;
    }
    if (modalInfo.count === 0) throw new FlowError('modal', '点击删除后没有出现确认弹窗');
    if (modalInfo.count > 1) {
      await page.keyboard.press('Escape').catch(() => {});
      throw new FlowError('modal', `出现 ${modalInfo.count} 个可见弹窗，无法确认对应关系，已停止`);
    }
    modalHandle = await getVisibleModalHandle(page);
    if (!modalHandle) throw new FlowError('modal', '无法获取确认弹窗句柄');
    const modalText = normalizeText(await modalHandle.evaluate(modal => modal.innerText.trim()));
    if (!matchesModal(modalText, card.title)) {
      const cancel = await findModalButton(modalHandle, ['.cancel-button', 'button[class*="cancel"]'], '取消');
      if (cancel) await cancel.click().catch(() => {});
      else await page.keyboard.press('Escape').catch(() => {});
      throw new FlowError('modal-verify', '确认弹窗未匹配完整标题或前 10 字，或缺少不可恢复提示，已停止');
    }

    if (shot) await page.screenshot({ path: shot }).catch(() => {});

    // 5) 第一步：只取消并发放确认码
    if (!confirmCode) {
      const cancelBtn = await findModalButton(modalHandle, ['.cancel-button', 'button[class*="cancel"]'], '取消');
      if (!cancelBtn) {
        await page.keyboard.press('Escape').catch(() => {});
        throw new FlowError('cancel', '确认弹窗内找不到取消按钮');
      }
      await cancelBtn.click().catch((e) => { throw new FlowError('cancel', `点击取消失败：${e.message}`); });
      let closed = false;
      for (let i = 0; i < cfg.cancelAttempts; i++) {
        await sleep(cfg.cancelSleep);
        const info = await visibleModalInfo(page);
        if (info.count === 0) { closed = true; break; }
      }
      if (!closed) throw new FlowError('cancel', '点击取消后确认弹窗仍未关闭，未发放确认码，已停止');

      const token = crypto.randomBytes(6).toString('hex');
      const record = { token, noteId, title: card.title, profile, port, userId: opts.userId, expiresAt: now() + TOKEN_TTL_MS, createdAt: now() };
      savePendingVerified(pendingFile, record);
      return {
        ok: true, stage: 'confirm', deleted: false, noteId, title: card.title,
        modal: modalText, confirmCode: token, expiresInMinutes: 30,
        risk: `永久删除《${card.title}》（${noteId}）后无法恢复。`,
        needConfirm: '已取消弹窗，尚未删除。请核对账号、标题和笔记 ID，告知用户删除后无法恢复，等待用户明确确认永久删除此笔记后，方可使用 --confirm 和本次确认码。',
      };
    }

    // 6) 第二步：确认按钮限定在当前弹窗内；点击前先让确认码失效
    const confirmBtn = await findModalButton(modalHandle, ['.confirm-button', 'button.bg-red'], '确定');
    if (!confirmBtn) {
      const c = await findModalButton(modalHandle, ['.cancel-button', 'button[class*="cancel"]'], '取消');
      if (c) await c.click().catch(() => {});
      throw new FlowError('modal', '确认弹窗内找不到确定按钮，已停止');
    }
    if (opts.recheck) await opts.recheck();
    if (!matchesModal(await modalHandle.evaluate(modal => modal.innerText), card.title)) {
      throw new FlowError('modal-verify', '确认弹窗内容已更改，已停止');
    }
    if (loadPending(pendingFile)?.token !== pending.token || now() >= pending.expiresAt) {
      throw new FlowError('confirm', '确认码已失效，请重新预览。');
    }
    invalidatePending(pendingFile);
    const response = waitForDeleteResult(page, noteId, cfg.responseTimeout);
    try {
      await confirmBtn.click();
    } catch (e) {
      appendRecord(recordFile, { ts: new Date(now()).toISOString(), mode: 'delete', noteId, title: card.title, result: 'unknown', reason: `click-error: ${e.message}` });
      return { ok: false, stage: 'unknown', result: 'unknown', deleted: null, noteId, title: card.title, error: `点击确定时异常，结果未知，请人工到笔记管理页核对，勿自动重试：${e.message}` };
    }

    if (await response) {
      const evidence = 'delete-response';
      if (shot) await page.screenshot({ path: shot.replace(/\.png$/, '-after.png') }).catch(() => {});
      appendRecord(recordFile, { ts: new Date(now()).toISOString(), mode: 'delete', noteId, title: card.title, result: 'deleted', evidence });
      return { ok: true, stage: 'deleted', deleted: true, noteId, title: card.title, evidence };
    }
    const reason = '未收到对应笔记的明确删除成功响应';
    appendRecord(recordFile, { ts: new Date(now()).toISOString(), mode: 'delete', noteId, title: card.title, result: 'unknown', reason });
    return { ok: false, stage: 'unknown', result: 'unknown', deleted: null, noteId, title: card.title, error: `${reason}，请人工到笔记管理页核对，勿自动重试` };
  } catch (e) {
    if (e instanceof FlowError) return { ok: false, stage: e.stage, error: e.message, noteId, title };
    return { ok: false, stage: 'delete', error: e && e.message ? e.message : String(e), noteId, title };
  }
}

module.exports = {
  runDelete, inspectExactCards, readImpressionNoteId,
  savePendingVerified, loadPending, invalidatePending, appendRecord,
  TOKEN_TTL_MS, FlowError,
};
