'use strict';
/**
 * 发布流程：上传 → 标题 → 正文 → 话题 → 自查 → 发布。
 * 借鉴参考项目的关键改进：逐图等预览、逐字符输入、话题候选点击+校验、
 * 发布按钮新旧双兼容、URL 跳转作为成功判据。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('./selectors');
const H = require('./humanize');
const Session = require('./session');

/** 标题字数：中文/全角 1 字，ASCII 0.5 字（与小红书计数一致） */
function titleCost(s) {
  let c = 0;
  for (const ch of String(s)) c += /[\x00-\xff]/.test(ch) ? 0.5 : 1;
  return c;
}

/** 解析图片输入：支持本地路径与 http(s) URL（自动下载到临时目录） */
async function resolveImages(inputs) {
  const localPaths = [];
  const tempDirs = [];
  let tmpDir = '';
  for (let i = 0; i < inputs.length; i++) {
    const raw = String(inputs[i] || '').trim();
    if (!/^https?:\/\//i.test(raw)) {
      localPaths.push(path.resolve(raw));
      continue;
    }
    if (!tmpDir) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-img-'));
      tempDirs.push(tmpDir);
    }
    const res = await fetch(raw, { signal: AbortSignal.timeout(30000) }).catch(e => {
      Session.fail('images', `下载图片失败：${raw}（${e.message}）`);
    });
    if (!res.ok) Session.fail('images', `下载图片返回 ${res.status}：${raw}`);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const ext = ct.includes('png') ? '.png'
      : ct.includes('webp') ? '.webp'
      : ct.includes('gif') ? '.gif'
      : (path.extname(new URL(raw).pathname) || '.jpg');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 32 * 1024 * 1024) Session.fail('images', `远程图片超过 32MB：${raw}`);
    const out = path.join(tmpDir, `img-${i + 1}${ext}`);
    fs.writeFileSync(out, buf);
    localPaths.push(out);
  }
  const cleanup = () => {
    for (const d of tempDirs) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  };
  return { localPaths, cleanup };
}

/** 校验图片：存在、普通文件、≤32MB */
function validateImages(paths) {
  if (!paths.length) Session.fail('images', '缺少 --images');
  for (const p of paths) {
    if (!fs.existsSync(p)) Session.fail('images', `图片不存在：${p}`);
    const st = fs.statSync(p);
    if (!st.isFile()) Session.fail('images', `不是普通文件：${p}`);
    if (st.size > 32 * 1024 * 1024) Session.fail('images', `图片超过 32MB：${p}`);
  }
}

/**
 * 逐张上传：每张提交后等预览数量增加（参考项目做法），比一次性 uploadFile 稳。
 */
async function uploadImages(page, paths) {
  validateImages(paths);
  // 每次上传都重新获取 input：上传第一张后页面会替换 input 节点，旧 handle 失效
  const findInput = async () => {
    for (const h of await page.$$('input[type=file]')) {
      const acc = await h.evaluate(e => e.accept || '');
      if (S.IMAGE_INPUT_ACCEPT.test(acc)) return h;
    }
    return null;
  };
  if (!(await findInput())) Session.fail('upload', '未找到图片上传 input[type=file]');

  // 双重计数：页面 "N/18" 文本计数（当前版）+ 预览节点数（旧版兜底）
  const uploadedCount = () => page.evaluate(sels => {
    const m = document.body.innerText.match(/(\d+)\s*\/\s*18/);
    if (m) return Number(m[1]);
    for (const sel of sels) {
      const n = document.querySelectorAll(sel).length;
      if (n) return n;
    }
    return 0;
  }, S.IMAGE_PREVIEW).catch(() => 0);

  const initialCount = await uploadedCount();
  if (initialCount !== 0) Session.fail('upload', '发布页已有图片，请先清空草稿后再上传');

  for (let i = 0; i < paths.length; i++) {
    const input = await findInput();
    if (!input) Session.fail('upload', `第 ${i + 1} 张图片：上传 input 消失`);
    await input.uploadFile(paths[i]);
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      await H.sleep(500);
      if ((await uploadedCount()) >= i + 1) break;
    }
    if ((await uploadedCount()) < i + 1) {
      Session.fail('upload', `第 ${i + 1} 张图片上传超时`);
    }
    await H.delay('after_click');
  }
  return paths.length;
}

