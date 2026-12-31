'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');

// Run the real stdio entry point. Intercept its CLI boundary so no browser,
// login, upload, comment or submission is possible in these tests.
const stub = `
require('node:child_process').execFile = (cmd, [script,...args], opts, cb) => {
  cb(null,JSON.stringify({
    ok:true, script:require('node:path').basename(script), args,
    userId:opts.env.XHS_EXPECT_USER_ID,
    note:{url:'https://www.xiaohongshu.com/explore/demo?redact=yes'}
  }));
};
require('./scripts/mcp-server');
`;
function invoke(name, args, profile) {
  const request = {jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}};
  const result = spawnSync(process.execPath,['-e',stub],{
    cwd:path.resolve(__dirname,'..'),encoding:'utf8',input:JSON.stringify(request)+'\n',
    env:{ ...process.env, XHS_PROFILE:profile || '', XHS_ACCOUNT:'', XHS_EXPECT_USER_ID:'' },
  });
  assert.equal(result.status,0,result.stderr);
  return JSON.parse(JSON.parse(result.stdout).result.content[0].text);
}

test('MCP 查询保留分页和统计参数，评论预览不发送并剥离链接参数', () => {
  const noteId = 'a'.repeat(24);
  assert.deepEqual(invoke('xhs_list_notes',{limit:60,maxPages:8}).args,['60','--max-pages','8']);
  assert.deepEqual(invoke('xhs_stats',{mode:'note',noteId}).args,['note','--note-id',noteId]);
  const preview=invoke('xhs_reply_comment',{noteId,commentId:'abc',content:'谢谢'});
  assert.equal(preview.script,'reply-comments.js');
  assert.ok(!preview.args.includes('--send'));
  assert.ok(!preview.note.url.includes('?'));
  assert.equal(invoke('xhs_reply_comment',{noteId,commentId:'abc',content:'谢谢',send:true}).ok,false);
  assert.equal(invoke('xhs_reply_comment',{noteId,commentId:'abc',content:'谢谢',send:true,expectUserId:'bad'}).ok,false);
  const confirmed=invoke('xhs_reply_comment',{noteId,commentId:'abc',content:'谢谢',send:true,expectUserId:noteId});
  assert.equal(confirmed.ok,true);
  assert.deepEqual(confirmed.args.slice(-3),['--expect-user-id',noteId,'--send']);
});

test('MCP 编辑转发地点和取消定时，冲突参数在调用前拒绝', () => {
  const call = args=>invoke('xhs_publish_note', args);
  const editId='b'.repeat(24);
  const edit = call({editId,location:'公园',locationHint:'南门',unschedule:true});
  assert.deepEqual(edit.args,['--location','公园','--location-hint','南门','--unschedule','--edit',editId]);
  for (const args of [{locationHint:'南门'},{location:'  '},{unschedule:true},
    {editId,unschedule:true,schedule:'2030-01-01 13:00'},{editId,unschedule:true,publish:true},{editId,video:'a.mp4'}])
    assert.equal(call(args).ok,false);
});

test('MCP 本地视频预览不上传，签名绑定素材与地点，转发已确认账号',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'xhs-mcp-video-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const profile=path.join(dir,'profile'), video=path.join(dir,'test.mp4');
  const userId='a'.repeat(24);
  fs.mkdirSync(profile+'.xhs-state');
  fs.writeFileSync(path.join(profile+'.xhs-state','last-login.json'),JSON.stringify({userId}));
  fs.writeFileSync(video,'mock');
  const call = args=>invoke('xhs_publish_note',{video,location:'公园',...args},profile);
  const preview=call({});
  assert.equal(preview.uploaded,0);
  assert.ok(preview.previewId);
  const confirmed={publish:true,previewId:preview.previewId};
  const result=call(confirmed);
  assert.equal(result.userId,userId);
  assert.deepEqual(result.args,['--video',video,'--location','公园','--publish']);
  assert.equal(call({...confirmed,location:'商场'}).stage,'selfcheck');
  fs.writeFileSync(video,'other');
  assert.equal(call(confirmed).stage,'selfcheck');
});
