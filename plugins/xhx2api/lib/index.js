/**
 * dsh-go native panel for an already running xiaohuanxiong2api service.
 *
 * This plugin never starts, stops, installs or reconfigures the proxy: it only
 * reads the local service's own HTTP endpoints and renders them on the phone.
 * Keys come from the environment and are never written back to a view or log.
 *
 * @module dsh-go-plugin-xhx2api
 */
export const name = 'dsh-go-plugin-xhx2api'

const DEFAULT_BASE = 'http://127.0.0.1:3066'
const MAX_TEXT = 240

/** The configured proxy root, without a trailing slash. */
function baseUrl() {
  const raw = String(globalThis.process?.env?.XHX2API_BASE_URL ?? DEFAULT_BASE).trim()
  return raw.replace(/\/+$/, '') || DEFAULT_BASE
}

function env(key) {
  const value = globalThis.process?.env?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

function headers(key) {
  return key ? { Authorization: `Bearer ${key}`, Accept: 'application/json' } : { Accept: 'application/json' }
}

async function getJson(path, key, signal) {
  const response = await fetch(`${baseUrl()}${path}`, { headers: headers(key), signal })
  const text = await response.text()
  let value
  try {
    value = text ? JSON.parse(text) : {}
  } catch {
    value = { raw: text.slice(0, 300) }
  }
  if (!response.ok) throw new Error(`${path} 返回 HTTP ${response.status}`)
  return value
}

function listFrom(value, keys = ['data', 'accounts', 'items']) {
  if (Array.isArray(value)) return value
  for (const key of keys) if (Array.isArray(value?.[key])) return value[key]
  return []
}

function countOf(value, keys) {
  for (const key of keys) {
    const candidate = value?.[key]
    if (typeof candidate === 'number') return candidate
    if (Array.isArray(candidate)) return candidate.length
  }
  return 0
}

function trim(value, fallback = '—') {
  const text = String(value ?? '').trim()
  return text ? text.slice(0, MAX_TEXT) : fallback
}

function emptyData() {
  return {
    base: baseUrl(),
    ready: false,
    health: '尚未刷新',
    accounts: '—',
    models: '—',
    balance: '—',
    checkin: '—',
    requests: '—',
    detail: '点击「刷新状态」读取已运行的 xhx2api 服务。',
    modelRows: [],
    accountRows: [],
    requestRows: [],
  }
}

async function loadSnapshot(signal) {
  const apiKey = env('XHX2API_API_KEY')
  const adminKey = env('XHX2API_ADMIN_KEY')
  const data = emptyData()

  let health
  try {
    health = await getJson('/healthz', '', signal)
  } catch (error) {
    data.health = '连不上'
    data.detail = `连不上 ${baseUrl()}：${trim(error?.message, '请确认反代服务已在运行')}`
    return data
  }

  data.ready = health?.status === 'ok'
  data.health = data.ready ? `正常 · ${trim(health.version, '已连接')}` : trim(health?.status, '异常')
  data.accounts = String(countOf(health?.accounts, ['total', 'enabled', 'ready']) || countOf(health, ['accounts']))
  data.models = String(countOf(health?.models, ['count', 'data', 'models']) || countOf(health, ['models']))

  try {
    const models = await getJson('/v1/models', apiKey, signal)
    const rows = listFrom(models)
    data.models = String(rows.length)
    data.modelRows = rows.slice(0, 12).map((model) => ({
      title: trim(model?.id, '未知模型'),
      subtitle: trim(model?.owned_by ?? model?.display_name, ''),
      icon: 'model',
    }))
  } catch (error) {
    data.detail = `模型目录不可用：${trim(error?.message, '请求失败')}`
  }

  if (!adminKey) {
    data.detail = `${data.detail} 未设置 XHX2API_ADMIN_KEY，因此不读取管理接口。`
    return data
  }

  const adminPaths = [
    ['/admin/api/status', 'status'],
    ['/admin/api/accounts', 'accounts'],
    ['/admin/api/accounts/balance', 'balance'],
    ['/admin/api/checkin', 'checkin'],
    ['/admin/api/requests?limit=5', 'requests'],
  ]
  const results = await Promise.allSettled(adminPaths.map(([path]) => getJson(path, adminKey, signal)))
  const byName = Object.fromEntries(results.map((result, index) => [adminPaths[index][1], result]))

  if (byName.status?.status === 'fulfilled') {
    const status = byName.status.value
    data.accounts = String(countOf(status?.accounts, ['total', 'enabled', 'ready']) || data.accounts)
    data.models = String(countOf(status?.models, ['count', 'data', 'models']) || data.models)
  }
  if (byName.accounts?.status === 'fulfilled') {
    const accounts = listFrom(byName.accounts.value)
    data.accounts = String(accounts.length)
    data.accountRows = accounts.slice(0, 12).map((account) => ({
      title: trim(account?.name ?? account?.id, '账号'),
      subtitle: trim(account?.last_error || (account?.enabled === false ? '已禁用' : '可用'), ''),
      icon: account?.enabled === false ? 'pause' : 'account',
      tone: account?.last_error ? 'warn' : undefined,
    }))
  }
  if (byName.balance?.status === 'fulfilled') {
    const balances = listFrom(byName.balance.value, ['accounts', 'data', 'items'])
    data.balance = balances.length ? `${balances.length} 个账号已返回` : trim(byName.balance.value?.message, '无余额数据')
  }
  if (byName.checkin?.status === 'fulfilled') {
    const checkin = byName.checkin.value
    data.checkin = trim(checkin?.summary ?? checkin?.status ?? checkin?.message, '已读取')
  }
  if (byName.requests?.status === 'fulfilled') {
    const requests = listFrom(byName.requests.value, ['requests', 'data', 'items'])
    data.requests = String(requests.length)
    data.requestRows = requests.slice(0, 5).map((request) => ({
      title: trim(request?.path ?? request?.model ?? '请求', '请求'),
      subtitle: trim(request?.status ?? request?.error ?? request?.duration_ms, ''),
      icon: request?.error ? 'warning' : 'history',
      tone: request?.error ? 'warn' : undefined,
    }))
  }
  return data
}

function view() {
  return {
    v: 2,
    type: 'stack',
    title: '小熊反代',
    children: [
      { type: 'callout', text: { $: 'data.detail' }, tone: 'info' },
      { type: 'keyValue', items: [['后端', { $: 'data.base' }], ['健康', { $: 'data.health' }]] },
      {
        type: 'row',
        children: [
          { type: 'metric', label: '账号', value: { $: 'data.accounts' } },
          { type: 'metric', label: '模型', value: { $: 'data.models' } },
          { type: 'metric', label: '余额', value: { $: 'data.balance' } },
        ],
      },
      { type: 'keyValue', items: [['签到', { $: 'data.checkin' }], ['最近请求', { $: 'data.requests' }]] },
      {
        type: 'actions',
        items: [
          { label: '刷新状态', action: 'refresh', icon: 'refresh', style: 'primary' },
          { label: '复制 API 地址', action: 'copy-api', icon: 'copy' },
          { label: '复制管理地址', action: 'copy-admin', icon: 'external' },
        ],
      },
      { type: 'text', text: '模型目录' },
      { type: 'list', items: { $: 'data.modelRows' } },
      { type: 'text', text: '账号池' },
      { type: 'list', items: { $: 'data.accountRows' } },
      { type: 'text', text: '最近请求' },
      { type: 'list', items: { $: 'data.requestRows' } },
    ],
  }
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.panel('dashboard', {
      view,
      data: (scope, emit) => {
        emit(emptyData())
        return () => {}
      },
      actions: {
        refresh: async () => ({
          pending: { label: '正在读取', timeoutMs: 30_000 },
          result: async (signal) => ({ type: 'patch', id: 'dashboard', data: await loadSnapshot(signal) }),
        }),
        'copy-api': () => ({ copy: `${baseUrl()}/v1`, toast: 'API 地址已复制' }),
        'copy-admin': () => ({ copy: `${baseUrl()}/admin`, toast: '管理地址已复制' }),
      },
    })
  })
}
