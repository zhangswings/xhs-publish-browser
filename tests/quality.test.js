'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { inspectQuality, qualityHistory, dimensions } = require('../lib/quality');
const cover = path.join(__dirname,'../docs/assets/social-preview.png');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'quality-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('离线质检沿用标题权重，区分硬阻断和建议',async()=>{
  const ok = await inspectQuality({ title:'中'.repeat(19)+'AB',content:'**因该**复查\n\n**因该**复查',topics:['试用','#试用'] });
  assert.equal(ok.ok,true);
  assert.equal(ok.titleCost,20);
  for (const w of ['Markdown','错字','重复段落','重复话题','井号']) assert.ok(ok.warnings.some(m=>m.includes(w)));
  const bad = await inspectQuality({ title:'中'.repeat(21),images:['nonexistent.png'],video:'a.webm' });
  assert.equal(bad.ok,false);
  assert.equal(bad.blockers.length,4);
});

test('同单位数值和完整日期互相核对，保留不同单位与多场景的正常写法',async()=>{
  const mismatch = await inspectQuality({title:'2026-02-28票价9.9元',content:'2026年3月1日票价10元，截止2026年2月29日'});
  for (const w of ['无效日期','日期不同','数值不同']) assert.ok(mismatch.warnings.some(m=>m.includes(w)));
  const match = await inspectQuality({title:'2028-02-29票价9.9元',content:'2028年2月29日，票价10元，现价9.90元，可坐5次'});
  assert.ok(!match.warnings.some(m=>/日期|数值/.test(m)));
});

test('按本地记录和最近一次快照查相似标题，标点标准化并去重',async t=>{
  const stateDir=fixture(t), dir=path.join(stateDir,'snapshots');
  fs.mkdirSync(dir);
  const recordFile=path.join(stateDir,'posts.jsonl');
  const title='上海地铁次卡到底怎么买';
  fs.writeFileSync(recordFile,[JSON.stringify({mode:'create',title:title+'？'}),'{'].join('\n'));
  fs.writeFileSync(path.join(dir,'20261201T1100.json'),JSON.stringify({notes:[{title:'另一篇'}]}));
  fs.writeFileSync(path.join(dir,'20261201T1200.json'),JSON.stringify({notes:[{title,noteId:'a'},{title:title+'呀',noteId:'b'}]}));
  const history=qualityHistory({stateDir,recordFile});
  assert.ok(!history.some(r=>r.title==='另一篇'));
  const {similarTitles}=await inspectQuality({title,history});
  assert.deepEqual(similarTitles.map(r=>r.exact),[true,false]);
  assert.equal(similarTitles[0].noteId,'a');
});

test('图片按传入顺序返回，检查文件重复、尺寸、居中裁切，远程图不联网', async t=>{
  const dir=fixture(t);
  const images=['02.png','01.png'].map(name=>path.join(dir,name));
  for (const file of images) fs.copyFileSync(cover,file);
  t.mock.method(global,'fetch',()=>assert.fail('离线检查不应访问外部网络'));
  const r=await inspectQuality({images:[...images,'https://example.org/c.png?secret=1']});
  assert.deepEqual(r.media.map(m=>m.name),['02.png','01.png','c.png']);
  assert.equal(r.media[0].coverFrame.cropPct,62.5);
  assert.equal(r.media[0].width,1280);
  for(const w of ['倒序','相同','离线未检查','居中预览']) assert.ok(r.warnings.some(m=>m.includes(w)));
  assert.ok(!JSON.stringify(r).includes('secret'));
});

test('CLI 输出单个 JSON，参数冲突不连接浏览器',t=>{
  const dir=fixture(t),file=path.join(dir,'note.txt');
  fs.writeFileSync(file,'正文重复\n\n正文重复');
  const cli = (...args)=>spawnSync(process.execPath,[path.join(__dirname,'../scripts/quality.js'),'--profile',dir,...args],
    {encoding:'utf8',env:{...process.env,XHS_ACCOUNT:''}});
  const out=cli('--title','新标题','--content-file',file,'--images',cover,cover,'--topics','一,二');
  assert.equal(out.status,0);
  assert.equal(JSON.parse(out.stdout).media.length,2);
  const bad=cli('--content','一','--content-file',file);
  assert.equal(bad.status,1);
  assert.equal(JSON.parse(bad.stdout).stage,'quality');
});

