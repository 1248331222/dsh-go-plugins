// DSH Go 本地插件「九头蛇刷机」。
// 文件管理器：从 /sdcard 开始、无快捷按钮、不分页；用多个 list 拼成一页（原生 list 每条上限 50，最多 4 条=200 项）。
// 点文件选中并自动关闭回主面板。主面板显示桥状态 + 实时刷机进度。
import { readFile, readdir, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-go-plugin-dflash'

const MCP_SCRIPT = fileURLToPath(new URL('../mcp/mcp.js', import.meta.url))
const BRIDGE_FILE = process.env.DSH_DIOX_FILE || '/sdcard/Download/DSH-Go/dioxamine-bridge.json'
const PROGRESS_FILE = process.env.FLASH_PROGRESS_FILE || '/sdcard/Download/DSH-Go/flash-progress.json'
const PKG_RE = /\.(zip|tgz|tar|tar\.md5|md5|img|bin|tar\.gz)$/i
const MAX_ROWS = 200
const CHUNK = 50
const MAX_ROW_BYTES = 22000

let bridge = { connected: false, baseUrl: '', reason: '未连接' }
let picked = ''
let dir = '/sdcard'
let curMap = new Map() // 行索引 -> { path }

/* ---------------- 九头蛇桥 ---------------- */

async function readBridge() {
  try {
    const j = JSON.parse(await readFile(BRIDGE_FILE, 'utf8'))
    if (!j || j.enabled === false || !j.port) return null
    return { baseUrl: `http://127.0.0.1:${j.port}`, token: String(j.token || '') }
  } catch { return null }
}

async function ping(c) {
  try {
    const r = await fetch(`${c.baseUrl}/ping?token=${encodeURIComponent(c.token)}`, { signal: AbortSignal.timeout(2000) })
    return { ok: r.ok, code: r.status }
  } catch (e) {
    return { ok: false, code: String((e && e.cause && e.cause.code) || (e && e.message) || e) }
  }
}

async function probe() {
  const c = await readBridge()
  if (!c) return { connected: false, baseUrl: '', reason: '九头蛇未开启（找不到桥文件）' }
  const r = await ping(c)
  return r.ok ? { connected: true, baseUrl: c.baseUrl, reason: '' } : { connected: false, baseUrl: c.baseUrl, reason: `桥在，但连不上 ${c.baseUrl}（${r.code}）` }
}

/* ---------------- 进度 ---------------- */

async function readProgress() {
  try {
    const p = JSON.parse(await readFile(PROGRESS_FILE, 'utf8'))
    return p && typeof p === 'object' ? p : null
  } catch { return null }
}

function progressText(zh, p) {
  if (!p) return ''
  const pct = p.percentage == null ? null : Math.round(Number(p.percentage))
  const stale = p.running && Date.now() - Number(p.ts || 0) > 30000
  if (p.running) {
    const where = [p.op, p.partition].filter(Boolean).join(' ')
    const tail = pct == null ? (zh ? '进行中…' : 'running…') : pct + '%'
    return (zh ? '刷机进度：' : 'Progress: ') + (where ? where + ' ' : '') + tail + (stale ? (zh ? '（可能已停滞）' : ' (stale)') : '')
  }
  if (p.status && Date.now() - Number(p.ts || 0) < 60000) {
    const names = { done: ['完成', 'done'], need_approval: ['等待确认', 'awaiting approval'], error: ['出错', 'error'], boot_failed: ['未开机', 'boot failed'] }
    const m = names[p.status]
    if (m) return (zh ? '刷机：' : 'Flash: ') + (zh ? m[0] : m[1])
  }
  return ''
}

/* ---------------- 文件浏览器（不分页） ---------------- */

function parentOf(p) {
  const s = String(p).replace(/\/+$/, '')
  if (s === '' || s === '/sdcard') return '/sdcard'
  const i = s.lastIndexOf('/')
  return i <= 0 ? '/' : s.slice(0, i)
}

function fmtSize(n) {
  n = Number(n) || 0
  if (n < 1024) return `${n} B`
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`
  return `${(n / 1073741824).toFixed(2)} GB`
}

function fmtDate(ms) {
  if (!ms) return ''
  const d = new Date(ms)
  const z = (x) => String(x).padStart(2, '0')
  return `${d.getMonth() + 1}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`
}

function pkgIcon(name) {
  const n = String(name).toLowerCase()
  if (n.endsWith('.zip')) return 'zip'
  if (n.endsWith('.img') || n.endsWith('.bin')) return 'archive'
  return 'file'
}

async function scanDir(d) {
  const base = d.replace(/\/+$/, '') || '/'
  let entries
  try {
    entries = await readdir(base, { withFileTypes: true })
  } catch (e) {
    const code = (e && e.code) || ''
    const why = code === 'EACCES' ? '没有访问权限' : code === 'ENOENT' ? '目录不存在' : '读取失败'
    return { dirs: [], pkgs: [], others: [], error: `${why}：${base}` }
  }
  const dirs = []
  const pkgs = []
  const others = []
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const path = (base === '/' ? '' : base) + '/' + e.name
    if (e.isDirectory()) dirs.push({ name: e.name, path })
    else if (e.isFile()) (PKG_RE.test(e.name) ? pkgs : others).push({ name: e.name, path })
  }
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh', { numeric: true })
  dirs.sort(byName); pkgs.sort(byName); others.sort(byName)
  return { dirs, pkgs, others, error: '' }
}

async function buildPage(zh) {
  const { dirs, pkgs, others, error } = await scanDir(dir)
  const rows = []
  const map = new Map()
  const empty = { r1: [], r2: [], r3: [], r4: [] }
  const parent = parentOf(dir)
  if (parent !== dir) rows.push({ title: zh ? '上一级' : 'Up', subtitle: parent, icon: 'expand', action: { id: 'up' } })
  if (error) { curMap = map; return { crumb: dir, counts: '', hint: error, tone: 'bad', ...empty } }

  const ordered = [
    ...dirs.map((x) => ({ kind: 'dir', ...x })),
    ...pkgs.map((x) => ({ kind: 'pkg', ...x })),
    ...others.map((x) => ({ kind: 'other', ...x })),
  ]
  let shown = 0
  let bytes = 0
  for (const it of ordered) {
    if (shown >= MAX_ROWS) break
    const idx = rows.length
    let row
    if (it.kind === 'dir') {
      map.set(idx, { path: it.path })
      row = { title: it.name, subtitle: zh ? '文件夹' : 'Folder', icon: 'folder', action: { id: 'nav', args: { i: idx } } }
    } else {
      let size = 0
      let mtime = 0
      try { const st = await stat(it.path); size = st.size; mtime = st.mtimeMs } catch { /* 读不到就不显示 */ }
      const isPicked = it.path === picked
      map.set(idx, { path: it.path })
      row = {
        title: (isPicked ? '✓ ' : '') + it.name,
        subtitle: [fmtDate(mtime), isPicked ? (zh ? '已选' : 'picked') : ''].filter(Boolean).join(' · '),
        trailing: fmtSize(size),
        icon: pkgIcon(it.name),
        action: { id: 'pick', args: { i: idx } },
      }
      if (isPicked) row.tone = 'good'
    }
    const n = JSON.stringify(row).length
    if (bytes + n > MAX_ROW_BYTES) break
    bytes += n
    rows.push(row)
    shown++
  }
  curMap = map

  const total = ordered.length
  let hint
  if (!total) hint = zh ? '空目录：没有子文件夹，也没有文件。' : 'Empty folder.'
  else if (shown < total) hint = zh ? `共 ${total} 项，已显示 ${shown} 项（超出展示上限）。` : `Showing ${shown} of ${total}.`
  else if (picked) hint = zh ? '已选好：点「开始」。' : 'Picked — tap Start.'
  else hint = zh ? '点文件夹进入，点文件选中并关闭本页。' : 'Tap a folder to enter, tap a file to pick and close.'

  const counts = `${dirs.length} ${zh ? '个文件夹' : 'folders'} · ${pkgs.length + others.length} ${zh ? '个文件' : 'files'}`
  return {
    crumb: dir,
    counts,
    hint,
    tone: 'info',
    r1: rows.slice(0, CHUNK),
    r2: rows.slice(CHUNK, CHUNK * 2),
    r3: rows.slice(CHUNK * 2, CHUNK * 3),
    r4: rows.slice(CHUNK * 3, CHUNK * 4),
  }
}

/* ---------------- 面板数据 ---------------- */

function zhOf(event) { return !String(event && event.locale).startsWith('en') }

function mainData(zh, prog) {
  return {
    connected: bridge.connected,
    status: bridge.connected ? (zh ? '已连接九头蛇' : 'Diox connected') : (zh ? '未连接九头蛇' : 'Diox offline'),
    detail: bridge.connected ? (zh ? '执行服务：' : 'bridge: ') + bridge.baseUrl : (bridge.reason || ''),
    tone: bridge.connected ? 'good' : 'muted',
    pickedText: picked ? (zh ? '刷机包：' : 'Package: ') + picked : (zh ? '未选择刷机包' : 'No package selected'),
    progressText: progressText(zh, prog),
  }
}

function startPrompt(path) {
  return (
    '九头蛇已连接。开始刷机：先调用 flash_connect 确认连接；' +
    `刷机包在 ${path}，在dshgo侧先解压（文件夹则直接扫描镜像）、并读取里面的刷机脚本，解析出完整刷机步骤，` +
    '我确认步骤后，开始给九头蛇侧执行刷机，刷机过程需要知道实时进度。出错就解释、给方案、修复，直到成功开机。'
  )
}

async function pagePatch(event) {
  return { patch: await buildPage(zhOf(event)) }
}

/* ---------------- 插件入口 ---------------- */

export function apply(ctx) {
  // 随插件自动注册 MCP（flash）：插件加载即挂上 flash_* 工具，插件卸载自动撤掉。
  ctx.inject(['mcpManager'], (mctx) => {
    try {
      const dispose = mctx.mcpManager.register('flash', {
        transport: 'stdio',
        command: process.execPath,
        args: [MCP_SCRIPT],
        startupTimeoutMs: 30000,
        toolCallTimeoutMs: 1800000,
      })
      if (typeof dispose === 'function') mctx.effect(() => dispose)
    } catch { /* 已被静态配置占用时忽略 */ }
  })

  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.on('dflash-open', () => ({ open: 'panel:dflash' }))

    ctx.dshGo.strip('diox-status', (scope, emit, caps) => {
      let stop = false
      const zh = !String(caps && caps.locale).startsWith('en')
      const tick = async () => {
        bridge = await probe()
        if (!stop) emit({ text: bridge.connected ? (zh ? '九头蛇：已连接' : 'Diox: connected') : (zh ? '九头蛇：未连接' : 'Diox: offline'), tone: bridge.connected ? 'good' : 'muted' })
      }
      tick()
      const t = setInterval(tick, 5000)
      if (t.unref) t.unref()
      return () => { stop = true; clearInterval(t) }
    })

    // 主面板
    ctx.dshGo.panel('dflash', {
      view: (scope, caps) => {
        const zh = !String(caps && caps.locale).startsWith('en')
        return {
          v: 2, type: 'stack', title: zh ? '九头蛇刷机' : 'Diox flash',
          children: [
            { type: 'metric', label: zh ? '连接' : 'Link', value: { $: 'data.status' }, tone: { $: 'data.tone' } },
            { type: 'text', text: { $: 'data.detail' }, tone: 'muted' },
            { type: 'text', text: { $: 'data.pickedText' }, tone: 'muted' },
            { type: 'text', text: { $: 'data.progressText' }, tone: 'muted' },
            { type: 'actions', items: [
              { label: zh ? '选择刷机包' : 'Pick package', action: 'open' },
              { label: zh ? '开始' : 'Start', action: 'start' },
            ] },
            { type: 'callout', tone: 'info', text: zh ? '点「选择刷机包」从 SD 根目录找包；连上九头蛇后点「开始」。' : 'Pick a package from SD root, then Start once connected.' },
          ],
        }
      },
      data: (scope, emit, caps) => {
        let stop = false
        let n = 0
        const zh = !String(caps && caps.locale).startsWith('en')
        const tick = async () => {
          const prog = await readProgress()
          if (!stop) emit(mainData(zh, prog))
          if (n++ % 4 === 0) { bridge = await probe(); if (!stop) emit(mainData(zh, prog)) }
        }
        tick()
        const t = setInterval(tick, 1500)
        if (t.unref) t.unref()
        return () => { stop = true; clearInterval(t) }
      },
      actions: {
        open: () => { dir = '/sdcard'; return { open: 'panel:dfiles' } },
        start: (scope, event) => {
          const zh = !String(event && event.locale).startsWith('en')
          if (!bridge.connected) return { toast: zh ? '还没连上九头蛇' : 'Not connected' }
          if (!picked) return { toast: zh ? '先点「选择刷机包」' : 'Pick a package first' }
          return { insert: startPrompt(picked), toast: zh ? '已就绪，点发送让 AI 开始' : 'Ready — tap send' }
        },
      },
    })

    // 文件管理器（弹窗、不分页、无快捷按钮、默认 /sdcard；选文件后自动关闭回主面板）
    ctx.dshGo.panel('dfiles', {
      view: (scope, caps) => {
        const zh = !String(caps && caps.locale).startsWith('en')
        return {
          v: 2, type: 'stack', title: zh ? '选择刷机包' : 'Pick package',
          children: [
            { type: 'text', text: { $: 'data.crumb' }, tone: 'muted' },
            { type: 'text', text: { $: 'data.counts' }, tone: 'muted' },
            { type: 'list', items: { $: 'data.r1' } },
            { type: 'list', items: { $: 'data.r2' } },
            { type: 'list', items: { $: 'data.r3' } },
            { type: 'list', items: { $: 'data.r4' } },
            { type: 'callout', tone: { $: 'data.tone' }, text: { $: 'data.hint' } },
          ],
        }
      },
      data: (scope, emit, caps) => {
        let stop = false
        const zh = !String(caps && caps.locale).startsWith('en')
        const tick = async () => {
          const p = await buildPage(zh)
          if (!stop) emit(p)
        }
        tick()
        const t = setInterval(tick, 20000)
        if (t.unref) t.unref()
        return () => { stop = true; clearInterval(t) }
      },
      actions: {
        up: async (scope, event) => { dir = parentOf(dir); return pagePatch(event) },
        nav: async (scope, event) => {
          const v = (event && event.value) || {}
          const target = v.dir || (curMap.get(v.i) || {}).path
          if (target) dir = target
          return pagePatch(event)
        },
        pick: (scope, event) => {
          const v = (event && event.value) || {}
          const path = v.path || (curMap.get(v.i) || {}).path
          if (!path) return { toast: '没选到文件' }
          picked = path
          const name = String(path).split('/').pop()
          const short = name.length > 20 ? name.slice(0, 18) + '…' : name
          return { toast: '已选 ' + short, open: 'panel:dflash' }
        },
      },
    })
  })
}
