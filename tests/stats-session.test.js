'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {readStats}=require('../lib/stats');
const origin='https://creator.xiaohongshu.com';
const fs=require('node:fs');
const runtime={stateDir:fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'stats-session-'))};
test.after(()=>fs.rmSync(runtime.stateDir,{recursive:true,force:true}));
const data={seven:{fans_count:21},thirty:{fans_count:25}};
function existing(userId='1'.repeat(24),answer={code:0,data}) {
  const calls=[];
  const other={url:()=>origin+'.invalid/statistics/fans-data'};
  const editor={
    url:()=>origin+'/publish/publish',close:async()=>calls.push('close'),goto:async()=>calls.push('goto'),
    evaluate:async (fn,...args)=>{
      calls.push([fn.name,...args]);
      return fn.name==='pageIdentity'?{userId}:answer;
    },
  };
  return {defaultBrowserContext:()=>({pages:async()=>[other,editor]}),calls};
}

test('粉丝模式复用创作页，限定同源已验证接口，不导航或关闭用户页面',async()=>{
  const browser=existing();
  const r=await readStats(browser,runtime,{mode:'fans',days:30});
  assert.equal(r.transport,'session-api');
  assert.equal(r.reusedPage,true);
  assert.equal(r.fans.overview.total,25);
  assert.deepEqual(browser.calls,[['pageIdentity'],['fetchFans',origin,'/api/galaxy/creator/data/fans/overall_new']]);
});

test('登录失效、接口受限或数据缺失时停止，不重放、不打开新页面',async()=>{
  const signedOut=existing('');
  await assert.rejects(readStats(signedOut,runtime,{mode:'fans',days:7}),/登录账号/);
  assert.deepEqual(signedOut.calls,[['pageIdentity']]);
  for(const response of [null,{code:-1,data},{code:0,data:{}}]){
    const b=existing('a'.repeat(24),response);
    await assert.rejects(readStats(b,runtime,{mode:'fans',days:7}),/权限|不可用/);
    assert.equal(b.calls.length,2);
  }
});

test('粉丝模式只支持 7 或 30 天，拒绝无关参数',()=>{
  for(const args of [['--days','14'],['--note-id','a'.repeat(24)],['--limit','1']]){
    const res=spawnSync(process.execPath,['scripts/stats.js','fans',...args],{encoding:'utf8'});
    assert.equal(res.status,1);
    assert.match(JSON.parse(res.stdout).error,/用法/);
  }
});

test('后台标签无动画帧时仍能加载下一页并汇总',async()=>{
  let num=0;
  const page={
    url:()=>origin+'/statistics/data-analysis',
    goto:async()=>{},evaluate:async()=>{},
    waitForFunction:async(_,options)=>{
      if (!Number.isFinite(options.polling) || options.polling<=0) throw new Error('后台页面无动画帧');
    },
    waitForResponse:async()=>{
      const n=++num;
      return {url:()=>origin+'/api/galaxy/creator/datacenter/note/analyze/list?post_begin_time=1000&post_end_time=2000&page_num='+n,
        ok:()=>true,json:async()=>({code:0,data:{total:2,note_infos:[{id:String(n).repeat(24),read_count:n}]}})};
    },
  };
  const result=await require('../lib/stats').collect(page,{mode:'notes',limit:2});
  assert.equal(result.partial,false);
  assert.equal(result.totals.views,3);
});

test('即使其他上下文的创作页排在首位，粉丝查询只复用默认上下文',async()=>{
  const browser=existing();
  const privateBrowser=existing('2'.repeat(24),{code:0,data:{seven:{fans_count:999}}});
  browser.pages=async()=>[...await privateBrowser.defaultBrowserContext().pages(),...await browser.defaultBrowserContext().pages()];
  const result=await readStats(browser,runtime,{mode:'fans',days:7});
  assert.equal(result.fans.overview.total,21);
  assert.equal(result.reusedPage,true);
  assert.deepEqual(privateBrowser.calls,[]);
});
