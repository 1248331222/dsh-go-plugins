/**
 * The 商汤小浣熊 (Raccoon) upstream protocol, as used by the www.xiaohuanxiong.com
 * web client: bearer auth, a JSON business envelope `{ code, message, data }`,
 * and a standard OpenAI-compatible `/llm/v2/chat/completions` endpoint.
 *
 * Every wire fact here was read from the xiaohuanxiong.com web client and the
 * API it targets:
 *   - POST /api/iam/v1/auth/mp/qrcode               (create a mini-program QR code)
 *   - POST /api/iam/v1/auth/mp/qrcode/login         (QR login poll)
 *   - PUT  /api/iam/v1/auth/mp/qrcode               (cancel the QR code)
 *   - POST /api/web/auth/v1/iam/confirm             (confirm the IAM session)
 *   - POST /api/web/auth/v1/refresh                 (token refresh)
 *   - GET  /api/web/auth/v1/user_info
 *   - GET  /api/web/points/v1/balance
 *   - GET  /api/web/llm/v2/model_catalog
 *   - POST /api/web/llm/v2/chat/completions         (OpenAI-compatible SSE)
 *   - POST /api/web/desktop/v1/login/points/grant   (one-time desktop login reward)
 *
 * @module dsh-raccoon-connect/upstream
 */

export const RACCOON_API_BASE = 'https://xiaohuanxiong.com'
/** Browser login entry (the site login is opened from the work bench). */
export const RACCOON_LOGIN_PAGE_URL = 'https://xiaohuanxiong.com/work/home'
export const RACCOON_DEFAULT_UA = 'Raccoon Work/1.0.35 (Windows)'
export const RACCOON_DEFAULT_MODEL = 'sn-sensenova-6-9-flash'
export const RACCOON_CLIENT_PLATFORM = 'desktop-windows'
export const RACCOON_CLIENT_VERSION = 'v1.0.35'

/**
 * Business code 200109 is the upstream's account-level temporary restriction
 * ("异常调用或非官方客户端访问"). The site says it lifts itself after a few
 * hours; while it is active, every background refresh must stop so we do not
 * keep knocking on the same locked door.
 */
export const RATE_LIMIT_CODE = 200109
/** Cooldown for background refreshes after 200109: one hour. */
export const RATE_LIMIT_COOLDOWN_MS = 60 * 60_000

/**
 * Chat requests present the fingerprint of the official desktop client's
 * built-in Python agent. The upstream scores this fingerprint: an incomplete
 * one (a browser UA plus only a few x-client-* headers) is the specific shape
 * that triggers the 200109 "non-official client" restriction. Control-plane
 * calls (login / refresh / credits / catalog) keep the proven web shape in
 * headersFor() and are deliberately left alone.
 *
 * Set RACCOON_CHAT_IDENTITY = false to fall back to the old chat headers at
 * any time, without touching the rest of the plugin.
 */
export const RACCOON_CHAT_IDENTITY = true
const RACCOON_CHAT_UA = 'AsyncOpenAI/Python 2.8.0'
const RACCOON_CHAT_CLIENT_VERSION = 'v1.1.9'
const RACCOON_CHAT_CLIENT_PLATFORM = 'desktop-windows-x64'
const RACCOON_CHAT_CLIENT_NAME = '@raccoon/office-desktop'
const RACCOON_CHAT_TITLE = 'codex'
const RACCOON_CHAT_CALL_KIND = 'main'
const RACCOON_CHAT_OS_VERSION = '10.0.22631'
const RACCOON_STAINLESS_VERSION = '2.8.0'
const RACCOON_STAINLESS_RUNTIME_VERSION = '3.12.13'

/** `length` lowercase hex chars. Used for the session suffix and turn id. */
function randomHex(length) {
  let out = ''
  for (let i = 0; i < length; i += 1) out += Math.floor(Math.random() * 16).toString(16)
  return out
}

/** A fresh UUID v4-shaped turn id for one HTTP attempt. */
function newTurnId() {
  const h = randomHex(32).split('')
  h[12] = '4'
  h[16] = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)
  const s = h.join('')
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}

const AUTH_PREFIX = '/api/web/auth/v1'
const IAM_PREFIX = '/api/iam/v1'
const LLM_PREFIX = '/api/web/llm/v2'
const POINTS_PREFIX = '/api/web/points/v1'
const DESKTOP_PREFIX = '/api/web/desktop/v1'
const LOGIN_PAGE_APPNAME = '小浣熊官网'

