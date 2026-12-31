'use strict';

const S = require('./selectors');
const H = require('./humanize');

// 不使用宿主本地时区解析用户的墙钟时间。范围采用参考项目的保守限制。
function parseSchedule(value, now = Date.now()) {
  const match = /^(\d{4}-\d\d-\d\d)(?: (\d\d:\d\d)|T(\d\d:\d\d)(?::00(?:\.000)?)?(Z|[+-]\d\d:\d\d))$/.exec(value);
  if (!match) throw new Error('定时格式应为北京时间 YYYY-MM-DD HH:mm 或含时区的 ISO 整分钟');
  const local = match[1] + 'T' + (match[2] || match[3]);
  const stamp = Date.parse(local + (match[4] || '+08:00'));
  if (!Number.isFinite(stamp) || new Date(local + 'Z').toISOString().slice(0, 16) !== local)
    throw new Error('定时日期或时间无效');
  if (stamp - now < 3600000 || stamp - now > 14 * 86400000)
    throw new Error('定时须在 1 小时至 14 天后，按北京时间核对');
  return new Date(stamp + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
}

// 在页面中执行。设置和回读使用同一组控件，拒绝隐藏项、重复项和模糊匹配。
function controls(S, expected, action, widgetButton) {
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const all = (selector, root = document) => [...root.querySelectorAll(selector)].filter(visible);
  const one = els => els.length === 1 ? els[0] : null;
  const text = el => el?.innerText?.trim() || '';
  const toggle = el => {
    if (!el) return null;
    const input = el.matches('input') ? el : el.querySelector('input[type=checkbox]');
    if (input) return input.checked;
    const value = el.getAttribute('aria-checked');
    return value === 'true' ? true : value === 'false' ? false : null;
  };
  const click = el => {
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    el.click();
    return true;
  };
  const actual = {};
  if (expected.visibility) {
    const select = one(all(S.VISIBILITY_SELECT.join(',')).filter(el => !el.querySelector(S.VISIBILITY_SELECT.join(','))));
    actual.visibility = text(select);
  }
  if (expected.aiGenerated) {
    const control = one(all(S.DECLARATION).filter(el => [S.CONTENT_DECLARE_TEXT, S.AI_TEXT].includes(text(el))));
    actual.aiGenerated = text(control);
    if (action === 'ai' || action === 'option') {
      if (actual.aiGenerated === S.AI_TEXT) return true;
      // Some versions render the menu in a portal linked via aria-controls.
      const owner = control?.closest?.('[aria-controls]') || control?.querySelector('[aria-controls]');
      const menu = owner && document.getElementById(owner.getAttribute('aria-controls'));
      const options = menu ? all('[role=option], .d-option-content', menu) : all(S.AI_OPTIONS);
      const exact = options.filter(el => text(el) === S.AI_TEXT);
      const roots = exact.filter(el => !exact.some(other => other !== el && other.contains?.(el)));
      if (action === 'ai') return options.length > 0 || click(control);
      if (roots.length > 1) return {error:'AI 声明有多个同名选项，已停止'};
      if (!roots.length) return 'waiting';
      const target = roots[0];
      return click(target.closest?.('[role=option], .d-option') || target);
    }
    if (all('.declaration-drop-down').length) actual.aiGenerated = '';
  }
  if (expected.original) {
    const cards = all('.original-wrapper, .custom-switch-card').filter(el =>
      el.matches('.original-wrapper') || text(el).includes('原创声明'));
    const control = one([...new Set(cards.flatMap(el => all('.d-switch, [role=switch]', el)))]);
    actual.original = toggle(control);
    if (action === 'original') return actual.original === true || (actual.original === false && click(control));
  }
  if (expected.location) {
    const matches = all('.setting-card').filter(card => text(card).split('\n').some(line => line.trim() === expected.location));
    actual.location = matches.length === 1 ? expected.location : null;
    if (expected.locationHint)
      actual.locationHint = matches.length === 1 && text(matches[0]).includes(expected.locationHint)
        ? expected.locationHint : null;
  }
  if (expected.unschedule) {
    const cards = all('.custom-switch-card').filter(card => text(card).includes('定时发布'));
    const control = one(cards.length ? cards.flatMap(card => all('.d-switch, [role=switch]', card)) : all(S.SCHEDULE_SWITCH));
    const enabled = toggle(control);
    if (action === 'unschedule') return enabled === false || (enabled === true && click(control));
    actual.unschedule = enabled === false;
  }
  if (expected.schedule) {
    const control = one(all(S.SCHEDULE_SWITCH));
    const enabled = toggle(control);
    if (new Date().getTimezoneOffset() !== -480) return { error: '浏览器时区不是 UTC+08:00，禁止定时' };
    if (action === 'schedule') return enabled === true || (enabled === false && click(control));
    const input = one(all(S.SCHEDULE_INPUT));
    actual.schedule = enabled && input && !input.disabled && input.validity.valid &&
      input.getAttribute('aria-invalid') !== 'true' ? input.value : null;
  }
  const mismatch = Object.keys(expected).filter(k => actual[k] !== expected[k]);
  if (mismatch.length) return { actual, error: '发布设置回读不一致：' + mismatch.join(', ') };
  if (all('[role=dialog], .d-modal, .d-dialog').length || document.body.innerText.includes('原创声明须知'))
    return { actual, error: '仍有弹窗或原创声明须知待人工确认' };
  if (expected.schedule) {
    // 定时不走比例点击。仅允许明确标识的定时按钮，在同一次 DOM 操作中回读并点击。
    const buttons = all(S.SCHEDULE_SUBMIT).filter(el => text(el) === S.SCHEDULE_TEXT);
    if (widgetButton) {
      const host = widgetButton.getRootNode().host;
      if (host?.tagName === 'XHS-PUBLISH-BTN' && host.getAttribute('submit-text') === S.SCHEDULE_TEXT &&
          host.getAttribute('submit-disabled') === 'false' && host.getAttribute('submit-loading') !== 'true' &&
          widgetButton.tagName === 'BUTTON' && visible(widgetButton) && text(widgetButton) === S.SCHEDULE_TEXT)
        buttons.push(widgetButton);
    }
    const button = one(buttons);
    actual.scheduleButtonReady = !!button && !button.disabled && button.getAttribute('aria-disabled') !== 'true';
    if (action === 'submitScheduled' && !click(button)) return { actual, error: '未找到唯一可用的定时发布按钮，未点击普通发布' };
  }
  return { actual };
}

async function applySettings(page, opt, setVisibility) {
  const expected = {};
  const perform = async action => {
    let result = await page.evaluate(controls, S, expected, action);
    for (let n = 0; result === 'waiting' && n < 15; n++) {
      await H.sleep(200);
      result = await page.evaluate(controls, S, expected, action);
    }
    if (result === 'waiting') throw new Error('未找到精确的 AI 声明选项，未提交，请核对原编辑页');
    if (result !== true) throw new Error(result?.error || '无法唯一定位发布控件：' + action);
    await H.delay('after_click');
  };
  if (opt.visibility) expected.visibility = await setVisibility(page, opt.visibility);
  if (opt.aiGenerated) {
    expected.aiGenerated = S.AI_TEXT;
    await perform('ai');
    await perform('option');
  }
  if (opt.schedule) {
    expected.schedule = opt.schedule;
    await perform('schedule');
    const input = await page.waitForSelector(S.SCHEDULE_INPUT, { visible: true, timeout: 5000 });
    await input.evaluate(el => { el.focus(); el.select(); });
    await page.keyboard.type(opt.schedule);
    await page.keyboard.press('Tab');
    await H.delay('after_click');
  }
  if (opt.unschedule) {
    expected.unschedule = true;
    await perform('unschedule');
  }
  if (opt.original) {
    expected.original = true;
    await perform('original');
  }
  return expected;
}

// 新版发布组件使用封闭 Shadow DOM。按无障碍名称找到真实按钮，提交时同步复验宿主、时间和设置。
async function widgetSettings(page, expected, action) {
  const cdp = await page.createCDPSession();
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const buttons = nodes.filter(n => n.role?.value === 'button' && n.name?.value === S.SCHEDULE_TEXT);
    if (buttons.length !== 1 || !buttons[0].backendDOMNodeId)
      return { error: '未找到唯一可用的定时发布按钮，未点击普通发布' };
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: buttons[0].backendDOMNodeId });
    const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId, returnByValue: true,
      functionDeclaration: 'function(s,e,a){return (' + controls.toString() + ')(s,e,a,this)}',
      arguments: [S,expected,action].map(value => ({ value })),
    });
    if (exceptionDetails || !result.value) throw new Error('定时按钮核验未返回结果');
    return result.value;
  } finally { await cdp.detach().catch(() => {}); }
}

