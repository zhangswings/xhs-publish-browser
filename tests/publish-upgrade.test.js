'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { parseSchedule, checkSettings } = require('../lib/publish-settings');
const { verifyVideo } = require('../lib/video');
const Flow = require('../lib/flow');
const H = require('../lib/humanize');
const S = require('../lib/selectors');

test('北京时间和带偏移 ISO 输入等价，拒绝隐含时区、非法日期与越界', () => {
  const now = Date.parse('2026-12-19T08:00:00Z');
  for (const value of ['2026-12-19 18:00','2026-12-19T10:00Z','2026-12-19T18:00:00+08:00'])
    assert.equal(parseSchedule(value, now), '2026-12-19 18:00');
  for (const value of ['2026-12-19T18:00', '2026-12-19T10:00:01Z','2026-12-19 16:59','2027-01-02 16:01','2026-12-19 24:00'])
    assert.throws(() => parseSchedule(value, now));
  assert.throws(() => parseSchedule('2026-02-29 10:00', Date.parse('2026-02-28T00:00Z')), /无效/);
});

test('视频和定时参数错误在浏览器连接前拒绝', () => {
  for (const args of [
    ['--video', 'https://example.org/clip.mp4'], ['--video','a.png'], ['--video','a.mov','b.mov'],
    ['--video','a.mov','--images','b.png'], ['--video','a.mov','--edit','abc'],
    ['--video','a.mov','--video','b.mov'], ['--schedule','   '],
    ['--schedule','2030-01-01 00:00','--edit','a'], ['--schedule','2030-01-01 00:00','--publish-click','1,2'],
  ]) {
    const r = spawnSync(process.execPath,[path.join(__dirname,'../scripts/publish.js'),...args], {encoding:'utf8'});
    assert.equal(JSON.parse(r.stdout).stage, 'arguments');
  }
});

function mockPage(t) {
  const mapping = {};
  const element = props => ({ getClientRects: () => [1], getAttribute: () => null,
    querySelector: () => null, matches: () => false, ...props });
  const page = {
    evaluate: (fn, ...args) => Promise.resolve(fn(...args)),
    el: (selector, ...props) => {
      mapping[selector] = props.map(element);
      return mapping[selector][0];
    },
  };
  global.document = { querySelector:sel => mapping[sel]?.[0], body: {innerText:''}, querySelectorAll: sel => mapping[sel] || [] };
  global.getComputedStyle = () => ({visibility:'visible'});
  t.after(() => { delete global.document; delete global.getComputedStyle; });
  return page;
}

test('定时提交只点唯一明确的定时按钮，确认前重读时间和开关', async t => {
  const page = mockPage(t);
  t.mock.method(Date.prototype,'getTimezoneOffset',() => -480);
  const schedule = parseSchedule(new Date(Math.ceil(Date.now()/60000)*60000+7200000).toISOString());
  const checkbox = {checked:true};
  page.el(S.SCHEDULE_SWITCH,{ querySelector:() => checkbox });
  const input = page.el(S.SCHEDULE_INPUT,{ value:schedule, validity:{ valid:true } });
  let count = 0;
  const button = page.el(S.SCHEDULE_SUBMIT,{ innerText:'发布',click:() => count++ });
  assert.deepEqual(await checkSettings(page,{schedule}), {schedule,scheduleButtonReady:false});
  await assert.rejects(checkSettings(page,{schedule},true), /定时发布按钮/);
  button.innerText = '定时发布';
  input.value = '2020-01-01 00:00';
  await assert.rejects(checkSettings(page,{schedule},true), /不一致/);
  input.value = schedule;
  checkbox.checked = false;
  await assert.rejects(checkSettings(page,{schedule},true), /不一致/);
  checkbox.checked = true;
  assert.equal(count,0);
  await checkSettings(page,{schedule},true);
  assert.equal(count,1);
  page.el(S.SCHEDULE_SUBMIT,button,button);
  await assert.rejects(checkSettings(page,{schedule},true), /定时发布按钮/);
  assert.equal(count,1);
});

test('可见范围、原创和 AI 声明均要求实际回读，弹窗阻止自动提交', async t => {
  const page = mockPage(t);
  const expected = { visibility:'仅自己可见', aiGenerated:S.AI_TEXT, original:true };
  const privacy = page.el(S.VISIBILITY_SELECT.join(','), {innerText:expected.visibility});
  const label = page.el(S.DECLARATION, {innerText:expected.aiGenerated});
  const toggle = page.el('switch',{querySelector:() => ({checked:true})});
  page.el('.original-wrapper, .custom-switch-card',{innerText:'原创声明', querySelectorAll:() => [toggle]});
  assert.deepEqual(await checkSettings(page,expected), expected);
  privacy.innerText = '公开可见';
  await assert.rejects(checkSettings(page,expected),/visibility/);
  privacy.innerText = expected.visibility;
  label.innerText = 'AI 相关';
  await assert.rejects(checkSettings(page,expected),/aiGenerated/);
  label.innerText = expected.aiGenerated;
  document.body.innerText = '原创声明须知';
  await assert.rejects(checkSettings(page,expected),/须知/);
});

test('视频只接受唯一、已加载且与所选文件匹配的预览',async t => {
  const page = mockPage(t);
  const video = {name:'test.mp4',size:123};
  const input = page.el(S.VIDEO_INPUT,{files:[video]});
  page.el('video',{currentSrc:'blob:preview', readyState:1});
  assert.equal((await verifyVideo(page,video)).ready,true);
  input.files = [{...video,size:122}];
  await assert.rejects(verifyVideo(page,video),/回读/);
  input.files = [video];
  document.body.innerText = '转码中';
  await assert.rejects(verifyVideo(page,video),/回读/);
  document.body.innerText = '';
  page.el('video',{currentSrc:'blob:preview', readyState:0});
  await assert.rejects(verifyVideo(page,video),/回读/);
});