const THINKING_LEVELS_LOW_HIGH_MAX = Object.freeze([
  { value: 'level_1', label: 'Low' },
  { value: 'level_3', label: 'High' },
  { value: 'level_5', label: 'Max' },
])
const THINKING_LEVELS_MINIMAL_LOW_HIGH_MAX = Object.freeze([
  { value: 'level_1', label: 'Minimal' },
  { value: 'level_2', label: 'Low' },
  { value: 'level_4', label: 'High' },
  { value: 'level_5', label: 'Max' },
])
const THINKING_LEVELS_MINIMAL_MEDIUM_MAX = Object.freeze([
  { value: 'level_1', label: 'Minimal' },
  { value: 'level_3', label: 'Medium' },
  { value: 'level_5', label: 'Max' },
])
const THINKING_LEVELS_FULL = Object.freeze([
  { value: 'level_1', label: 'Minimal' },
  { value: 'level_2', label: 'Low' },
  { value: 'level_3', label: 'Medium' },
  { value: 'level_4', label: 'High' },
  { value: 'level_5', label: 'Max' },
])

/** Fallback catalog used when the upstream catalog is unavailable. */
export const FALLBACK_MODEL_SPECS = [
  {
    id: 'sn-sensenova-6-9-flash',
    description: 'SenseNova-6.9-Flash',
    billing_effective_multiplier: 0,
    contextWindow: 1_000_000,
    maxTokens: 100_000,
    vision: true,
    thinking: { supported: true, canDisable: true, defaultLevel: 'off', levels: THINKING_LEVELS_LOW_HIGH_MAX },
  },
  {
    id: 'sn-sensenova-6-8-flash-lite',
    description: 'SenseNova-6.8-Flash-Lite',
    billing_effective_multiplier: 0,
    contextWindow: 262_144,
    maxTokens: 65_536,
    vision: true,
    thinking: { supported: true, canDisable: true, defaultLevel: 'off', levels: THINKING_LEVELS_MINIMAL_LOW_HIGH_MAX },
  },
  {
    id: 'sn-qwen4-max',
    description: 'Qwen4-Max',
    billing_effective_multiplier: 0.75,
    contextWindow: 1_000_000,
    maxTokens: 100_000,
    vision: true,
    thinking: { supported: true, canDisable: true, defaultLevel: 'off', levels: THINKING_LEVELS_MINIMAL_MEDIUM_MAX },
  },
  {
    id: 'sn-minimax-m4',
    description: 'MiniMax-M4',
    billing_multiplier: 1,
    billing_effective_multiplier: 0.8,
    contextWindow: 1_000_000,
    maxTokens: 262_144,
    vision: true,
    thinking: { supported: true, canDisable: false, defaultLevel: 'level_1', levels: THINKING_LEVELS_FULL },
  },
  {
    id: 'sn-glm-5-3',
    description: 'GLM-5-3',
    billing_effective_multiplier: 0.75,
    contextWindow: 1_000_000,
    maxTokens: 100_000,
    vision: true,
    thinking: { supported: true, canDisable: false, defaultLevel: 'level_1', levels: THINKING_LEVELS_MINIMAL_MEDIUM_MAX },
  },
  {
    id: 'sn-kimi-k3-1-pro',
    description: 'Kimi-K3.1-Pro',
    billing_effective_multiplier: 1,
    contextWindow: 1_000_000,
    maxTokens: 100_000,
    vision: true,
    thinking: { supported: true, canDisable: false, defaultLevel: 'level_1', levels: THINKING_LEVELS_MINIMAL_MEDIUM_MAX },
  },
  {
    id: 'sn-glm-5-3-flash',
    description: 'GLM-5.3-Flash',
    billing_effective_multiplier: 0.2,
    contextWindow: 1_000_000,
    maxTokens: 100_000,
    vision: true,
    thinking: { supported: true, canDisable: false, defaultLevel: 'level_1', levels: THINKING_LEVELS_MINIMAL_MEDIUM_MAX },
  },
  {
    id: 'sn-deepseek-v4-1-flash-1017',
    description: 'DeepSeek-V4.1-Flash-1017',
    billing_multiplier: 0.5,
    billing_effective_multiplier: 0.25,
    contextWindow: 1_000_000,
    maxTokens: 100_000,
    vision: true,
    thinking: { supported: true, canDisable: true, defaultLevel: 'off', levels: THINKING_LEVELS_MINIMAL_MEDIUM_MAX },
  },
  {
    id: 'sn-deepseek-v4-1-flash-1214',
    description: 'DeepSeek-V4.1-Flash-1214',
    billing_multiplier: 0.5,
    billing_effective_multiplier: 0.45,
    contextWindow: 1_000_000,
    maxTokens: 100_000,
    vision: true,
    thinking: { supported: true, canDisable: true, defaultLevel: 'off', levels: THINKING_LEVELS_MINIMAL_MEDIUM_MAX },
  },
]

