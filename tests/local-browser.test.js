'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const Flow = require('../lib/flow');
const Settings = require('../lib/publish-settings');
const Resume = require('../lib/resume');
const Session = require('../lib/session');
const H = require('../lib/humanize');

// Explicit opt-in. No real account, platform requests, credentials or publish button.
test('独立 Chrome 本地编辑器：中断后复用页面，延迟声明，换序阻断', {skip:!process.env.XHS_TEST_CHROME},async t=>{
  Session.useExceptions();
  const browser=await require('puppeteer-core').launch({
    executablePath:process.env.XHS_TEST_CHROME, headless:true, args:['--disable-background-networking']
  });
  t.after(()=>browser.close());
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xhs-local-browser-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  t.mock.method(H,'delay',async()=>{});
  const page=await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request',r=>r.isNavigationRequest() ? r.respond({status:200,contentType:'text/html',body:'<body></body>'}):r.abort());
  await page.goto(Session.CREATOR);
  await page.setContent(`<input type="file" accept="image/png"><div class="img-preview-area"></div>
    <input class="d-text"><div class="tiptap ProseMirror" contenteditable="true"></div>
    <div class="d-select-wrapper" aria-controls="menu"><button class="d-select-content">添加内容类型声明</button></div>
    <script>
      document.querySelector('input').onchange=()=>{
         document.querySelector('input').value='';let img=document.createElement('img');
        img.src='data:image/png;base64,AA==#'+document.images.length;
        document.querySelector('.img-preview-area').appendChild(img);
      };
      const button=document.querySelector('button');
      button.onclick=()=>setTimeout(()=>{
        const menu=document.createElement('div');menu.id='menu';
        menu.innerHTML='<div role="option">笔记含AI合成内容</div>';
        menu.onclick=()=>{button.innerText=menu.innerText.trim();menu.remove()};
        document.body.appendChild(menu);
      },250);
    </script>`);
  const f=path.resolve('docs/assets/social-preview.png');
  const job=Resume.editorJob({stateDir:dir},{images:[f,f],content:'清单'});
  await Flow.uploadImages(page,[f]);
  await Resume.save(job,page,'a'.repeat(24),await Session.readState(page),1);
  const same=await Resume.findEditor(browser,job.token);
  await Resume.validate(job,same,await Session.readState(same));
  await Flow.uploadImages(same,[f,f],{offset:1});
  assert.equal(await same.evaluate(()=>document.images.length),2);
  const settings=await Settings.applySettings(same,{aiGenerated:true});
  await Settings.checkSettings(same,settings);
  const state=await Session.readState(same);
  await Resume.save(job,same,'a'.repeat(24),state,2);
  await Resume.validate(job,same,state);
  await same.evaluate(()=>document.images[0].parentElement.appendChild(document.images[0]));
  await assert.rejects(Resume.validate(job,same,state),/图片/);
});
