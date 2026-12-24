// DSH Go 侧 MCP 入口（stdio，换行分隔 JSON-RPC 2.0）。
// 模型用：flash_connect / flash_inspect / flash_readText / flash_plan / flash_run / flash_approve / flash_resume / flash_status
import readline from 'node:readline';
import { connect, DEFAULT_DISCOVERY } from './discovery.js';
import { Supervisor } from './supervisor.js';
import { diagnose } from './playbook.js';
import { parseXiaomi, parseFlashAll, planFromEntries } from './parse-xiaomi.js';
import { extractPackage, listPackage, readTextAt } from './extract.js';
import { writeProgress } from './progress.js';
import { validatePlan } from './schema.js';

let client = null;      // 连上的 DioxamineClient
let current = null;     // { supervisor }

const TOOLS = [
  {
    name: 'flash_connect',
    description: '连接九头蛇暴露的执行服务（读约定文件自动发现）。返回是否已连接。',
    inputSchema: { type: 'object', properties: { file: { type: 'string', description: '发现文件路径，可省略' } } },
  },
  {
    name: 'flash_inspect',
    description: '在 DSH Go 引擎侧识别线刷包（zip/tgz/tar.md5）：返回包型与条目列表。',
    inputSchema: { type: 'object', properties: { path: { type: 'string', description: '包的绝对路径' } }, required: ['path'] },
  },
  {
    name: 'flash_extract',
    description: '在 DSH Go 引擎侧把线刷包解压到 /sdcard（默认 Download/DSH-Go/extracted-时间），返回解压目录与镜像列表（绝对路径+分区猜测）。',
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, dest: { type: 'string', description: '可选解压目录' } }, required: ['path'] },
  },
  {
    name: 'flash_readText',
    description: '在 DSH Go 引擎侧直接读取 /sdcard 上的文本（如解压出的 flash-all.sh）。',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'flash_plan',
    description: '把刷机脚本/镜像清单解析成步骤。可给 flashAllText，或 dir+files，或 flash_extract 返回的 images 数组。',
    inputSchema: {
      type: 'object',
      properties: {
        dir: { type: 'string' },
        flashAllText: { type: 'string' },
        files: { type: 'array', items: { type: 'string' } },
        images: { type: 'array', items: { type: 'object' }, description: 'flash_extract 返回的 images' },
        device: { type: 'string' },
        slot: { type: 'string', enum: ['a', 'b', 'all'] },
      },
      required: [],
    },
  },
  {
    name: 'flash_run',
    description: '执行计划，跑到下一个决策点（need_approval/error/done/boot_failed）才返回。',
    inputSchema: { type: 'object', properties: { plan: { type: 'object' } }, required: ['plan'] },
  },
  {
    name: 'flash_approve',
    description: '批准某个高风险步骤（raw/erase/wipe）。',
    inputSchema: { type: 'object', properties: { step: { type: 'string' } }, required: ['step'] },
  },
  {
    name: 'flash_resume',
    description: '决策点后继续（批准或修复后调用）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'flash_status',
    description: '当前刷机进度快照。',
    inputSchema: { type: 'object', properties: {} },
  },
];

function text(t, isError = false) {
  return { content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }], isError };
}

async function ensureClient(file) {
  if (client) {
    const ok = await client.ping();
    if (ok) return client;
    client = null;
  }
  const r = await connect(file || DEFAULT_DISCOVERY);
  if (r.connected) { client = r.client; return client; }
  return null;
}

function renderDecision(r, sup) {
  const out = { status: r.status };
  if (r.step) out.step = r.step;
  if (r.diagnosis) out.diagnosis = r.diagnosis;
  if (r.evidence) out.evidence = r.evidence;
  out.progress = { index: sup.i, total: sup.plan.steps.length };
  if (r.status === 'need_approval') out.hint = '高风险步骤，确认后用 flash_approve 批准再 flash_resume。';
  if (r.status === 'error') out.hint = '按 diagnosis.remedy 处理；安全修正后 flash_run/flash_resume，红线动作需人工。';
  if (r.status === 'boot_failed') out.hint = '未确认开机；建议按 remedy 重刷 vbmeta/切槽/清数据，或人工确认。';
  return out;
}

