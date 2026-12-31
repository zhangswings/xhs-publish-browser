'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const Resume = require('../lib/resume');

test('只复用同一任务的唯一创作页，拒绝不明标签页、图片换序、正文变化及已点击的任务', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-page-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const runtime = {stateDir:dir};
  const images = ['a','b'].map(name => {
    const file = path.join(dir,name);
    fs.writeFileSync(file,name);
    return file;
  });
  const options = {images,title:'保留',content:'今天\n明天'};
  const job = Resume.editorJob(runtime,options);
  const state = {title:options.title,bodyText:options.content,imageCounter:'2/18',topicCount:0};
  const page = {url:()=> 'https://creator.xiaohongshu.com/publish/publish?source=official',
    evaluate:async (fn,arg) => typeof arg === 'string' ? arg === job.token : {images,topics:[]}};
  const browser = {pages:async()=>[page]};
  await Resume.save(job,page,'a'.repeat(24),state,2);
  assert.equal(await Resume.findEditor(browser,job.token),page);
  await assert.rejects(Resume.findEditor(browser,'other'),/失效/);
  await assert.rejects(Resume.findEditor({pages:async()=>[page,page]},job.token),/不唯一/);
  const resumed = Resume.editorJob(runtime,{...options,publish:true,shot:'different.png'});
  assert.equal(resumed.token,job.token);
  await Resume.validate(resumed,page,state);
  await assert.rejects(Resume.validate(resumed,page,{...state,bodyText:'今天 明天'}),/无法核对/);
  images.reverse();
  await assert.rejects(Resume.validate(resumed,page,state),/无法核对/);
  assert.equal(Resume.editorJob(runtime,options).saved,null);
  images.reverse();
  Resume.markAttempt(resumed);
  assert.throws(()=>Resume.editorJob(runtime,{...options,restartEditor:true}),/已尝试/);
});

// Exercise the CLI across separate invocations. No browser, network or real submission.
const stub = `
const fs = require('node:fs');
const file = process.env.MOCK_PAGE;
const doc = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {images:[],clicks:0,uploads:0};
const save = () => fs.writeFileSync(file,JSON.stringify(doc));
const session = require('./lib/session');
const page = {
  browser:()=>({}), close:async()=>{doc.closed=true;save()}, screenshot:async()=>{},
  evaluate:async(fn,arg)=>{if(typeof arg==='string'){doc.token=arg;save()}else return {images:doc.images,topics:[]}},
};
session.connect = async opt => {
  if(doc.token && doc.token!==opt.resumeToken) throw new Error('unexpected new page');
  return {browser:{disconnect:async()=>{}},page,started:'mock'};
};
session.switchToImageTab = async()=>{};
session.ensureLoggedIn = async()=>{if(doc.token)throw new Error('unexpected navigation');return 'already'};
session.dismissOverlay = async()=>{};
require('./lib/identity').checkIdentity = async(_,rt,opt)=>{
  const userId = process.env.MOCK_ACCOUNT || 'a'.repeat(24);
  if (opt.expectedId && userId !== opt.expectedId) throw new Error('账号变化');
  return {userId};
};
require('./lib/preflight').preflight = async()=>({blockers:[]});
require('./lib/humanize').delay = async()=>{};
require('./lib/editor-guard').inspect = async()=>({
  title:doc.title||'',bodyText:doc.body||'',bodyLength:doc.body?.length||0,
  imageCounter:doc.images.length+'/18',topicCount:0,
});
Object.assign(require('./lib/flow'), {
  resolveImages:async images=>({localPaths:images,cleanup(){}}),
  uploadImages:async (page,paths,{offset,onProgress})=>{
    for(let i=offset;i<paths.length;i++){
      doc.uploads++;doc.images.push('preview'+i);save();
      await onProgress(i+1);
      if(process.env.MOCK_ERROR==='upload')session.fail('upload','interrupt');
    }
    return paths.length;
  },
  fillTitle:async (p,title)=>{doc.title=title;save();return 2},
  fillBody:async (p,paras)=>{doc.body=paras.join('\\n');save();return paras.length},
  clickPublish:async(p,opt,n,check)=>{await check();doc.clicks++;save();return [1,1]},
  waitPublished:async()=>({published:true,status:'accepted'})
});
Object.assign(require('./lib/publish-settings'),{
  applySettings:async()=>{if(process.env.MOCK_ERROR==='settings')throw new Error('settings');return {}},
  checkSettings:async()=>({}),
});
Object.assign(require('./lib/verify-publish'),{
  submissionBaseline:async()=>null,watchSubmission:()=>async()=>'',verifyNote:async()=>({found:true,noteId:'b'.repeat(24),status:'published'}),
});
require('./scripts/publish');
`;

test('同一图文从上传中断到设置失败、预览和正式发布，只上传一次且只点击一次', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'xhs-cli-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file = path.join(dir,'mock.json');
  const read = ()=>JSON.parse(fs.readFileSync(file));
  const body = '清单中的第一行\n清单中的第二行';
  const run = (publish, error='', account='') => {
    const output = spawnSync(process.execPath,['-e',stub,'publish','--profile',path.join(dir,'profile'),
      '--images','lib/config.js','lib/flow.js','--title','示例','--content',body,...(publish?['--publish']:[])],{
      cwd:path.join(__dirname,'..'), encoding:'utf8',
      env:{...process.env,XHS_ACCOUNT:'',XHS_EXPECT_USER_ID:'',MOCK_PAGE:file,MOCK_ERROR:error,MOCK_ACCOUNT:account},
    });
    assert.ok(output.stdout,output.stderr);
    return JSON.parse(output.stdout);
  };
  assert.equal(run(true,'upload').submissionStatus,'blocked');
  assert.equal(read().uploads,1);
  assert.equal(run(true,'settings').submissionStatus,'blocked');
  assert.equal(read().body,body);
  assert.equal(run(false).resumeReady,true);
  assert.equal(run(true,'','c'.repeat(24)).submissionStatus,'blocked');
  assert.equal(read().closed,undefined);
  const result=run(true);
  assert.equal(result.published,true,JSON.stringify(result));
  assert.equal(result.uploadedNow,0);
  assert.equal(result.noteId,'b'.repeat(24));
  assert.equal(read().uploads,2);
  assert.equal(read().closed,true);
  assert.equal(run(true).submissionStatus,'unknown');
  assert.equal(read().clicks,1);
});
