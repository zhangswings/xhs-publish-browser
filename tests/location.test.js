'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const Flow = require('../lib/flow');
const Settings = require('../lib/publish-settings');
const H = require('../lib/humanize');
const S = require('../lib/selectors');

function fixture(t) {
  t.mock.method(H, 'delay', async () => {});
  t.mock.method(H, 'sleep', async () => {});
  const nodes = {};
  global.document = {
    querySelectorAll: sel => nodes[sel] || [],
    querySelector: sel => nodes[sel]?.[0],
    body: { innerText:'' },
  };
  global.getComputedStyle = () => ({visibility:'visible'});
  t.after(()=>{delete global.document; delete global.getComputedStyle;});
  const el = (innerText, extra={}) => ({ innerText, getClientRects:()=>[1], click(){}, ...extra });
  const page = { evaluate:async (fn,...args)=>fn(...args), keyboard:{type:async()=>{}} };
  return { page, nodes, el };
}

test('地点搜索只点唯一候选，重读地点及地址，拒绝仅显示标记数量或地点被替换', async t => {
  const {page,nodes,el} = fixture(t);
  for (const [selector,label] of [['.setting-card-text','标记地点或标记朋友'],['.d-select-placeholder','添加地点'],['.tab-item','地点']])
    nodes[selector] = [el(label)];
  nodes['input[placeholder*="搜索"]'] = [el('',{select(){},focus(){document.activeElement=this;}})];
  const picks=[];
  nodes['.sign-list'] = ['图书馆\n北街','图书馆\n南街','博物馆\n南街'].map(name=>el(name,{click(){picks.push(name);}}));
  await assert.rejects(Flow.setLocation(page,'图书馆'),/候选/);
  assert.equal(picks.length,0);
  const location=await Flow.setLocation(page,'图书馆','南街');
  assert.deepEqual(picks,['图书馆\n南街']);
  const expected={location,locationHint:'南街'};
  nodes['.setting-card']=[el('地点\n图书馆\n南街')];
  assert.deepEqual(await Settings.checkSettings(page,expected),expected);
  for (const row of ['已添加 1 个标记','地点\n博物馆\n南街','地点\n图书馆\n北街']) {
    nodes['.setting-card']=[el(row)];
    await assert.rejects(Settings.checkSettings(page,expected),/回读不一致/);
  }
});

test('取消定时只关闭已开启开关，提交前再次确认关闭状态',async t=>{
  const {page,nodes,el}=fixture(t);
  let clicks=0, enabled=true;
  nodes[S.SCHEDULE_SWITCH]=[el('',{
    matches:()=>false,querySelector:()=>null,getAttribute:name=>name==='aria-checked'?String(enabled):null,
    click(){clicks++;enabled=false;},
  })];
  const settings=await Settings.applySettings(page,{unschedule:true});
  await Settings.applySettings(page,{unschedule:true});
  assert.equal(clicks,1);
  assert.deepEqual(await Settings.checkSettings(page,settings),{unschedule:true});
  enabled=true;
  await assert.rejects(Settings.checkSettings(page,settings),/定时/);
  nodes[S.SCHEDULE_SWITCH]=[];
  await assert.rejects(Settings.checkSettings(page,settings),/不一致/);
});

test('地点参数、定时取消冲突在连接前拒绝',()=>{
  for(const args of [['--location-hint','南街'],['--location',''],['--location','书店','--publish-click','1,1'],
    ['--unschedule'],['--edit','a'.repeat(24),'--unschedule','--schedule','2030-01-01 12:00']]){
    const result=spawnSync(process.execPath,[path.resolve(__dirname,'../scripts/publish.js'),...args],{encoding:'utf8'});
    assert.equal(JSON.parse(result.stdout).stage,'arguments');
  }
  const blocked=spawnSync(process.execPath,[path.resolve(__dirname,'../scripts/publish.js'),'--edit','a'.repeat(24),'--unschedule','--publish'],{encoding:'utf8'});
  const out=JSON.parse(blocked.stdout);
  assert.equal(out.stage,'arguments');
  assert.match(out.error,/--publish|预览/);
});

test('编辑取消定时预览只返回未提交提示，引导人工核对按钮文案',t=>{
  const fs=require('node:fs'), os=require('node:os');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'xhs-unsched-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const editId='a'.repeat(24), userId='b'.repeat(24);
  const stub=`
    const Session = require('./lib/session');
    const Flow = require('./lib/flow');
    const Guard = require('./lib/editor-guard');
    const Settings = require('./lib/publish-settings');
    const state = { url: Session.ORIGIN + '/publish/update?id=${editId}&noteType=normal', title: '原定时笔记', bodyText: '原正文内容够十个字', bodyLength: 10, topicCount: 0, imageCounter: '1/18', hasError: false, lengthError: '' };
    const page = {
      browser: () => ({}),
      url: () => state.url,
      goto: async () => {},
      evaluate: async fn => fn.name === 'pageIdentity' ? { userId: '${userId}', nickname: '测试' } : false,
      screenshot: async () => {},
      close: async () => {},
    };
    Session.connect = async () => ({ page, browser: { disconnect: async () => {} }, started: 'attached' });
    Session.ensureLoggedIn = async () => 'already';
    Session.dismissOverlay = async () => {};
    Guard.inspect = async () => ({ ...state });
    Guard.changedFields = () => [];
    Flow.addTopics = async () => ({ inserted: [], failed: [], rewritten: [], rejected: [] });
    Flow.verifyBodyReadback = () => true;
    Flow.clickPublish = async () => { throw new Error('不允许自动点击发布'); };
    Settings.applySettings = async () => ({ unschedule: true });
    Settings.checkSettings = async () => ({ unschedule: true });
    require('./lib/humanize').delay = async () => {};
    process.argv = ['node', 'publish.js', '--edit', '${editId}', '--unschedule', '--shot', '${path.join(root, 'preview.png').replace(/\\/g, '\\\\')}'];
    require('./scripts/publish');
  `;
  const r=spawnSync(process.execPath,['-e',stub],{
    cwd:path.resolve(__dirname,'..'),encoding:'utf8',
    env:{...process.env,XHS_ACCOUNT:'',XHS_EXPECT_USER_ID:'',XHS_PROFILE:path.join(root,'profile')},
  });
  const out=JSON.parse(r.stdout);
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(out.ok,true);
  assert.equal(out.published,false);
  assert.match(out.needConfirm,/仅预览|手动/);
});

test('逐行粘贴保留列表换行及宽松段落，避免编辑器合并行',async t=>{
  t.mock.method(H,'sleep',async()=>{});
  t.mock.method(H,'toEnd',async()=>true);
  const page={keyboard:{down:async()=>{},up:async()=>{},press:async key=>{if(key==='Enter') pasted.push('\n');}},
    evaluate:async(fn,...args)=>{
      if(Array.isArray(args[0]))return '.tiptap';
      if(args.length===2){pasted.push(args[1]);return true;}
      return 0;
    }};
  const pasted=[];
  for (const looseParagraphs of [false,true]){
    pasted.length=0;
    await Flow.fillBody(page,['一\n二','三'],{looseParagraphs});
    assert.deepEqual(pasted,looseParagraphs?['一','\n','二','\n','\n','三']:['一','\n','二','\n','三']);
  }
});
