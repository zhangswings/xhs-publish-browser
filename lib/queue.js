'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { parseSchedule } = require('./publish-settings');
const { preflight } = require('./preflight');
const { attachBrowser, newBackgroundPage } = require('./cdp');
const { validId, scanManager, matchCard } = require('./verify-publish');
const { checkIdentity, lastIdentity, boundId } = require('./identity');

const keys = ['title','content','topics','images','video','schedule','visibility','location','locationHint','original','aiGenerated'];
const final = new Set(['submitting','unknown','accepted','scheduled','published','reviewing','rejected']);
const digest = value => createHash('sha256').update(value).digest('hex');
const json = file => JSON.parse(fs.readFileSync(file,'utf8'));
function write(file, data) {
  const temp = file + '.tmp';
  fs.writeFileSync(temp,JSON.stringify(data,null,2)+'\n',{mode:0o600});
  fs.renameSync(temp,file);
}
function directory(runtime,id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('无效的本地草稿 ID');
  return path.join(runtime.stateDir,'queue',id);
}
function read(runtime,id) {
  return json(path.join(directory(runtime,id),'state.json'));
}
function currentId(runtime) {
  return boundId(runtime) || lastIdentity(runtime)?.userId || '';
}

function ownerId(runtime,item) {
  const current = currentId(runtime);
  if (item?.userId && current && current !== item.userId)
    throw new Error('草稿属于其他账号，切回原账号并运行 identity.js 核验后再继续');
  return item?.userId || current;
}

function list(runtime) {
  const root = path.join(runtime.stateDir,'queue');
  if (!fs.existsSync(root)) return [];
  const current=currentId(runtime);
  return fs.readdirSync(root).filter(id=>fs.existsSync(path.join(root,id,'state.json')))
    .map(id=>read(runtime,id)).filter(item=>!item.userId||!current||item.userId===current)
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
}
function update(runtime,item,changes) {
  const next = {...item,...changes,updatedAt:new Date().toISOString()};
  write(path.join(directory(runtime,item.id),'state.json'),next);
  return next;
}
function normalize(input,base) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k=>!keys.includes(k)))
    throw new Error('草稿字段无效，只支持新建笔记的文案、素材和发布设置');
  const d = {title:'',content:'',topics:[],images:[],video:'',schedule:'',visibility:'',location:'',locationHint:'',original:false,aiGenerated:false,...input};
  const string = v => typeof v === 'string' && !v.includes('\0');
  if (!['title','content','video','schedule','visibility','location','locationHint'].every(k=>string(d[k])) ||
      !['original','aiGenerated'].every(k=>typeof d[k]==='boolean') ||
      ![d.images,d.topics].every(a=>Array.isArray(a)&&a.every(v=>string(v)&&v.trim())) ||
      !['','public','self','mutual'].includes(d.visibility) || (d.images.length && d.video) ||
      (d.locationHint && !d.location.trim()) || [d.title,d.location,d.locationHint].some(v=>v.startsWith('--')) || d.topics.some(v=>/[,，]/.test(v)||v.startsWith('--')))
    throw new Error('草稿字段类型、素材组合、话题或设置无效');
  const local = value => {
    if (/^https?:/i.test(value)) throw new Error('队列只接收本地素材，避免预览后文件变化');
    const file = path.resolve(base,value);
    if (!fs.statSync(file).isFile()) throw new Error('素材必须为普通文件');
    return file;
  };
  d.images = d.images.map(local);
  if (d.video) d.video = local(d.video);
  return d;
}

async function fingerprint(d) {
  const hashes=[];
  for (const file of d.video?[d.video]:d.images) {
    const hash=createHash('sha256');
    for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
    hashes.push(hash.digest('hex'));
  }
  return digest(JSON.stringify([d.title.trim(),d.content.trim(),d.video?'video':'images',hashes]));
}