test('无可选 OCR 工具时明确提示，不影响基础质检',async t=>{
  const old=process.env.PATH;
  process.env.PATH='';
  t.after(()=>{process.env.PATH=old;});
  const r=await inspectQuality({images:[cover],ocr:true});
  assert.equal(r.ok,true);
  assert.ok(r.warnings.some(w=>w.includes('OCR 未完成')));
});

test('可选 FFmpeg 生成缩略预览且不覆盖既有文件',async t=>{
  if(spawnSync('ffmpeg',['-version']).status!==0) return t.skip('未安装 FFmpeg');
  const preview=path.join(fixture(t),'new.png');
  const result=await inspectQuality({images:[cover],preview});
  assert.deepEqual(dimensions(fs.readFileSync(result.preview)),[240,320]);
  await assert.rejects(inspectQuality({images:[cover],preview}),{code:'EEXIST'});
});

test('同账号受理记录阻止同标题重发，不将其他账号或旧无主记录作为发布依据', t => {
  const {assertNotPublished} = require('../lib/preflight');
  const stateDir=fs.mkdtempSync(path.join(os.tmpdir(),'xhs-history-'));
  t.after(()=>fs.rmSync(stateDir,{recursive:true,force:true}));
  const rt={stateDir,recordFile:path.join(stateDir,'records'),profile:'test'};
  const entry={profile:'test',mode:'create',title:'标题',submissionStatus:'accepted'};
  fs.writeFileSync(rt.recordFile,[entry,{...entry,userId:'A'}].map(row=>JSON.stringify(row)).join('\n'));
  assert.throws(()=>assertNotPublished(rt,'A','标题'),/同标题/);
  assertNotPublished(rt,'B','标题');
  assertNotPublished(rt,'A','标题二');
});

test('MCP 新建默认离线审稿，不连接端口且保留正文换行及图片顺序',()=>{
  const args={content:'第一行\n第二行',images:[cover],port:1};
  const result=spawnSync(process.execPath,['scripts/mcp-server.js'],{encoding:'utf8',
    input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'xhs_publish_note',arguments:args}})+'\n'});
  const data=JSON.parse(JSON.parse(result.stdout).result.content[0].text);
  assert.equal(data.stage,'offline');
  assert.equal(data.uploaded,0);
  assert.deepEqual(data.draft,args);
});

test('MCP 离线确认后换号、原路径换图均在连接前停止',t=>{
  const dir=fixture(t),profile=path.join(dir,'profile');
  const image=path.join(dir,'a.png');
  fs.copyFileSync(cover,image);
  const identity=id=>{
    fs.mkdirSync(profile+'.xhs-state',{recursive:true});
    fs.writeFileSync(path.join(profile+'.xhs-state','last-login.json'),JSON.stringify({userId:id.repeat(24)}));
  };
  const run=extra=>{
    const args={images:[image],title:'草稿',port:1,...extra};
    const result=spawnSync(process.execPath,['scripts/mcp-server.js'],{encoding:'utf8',
      env:{...process.env,XHS_PROFILE:profile,XHS_ACCOUNT:''},
      input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'xhs_publish_note',arguments:args}})+'\n'});
    return JSON.parse(JSON.parse(result.stdout).result.content[0].text);
  };
  identity('a');
  const {previewId}=run({});
  assert.ok(previewId);
  identity('b');
  assert.equal(run({publish:true,previewId}).stage,'selfcheck');
  identity('a');
  fs.appendFileSync(image,'changed');
  assert.equal(run({publish:true,previewId}).stage,'selfcheck');
});