/** React 受控 input：原生 setter + input 事件。macOS 下 Meta+A 对标题框无效，必须走这条路。 */
async function fillTitle(page, title) {
  if (!title) return titleCost(title);
  const cost = titleCost(title);
  if (cost > 20) console.error(`[warn] 标题约 ${cost} 字，超过 20 字上限`);
  const ok = await page.evaluate((t, sels) => {
    for (const sel of sels) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, t);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    return false;
  }, title, S.TITLE_INPUT);
  if (!ok) Session.fail('title', '未找到标题输入框');
  await H.delay('after_type');
  return cost;
}

/**
 * 定位正文编辑器并返回可用选择器。
 * 5 级选择器依次尝试；全不命中时用 placeholder 兜底（借鉴参考项目 findTextboxByPlaceholder），
 * 给命中的容器打临时属性再返回选择器字符串，上层无需改签名。
 */
async function pickEditorSel(page) {
  return page.evaluate((sels, ph) => {
    for (const s of sels) if (document.querySelector(s)) return s;
    const hint = document.querySelector(`[data-placeholder="${ph}"]`);
    if (!hint) return null;
    const box = hint.closest('[role="textbox"]') || hint.parentElement;
    if (!box) return null;
    box.setAttribute('data-xhs-editor', '1');
    return '[data-xhs-editor="1"]';
  }, S.EDITOR, S.EDITOR_PLACEHOLDER);
}

/** 清空编辑器：Meta+A（macOS）/ Control+A（Win/Linux）→ Backspace → 校验长度确已归零 */
async function clearEditor(page, edSel) {
  await page.evaluate(sel => document.querySelector(sel).focus(), edSel);
  await page.keyboard.down(Session.MOD_KEY);
  await page.keyboard.press('KeyA');
  await page.keyboard.up(Session.MOD_KEY);
  await page.keyboard.press('Backspace');
  await H.sleep(400);
  const len = await page.evaluate(sel => document.querySelector(sel).innerText.length, edSel);
  if (len > 1) Session.fail('body', `清空正文失败（剩余 ${len} 字符），中止以免内容重复`);
}

/** 填正文：整篇以 paste(text/plain) 注入。ProseMirror 对粘贴文本按换行拆段，比键盘 Enter 可靠。 */
async function fillBody(page, paragraphs, opt) {
  if (!paragraphs.length) return 0;
  const sel = await pickEditorSel(page);
  if (!sel) Session.fail('body', '未找到正文编辑器（5 级选择器 + placeholder 兜底均未命中）');
  await clearEditor(page, sel);

  const text = paragraphs.join('\n\n');
  const ok = await page.evaluate((s, t) => {
    const ed = document.querySelector(s);
    if (!ed) return false;
    ed.focus();
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', t);
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      ed.dispatchEvent(ev);
      return true;
    } catch (e) { return false; }
  }, sel, text);
  if (!ok) Session.fail('body', 'paste 注入失败');
  await H.sleep(700);
  return paragraphs.length;
}

/**
 * 话题名判定：请求名 vs 平台实际绑定的 data-topic.name。
 *
 * 小红书会把请求名改写到它的规范话题池里，回读只数节点数是不够的。
 * 参考项目 xpzouying/xiaohongshu-mcp 的 verifyInsertedTopic 要求严格相等，方向对但太硬——
 * 平台一改名就整个发布失败。这里分三态，把「正常扩展」和「改成别的词」区分开：
 *   exact    与请求名一致（忽略大小写）
 *   extended 平台在请求名**后面**加短后缀：充电宝→充电宝推荐、坐飞机→坐飞机神器
 *   mismatch 改成了别的词：出行攻略→迪家出行攻略（前置了别人的品牌词，必须拦下）
 */
function classifyTopic(requested, actual) {
  const t = String(requested || '').trim();
  const a = String(actual || '').trim();
  if (!a) return 'mismatch';
  if (a.toLowerCase() === t.toLowerCase()) return 'exact';
  if (a.toLowerCase().startsWith(t.toLowerCase()) && a.length - t.length <= 10) return 'extended';
  return 'mismatch';
}

