#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {parseArgs}=require('node:util');
const {resolveRuntime}=require('../lib/config');
const queue=require('../lib/queue');

async function main(){
  const modes={assets:[],list:[],save:['file','id'],show:['id','version'],check:['id'],preview:['id','online','restart-editor'],submit:['id','confirm-version'],refresh:['id','max-pages']};
  const {values:v,positionals}=parseArgs({allowPositionals:true,options:Object.fromEntries(
    [...Object.values(modes).flat(),'profile','port'].map(k=>[k,{type:['online','restart-editor'].includes(k)?'boolean':'string'}]))});
  const [mode]=positionals;
  if (positionals.length!==1||!Object.hasOwn(modes,mode)||Object.keys(v).some(k=>![...modes[mode],'profile','port'].includes(k)))
    throw new Error('用法：queue.js assets | list | save --file draft.json [--id ID] | show --id ID [--version N] | check --id ID | preview --id ID [--online [--restart-editor]] | submit --id ID --confirm-version N | refresh --id ID [--max-pages N]');
  if (v['restart-editor']&&!v.online) throw new Error('重建编辑页只支持 --online 预览');
  const runtime=resolveRuntime(v);
  if(mode==='assets')return {assets:queue.assets(runtime)};
  if(mode==='list')return {items:queue.list(runtime).map(({id,revision,title,status,schedule,updatedAt,noteId,verifiedAt})=>({id,revision,title,status,schedule,updatedAt,noteId,verifiedAt}))};
  if(mode==='refresh')return queue.refresh(runtime,v.id,Number(v['max-pages']??5));
  if(mode==='save'){
    if(!v.file)throw new Error('请指定草稿 JSON 文件');
    const file=path.resolve(v.file);
    return {item:await queue.save(runtime,JSON.parse(fs.readFileSync(file,'utf8')),path.dirname(file),v.id)};
  }
  if(mode==='show')return queue.show(runtime,v.id,v.version===undefined?undefined:Number(v.version));
  const action=v['restart-editor']?'restart':v.online?'online':mode;
  return queue.run(runtime,v.id,action,Number(v['confirm-version']));
}
main().then(r=>{console.log(JSON.stringify({ok:true,...r}));if(r.ok===false)process.exitCode=1;})
  .catch(e=>{console.log(JSON.stringify({ok:false,stage:'queue',error:e.message}));process.exitCode=1;});