test('发布按钮可用后最后一次检查失败，绝不点击', async t => {
  let clicks = 0;
  t.mock.method(H,'click',async () => clicks++);
  const page = {evaluate:async () => ({kind:'widget',x:0,y:0,w:100,h:50,disabled:false})};
  await assert.rejects(Flow.clickPublish(page,{},0,async () => { throw new Error('设置被改写'); }), /改写/);
  assert.equal(clicks,0);
});

test('新版隐藏解码器须配合可见文件名，旧素材不能被覆盖', async t => {
  const page = mockPage(t);
  const video = {name:'clip.mp4',size:321};
  document.body.innerText = video.name;
  page.el(S.VIDEO_INPUT,{files:[]});
  const decoder = {currentSrc:'blob:local',readyState:4,duration:6,getClientRects:()=>[],matches:()=>true};
  page.el('video',decoder);
  page.el('.publish-video-container .hide-view-for-exact video.exact-video',decoder);
  await assert.rejects(verifyVideo(page,video));
  page.el('.preview-new .left .name',{innerText:video.name});
  assert.equal((await verifyVideo(page,video)).ready,true);
  page.el('video, .img-preview-area .pr, .preview-new .left .name',decoder);
  await assert.rejects(require('../lib/video').uploadVideo(page,video),/已有素材/);
});

test('未指定定时的命令不继承草稿定时设置',async t=>{
  const page = mockPage(t);
  page.el(S.PUBLISH_WIDGET,{getAttribute:key=>key==='submit-text'?'定时发布':null});
  await assert.rejects(checkSettings(page,{}),/未请求/);
});

test('新版定时按钮按无障碍名称、组件属性和输入状态复验，预览不提交',async t=>{
  const page = mockPage(t);
  t.mock.method(Date.prototype,'getTimezoneOffset',()=>-480);
  const schedule = parseSchedule(new Date(Math.ceil(Date.now()/60000)*60000+7200000).toISOString());
  page.el(S.SCHEDULE_SWITCH,{querySelector:()=>({checked:true})});
  page.el(S.SCHEDULE_INPUT,{value:schedule,validity:{valid:true}});
  let clicks=0;
  const attrs={'submit-text':'定时发布','submit-disabled':'false'};
  const button=page.el('mock',{tagName:'BUTTON',innerText:'定时发布',click:()=>clicks++,
    getRootNode:()=>({host:{tagName:'XHS-PUBLISH-BTN',getAttribute:key=>attrs[key]}})});
  page.createCDPSession=async()=>({detach:async()=>{},send:async(method,opt)=>{
    if(method==='Accessibility.getFullAXTree') return {nodes:[{role:{value:'button'},name:{value:'定时发布'},backendDOMNodeId:123}]};
    if(method==='DOM.resolveNode') return {object:{objectId:'test'}};
    const fn = Function('return (' + opt.functionDeclaration + ')')();
    return {result:{value:fn.call(button,...opt.arguments.map(arg=>arg.value))}};
  }});
  assert.equal((await checkSettings(page,{schedule})).scheduleButtonReady,true);
  assert.equal(clicks,0);
  attrs['submit-text']='发布';
  await assert.rejects(checkSettings(page,{schedule},true),/未找到/);
  assert.equal(clicks,0);
  attrs['submit-text']='定时发布';
  await checkSettings(page,{schedule},true);
  assert.equal(clicks,1);
});

test('AI 声明等待异步菜单，精确匹配且只点一次，歧义时停止', async t => {
  const page = mockPage(t);
  const {applySettings} = require('../lib/publish-settings');
  t.mock.method(H, 'delay', async () => {});
  let clicks = 0;
  const control = page.el(S.DECLARATION,{innerText:S.CONTENT_DECLARE_TEXT, click() {}});
  const option = {innerText:S.AI_TEXT,click(){ clicks++; control.innerText=S.AI_TEXT; }};
  t.mock.method(H,'sleep',async () => page.el(S.AI_OPTIONS,option));
  const settings = await applySettings(page,{aiGenerated:true});
  assert.equal((await checkSettings(page,settings)).aiGenerated,S.AI_TEXT);
  assert.equal(clicks,1);
  control.innerText=S.CONTENT_DECLARE_TEXT;
  page.el(S.AI_OPTIONS,option,option);
  await assert.rejects(applySettings(page,{aiGenerated:true}),/同名/);
  assert.equal(clicks,1);
});

test('续传只发送未完成的图片，每次确认后保存进度', async t => {
  t.mock.method(H,'sleep',async()=>{});
  t.mock.method(H,'delay',async()=>{});
  const sent=[],saved=[];
  const page={$$:async()=>[{evaluate:async()=> 'image/png',uploadFile:async f=>sent.push(f)}],
    evaluate:async()=>1+sent.length};
  const files=[__filename,path.join(__dirname,'p0.test.js'),path.join(__dirname,'quality.test.js')];
  assert.equal(await Flow.uploadImages(page,files,{offset:1,onProgress:n=>saved.push(n)}),3);
  assert.deepEqual(sent,files.slice(1));
  assert.deepEqual(saved,[2,3]);
});

test('发布时保留列表行，允许编辑器增加空白段，拒绝合并行', () => {
  const body=['标题\n第一条\n第二条','结尾'];
  assert.equal(Flow.verifyBodyReadback(body,'标题\n第一条\n第二条\n\n结尾\n#清单',{inserted:['清单']},true),true);
  assert.equal(Flow.verifyBodyReadback(body,'标题 第一条 第二条\n结尾',{},true),false);
});