export class RaccoonError extends Error {
  /**
   * @param {string} message
   * @param {{ code?: number | string, httpStatus?: number, kind?: string }} [details]
   */
  constructor(message, details = {}) {
    super(message)
    this.name = 'RaccoonError'
    this.code = details.code
    this.httpStatus = details.httpStatus
    this.kind = details.kind
  }
}

function isRateLimitCode(value) {
  return value === RATE_LIMIT_CODE || value === String(RATE_LIMIT_CODE)
}

/**
 * Read a possible 200109 restriction out of an upstream response body. The
 * error envelope is nested (`{ error: { code, message } }`) on the chat route
 * but flat on the business routes, so inspect both shapes.
 */
function rateLimitInfo(text, res) {
  let env
  try {
    env = JSON.parse(text)
  } catch {
    env = undefined
  }
  let matched = false
  let message
  if (env !== null && typeof env === 'object') {
    for (const candidate of [env, env.error, env.data]) {
      if (candidate === null || typeof candidate !== 'object') continue
      if (isRateLimitCode(candidate.code) ||
          (typeof candidate.message === 'string' && candidate.message.includes(String(RATE_LIMIT_CODE)))) {
        matched = true
        if (typeof candidate.message === 'string' && candidate.message !== '') message = candidate.message
        break
      }
    }
  }
  // Only an explicit 200109 code/message counts. A bare 429 is the ordinary
  // transient "too many requests" soft limit, which stays 'soft_rate'.
  return { limited: matched, message }
}

/** True when an error is the upstream account-level temporary restriction. */
export function isRateLimitError(error) {
  return error instanceof RaccoonError &&
    (error.kind === 'rate_limited' || isRateLimitCode(error.code))
}

/**
 * The single user-facing wording for a 200109 restriction. It says plainly
 * that this is temporary and that retrying/scanning again will not help, so a
 * user does not mistake it for an expired login and re-scan repeatedly.
 */