// 跑监督器并把进度节流写到 flash-progress.json（供 DSH Go 插件主面板实时显示）。
async function runSupervisor(c, sup) {
  c.onProgress = (p) => { writeProgress({ running: true, status: 'running', phase: 'flash', ...p }); };
  await writeProgress({ running: true, status: 'running', phase: 'start', step: null, op: null, partition: null, percentage: null }, { throttle: false });
  try {
    const r = await sup.run();
    await writeProgress({ running: false, status: r.status, phase: 'end', step: r.step ? (r.step.id || null) : null, op: r.step ? r.step.op : null, partition: r.step ? r.step.partition : null }, { throttle: false });
    return r;
  } catch (e) {
    await writeProgress({ running: false, status: 'error', phase: 'end', error: String((e && e.message) || e) }, { throttle: false });
    throw e;
  }
}

async function callTool(name, args) {
  switch (name) {
    case 'flash_connect': {
      const c = await ensureClient(args && args.file);
      return text(c
        ? { connected: true, baseUrl: c.baseUrl }
        : { connected: false, reason: '未连接：请在九头蛇设置里打开「暴露执行接口」开关' });
    }
    case 'flash_inspect': {
      const r = await listPackage(args.path);
      return text({ path: args.path, kind: r.kind, entries: r.entries });
    }
    case 'flash_extract': {
      const dest = args.dest || `/sdcard/Download/DSH-Go/extracted-${Date.now()}`;
      const r = await extractPackage(args.path, dest);
      return text({ dir: r.dir, kind: r.kind, images: r.images });
    }
    case 'flash_readText': {
      try {
        const t = await readTextAt(args.path);
        return text({ path: args.path, text: t });
      } catch (e) {
        return text({ error: '读取失败：' + String((e && e.message) || e) }, true);
      }
    }
    case 'flash_plan': {
      const plan = args && Array.isArray(args.images)
        ? planFromEntries(args.images, { device: args.device })
        : parseXiaomi(args || {});
      const v = validatePlan(plan);
      return text({ plan, validation: v });
    }
    case 'flash_run': {
      const c = await ensureClient();
      if (!c) return text({ error: '未连接九头蛇：请在设置里打开「暴露执行接口」开关' }, true);
      const plan = args && args.plan;
      const v = validatePlan(plan);
      if (!v.ok) return text({ error: 'plan 校验失败', errors: v.errors }, true);
      const sup = new Supervisor({
        executor: c,
        plan,
        diagnose,
        bootVerify: async () => {
          try {
            const r = await c.invoke({ op: 'bootCheck', timeoutMs: 60000 });
            const d = (r && r.data) || {};
            return { booted: !!d.booted, evidence: d.evidence || '', raw: r && !r.ok ? r.raw : undefined };
          } catch (e) {
            return { booted: false, evidence: 'bootCheck 调用失败', raw: String((e && e.message) || e) };
          }
        },
      });
      current = { supervisor: sup, client: c };
      const r = await runSupervisor(c, sup);
      return text(renderDecision(r, sup));
    }
    case 'flash_approve': {
      if (!current) return text({ error: '还没有进行中的刷机' }, true);
      current.supervisor.approve(args.step);
      return text({ ok: true, step: args.step });
    }
    case 'flash_resume': {
      if (!current) return text({ error: '还没有进行中的刷机' }, true);
      const r = await runSupervisor(current.client, current.supervisor);
      return text(renderDecision(r, current.supervisor));
    }
    case 'flash_status': {
      if (!current) return text({ status: 'idle', connected: !!(client) });
      return text({ status: 'running', connected: !!(client), snapshot: current.supervisor.snapshot() });
    }
    default:
      return text({ error: 'unknown tool ' + name }, true);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined || id === null) return;
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  const fail = (code, message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
  try {
    if (method === 'initialize') {
      reply({ protocolVersion: (params && params.protocolVersion) || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'dsh-flash-supervisor', version: '0.2.0' } });
    } else if (method === 'tools/list') {
      reply({ tools: TOOLS });
    } else if (method === 'tools/call') {
      reply(await callTool(params && params.name, (params && params.arguments) || {}));
    } else if (method === 'ping') {
      reply({});
    } else {
      fail(-32601, 'method not found: ' + method);
    }
  } catch (e) {
    fail(-32000, String((e && e.message) || e));
  }
});