async function checkSettings(page, expected, submitScheduled = false) {
  if (!expected.schedule && await page.evaluate(s => {
    const host = document.querySelector(s.PUBLISH_WIDGET);
    return host?.getAttribute('submit-text') === s.SCHEDULE_TEXT ||
      [...document.querySelectorAll(s.SCHEDULE_SWITCH)].some(el =>
        el.getAttribute('aria-checked') === 'true' || el.querySelector('input:checked'));
  }, S)) throw Object.assign(new Error('页面已启用未请求的定时发布，请先检查草稿'), { stage:'selfcheck' });
  if (!Object.keys(expected).length) return {};
  if (expected.schedule) parseSchedule(expected.schedule);
  const action = submitScheduled ? 'submitScheduled' : 'verify';
  let result = await page.evaluate(controls, S, expected, 'verify');
  if (!result.error && expected.schedule) {
    if (!result.actual.scheduleButtonReady && page.createCDPSession) {
      const widget = await widgetSettings(page, expected, action);
      if (submitScheduled || !widget.error) result = widget;
    } else if (submitScheduled) result = await page.evaluate(controls, S, expected, action);
  }
  if (result.error) throw Object.assign(new Error(result.error), { stage: 'selfcheck' });
  return result.actual;
}

module.exports = { parseSchedule, applySettings, checkSettings };