export function rateLimitUserMessage(detail) {
  const base = '小浣熊账号被临时限制使用，这是上游的临时风控措施，通常几小时后会自动恢复。'
  const hint = '期间请勿反复扫码或重试，稍后再用即可。'
  const suffix = typeof detail === 'string' && detail !== ''
    ? ` 上游说明：${detail.trim().slice(0, 300)}`
    : ''
  return `${base}${hint}${suffix}`
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/** `strconv.FormatFloat(v, 'f', -1, 64)` equivalent. */
function fmtMult(value) {
  return String(value)
}

/**
 * The catalog display name: rate suffix folded in — ` · 免费` for a zero
 * effective multiplier, ` · x原价→x生效价` when a promotion lowers the rate,
 * otherwise ` · x生效倍率`.
 */
export function displayNameFor(model) {
  const id = typeof model?.id === 'string' ? model.id : ''
  let name = typeof model?.description === 'string' && model.description !== '' ? model.description : id
  const effective = model?.billing_effective_multiplier
  if (!isFiniteNumber(effective) || effective < 0) return name
  if (effective === 0) return `${name} · 免费`
  const base = model?.billing_multiplier
  if (isFiniteNumber(base) && base > effective && base > 0) {
    return `${name} · x${fmtMult(base)}→x${fmtMult(effective)}`
  }
  return `${name} · x${fmtMult(effective)}`
}

export function fallbackModels() {
  return FALLBACK_MODEL_SPECS.map(spec => {
    const model = {
      id: spec.id,
      name: displayNameFor(spec),
      free: spec.billing_effective_multiplier === 0,
      rate: isFiniteNumber(spec.billing_effective_multiplier) ? spec.billing_effective_multiplier : undefined,
      vision: spec.vision === true,
    }
    if (spec.contextWindow !== undefined) model.contextWindow = spec.contextWindow
    if (spec.maxTokens !== undefined) model.maxTokens = spec.maxTokens
    if (spec.thinking !== undefined) {
      model.thinking = {
        ...spec.thinking,
        levels: spec.thinking.levels.map(level => ({ ...level })),
      }
    }
    return model
  })
}

function positiveInteger(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return isFiniteNumber(n) && n > 0 ? Math.trunc(n) : undefined
}

function normalizeThinking(raw) {
  if (raw === null || typeof raw !== 'object' || raw.supported !== true) return undefined
  if (!Array.isArray(raw.display_levels)) return undefined
  const levels = []
  const seen = new Set()
  for (const item of raw.display_levels) {
    if (item === null || typeof item !== 'object') continue
    const value = typeof item.value === 'string' ? item.value.trim() : ''
    if (value === '' || seen.has(value)) continue
    seen.add(value)
    const label = typeof item.label === 'string' && item.label.trim() !== '' ? item.label.trim() : value
    levels.push({ value, label })
  }
  if (levels.length === 0) return undefined
  const defaultLevel = typeof raw.default_level === 'string' &&
    (raw.default_level === 'off' || seen.has(raw.default_level))
    ? raw.default_level
    : undefined
  return {
    supported: true,
    canDisable: raw.can_disable === true,
    ...(defaultLevel === undefined ? {} : { defaultLevel }),
    levels,
  }
}

function normalizeModelCapabilities(raw) {
  const params = raw?.params !== null && typeof raw?.params === 'object' ? raw.params : undefined
  const tags = Array.isArray(raw?.tags) ? raw.tags : []
  const contextWindow = positiveInteger(params?.context_window)
  const maxTokens = positiveInteger(params?.max_tokens)
  const thinking = normalizeThinking(params?.raccoon_thinking)
  return {
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    vision: tags.includes('vision'),
    ...(thinking === undefined ? {} : { thinking }),
  }
}

function normalizeCatalogModels(data) {
  const items = []
  if (Array.isArray(data?.models)) items.push(...data.models)
  if (Array.isArray(data?.categories)) {
    for (const category of data.categories) {
      if (Array.isArray(category?.models)) items.push(...category.models)
    }
  }
  const models = []
  const seen = new Set()
  for (const raw of items) {
    if (raw === null || typeof raw !== 'object') continue
    if (raw.visible === false) continue
    const id = typeof raw.model_name === 'string' && raw.model_name !== ''
      ? raw.model_name
      : typeof raw.id === 'string' && raw.id !== ''
        ? raw.id
        : typeof raw.name === 'string'
          ? raw.name
          : ''
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    const effective = raw.billing_effective_multiplier
    const base = raw.billing_multiplier
    models.push({
      id,
      name: displayNameFor(raw),
      free: isFiniteNumber(effective) && effective === 0,
      rate: isFiniteNumber(effective) ? effective : undefined,
      rateBase: isFiniteNumber(base) ? base : undefined,
      ...normalizeModelCapabilities(raw),
    })
  }
  return models
}

function numOrUndefined(value) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return isFiniteNumber(n) ? n : undefined
}

export function normalizeBalance(data) {
  const available = numOrUndefined(data?.available_points)
  if (available === undefined) throw new RaccoonError('余额响应缺少可用积分', { kind: 'server' })
  const pools = [
    { key: 'reward', label: '奖励积分', amount: numOrUndefined(data?.reward_points) },
    { key: 'daily', label: '每日积分', amount: numOrUndefined(data?.daily_points) },
    { key: 'monthly', label: '会员积分', amount: numOrUndefined(data?.monthly_points) },
    { key: 'topup', label: '充值积分', amount: numOrUndefined(data?.topup_points) },
  ].filter(pool => pool.amount !== undefined && pool.amount > 0)
  return { available, pools }
}

/** Expiry (ms since epoch) from a JWT's `exp` claim, or 0 when unreadable. */
export function decodeJwtExpMs(token) {
  if (typeof token !== 'string') return 0
  const parts = token.split('.')
  if (parts.length !== 2 && parts.length !== 3) return 0
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    const exp = payload?.exp
    return typeof exp === 'number' && Number.isFinite(exp) && exp > 0 ? Math.trunc(exp * 1000) : 0
  } catch {
    return 0
  }
}

/** Strip an optional `Bearer ` prefix from a pasted token. */
export function normalizeAccessToken(raw) {
  if (typeof raw !== 'string') return ''
  return raw.trim().replace(/^Bearer\s+/i, '').trim()
}

export function credentialFromTokens(accessToken, refreshToken = '') {
  return {
    accessToken,
    refreshToken: typeof refreshToken === 'string' ? refreshToken.trim() : '',
    expiresAt: decodeJwtExpMs(accessToken),
  }
}

function envelopeMessage(env, fallback) {
  const message = typeof env?.message === 'string' && env.message !== '' ? env.message : undefined
  const details = typeof env?.details === 'string' && env.details !== '' ? env.details : undefined
  return message ?? details ?? fallback
}

