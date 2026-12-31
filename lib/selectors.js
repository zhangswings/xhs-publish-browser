'use strict';
/**
 * 选择器集中管理 —— 小红书前端改版频繁，所有易变选择器收在这里。
 * 每项按优先级排列：新版在前，旧版兜底。改版时只需改本文件。
 *
 * 2026-12 修订：话题候选容器收窄 + 新增候选项选择器。
 * 教训：旧版 TOPIC_SUGGEST 里 `[class*="topic"][class*="container"]`、
 * `[class*="suggest"][class*="dropdown"]` 过宽，会命中正文里的纯文本 #标签，
 * 导致 findCandidate 在正文上"精确匹配"成功、点击落空，再走 Enter 兜底选首项，
 * 把「流星雨」绑成「流星雨大灯」（汽车灯话题）。故容器选择器只保留明确的联想浮层，
 * 并新增 TOPIC_ITEM：容器内必须存在「可见 + 以 # 开头」的候选项才算命中。
 */

// 正文编辑器（按优先级：新版 ProseMirror → tiptap → 通用 textbox → Quill 旧版）
// 末级由 placeholder 兜底：找 data-placeholder="输入正文描述" 的节点再向上取 role=textbox 父元素
const EDITOR = [
  'div.tiptap.ProseMirror',
  'div.tiptap[contenteditable="true"]',
  'div[role="textbox"][contenteditable="true"]',
  'div.ql-editor',
  '[contenteditable="true"]',
];
const EDITOR_PLACEHOLDER = '输入正文描述';

// 标题输入框
const TITLE_INPUT = [
  'input[placeholder*="填写标题"]',
  'input.d-text',
  'input[placeholder*="标题"]',
];

// 发布 tab（"上传图文"）
const IMAGE_TAB = [
  'div.creator-tab', // 在页面内按 innerText 匹配"上传图文"
  '[class*="creator-tab"]',
];

// 图片上传 input
const IMAGE_INPUT_ACCEPT = /image|png|jpe?g|webp/i;

// 已上传图片预览项（参考项目用 .img-preview-area .pr）
// 注意：三项是同一批元素的不同表示，计数时必须取并集，不能相加
const IMAGE_PREVIEW = [
  '.img-preview-area .pr',
  '.img-preview-area img',
  '[class*="img-preview"] img',
];

// 话题节点（参考项目用 a[data-topic]）
// 注意：两项命中的是同一批节点，计数时必须去重，不能相加（旧版 reduce 相加导致 topicCount 翻倍）
const TOPIC_NODE = [
  'a[data-topic]',
  'a[href*="xhsdiscover://topic"]',
];

// 话题联想候选容器：只保留明确的浮层 id / class
const TOPIC_SUGGEST = [
  '#creator-editor-topic-container',
  '#creator-editor-mention-container',
  'div.topic-container',
];
// 联想容器不可用（改版）时的兜底：任意含 [role=listbox] 的浮层
const TOPIC_SUGGEST_FALLBACK = ['[role="listbox"]'];

// 候选项：容器内逐个尝试，先命中者为准
const TOPIC_ITEM = [
  'li',
  '[class*="item"]',
  '[class*="option"]',
  '[role="option"]',
];

// 笔记卡片（笔记管理页），noteId 藏在 data-impression 的 JSON 里
const NOTE_CARD = '.note-card';
const NOTE_TITLE = '.note-card__title';

// 发布按钮：新版容器在 closed shadow DOM，只能按容器矩形比例点；旧版是真 button
const PUBLISH_WIDGET = 'xhs-publish-btn';
const PUBLISH_LEGACY = '.publish-page-publish-btn button.bg-red';

// 浮层 / 错误提示
const POPOVER = 'div.d-popover';
const LENGTH_ERROR = 'div.length-error';

// 发布设置（可见范围 / 原创声明 / 内容类型声明）
const VISIBILITY_SELECT = ['.permission-card-select', '.permission-card-wrapper .d-select'];
const ORIGINAL_SWITCH = ['.original-wrapper .d-switch', '.original-wrapper .d-switch-simulator', '.original-wrapper [role="switch"]', '.original-wrapper input[type="checkbox"]'];
const CONTENT_DECLARE_TEXT = '添加内容类型声明';
const SCHEDULE_TEXT = '定时发布';
const SCHEDULE_SWITCH = '.post-time-wrapper .d-switch, .post-time-wrapper [role=switch]';
const SCHEDULE_INPUT = '.date-picker-container input';
const SCHEDULE_SUBMIT = '.publish-page-publish-btn button, xhs-publish-btn button';
const AI_TEXT = '笔记含AI合成内容';
const DECLARATION = '.d-select-wrapper .d-select-content, .declaration-wrapper .d-select-content';
const AI_OPTIONS = '.declaration-drop-down .d-option-content, .declaration-drop-down [role=option]:not(:has(.d-option-content))';
const VIDEO_TAB = '上传视频';
const VIDEO_INPUT = 'input[type=file][accept*="video" i], input[type=file][accept*=".mp4" i], input[type=file][accept*=".mov" i]';

// 页面就绪标志
const READY_TEXT = '上传图文';

module.exports = {
  EDITOR, EDITOR_PLACEHOLDER, TITLE_INPUT, IMAGE_TAB, IMAGE_INPUT_ACCEPT, IMAGE_PREVIEW,
  TOPIC_NODE, TOPIC_SUGGEST, TOPIC_SUGGEST_FALLBACK, TOPIC_ITEM,
  NOTE_CARD, NOTE_TITLE,
  PUBLISH_WIDGET, PUBLISH_LEGACY,
  POPOVER, LENGTH_ERROR,
  VISIBILITY_SELECT, ORIGINAL_SWITCH, CONTENT_DECLARE_TEXT, SCHEDULE_TEXT,
  READY_TEXT, SCHEDULE_SWITCH, SCHEDULE_INPUT, SCHEDULE_SUBMIT, AI_TEXT, DECLARATION, AI_OPTIONS, VIDEO_TAB, VIDEO_INPUT,
};
