'use strict';
/**
 * 拟人化操作层 —— 借鉴 xpzouying/xiaohongshu-mcp 的 humanize 包思路。
 *
 * 核心：操作间隔用对数正态分布而非固定 sleep；输入逐字符 + 随机抖动；
 * 鼠标走贝塞尔曲线 + 落点抖动 + 点击前复核。固定节奏是自动化行为的典型特征。
 */

const sleep = ms => new Promise(r => setTimeout(r, ms));
const S = require('./selectors');

// Box-Muller 正态分布采样
function gaussian() {
  let u = 0, v = 0;
  while (u === 0) u = Math.random();
  while (v === 0) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// 对数正态：mu/sigma 控制分布，min/max 截断避免极端值
function logNormal({ mu, sigma, min, max }) {
  const secs = Math.exp(mu + sigma * gaussian());
  let ms = secs * 1000;
  if (ms < min) ms = min;
  if (max && ms > max) ms = max;
  return ms;
}

// 动作耗时的经验分布（毫秒），与参考项目 humanize/provider.go 同量级
const TIMING = {
  after_click:   { mu: -0.92, sigma: 0.35, min: 150, max: 2000 },
  after_type:    { mu: -0.51, sigma: 0.40, min: 200, max: 3000 },
  after_navigate:{ mu:  0.41, sigma: 0.45, min: 600, max: 6000 },
  before_submit: { mu:  0.00, sigma: 0.40, min: 400, max: 4000 },
  before_click:  { mu: -1.61, sigma: 0.45, min:  80, max: 1000 },
  keystroke:     { mu: -2.12, sigma: 0.50, min:  30, max:  400 },
  click_hold:    { mu: -2.47, sigma: 0.33, min:  45, max:  250 },
  pointer_settle:{ mu: -1.20, sigma: 0.35, min: 200, max: 1200 },
  after_interact:{ mu:  0.88, sigma: 0.30, min:2000, max: 3000 },
};

async function delay(action = 'after_click') {
  await sleep(logNormal(TIMING[action] || TIMING.after_click));
}

// 逐字符输入：InsertText 逐字 + 每字抖动。比整段 insertText 更接近真人。
// 返回实际插入字符数。
async function typeText(page, text, opts = {}) {
  const client = opts.client || await page.target().createCDPSession();
  const pace = opts.pace === false ? 0 : 1;
  let n = 0;
  for (const ch of String(text)) {
    await client.send('Input.insertText', { text: ch });
    n++;
    if (pace) await sleep(logNormal(TIMING.keystroke));
  }
  return n;
}

// 光标跳到正文末尾。
// 不能用 Control+End：macOS 的 contenteditable 里 Control 是系统修饰键，End 也不在有 Fn 的键位上，
// 两个都不生效 → 光标留在原处。实测曾因此把 Backspace 用在段落中间，一次删掉 34 个正文字符。
// 主路径用 Range 把选区折叠到节点末尾（ProseMirror 会同步 DOM selection，跨平台一致）；
// Range 拿不到编辑器时退化到参考项目的键盘兜底：End + 连按 ArrowDown 到底 + End。
async function toEnd(page) {
  const ok = await page.evaluate((sels, ph) => {
    let ed = null;
    for (const s of sels) { const el = document.querySelector(s); if (el) { ed = el; break; } }
    if (!ed) {
      const hint = document.querySelector(`[data-placeholder="${ph}"]`);
      ed = hint ? (hint.closest('[role="textbox"]') || hint.parentElement) : null;
    }
    if (!ed) return false;
    ed.focus();
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(ed);
    r.collapse(false);
    sel.removeAllRanges();
    sel.addRange(r);
    return sel.isCollapsed === true;
  }, S.EDITOR, S.EDITOR_PLACEHOLDER).catch(() => false);

  if (!ok) {
    // 键盘兜底：End 到行尾，ArrowDown 到底（20 次足够覆盖小红书正文最大高度），再 End
    await page.keyboard.press('End').catch(() => {});
    for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown').catch(() => {});
    await page.keyboard.press('End').catch(() => {});
  }
  await sleep(120);
  return ok;
}

// 鼠标曲线移动：贝塞尔 + 落点抖动
async function moveCurved(page, toX, toY, opts = {}) {
  const steps = opts.steps || 10;
  const jitter = opts.jitter === false ? 0 : (opts.jitter ?? 4);
  const tx = toX + (Math.random() - 0.5) * 2 * jitter;
  const ty = toY + (Math.random() - 0.5) * 2 * jitter;
  const sx = opts.fromX ?? 0, sy = opts.fromY ?? 0;
  const cx = (sx + tx) / 2 + (Math.random() - 0.5) * 120;
  const cy = (sy + ty) / 2 + (Math.random() - 0.5) * 120;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    const x = u * u * sx + 2 * u * t * cx + t * t * tx;
    const y = u * u * sy + 2 * u * t * cy + t * t * ty;
    await page.mouse.move(x, y);
    await sleep(8 + Math.random() * 16);
  }
  await delay('pointer_settle');
  return [tx, ty];
}

// 拟人点击：曲线移动 + 按下保持 + 松开
// opts.precise = true 时关闭落点抖动并缩短轨迹：用于点下拉候选项这类
// 高度只有 ~40px 的目标，抖动 4px 就可能落到相邻项上。
async function click(page, x, y, opts = {}) {
  const o = opts.precise ? { ...opts, jitter: false, steps: 2 } : opts;
  const [tx, ty] = await moveCurved(page, x, y, o);
  const hold = logNormal(TIMING.click_hold);
  await page.mouse.down();
  await sleep(hold);
  await page.mouse.up();
  await delay(o.precise ? 'before_click' : 'after_click');
  return [tx, ty];
}

const clickPrecise = (page, x, y) => click(page, x, y, { precise: true });

module.exports = { sleep, delay, logNormal, typeText, toEnd, moveCurved, click, clickPrecise, TIMING };