function httpFailure(res, text, client) {
  const trimmed = text.trim().slice(0, 300)
  const message = trimmed === '' ? `HTTP ${res.status}` : `HTTP ${res.status}: ${trimmed}`
  const limited = rateLimitInfo(text, res)
  if (limited.limited) {
    client?.noteRateLimit()
    return new RaccoonError(rateLimitUserMessage(limited.message), {
      code: RATE_LIMIT_CODE,
      httpStatus: res.status,
      kind: 'rate_limited',
    })
  }
  return new RaccoonError(message, {
    httpStatus: res.status,
    kind: res.status === 401 || res.status === 403 ? 'auth' : undefined,
  })
}

export class RaccoonClient {
  /**
   * @param {{ fetchImpl?: typeof fetch, now?: () => number }} [options]
   */
  constructor(options = {}) {
    this.fetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.now = options.now ?? (() => Date.now())
    // Once a 200109 restriction is seen, all further upstream calls are
    // short-circuited until this deadline so a locked account is not hammered
    // by the periodic catalog/credit refresh or by chat retries.
    this.rateLimitedUntil = 0
    // Stable session id for chat correlation, generated once and reused for
    // the lifetime of this client (one DSH session). Turn ids stay per-request.
    this.chatSessionId = `sess-0-${randomHex(8)}`
  }

  /** Remember that the upstream just reported a 200109 restriction. */
  noteRateLimit() {
    this.rateLimitedUntil = this.now() + RATE_LIMIT_COOLDOWN_MS
  }

  /** True while the post-200109 cooldown is active. */
  isCoolingDown() {
    return this.now() < this.rateLimitedUntil
  }

  /** The short-circuit error returned for calls made during the cooldown. */
  rateLimitCooldownError() {
    return new RaccoonError(rateLimitUserMessage(), {
      code: RATE_LIMIT_CODE,
      kind: 'rate_limited',
    })
  }

