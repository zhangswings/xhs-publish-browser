#!/usr/bin/env node
/**
 * xhs-publish-browser MCP Server（零依赖 stdio JSON-RPC 2.0）
 *
 * 让不支持 Shell 的桌面客户端（Claude Desktop / Cursor 等）也能调用本工具。
 * 通过子进程调用 scripts/*.js，避免 Session.fail() 的 process.exit(1) 影响常驻服务。
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const readline = require('readline');

const SCRIPTS_DIR = __dirname;
const PACKAGE_VERSION = require('../package.json').version;

function runScript(scriptName, args = [], env = process.env) {
  return new Promise((resolve) => {
    const scriptPath = path.join(SCRIPTS_DIR, scriptName);
    execFile(process.execPath, [scriptPath, ...args], { env, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = (stdout || '').trim();
      try {
        const parsed = JSON.parse(out);
        resolve({ isError: !!err || parsed.ok === false, data: parsed });
      } catch {
        resolve({
          isError: true,
          data: { ok: false, stdout: out, stderr: (stderr || '').trim(), error: err ? err.message : '脚本输出不是完整 JSON' },
        });
      }
    });
  });
}

const community = require('../lib/community-tools');
const TOOLS = [
  ...community.tools,
  {
    name: 'xhs_login_check',
    description: '检查本机 Chrome (CDP) 的小红书创作平台登录状态',
    inputSchema: {
      type: 'object',
      properties: {
        port: { type: 'number', description: 'Chrome 调试端口，默认 9333' },
      },
    },
  },
  {
    name: 'xhs_stats',
    description: '只读数据看板。account 为账号周期数据，fans 为粉丝趋势，notes 按看板首发日期范围汇总累计表现，note 为单篇详情。需先启动独立 Chrome。',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object', required: ['mode'],
      properties: {
        mode: { type: 'string', enum: ['account', 'fans', 'notes', 'note'] },
        days: { type: 'number', enum: [7, 30], description: 'account 或 fans，默认 7' },
        limit: { type: 'number', description: '仅 notes，1-100，默认 10' },
        noteId: { type: 'string', description: 'note 必填，完整 24 位 ID' },
        port: { type: 'number' },
      },
    },
  },
  {
    name: 'xhs_list_notes',
    description: '列出最近发布的小红书笔记（含 noteId 与状态），用于获取 --edit 目标或核对发布结果',
    inputSchema: {
      type: 'object',
      properties: {
        maxPages: {type:'number', description:'最多加载批次，1–10'},
        limit: { type: 'number', description: '返回条数（1-100，默认 10）' },
        port: { type: 'number', description: 'Chrome 调试端口，默认 9333' },
      },
    },
  },
  {
    name: 'xhs_delete_note',
    description: '永久删除一篇已发布笔记（不可恢复）。不传 confirmCode 只预览目标与风险并返回一次性确认码；必须停下向用户告知账号、标题、ID 和不可恢复后果，用户明确确认后才能以相同目标和确认码再次调用。不得自动确认、批量删除或重试结果未知的操作。',
    inputSchema: {
      type: 'object',
      required: ['noteId', 'title'],
      properties: {
        noteId: { type: 'string', description: '笔记管理页中的完整唯一 noteId，不能按标题猜测' },
        title: { type: 'string', description: '与唯一目标卡片完全一致的完整标题，弹窗允许显示前十字' },
        confirmCode: { type: 'string', description: '仅用户明确同意永久删除后，传入预览返回的 12 位一次性确认码' },
        shot: { type: 'string', description: '可选：风险预览截图输出路径' },
        port: { type: 'number', description: 'Chrome 调试端口，默认 9333' },
      },
    },
  },
  {
    name: 'xhs_probe_topics',
    description: '探测话题词在小红书平台是否存在、是否精确同名以及浏览量（不填表不发布）',
    inputSchema: {
      type: 'object',
      required: ['topics'],
      properties: {
        topics: { type: 'array', items: { type: 'string' }, description: '话题词列表（不带 #）' },
        editId: { type: 'string', description: '可选：在指定笔记编辑页探测（无需传图）' },
        images: { type: 'array', items: { type: 'string' }, description: '新建页探测时需传至少 1 张图' },
        port: { type: 'number' },
      },
    },
  },
  {
    name: 'xhs_publish_note',
    description: '新建图文或视频、编辑图文。新建默认离线预览。onlinePreview=true 才上传预览，publish=true 才提交',
    inputSchema: {
      type: 'object',
      properties: {
        editId: { type: 'string', description: '传入则进入编辑模式（只改标题/正文/话题/设置，图片不动）' },
        video: { type: 'string', description: '单个本地视频，不能与图片或编辑同时使用' },
        title: { type: 'string', description: '标题（≤20字）' },
        content: { type: 'string', description: '正文（段落间用空行分隔）' },
        images: { type: 'array', items: { type: 'string' }, description: '图片本地路径或 http(s) URL 列表' },
        topics: { type: 'array', items: { type: 'string' }, description: '话题词列表（不带 #）' },
        visibility: { type: 'string', enum: ['public', 'self', 'mutual'], description: '可见范围：public/self/mutual' },
        schedule: { type: 'string', description: '定时发布，北京时间 YYYY-MM-DD HH:mm 或带时区的 ISO 整分钟' },
        unschedule: { type: 'boolean', description: '编辑定时笔记时取消定时（仅预览，不能与 schedule 或 publish 同时使用）' },
        location: { type: 'string', description: '要添加的地点名称' },
        locationHint: { type: 'string', description: '同名地点的地址提示，需同时传 location' },
        original: { type: 'boolean', description: '是否勾选原创声明' },
        aiGenerated: { type: 'boolean', description: '是否标记 AI 生成内容' },
        precheckTopics: { type: 'boolean', description: '填表前是否先探测话题' },
        allowExtended: { type: 'boolean', description: '是否允许平台规范名扩展话题' },
        previewId: { type:'string', description:'本地图文或视频在线预览或发布时传入离线审稿返回的 previewId' },
        onlinePreview: { type: 'boolean', description: '允许上传预览。编辑已发布笔记仍使用线上预览' },
        publish: { type: 'boolean', description: 'true 才真正点击发布，默认 false（dry-run）' },
        shot: { type: 'string', description: '自查截图输出路径' },
        port: { type: 'number' },
      },
    },
  },
  {
    name: 'xhs_selftest',
    description: '运行选择器自检，验证小红书前端改版后核心元素是否仍可命中',
    inputSchema: {
      type: 'object',
      properties: {
        editId: { type: 'string', description: '可选：在编辑页自检' },
        topics: { type: 'boolean', description: '是否同时探测话题联想浮层' },
        port: { type: 'number' },
      },
    },
  },
];

async function handleToolCall(name, args = {}) {
  const tool = TOOLS.find(t => t.name === name);
  if (!tool || !args || typeof args !== 'object' || Array.isArray(args))
    return { isError: true, data: { ok: false, error: '未知工具或参数格式错误' } };
  for (const [key, value] of Object.entries(args)) {
    const schema = tool.inputSchema.properties[key];
    if (!schema || (schema.type === 'array' ? !Array.isArray(value) || value.some(v => typeof v !== 'string') : typeof value !== schema.type))
      return { isError: true, data: { ok: false, error: `参数类型错误: ${key}` } };
    if (['editId', 'video', 'schedule', 'location', 'locationHint'].includes(key) && !value.trim())
      return { isError: true, data: { ok: false, error: '参数不能为空: ' + key } };
    if (key === 'port' && (!Number.isInteger(value) || value < 1 || value > 65535))
      return { isError: true, data: { ok: false, error: '端口必须是 1-65535 的整数' } };
    if (schema.enum && !schema.enum.includes(value))
      return { isError: true, data: { ok: false, error: `参数值无效: ${key}` } };
    const values = Array.isArray(value) ? value : [value];
    if (key !== 'content' && values.some(v => typeof v === 'string' && v.startsWith('--')))
      return { isError: true, data: { ok: false, error: `参数不能以 -- 开头: ${key}` } };
  }
  for (const key of tool.inputSchema.required || []) {
    if (!(key in args)) return { isError: true, data: { ok: false, error: `缺少参数: ${key}` } };
  }
  if (community.tools.includes(tool)) {
    try {
      const [script, cli] = community.command(name, args);
      const result = await runScript(script, cli);
      for (const meta of [result.data?.note, result.data?.meta]) {
        if (meta?.url) meta.url = meta.url.split('?')[0];
      }
      return result;
    } catch (e) {
      return { isError: true, data: { ok: false, error: e.message } };
    }
  }
  if (name === 'xhs_stats') {
    const cli = [args.mode];
    for (const key of ['days', 'limit', 'port', 'noteId']) {
      if (args[key] !== undefined) cli.push(key === 'noteId' ? '--note-id' : '--' + key, String(args[key]));
    }
    return runScript('stats.js', cli);
  }
  if (name === 'xhs_login_check') {
    const cli = ['--login-check', '--login-wait', '0'];
    if (args.port) cli.push('--port', String(args.port));
    return runScript('publish.js', cli);
  }
  if (name === 'xhs_list_notes') {
    const cli = [String(args.limit ?? 10)];
    if (args.maxPages !== undefined) cli.push('--max-pages',String(args.maxPages));
    if (args.port) cli.push('--port', String(args.port));
    return runScript('list.js', cli);
  }
  if (name === 'xhs_delete_note') {
    const cli = [args.noteId, '--title', args.title];
    if (args.confirmCode) cli.push('--confirm', args.confirmCode);
    if (args.shot) cli.push('--shot', args.shot);
    if (args.port) cli.push('--port', String(args.port));
    return runScript('delete.js', cli);
  }
  if (name === 'xhs_probe_topics') {
    const cli = ['--probe-topics', (args.topics || []).join(',')];
    if (args.editId) cli.push('--edit', args.editId);
    if (args.images && args.images.length) cli.push('--images', ...args.images);
    if (args.port) cli.push('--port', String(args.port));
    return runScript('publish.js', cli);
  }
  if (name === 'xhs_selftest') {
    const cli = [];
    if (args.editId) cli.push('--edit', args.editId);
    if (args.topics) cli.push('--topics');
    if (args.port) cli.push('--port', String(args.port));
    return runScript('selftest.js', cli);
  }
  if (name === 'xhs_publish_note') {
    const cli = [];
    if (args.video && (args.editId || args.images?.length))
      return {isError:true,data:{ok:false,error:'视频与图文、编辑不兼容'}};
    if (args.unschedule && (!args.editId || args.schedule || args.publish))
      return {isError:true,data:{ok:false,error:'取消定时仅用于编辑预览，不能同时指定定时时间或自动提交'}};
    if (args.locationHint && !args.location)
      return {isError:true,data:{ok:false,error:'地点提示需要同时提供地点名称'}};
    let env = process.env;
    if (!args.editId) {
      const {preflight} = require('../lib/preflight');
      const {resolveRuntime} = require('../lib/config');
      const runtime = resolveRuntime(args);
      const quality = await preflight(args,runtime);
      const ok = !quality.blockers.length;
      const {lastIdentity,boundId} = require('../lib/identity');
      const userId = boundId(runtime) || lastIdentity(runtime)?.userId;
      const media = args.video ? [args.video] : args.images;
      const local = media?.length && media.every(f=>!/^https?:/i.test(f));
      let previewId;
      if (ok && local && userId) {
        const hash = require('node:crypto').createHash('sha256');
        const {publish,onlinePreview,previewId:ignored,shot,...draft} = args;
        hash.update(JSON.stringify([runtime.profile,userId,Object.entries(draft).sort(([a],[b])=>a.localeCompare(b))]));
        for (const file of media) {
          const bytes = require('node:crypto').createHash('sha256');
          for await (const chunk of fs.createReadStream(file)) bytes.update(chunk);
          hash.update(bytes.digest());
        }
        previewId = hash.digest('hex');
      }
      if (!args.publish && !args.onlinePreview)
        return {isError:!ok,data:{ok,stage:'offline',published:false,uploaded:0,quality,draft:args,
          userId,previewId,needIdentity:!userId}};
      if ((local || args.previewId) && (!previewId || args.previewId !== previewId))
        return {isError:true,data:{ok:false,stage:'selfcheck',error:'请先核验登录并离线预览，使用同账号同素材的 previewId'}};
      if (userId) env={...env,XHS_EXPECT_USER_ID:userId};
    }
    if (args.video) cli.push('--video', args.video);
    if (args.location) cli.push('--location', args.location);
    if (args.locationHint) cli.push('--location-hint', args.locationHint);
    if (args.unschedule) cli.push('--unschedule');
    let tmpContent = '';
    if (args.editId) cli.push('--edit', args.editId);
    if (args.title) cli.push('--title', args.title);
    if (args.content) {
      tmpContent = path.join(os.tmpdir(), `xhs-mcp-${Date.now()}.txt`);
      fs.writeFileSync(tmpContent, args.content, {mode:0o600,flag:'wx'});
      cli.push('--content-file', tmpContent);
    }
    if (args.images && args.images.length) cli.push('--images', ...args.images);
    if (args.topics && args.topics.length) cli.push('--topics', args.topics.join(','));
    if (args.visibility) cli.push('--visibility', args.visibility);
    if (args.schedule) cli.push('--schedule', args.schedule);
    if (args.original) cli.push('--original');
    if (args.aiGenerated) cli.push('--ai-generated');
    if (args.precheckTopics) cli.push('--precheck-topics');
    if (args.allowExtended) cli.push('--allow-extended');
    if (args.publish) cli.push('--publish');
    if (args.shot) cli.push('--shot', args.shot);
    if (args.port) cli.push('--port', String(args.port));
    try {
      return await runScript('publish.js', cli, env);
    } finally {
      if (tmpContent) try { fs.unlinkSync(tmpContent); } catch {}
    }
  }
  return { isError: true, data: { ok: false, error: `Unknown tool: ${name}` } };
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  const s = line.trim();
  if (!s) return;
  let req;
  try { req = JSON.parse(s); } catch { return; }
  const { id, method, params } = req;

  if (method === 'initialize') {
    send({
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'xhs-publish-browser', version: PACKAGE_VERSION },
      },
    });
  } else if (method === 'notifications/initialized') {
    // notification, no response
  } else if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  } else if (method === 'tools/call') {
    const res = await handleToolCall(params?.name, params?.arguments || {})
      .catch(e=>({isError:true,data:{ok:false,error:e.message}}));
    send({
      jsonrpc: '2.0', id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(res.data, null, 2) }],
        isError: res.isError,
      },
    });
  } else if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
});
