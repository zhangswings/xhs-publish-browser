'use strict';
// Generate the platform-specific manifest without changing the Codex source.
const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../package.json');
const source = fs.readFileSync(path.join(__dirname,'../SKILL.md'),'utf8');
const description = source.match(/^description: (.+)$/m)[1];
const fields = {
  version:pkg.version, display_name:'小红书图文发布与校验', display_name_en:'Xiaohongshu Publishing',
  description_zh:description, description_en:pkg.description
};
const extra=Object.entries(fields).map(([k,v])=>k+': '+JSON.stringify(v)).join('\n');
process.stdout.write(source.replace('\n---\n','\n'+extra+'\n---\n'));
