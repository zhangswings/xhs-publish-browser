#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { resolveRuntime } = require('../lib/config');
const { inspectQuality, qualityHistory } = require('../lib/quality');

async function main() {
  const args = [];
  const images = [];
  const raw = process.argv.slice(2);
  for (let i=0; i<raw.length; i++) {
    if (raw[i] !== '--images') { args.push(raw[i]); continue; }
    if (!raw[i+1] || raw[i+1].startsWith('--')) throw new Error('--images 需要图片路径');
    while (raw[i+1] && !raw[i+1].startsWith('--')) images.push(raw[++i]);
  }
  const {values:v} = parseArgs({args, options:{
    ...Object.fromEntries(['title','content','content-file','topics','video','preview','profile'].map(k=>[k,{type:'string'}])),
    ocr:{type:'boolean'},
  }});
  if (v['content-file'] !== undefined && v.content !== undefined) throw new Error('正文和文件只能提供一个');
  const content = v['content-file'] !== undefined ? fs.readFileSync(v['content-file'],'utf8') : v.content;
  if (!v.title && !content && !images.length && !v.video && !v.topics) throw new Error('至少提供一种文案或素材');
  const result = await inspectQuality({ ...v,content,images,topics:v.topics?.split(/[,，]/).map(t=>t.trim()) || [],
    history:qualityHistory(resolveRuntime(v)) });
  console.log(JSON.stringify(result,null,2));
  if (!result.ok) process.exitCode=1;
}

main().catch(e=>{
  console.log(JSON.stringify({ok:false,stage:'quality',error:e.message}));
  process.exitCode=1;
});