/**
 * 正文回读校验：编辑器实际文本必须与请求内容完整一致，不能只校验前缀
 * （前缀一致但尾部残留旧草稿/多余内容时，旧实现会误放行）。
 *
 * - 无话题：规范化（折叠空白）后与请求段落拼接结果完全相等。
 * - 有话题：话题由 addTopics 追加在正文末尾。实际文本 = 请求正文 +
 *   话题段，话题段只能由预期话题逐个组成：已插入节点在编辑器
 *   innerText 中形如「#名称[话题]#」（名称可能是平台规范名，见
 *   rewritten/rejected 的 actual），无精确话题时留纯文本「#名称」。
 *   话题段出现预期外内容、缺失或多出话题，都判不一致。
 * - topics.skipped（fast 模式未插入）时按无话题校验；话题未插入本身
 *   已由上层单独拦截。
 */
function verifyBodyReadback(paragraphs, bodyText, topics) {
  if (typeof bodyText !== 'string') return false;
  const normalize = s => String(s || '').replace(/\s+/g, ' ').trim();
  const requested = normalize((paragraphs || []).join(' '));
  const actual = normalize(bodyText);
  const expectedNames = [];
  if (topics && !topics.skipped) {
    for (const name of topics.inserted || []) expectedNames.push(String(name));
    for (const r of topics.rewritten || []) expectedNames.push(String(r.actual || r.requested || ''));
    for (const r of topics.rejected || []) expectedNames.push(String(r.actual || r.requested || ''));
    for (const name of topics.failed || []) expectedNames.push(String(name));
  }
  const names = expectedNames.map(normalize).filter(Boolean);
  if (!names.length) return actual === requested;
  if (requested && !actual.startsWith(requested + ' ')) return false;
  const rest = actual.slice(requested.length).trim();
  if (!rest) return false;
  const tokens = rest.split(/ (?=#)/);
  if (tokens.length !== names.length) return false;
  const remaining = names.slice();
  for (const token of tokens) {
    const m = token.match(/^#(.+?)(?:\[话题\]#)?$/);
    if (!m) return false;
    const idx = remaining.findIndex(n => n.toLowerCase() === m[1].toLowerCase());
    if (idx < 0) return false;
    remaining.splice(idx, 1);
  }
  return remaining.length === 0;
}

/**
 * 逐字符真实按键输入（keyboard.type）。
 * 实测（2026-12-16）：XHS 话题联想只响应真实 keydown/keypress，
 * CDP Input.insertText 不会弹出候选浮层；话题/探测输入必须走这里。
 */
async function typeKeys(page, text, perChar = 120) {
  for (const ch of String(text)) {
    await page.keyboard.type(ch);
    await H.sleep(perChar + Math.floor(Math.random() * 80));
  }
}

/** 解析候选文本："#双子座流星雨 6409.4万浏览" / "#AI编程 活动话题· 1.8亿浏览" → { name, views, raw } */
function parseCandidate(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  const m = s.match(/^#(.+?)\s*([\d.,]+\s*[万亿]?\s*浏览)?$/);
  let name = m ? m[1].trim() : s.replace(/^#/, '');
  name = name.replace(/\s*活动话题[·•]?$/, '').trim();
  const views = m && m[2] ? m[2].replace(/\s+/g, '') : '';
  return { name, views, raw: s };
}

/**
 * 读取当前话题联想浮层里的候选项。
 * 关键约束（旧版 bug 修复）：只在明确的浮层容器内找；候选项必须可见且以 # 开头。
 * 旧版用 document.querySelectorAll(宽泛选择器) 扫全页，会命中正文里的纯文本 #标签，
 * 于是"精确匹配"成功、点击落空，再走 Enter 兜底选首项，把「流星雨」绑成「流星雨大灯」。
 */
async function listTopicCandidates(page) {
  return page.evaluate((sels, fallback, itemSels) => {
    const clean = t => String(t || '').replace(/\s+/g, ' ').trim();
    const scan = sel => {
      for (const c of document.querySelectorAll(sel)) {
        let items = [];
        for (const is of itemSels) {
          items = [...c.querySelectorAll(is)];
          if (items.length) break;
        }
        if (!items.length) continue;
        const out = [];
        for (const el of items) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) continue;
          const raw = clean(el.innerText);
          if (!raw.startsWith('#')) continue;
          out.push({ raw, x: Math.round(r.x + Math.min(r.width / 2, 150)), y: Math.round(r.y + r.height / 2) });
        }
        if (out.length) return out.slice(0, 12);
      }
      return null;
    };
    for (const sel of sels) { const r = scan(sel); if (r) return r; }
    for (const sel of fallback) { const r = scan(sel); if (r) return r; }
    return [];
  }, S.TOPIC_SUGGEST, S.TOPIC_SUGGEST_FALLBACK, S.TOPIC_ITEM).catch(() => []);
}

/**
 * 只探测不插入：输入 #词 → 抓候选 → 回删。
 * 用于发布前预检"平台到底有没有这个词、有多少浏览"，输出可直接给人看。
 */
/** 校验话题探测前后的编辑器完整内容是否一致（不能只比较长度） */
function verifyProbeRestore(beforeText, afterText) {
  if (typeof beforeText !== 'string' || typeof afterText !== 'string') {
    return { restored: false, error: '无法读取探测前后的编辑器内容，不能确认已恢复' };
  }
  if (beforeText !== afterText) {
    return {
      restored: false,
      error: `话题探测后正文内容未完全恢复（探测前 ${beforeText.length} 字符，探测后 ${afterText.length} 字符，内容不一致）`,
    };
  }
  return { restored: true, error: '' };
}

/**
 * 判断是否还需要继续回删探测词。
 * 空 ProseMirror 编辑器的 innerText 是换行占位；回删到 "#" 时长度可能与
 * 探测前相同，因此必须按完整内容判断。非空正文一旦长度回到初始值但内容不同，
 * 继续按 Backspace 可能伤到原文，应停止并交给 verifyProbeRestore 报错。
 */
function shouldContinueProbeCleanup(beforeText, currentText) {
  if (typeof beforeText !== 'string' || typeof currentText !== 'string') return false;
  if (currentText === beforeText) return false;
  const beforeIsEmpty = !beforeText.replace(/[\n\r\u200b]/g, '');
  if (currentText.length < beforeText.length) return false;
  if (currentText.length === beforeText.length && !beforeIsEmpty) return false;
  return true;
}

async function probeTopics(page, words, opt = {}) {
  const edSel = await pickEditorSel(page);
  if (!edSel) Session.fail('topics', '未找到正文编辑器');
  const client = await page.target().createCDPSession();
  const readText = () => page.evaluate(s => {
    const e = document.querySelector(s); return e ? String(e.innerText || '') : null;
  }, edSel).catch(() => null);

  const beforeText = await readText();
  if (typeof beforeText !== 'string') {
    await client.detach().catch(() => {});
    const err = new Error('无法读取探测前的正文内容，不能确认探测后可恢复');
    err.stage = 'topics-restore';
    throw err;
  }
  const probed = {};
  const probeFailed = [];
  try {
    for (const w of words) {
      const tag = String(w).replace(/^#+/, '').trim();
      if (!tag) continue;
      const tagLower = tag.toLowerCase();
      await H.toEnd(page);                       // 内含 ed.focus()，键盘事件才落在编辑器
      await typeKeys(page, '#' + tag);
      await H.sleep(opt.wait || 1500);
      let cands = await listTopicCandidates(page);
      if (!cands.length) {                       // 浮层偶尔迟到，补一次再判"没有候选"
        await H.sleep(700);
        cands = await listTopicCandidates(page);
      }
      probed[tag] = cands.map(c => {
        const p = parseCandidate(c.raw);
        return { name: p.name, views: p.views, exact: p.name.toLowerCase() === tagLower };
      });
      if (!cands.length) probeFailed.push(tag);

      // 回删复位。不要按 Escape 关浮层：Escape 会让编辑器失焦，后续 insertText 照样能写字
      // 但不再触发联想（实测第 2 个词起候选恒为 0）。# 删掉后浮层自行消失。
      const maxBackspace = tag.length + 6;
      for (let guard = 0; guard < maxBackspace; guard++) {
        const current = await readText();
        if (!shouldContinueProbeCleanup(beforeText, current)) break;
        await page.keyboard.press('Backspace').catch(() => {});
        await H.sleep(80);
      }
      await H.sleep(200);
    }
  } finally {
    await client.detach().catch(() => {});
    const afterText = await readText();
    const check = verifyProbeRestore(beforeText, afterText);
    if (!check.restored) {
      const err = new Error(check.error);
      err.stage = 'topics-restore';
      throw err;
    }
  }
  return { probed, probeFailed, restored: true, delta: 0 };
}

/**
 * 插入话题：# 触发联想 → 抓候选 → **只点精确同名项** → 回读 data-topic.name 核对。
 * 无精确项时一律退化为纯文本并告警，绝不点近似项——宁可没有话题节点，也不能让内容
 * 挂到语义无关的话题上（旧版把「流星雨」绑成「流星雨大灯」，等于给汽车灯导流）。
 * opt.allowExtended=true 时才允许退一步点前缀命中的规范话题。
 */
async function addTopics(page, topics, opt = {}) {
  if (!topics.length) return { inserted: [], rewritten: [], rejected: [], failed: [], notes: [] };
  // 整段插入不会触发小红书的话题联想，fast 模式宁可跳过也不要留下误导性纯文本
  if (opt.pace === false) {
    return { inserted: [], rewritten: [], rejected: [], failed: topics.slice(), notes: [], skipped: 'fast-mode' };
  }
  const edSel = await pickEditorSel(page);
  if (!edSel) Session.fail('topics', '未找到正文编辑器');

  // 起新段：CDP insertText 不设置 DOM 焦点，直接 press('Enter') 会打到 body 上，
  // 话题就接在正文最后一句后面而不是新起一行。先 focus 再按（与 fillBody 同类问题）。
  await H.toEnd(page);
  await page.keyboard.press('Enter');
  await H.sleep(200);

  const client = await page.target().createCDPSession();

  // 回读实际绑定的话题名（不是数量）：优先读 data-topic 的 JSON name，
  // 读不到才退回节点可见文本。必须限定在编辑器内部查询：
  // 页面上话题节点存在两套 DOM，全局查会读出 A,B,A,B 交错，slice(before) 就会整列错位。
  const listTopics = () => page.evaluate((edSel, sels) => {
    const ed = document.querySelector(edSel);
    if (!ed) return [];
    for (const sel of sels) {
      const nodes = Array.from(ed.querySelectorAll(sel));
      if (!nodes.length) continue;
      return nodes.map(a => {
        let name = '';
        const raw = a.getAttribute('data-topic');
        if (raw) { try { name = (JSON.parse(raw) || {}).name || ''; } catch (_) { /* 非 JSON 退回文本 */ } }
        if (!name) name = (a.textContent || '').replace(/^#/, '').replace(/\[话题\]#\s*$/, '').trim();
        return name;
      });
    }
    return [];
  }, edSel, S.TOPIC_NODE).catch(() => []);
  const nodeCount = async () => (await listTopics()).length;

  const inserted = [], rewritten = [], rejected = [], failed = [], notes = [];

  try {
    for (const raw of topics) {
      const tag = String(raw).replace(/^#+/, '').trim();
      if (!tag) continue;
      const tagLower = tag.toLowerCase();
      const before = await nodeCount();

      await typeKeys(page, '#');
      await H.sleep(200);
      await typeKeys(page, tag);
      await H.sleep(1200);

      const cands = await listTopicCandidates(page).then(list => list.map(c => ({ ...parseCandidate(c.raw), x: c.x, y: c.y })));
      let pick = cands.find(c => c.name.toLowerCase() === tagLower);
      if (!pick && opt.allowExtended) pick = cands.find(c => c.name.toLowerCase().startsWith(tagLower));

      if (!pick) {
        failed.push(tag);
        const near = cands.slice(0, 3).map(c => `#${c.name}${c.views ? '（' + c.views + '）' : ''}`);
        if (near.length) notes.push(`「${tag}」无精确话题，留纯文本。最近候选：${near.join('、')}`);
        await client.send('Input.insertText', { text: ' ' });
        await H.delay('after_type');
        continue;
      }

      await H.click(page, pick.x, pick.y, { precise: true });
      await H.sleep(500);
      let delta = (await listTopics()).slice(before);
      if (!delta.length) {                       // 仅当浮层仍在时才重试，避免浮层已关却误点正文
        const stillOpen = await listTopicCandidates(page);
        if (stillOpen.length) {
          await H.click(page, pick.x, pick.y, { precise: true });
          await H.sleep(500);
        }
        delta = (await listTopics()).slice(before);
      }

      if (!delta.length) {
        failed.push(tag);
        await client.send('Input.insertText', { text: ' ' });
      } else {
        // 新增节点的名字才是平台真正绑定的名字，逐个判定
        const actual = delta[0];
        const verdict = classifyTopic(tag, actual);
        if (verdict === 'exact') inserted.push(tag);
        else if (verdict === 'extended') rewritten.push({ requested: tag, actual });
        else rejected.push({ requested: tag, actual });
      }
      await H.delay('after_type');
    }
  } finally {
    await client.detach().catch(() => {});
  }
  return { inserted, rewritten, rejected, failed, notes };
}

/**
 * 发布按钮：新版 xhs-publish-btn 在 closed shadow DOM，只能按容器矩形取点。
 * 发布页实测命中点偏右（58.7% / 48.9%），编辑页（/publish/update）实测命中点在容器中心
 * （50% / 50%），单一比例会在其中一侧点空。故按候选比例依次尝试，以 URL 是否变化判定生效。
 * 旧版 button.bg-red 可直接点中心。
 */
async function clickPublish(page, opt, _attempt = 0) {
  if (opt.clickXY) {
    await H.click(page, opt.clickXY[0], opt.clickXY[1]);
    return opt.clickXY;
  }
  const rect = await page.evaluate((widget, legacy) => {
    const w = document.querySelector(widget);
    if (w) {
      const r = w.getBoundingClientRect();
      const disabled = w.getAttribute('submit-disabled') === 'true' || w.hasAttribute('disabled');
      return { x: r.x, y: r.y, w: r.width, h: r.height, kind: 'widget', disabled };
    }
    const b = document.querySelector(legacy);
    if (b) {
      const r = b.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, kind: 'legacy', disabled: !!b.disabled };
    }
    return null;
  }, S.PUBLISH_WIDGET, S.PUBLISH_LEGACY);

  if (!rect) Session.fail('publish', '未找到发布按钮（新旧版都未命中）');
  if (rect.disabled) {
    if (_attempt >= 20) Session.fail('publish', '发布按钮长时间处于 disabled（20 次重试）');
    await H.sleep(1500);
    return clickPublish(page, opt, _attempt + 1);
  }

  // A delayed response must never cause a second submission attempt.
  const [fx, fy] = rect.kind === 'widget' && !opt.editId ? [0.587, 0.489] : [0.5, 0.5];
  const point = [Math.round(rect.x + rect.w * fx), Math.round(rect.y + rect.h * fy)];
  await H.click(page, ...point);
  return point;
}

/**
 * 发布成功判据：URL 离开起始页的 pathname。
 * - 新建发布页离开 /publish/publish（实测落到 /publish/success）
 * - 编辑页（/publish/update）提交后实测落到 /new/note-manager
 * 旧实现只看「不含 /publish/publish」，在编辑页会立刻误判成功，故改为对比起始 url。
 */
async function waitPublished(page, timeoutMs = 30000, mode = 'create') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const url = await page.evaluate(() => location.href).catch(() => '');
    try {
      const parsed = new URL(url);
      const expected = mode === 'edit' ? '/new/note-manager' : '/publish/success';
      if (parsed.origin === Session.ORIGIN && parsed.pathname === expected)
        return { published: true, url, status: 'accepted' };
    } catch (_) {}
    await H.sleep(500);
  }
  const url = await page.evaluate(() => location.href).catch(() => '');
  return { published: false, url, status: 'unknown' };
}

/** 设置可见范围：public/公开可见、self/仅自己可见、mutual/仅互关好友可见 */
async function setVisibility(page, vis) {
  if (!vis) return '';
  const map = {
    public: '公开可见', '公开': '公开可见', '公开可见': '公开可见',
    self: '仅自己可见', private: '仅自己可见', '仅自己可见': '仅自己可见',
    mutual: '仅互关好友可见', '互关': '仅互关好友可见', '仅互关好友可见': '仅互关好友可见',
  };
  const target = map[String(vis).trim().toLowerCase()] || map[String(vis).trim()];
  if (!target) Session.fail('settings', `不支持的 --visibility 值：${vis}（可选 public / self / mutual）`);

  const rect = await page.evaluate((sels) => {
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      if (r.width && r.height) return { x: r.x + r.width / 2, y: r.y + r.height / 2, cur: (el.innerText || '').trim() };
    }
    return null;
  }, S.VISIBILITY_SELECT);
  if (!rect) Session.fail('settings', '未找到可见范围选择器');
  if (rect.cur === target) return target;

  await H.click(page, rect.x, rect.y, { precise: true });
  await H.sleep(450);
  const optXY = await page.evaluate((t) => {
    const items = [...document.querySelectorAll('.d-popover *, [role="option"], [class*="option"]')];
    for (const el of items) {
      if (el.children.length) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && (el.innerText || '').trim() === t) {
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }
    }
    return null;
  }, target);
  if (!optXY) {
    await page.keyboard.press('Escape').catch(() => {});
    Session.fail('settings', `可见范围下拉框中未找到选项：${target}`);
  }
  await H.click(page, optXY.x, optXY.y, { precise: true });
  await H.delay('after_click');
  return target;
}

/** 勾选原创声明（仅在尚未开启时点击） */
async function setOriginal(page) {
  const res = await page.evaluate((sels) => {
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) continue;
      const checked = el.getAttribute('aria-checked') === 'true'
        || el.classList.contains('checked')
        || el.classList.contains('is-checked')
        || !!el.querySelector('input:checked');
      if (checked) return { ok: true, already: true };
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { ok: true, already: false, x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
    return { ok: false };
  }, S.ORIGINAL_SWITCH);
  if (!res.ok) return false;
  if (!res.already && res.x) {
    await H.click(page, res.x, res.y, { precise: true });
    await H.delay('after_click');
  }
  return true;
}

/** 内容类型声明：选择 AI 生成内容（若页面存在该选项） */
async function setAiGenerated(page) {
  const rect = await page.evaluate((label) => {
    const el = [...document.querySelectorAll('.d-select')].find(e => (e.innerText || '').includes(label));
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, S.CONTENT_DECLARE_TEXT);
  if (!rect) return false;
  await H.click(page, rect.x, rect.y, { precise: true });
  await H.sleep(450);
  const optXY = await page.evaluate(() => {
    const items = [...document.querySelectorAll('.d-popover *, [role="option"]')];
    for (const el of items) {
      if (el.children.length) continue;
      const r = el.getBoundingClientRect();
      const txt = (el.innerText || '').trim();
      if (r.width > 0 && r.height > 0 && /AI/i.test(txt)) {
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: txt };
      }
    }
    return null;
  });
  if (!optXY) {
    await page.keyboard.press('Escape').catch(() => {});
    return false;
  }
  await H.click(page, optXY.x, optXY.y, { precise: true });
  await H.delay('after_click');
  return optXY.text;
}

/** 定时发布（仅新建页支持）：格式 YYYY-MM-DD HH:mm 或 ISO 时间 */
async function setSchedule(page, scheduleAt) {
  if (!scheduleAt) return '';
  const d = new Date(scheduleAt);
  if (Number.isNaN(d.getTime())) Session.fail('settings', `无效的定时发布时间：${scheduleAt}`);
  const pad = n => String(n).padStart(2, '0');
  const formatted = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

  const radioXY = await page.evaluate((label) => {
    const el = [...document.querySelectorAll('label, span, div')].find(e => e.children.length === 0 && (e.innerText || '').trim() === label);
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, S.SCHEDULE_TEXT);
  if (!radioXY) Session.fail('settings', '当前页面未找到「定时发布」选项');
  await H.click(page, radioXY.x, radioXY.y, { precise: true });
  await H.sleep(500);

  const ok = await page.evaluate((val) => {
    const inp = [...document.querySelectorAll('input')].find(i => {
      const r = i.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && (/选择日期|时间|YYYY/i.test(i.placeholder || '') || /^\d{4}-\d{2}-\d{2}/.test(i.value || ''));
    });
    if (!inp) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, val);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, formatted);
  if (!ok) Session.fail('settings', '已切换到定时发布，但未找到时间输入框');
  await H.delay('after_click');
  return formatted;
}

module.exports = {
  titleCost, resolveImages, validateImages, uploadImages, fillTitle, clearEditor, fillBody,
  addTopics, classifyTopic, verifyBodyReadback, pickEditorSel, clickPublish, waitPublished,
  parseCandidate, listTopicCandidates, probeTopics, verifyProbeRestore, shouldContinueProbeCleanup,
  setVisibility, setOriginal, setAiGenerated, setSchedule,
};
