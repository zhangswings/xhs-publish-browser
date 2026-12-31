#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {parseArgs}=require('node:util');
const {resolveRuntime}=require('../lib/config');
const {loadHistory}=require('../lib/report');
const {renderDashboard}=require('../lib/dashboard');

try {
  const {values}=parseArgs({options:{profile:{type:'string'},output:{type:'string'}}});
  const {stateDir}=resolveRuntime(values);
  const history=loadHistory(stateDir);
  const html=renderDashboard(history);
  const file=values.output===undefined ? path.join(stateDir,'reports','dashboard.html') : path.resolve(values.output);
  if(!/\.html$/i.test(file)) throw new Error('输出文件须为 .html');
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  fs.writeFileSync(file,html,{mode:0o600,flag:values.output===undefined?'w':'wx'});
  console.log(JSON.stringify({ok:true,reportPath:file,count:history.length,fetchedAt:history.at(-1).fetchedAt}));
} catch(e) {
  console.log(JSON.stringify({ok:false,stage:'dashboard',error:e.message}));
  process.exitCode=1;
}