async function save(runtime,input,base,id=randomUUID()) {
  const dir=directory(runtime,id);
  const prior=fs.existsSync(path.join(dir,'state.json'))?read(runtime,id):null;
  if (prior && final.has(prior.status)) throw new Error('已提交或结果未决，禁止覆盖');
  const userId=ownerId(runtime,prior);
  const draft=normalize(input,base);
  const revision=(prior?.revision||0)+1;
  const revDir=path.join(dir,String(revision));
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  fs.mkdirSync(revDir,{mode:0o700});
  try {
    const copy=(file,i)=>{
      const folder=path.join(revDir,String(i+1));
      fs.mkdirSync(folder,{mode:0o700});
      const dest=path.join(folder,path.basename(file));
      fs.copyFileSync(file,dest);
      return dest;
    };
    draft.images=draft.images.map(copy);
    if (draft.video) draft.video=copy(draft.video,0);
    const signature=await fingerprint(draft);
    const duplicate=list(runtime).find(r=>r.id!==id && r.signature===signature);
    if (duplicate) throw new Error('同一文案和素材已在队列中：'+duplicate.id);
    write(path.join(revDir,'draft.json'),draft);
    return update(runtime,{id,revision,userId,title:draft.title,signature,status:'draft',schedule:draft.schedule},{});
  } catch(e) {
    fs.rmSync(revDir,{recursive:true,force:true});
    throw e;
  }
}
function show(runtime,id,version) {
  const item=read(runtime,id);
  ownerId(runtime,item);
  const revision=version??item.revision;
  if (!Number.isInteger(revision)||revision<1||revision>item.revision) throw new Error('版本不存在');
  return {item,version:revision,draft:json(path.join(directory(runtime,id),String(revision),'draft.json'))};
}

function assets(runtime) {
  const files=[];
  for (const {id,revision} of list(runtime)) {
    for (let version=1;version<=revision;version++) {
      const {draft}=show(runtime,id,version);
      for (const file of draft.video?[draft.video]:draft.images)
        files.push({id,version,title:draft.title,file,type:draft.video?'video':'image',available:fs.existsSync(file)});
    }
  }
  return files;
}

function publish(args,expectedId) {
  const result=spawnSync(process.execPath,[path.join(__dirname,'../scripts/publish.js'),...args],{
    encoding:'utf8',maxBuffer:4*1024*1024,env:{...process.env,XHS_EXPECT_USER_ID:expectedId||''},
  });
  try { return JSON.parse(result.stdout); }
  catch { throw new Error('未收到完整执行结果，请核对浏览器和管理页，勿自动重试'); }
}

