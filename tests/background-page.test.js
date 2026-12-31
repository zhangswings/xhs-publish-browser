'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { newBackgroundPage } = require('../lib/cdp');

function fixture(failure) {
  const commands = [], page = {};
  let detached = false;
  const session = {
    async detach() { detached = true; },
    async send(method, options) {
      commands.push({method,options});
      if (failure === 'unsupported') throw new Error('私有页面地址');
      return { targetId:'our-page' };
    },
  };
  const browser = {
    target:() => ({createCDPSession:async () => session}),
    async waitForTarget(match) {
      const { url } = commands[0].options;
      const target = { type:()=>'page',url:()=>url,page:async()=>page };
      if (failure === 'attach') throw new Error('私有页面地址');
      assert.equal(match({...target,url:()=>'about:blank'}),false);
      assert.equal(match(target),true);
      return target;
    },
  };
  return {browser,commands,page,detached:()=>detached};
}

test('只创建不获得焦点的独立后台标签，不复用已有空白页', async () => {
  const f = fixture();
  assert.equal(await newBackgroundPage(f.browser), f.page);
  const {method,options} = f.commands[0];
  assert.equal(f.commands.length,1);
  assert.equal(method,'Target.createTarget');
  assert.equal(options.background,true);
  assert.equal(options.focus,false);
  assert.equal(f.detached(),true);
});

test('建页失败直接停止，不暴露地址，仅关闭已创建的目标', async () => {
  for (const failure of ['unsupported','attach']) {
    const f = fixture(failure);
    await assert.rejects(newBackgroundPage(f.browser), e => /无法创建后台页面/.test(e.message) && !e.message.includes('私有'));
    assert.deepEqual(f.commands.slice(1),failure==='attach'?[{method:'Target.closeTarget',options:{targetId:'our-page'}}]:[]);
    assert.equal(f.detached(),true);
  }
});