  headersFor(credential, extra = {}) {
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Org-Code': '',
      'X-Raccoon-Language': 'zh',
      'X-Client-Platform': RACCOON_CLIENT_PLATFORM,
      'X-Client-Version': RACCOON_CLIENT_VERSION,
      'User-Agent': RACCOON_DEFAULT_UA,
      ...extra,
    }
    if (credential?.accessToken) {
      headers.Authorization = `Bearer ${credential.accessToken}`
      if (credential.deviceId) headers['X-Client-Device-ID'] = credential.deviceId
    }
    return headers
  }

  /**
   * Chat-path headers: the full fingerprint of the official desktop client's
   * built-in Python agent. All identity groups are sent together — a partial
   * fingerprint is worse than none because it is the exact shape 200109 flags.
   * The device id is deliberately absent here: it belongs to the control plane
   * and is not part of the official chat identity.
   */
  chatHeaders(credential, extra = {}) {
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': RACCOON_CHAT_UA,
      'X-Stainless-Lang': 'python',
      'X-Stainless-Package-Version': RACCOON_STAINLESS_VERSION,
      'X-Stainless-OS': 'Windows',
      'X-Stainless-Arch': 'x64',
      'X-Stainless-Runtime': 'CPython',
      'X-Stainless-Runtime-Version': RACCOON_STAINLESS_RUNTIME_VERSION,
      'X-Stainless-Async': 'async:asyncio',
      'X-Stainless-Retry-Count': '0',
      'X-Stainless-Read-Timeout': '1200.0',
      'X-RACCOON-Session-ID': this.chatSessionId,
      'X-RACCOON-Turn-ID': newTurnId(),
      'X-RACCOON-Title': RACCOON_CHAT_TITLE,
      'X-RACCOON-Call-Kind': RACCOON_CHAT_CALL_KIND,
      'x-client-name': RACCOON_CHAT_CLIENT_NAME,
      'x-client-platform': RACCOON_CHAT_CLIENT_PLATFORM,
      'x-client-version': RACCOON_CHAT_CLIENT_VERSION,
      'x-client-os-version': RACCOON_CHAT_OS_VERSION,
      'x-client-channel': 'official',
      ...extra,
    }
    // Personal accounts send no X-Org-Code at all (an empty one is the old,
    // mismatched shape). Only send it when the credential carries a real code.
    if (typeof credential?.orgCode === 'string' && credential.orgCode !== '') {
      headers['X-Org-Code'] = credential.orgCode
    }
    if (credential?.accessToken) headers.Authorization = `Bearer ${credential.accessToken}`
    return headers
  }

  async biz(method, path, { credential, body, headers, signal } = {}) {
    if (this.isCoolingDown()) throw this.rateLimitCooldownError()
    const url = RACCOON_API_BASE + path
    let res
    try {
      res = await this.fetch(url, {
        method,
        headers: this.headersFor(credential, headers),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
    } catch (error) {
      throw new RaccoonError(`网络请求失败：${error?.message ?? error}`, { kind: 'network' })
    }
    const text = await res.text()
    let env
    try {
      env = JSON.parse(text)
    } catch {
      env = undefined
    }
    if (env !== undefined && typeof env === 'object' && typeof env.code === 'number' && env.code !== 0) {
      const code = env.code
      if (isRateLimitCode(code)) {
        this.noteRateLimit()
        throw new RaccoonError(rateLimitUserMessage(envelopeMessage(env, '')), {
          code: RATE_LIMIT_CODE,
          httpStatus: res.status,
          kind: 'rate_limited',
        })
      }
      throw new RaccoonError(`${envelopeMessage(env, `业务码 ${code}`)}（${code}）`, {
        code,
        httpStatus: res.status,
        kind: code === 200003 ? 'auth' : undefined,
      })
    }
    if (!res.ok) {
      const limited = rateLimitInfo(text, res)
      if (limited.limited) {
        this.noteRateLimit()
        throw new RaccoonError(rateLimitUserMessage(limited.message), {
          code: RATE_LIMIT_CODE,
          httpStatus: res.status,
          kind: 'rate_limited',
        })
      }
      throw httpFailure(res, text, this)
    }
    if (env === undefined || typeof env !== 'object') {
      throw new RaccoonError('上游返回了无法识别的响应', { httpStatus: res.status, kind: 'server' })
    }
    const data = env.data
    return data !== null && typeof data === 'object' ? data : {}
  }

  /**
   * One IAM request. Unlike the business envelope (`code: 0`), IAM envelopes
   * carry a string `code: "OK"` and use strings such as `AUTH_QRCODE_EXPIRED`.
   */
  async iam(method, path, { body, signal } = {}) {
    if (this.isCoolingDown()) throw this.rateLimitCooldownError()
    const url = RACCOON_API_BASE + path
    let res
    try {
      res = await this.fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          'Accept-Language': 'zh-Hans',
          'Content-Type': 'application/json',
          'User-Agent': RACCOON_DEFAULT_UA,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      })
    } catch (error) {
      throw new RaccoonError(`网络请求失败：${error?.message ?? error}`, { kind: 'network' })
    }
    const text = await res.text()
    let env
    try {
      env = JSON.parse(text)
    } catch {
      env = undefined
    }
    const code = env !== null && typeof env === 'object' ? env.code : undefined
    if (!res.ok || code !== 'OK') {
      const limited = rateLimitInfo(text, res)
      if (limited.limited) {
        this.noteRateLimit()
        throw new RaccoonError(rateLimitUserMessage(limited.message), {
          code: RATE_LIMIT_CODE,
          httpStatus: res.status,
          kind: 'rate_limited',
        })
      }
      const codeText = typeof code === 'string' && code !== '' ? code : `HTTP_${res.status}`
      throw new RaccoonError(envelopeMessage(env, `上游请求失败：${codeText}`), {
        code: codeText,
        httpStatus: res.status,
        kind: res.status === 401 || codeText === 'AUTH_QRCODE_EXPIRED' ? 'auth' : undefined,
      })
    }
    const data = env.data
    return data !== null && typeof data === 'object' ? data : {}
  }

  /** Ask the IAM service for a new phone-scan login QR code. */
  async createQr(productCodes) {
    const body = Array.isArray(productCodes) && productCodes.length > 0 ? { product_codes: productCodes } : {}
    const data = await this.iam('POST', `${IAM_PREFIX}/auth/mp/qrcode`, { body })
    if (typeof data.qrcode_code !== 'string' || data.qrcode_code === '' ||
        typeof data.scan_path !== 'string' || data.scan_path === '') {
      throw new RaccoonError('二维码创建失败：上游返回了无法识别的响应', { kind: 'server' })
    }
    return {
      qrcodeCode: data.qrcode_code,
      scanPath: data.scan_path,
      expiresIn: isFiniteNumber(data.expires_in) && data.expires_in > 0 ? data.expires_in : 300,
      pollInterval: isFiniteNumber(data.poll_interval) && data.poll_interval > 0 ? data.poll_interval : 2,
    }
  }

  /** Poll one IAM QR code; status is pending | logging | canceled | success. */
  async pollQr(qrcodeCode) {
    const data = await this.iam('POST', `${IAM_PREFIX}/auth/mp/qrcode/login`, {
      body: { qrcode_code: qrcodeCode },
    })
    const status = typeof data.status === 'string' ? data.status : 'pending'
    return {
      status,
      accessToken: typeof data.access_token === 'string' ? data.access_token : '',
      refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : '',
      expiresIn: isFiniteNumber(data.expires_in) ? data.expires_in : undefined,
      pollInterval: isFiniteNumber(data.poll_interval) ? data.poll_interval : undefined,
    }
  }

  /** Invalidate a QR code server-side (best effort from the caller's view). */
  async cancelQr(qrcodeCode) {
    await this.iam('PUT', `${IAM_PREFIX}/auth/mp/qrcode`, {
      body: { qrcode_code: qrcodeCode, status: 'canceled' },
    })
  }

  /**
   * Confirm the freshly issued IAM access token with the website business
   * service, mirroring the site's login flow before any business API call.
   */
  async confirmSession(accessToken) {
    if (this.isCoolingDown()) throw this.rateLimitCooldownError()
    const url = RACCOON_API_BASE + '/api/web/auth/v1/iam/confirm'
    let res
    try {
      res = await this.fetch(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': RACCOON_DEFAULT_UA,
        },
        body: '{}',
      })
    } catch (error) {
      throw new RaccoonError(`登录确认失败：${error?.message ?? error}`, { kind: 'network' })
    }
    const text = await res.text()
    let env
    try {
      env = JSON.parse(text)
    } catch {
      env = undefined
    }
    if (!res.ok || env?.code !== 0) {
      const limited = rateLimitInfo(text, res)
      if (limited.limited) {
        this.noteRateLimit()
        throw new RaccoonError(rateLimitUserMessage(limited.message), {
          code: RATE_LIMIT_CODE,
          httpStatus: res.status,
          kind: 'rate_limited',
        })
      }
      throw new RaccoonError(`登录确认失败：${envelopeMessage(env, `HTTP ${res.status}`)}`, {
        code: typeof env?.code === 'number' ? env.code : undefined,
        httpStatus: res.status,
        kind: 'auth',
      })
    }
    return true
  }

  async refresh(refreshToken) {
    const data = await this.biz('POST', `${AUTH_PREFIX}/refresh`, {
      body: { refresh_token: refreshToken },
    })
    if (typeof data.access_token !== 'string' || data.access_token === '') {
      throw new RaccoonError('续期失败：上游未返回 access_token', { kind: 'auth' })
    }
    return credentialFromTokens(
      data.access_token,
      typeof data.refresh_token === 'string' && data.refresh_token !== '' ? data.refresh_token : refreshToken,
    )
  }

  async userInfo(credential) {
    const data = await this.biz('GET', `${AUTH_PREFIX}/user_info`, { credential })
    return {
      name: typeof data.name === 'string' ? data.name : '',
      phone: typeof data.phone === 'string' ? data.phone : '',
      id: typeof data.id === 'string' || typeof data.id === 'number' ? String(data.id) : '',
    }
  }

  async balance(credential) {
    const data = await this.biz('GET', `${POINTS_PREFIX}/balance`, { credential })
    return normalizeBalance(data)
  }

  async modelCatalog(credential) {
    const data = await this.biz('GET', `${LLM_PREFIX}/model_catalog`, { credential })
    const models = normalizeCatalogModels(data)
    return models.length > 0
      ? { source: 'live', models }
      : { source: 'fallback', models: fallbackModels() }
  }

  async grantLoginReward(credential) {
    const data = await this.biz('POST', `${DESKTOP_PREFIX}/login/points/grant`, {
      credential,
      body: {},
    })
    return {
      granted: data.granted === true,
      points: numOrUndefined(data.popup?.points) ?? 3000,
    }
  }

  /**
   * Ask for a daily-claim token. This is the site's own "准备领取" step: it is
   * side-effect free (no credits move) and returns how many points are waiting
   * for today. The actual claim requires an Aliyun captcha solved in a real
   * browser session, so this plugin only REPORTS the amount and sends people
   * to the official app to claim.
   */
  async prepareDailyClaim(credential) {
    const data = await this.biz('POST', `${POINTS_PREFIX}/v2/daily-claim/prepare`, {
      credential,
      body: {},
    })
    return {
      points: numOrUndefined(data.points),
      claimToken: typeof data.claim_token === 'string' ? data.claim_token : undefined,
      businessDate: typeof data.business_date === 'string' ? data.business_date : undefined,
    }
  }

  /**
   * Finish a daily claim. `captchaParam` is the `captchaVerifyParam` string the
   * Aliyun captcha SDK hands back after a human solves it — it cannot be
   * fabricated, so the caller must obtain it from a real browser page.
   */
  async claimDailyPoints(credential, claimToken, captchaParam) {
    const data = await this.biz('POST', `${POINTS_PREFIX}/v2/daily-claim`, {
      credential,
      body: { claim_token: claimToken, captcha_param: captchaParam },
    })
    return {
      status: typeof data.status === 'string' ? data.status : undefined,
      grantedPoints: numOrUndefined(data.granted_points),
      availablePoints: numOrUndefined(data.available_points),
    }
  }

  /**
   * Forward one OpenAI-compatible chat completion request.
   *
   * @returns {Promise<{ok: true, response: Response} | {ok: false, kind: string, status?: number, message: string}>}
   */
  async chat(credential, body, signal) {
    if (this.isCoolingDown()) {
      return { ok: false, kind: 'rate_limited', status: 429, message: rateLimitUserMessage() }
    }
    const url = RACCOON_API_BASE + `${LLM_PREFIX}/chat/completions`
    const headers = RACCOON_CHAT_IDENTITY
      ? this.chatHeaders(credential, { Accept: 'text/event-stream' })
      : this.headersFor(credential, { Accept: 'text/event-stream' })
    let res
    try {
      res = await this.fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal,
      })
    } catch (error) {
      return { ok: false, kind: 'server', message: `网络请求失败：${error?.message ?? error}` }
    }
    if (res.ok) return { ok: true, response: res }
    let text = ''
    try {
      text = await res.text()
    } catch {
      // A body that cannot be read still leaves the status to classify.
    }
    let message
    try {
      const env = JSON.parse(text)
      message = envelopeMessage(env, '')
    } catch {
      message = ''
    }
    if (message === '') message = text.trim().slice(0, 300) || `HTTP ${res.status}`
    let kind
    if (res.status === 401) kind = 'session_dead'
    else if (res.status === 403) kind = 'account_restricted'
    else if (res.status === 402) kind = 'hard_credit'
    else if (res.status === 429) kind = 'soft_rate'
    else if (res.status === 404) kind = 'no_such_model'
    else if (res.status >= 500) kind = 'server'
    else if (res.status === 400 && /model\s*unsupport|unsupported\s+model|model\s+not\s+found|invalid\s+model/i.test(message)) kind = 'invalid_model'
    else kind = 'client'
    // 200109 is an explicit account-level temporary restriction. Detect it in
    // the body regardless of the HTTP status (the site has used both 403 and
    // 429 for it) and give it one dedicated kind with stable wording.
    const limited = rateLimitInfo(text, res)
    if (limited.limited) {
      this.noteRateLimit()
      return { ok: false, kind: 'rate_limited', status: res.status, message: rateLimitUserMessage(limited.message) }
    }
    return { ok: false, kind, status: res.status, message }
  }
}