function localPreview(dir,draft,item) {
  const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const media=(draft.video?[draft.video]:draft.images).map((file,i)=>{
    const src=(i+1)+'/'+encodeURIComponent(path.basename(file));
    return draft.video ? '<video controls src="'+src+'"></video>' :
      '<img alt="第 '+(i+1)+' 张" src="'+src+'">';
  }).join('');
  const settings=[draft.location,draft.locationHint,draft.visibility,draft.schedule,draft.original&&'原创',draft.aiGenerated&&'含 AI 合成内容'].filter(Boolean);
  const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>离线预览</title><style>
body{max-width:740px;margin:24px auto;padding:0 18px;font:16px/1.65 system-ui;color:#202124}
main{display:flex;gap:8px;overflow:auto;scroll-snap-type:x mandatory}
img,video{max-width:100%;max-height:65vh;scroll-snap-align:start}
h1{font-size:22px}p,h1{white-space:pre-wrap;overflow-wrap:anywhere}
small{color:#60656e}footer{color:#22558c}</style>
<small>离线预览 · v${item.revision} · ${item.userId || '账号待核对'} · 共 ${draft.images.length || 1} 个素材</small>
<main>${media}</main><h1>${escape(draft.title)}</h1><p>${escape(draft.content)}</p>
<footer>${draft.topics.map(t=>'#'+escape(t)).join(' ')}</footer>
<small>${escape(settings.join(' · '))}</small></html>`;
  const file=path.join(dir,'preview.html');
  fs.writeFileSync(file,html,{mode:0o600});
  return file;
}

async function run(runtime,id,action,version,execute=publish) {
  if (!['check','preview','online','restart','submit'].includes(action)) throw new Error('队列操作不支持');
  const {item,draft}=show(runtime,id);
  if (final.has(item.status)) throw new Error('已提交或结果未决，禁止重复操作');
  const userId=ownerId(runtime,item);
  const submit=action==='submit';
  if (submit && (item.status!=='previewed'||version!==item.revision||!item.userId))
    throw new Error('必须先预览当前版本并核对账号和版本号');
  const signature=await fingerprint(draft);
  const manifest=digest(JSON.stringify(draft));
  if (signature!==item.signature || (submit && manifest!==item.previewManifest))
    throw new Error('文案、设置或素材已变化，需另存新版本');
  if (draft.schedule) parseSchedule(draft.schedule);
  const quality=await preflight(draft,runtime);
  if (!draft.images.length&&!draft.video) quality.blockers.push('缺少素材');
  quality.ok=!quality.blockers.length;
  const current=read(runtime,id);
  if (current.revision!==item.revision || current.status!==item.status || current.updatedAt!==item.updatedAt)
    throw new Error('草稿状态已变化，请重新核对');
  if (!quality.ok||action==='check') {
    if (quality.ok && item.status==='previewed' && manifest===item.previewManifest) return {ok:true,item,quality};
    const state=update(runtime,item,{status:quality.ok?'checked':'blocked',quality});
    return {ok:quality.ok,item:state,quality};
  }
  const dir=path.join(directory(runtime,id),String(item.revision));
  if (action==='preview') {
    const file=localPreview(dir,draft,{...item,userId});
    const state=update(runtime,item,{status:userId?'previewed':'checked',userId,quality,
      previewManifest:manifest,error:''});
    return {ok:true,item:state,offline:true,file,draft,
      ...(userId?{}:{needIdentity:'尚无最近登录账号，请运行 identity.js 后重新预览'})};
  }
  if (!userId) throw new Error('请先运行 identity.js 核对账号后再上传');
  const receipt=path.join(dir,'submit.started');
  if (submit) fs.writeFileSync(receipt,new Date().toISOString(),{flag:'wx',mode:0o600});
  const contentFile=path.join(dir,'content.txt');
  fs.writeFileSync(contentFile,draft.content,{mode:0o600});
  const args=['--profile',runtime.profile,'--port',String(runtime.port),'--content-file',contentFile,
    '--shot',path.join(dir,action+'.png')];
  for (const key of ['title','video','schedule','visibility']) if (draft[key]) args.push('--'+key,draft[key]);
  if (draft.location) args.push('--location',draft.location);
  if (draft.locationHint) args.push('--location-hint',draft.locationHint);
  if (draft.images.length) args.push('--images',...draft.images);
  if (draft.topics.length) args.push('--topics',draft.topics.join(','));
  if (draft.original) args.push('--original');
  if (draft.aiGenerated) args.push('--ai-generated');
  if (action==='restart') args.push('--restart-editor');
  if (submit) args.push('--publish');
  const pending=update(runtime,item,{status:submit?'submitting':'previewing',quality});
  let result;
  try { result=await execute(args,userId); }
  catch(e) {
    update(runtime,pending,{status:submit?'unknown':'failed',error:e.message});
    throw e;
  }
  write(path.join(dir,action+'.json'),result);
  let status;
  if (!submit) status=result.ok && result.identity?.userId===userId && result.settingsReadback?.scheduleButtonReady!==false?'previewed':'failed';
  else if (result.scheduled) status='scheduled';
  else if (result.published) status=['published','rejected','reviewing'].includes(result.verification?.status)?
    result.verification.status:'accepted';
  else status=result.submissionStatus==='blocked'||(!result.submissionStatus &&
    ['arguments','preflight','selfcheck','deps','login'].includes(result.stage))?'blocked':'unknown';
  if (read(runtime,id).revision!==item.revision) throw new Error('已有新版本，旧预览已失效');
  const state=update(runtime,pending,{status,userId,
    previewManifest:manifest,noteId:result.noteId||'',error:result.error||(!submit&&status==='failed'?result.needConfirm||'无法确认预览账号':'')});
  if (submit && status==='blocked') fs.unlinkSync(receipt);
  return {ok:!['blocked','unknown','failed','rejected'].includes(status),item:state,result};
}

// 仅从已提交的队列项读取目标。回查不经过发布脚本，不解锁提交。
async function refresh(runtime,id,maxPages=5,connect=attachBrowser) {
  const item=read(runtime,id);
  ownerId(runtime,item);
  if (!final.has(item.status) || item.status==='submitting')
    throw new Error('只能回查已结束提交的队列项');
  if (!validId(item.noteId)) throw new Error('提交回执缺少完整笔记 ID，请人工核实，勿重发');
  if (!validId(item.userId)) throw new Error('无法核对提交账号，请人工核实');
  if (!Number.isInteger(maxPages)||maxPages<1||maxPages>10) throw new Error('回查批次须为 1–10');
  const target={noteId:item.noteId,title:item.title.trim()||undefined,maxPages};
  const browser=await connect(runtime);
  let page;
  try {
    page=await newBackgroundPage(browser);
    const {cards,pagesRead,stop}=await scanManager(page,target);
    await checkIdentity(page,runtime,{required:true,expectedId:item.userId});
    const verification={...matchCard(cards,target),pagesRead,stop};
    if (!verification.found || !['published','reviewing','scheduled','rejected'].includes(verification.status))
      return {ok:false,item,verification,error:'未确认笔记状态，已保留原记录，请核对管理页'};
    const state=update(runtime,item,{status:verification.status,verifiedAt:new Date().toISOString(),error:''});
    return {ok:state.status!=='rejected',item:state,verification};
  } finally {
    if (page) await page.close().catch(()=>{});
    await browser.disconnect();
  }
}
module.exports={save,show,list,assets,run,normalize,refresh};
