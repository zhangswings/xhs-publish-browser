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

function runScript(scriptName, args = []) {
  return new Promise((resolve) => {
    const scriptPath = path.join(SCRIPTS_DIR, scriptName);
    execFile(process.execPath, [scriptPath, ...args], { maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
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

const TOOLS = [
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
    name: 'xhs_list_notes',
    description: '列出最近发布的小红书笔记（含 noteId 与状态），用于获取 --edit 目标或核对发布结果',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '返回条数（1-50，默认 10）' },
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
        title: { type: 'string', description: '与目标卡片和确认弹窗完全一致的完整标题' },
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
    description: '发布或编辑小红书图文笔记。默认 publish=false（仅填表+截图自查），确认后传 publish=true 真发',
    inputSchema: {
      type: 'object',
      properties: {
        editId: { type: 'string', description: '传入则进入编辑模式（只改标题/正文/话题/设置，图片不动）' },
        title: { type: 'string', description: '标题（≤20字）' },
        content: { type: 'string', description: '正文（段落间用空行分隔）' },
        images: { type: 'array', items: { type: 'string' }, description: '图片本地路径或 http(s) URL 列表' },
        topics: { type: 'array', items: { type: 'string' }, description: '话题词列表（不带 #）' },
        visibility: { type: 'string', enum: ['public', 'self', 'mutual'], description: '可见范围：public/self/mutual' },
        schedule: { type: 'string', description: '定时发布时间（YYYY-MM-DD HH:mm 或 ISO）' },
        original: { type: 'boolean', description: '是否勾选原创声明' },
        aiGenerated: { type: 'boolean', description: '是否标记 AI 生成内容' },
        precheckTopics: { type: 'boolean', description: '填表前是否先探测话题' },
        allowExtended: { type: 'boolean', description: '是否允许平台规范名扩展话题' },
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
    if (schema.enum && !schema.enum.includes(value))
      return { isError: true, data: { ok: false, error: `参数值无效: ${key}` } };
    const values = Array.isArray(value) ? value : [value];
    if (key !== 'content' && values.some(v => typeof v === 'string' && v.startsWith('--')))
      return { isError: true, data: { ok: false, error: `参数不能以 -- 开头: ${key}` } };
  }
  for (const key of tool.inputSchema.required || []) {
    if (!(key in args)) return { isError: true, data: { ok: false, error: `缺少参数: ${key}` } };
  }
  if (name === 'xhs_login_check') {
    const cli = ['--login-check', '--login-wait', '0'];
    if (args.port) cli.push('--port', String(args.port));
    return runScript('publish.js', cli);
  }
  if (name === 'xhs_list_notes') {
    const cli = [String(args.limit || 10)];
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
    let tmpContent = '';
    if (args.editId) cli.push('--edit', args.editId);
    if (args.title) cli.push('--title', args.title);
    if (args.content) {
      tmpContent = path.join(os.tmpdir(), `xhs-mcp-${Date.now()}.txt`);
      fs.writeFileSync(tmpContent, args.content, 'utf8');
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
      return await runScript('publish.js', cli);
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
    const res = await handleToolCall(params?.name, params?.arguments || {});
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