/**
 * Prepare a chat body for the raccoon upstream: drop OpenAI-only fields its
 * gateway is known not to understand and fill in the default model.
 */
export function prepareChatBody(raw, defaultModel = RACCOON_DEFAULT_MODEL) {
  const body = { ...raw }
  delete body.store
  delete body.prompt_cache_key
  delete body.safety_identifier
  delete body.previous_response_id
  if (typeof body.thinking === 'string' && body.thinking !== '') {
    body.raccoon_thinking = body.thinking
  }
  delete body.thinking
  if (typeof body.model !== 'string' || body.model === '') {
    body.model = typeof defaultModel === 'string' && defaultModel !== '' ? defaultModel : RACCOON_DEFAULT_MODEL
  }
  return body
}

/**
 * The QR payload built from the IAM `scan_path` and `qrcode_code`. This URL is
 * scanned on the phone to open the login-confirmation page — it is NOT the
 * browser login entry; that one is {@link RACCOON_LOGIN_PAGE_URL}.
 */
export function qrLoginUrl(scanPath, code) {
  if (typeof scanPath !== 'string' || scanPath === '' || !scanPath.startsWith('/') ||
      scanPath.startsWith('//') || /[\\\s#]/.test(scanPath) || /%[0-9a-f]{2}/i.test(scanPath)) {
    throw new RaccoonError('二维码链接不合法', { kind: 'server' })
  }
  const base = new URL(RACCOON_API_BASE)
  const url = new URL(scanPath, base)
  if (url.origin !== base.origin || url.hash) {
    throw new RaccoonError('二维码链接不合法', { kind: 'server' })
  }
  url.search = ''
  url.searchParams.set('code', code)
  url.searchParams.set('appname', LOGIN_PAGE_APPNAME)
  url.searchParams.set('source', 'platform')
  return url.href
}
