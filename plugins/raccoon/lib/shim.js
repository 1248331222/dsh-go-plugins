/**
 * The loopback OpenAI-compatible shim.
 *
 * pi-ai (the host's OpenAI-completions client) speaks plain OpenAI to this
 * server on 127.0.0.1; the shim authenticates that local hop with a
 * per-process shared secret and then talks the 小浣熊 (Raccoon) protocol to
 * the upstream, using the real account token from the credential store.
 *
 * @module dsh-raccoon-connect/shim
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { prepareChatBody } from './upstream.js'

const SHIM_PORT = Number(process.env.DSH_RACCOON_PORT ?? 39320)
const MAX_BODY_BYTES = 32 * 1024 * 1024

const KIND_STATUS = {
  hard_credit: 402,
  soft_rate: 429,
  rate_limited: 429,
  session_dead: 401,
  account_restricted: 403,
  no_such_model: 404,
  invalid_model: 400,
  context_length_exceeded: 400,
  not_signed_in: 401,
  unsupported_media_type: 415,
  invalid_request: 400,
  server: 502,
  network: 502,
  client: 400,
}

const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i

function hostIsLoopback(host) {
  return typeof host === 'string' && LOOPBACK_HOST.test(host)
}

function originIsLoopback(origin) {
  return typeof origin === 'string' && LOOPBACK_ORIGIN.test(origin)
}

function writeJson(res, status, body, extraHeaders = {}) {
  if (res.headersSent) {
    res.end()
    return
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders })
  res.end(JSON.stringify(body))
}

/** OpenAI-shaped error that the host's pi-ai adapter surfaces readably. */
function writeOpenAIError(res, status, kind, message) {
  writeJson(res, status, { error: { message, type: kind, code: kind } })
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let done = false
    const finish = () => {
      if (!done) {
        done = true
        resolve(Buffer.concat(chunks))
      }
    }
    req.on('data', chunk => {
      if (done) return
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        const error = new Error('request body too large')
        error.statusCode = 413
        done = true
        reject(error)
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', finish)
    req.on('error', error => {
      if (!done) {
        done = true
        reject(error)
      }
    })
  })
}

function safeMessage(error) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[redacted token]')
    .replace(/(\b(?:code|token)=)[^&\s]+/giu, '$1[redacted]')
    .replace(/\bBearer\s+[^\s,]+/giu, 'Bearer [redacted]')
    .slice(0, 500)
}

const CONTEXT_PATTERN = /11115|context length|maximum context|too long|context_length/i

function classifyFailure(result) {
  if (result.kind === 'client' && CONTEXT_PATTERN.test(result.message ?? '')) return 'context_length_exceeded'
  return result.kind
}

function mergeToolCallDeltas(target, deltas) {
  for (const delta of deltas) {
    const index = typeof delta.index === 'number' ? delta.index : 0
    let entry = target.get(index)
    if (entry === undefined) {
      entry = { id: '', type: 'function', function: { name: '', arguments: '' } }
      target.set(index, entry)
    }
    if (typeof delta.id === 'string' && delta.id !== '') entry.id = delta.id
    if (typeof delta.type === 'string' && delta.type !== '') entry.type = delta.type
    if (typeof delta.function?.name === 'string') entry.function.name += delta.function.name
    if (typeof delta.function?.arguments === 'string') entry.function.arguments += delta.function.arguments
  }
}

/** Aggregate an upstream OpenAI SSE stream into one chat.completion object. */
async function collectCompletion(upstream, fallbackModel) {
  const decoder = new TextDecoder()
  const toolCalls = new Map()
  let content = ''
  let reasoning = ''
  let finishReason = null
  let usage
  let id
  let created
  let model = fallbackModel
  let buffer = ''
  const handleLine = line => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('data:')) return
    const data = trimmed.slice(5).trim()
    if (data === '' || data === '[DONE]') return
    let chunk
    try {
      chunk = JSON.parse(data)
    } catch {
      return
    }
    if (chunk === null || typeof chunk !== 'object') return
    if (typeof chunk.id === 'string') id = chunk.id
    if (typeof chunk.created === 'number') created = chunk.created
    if (typeof chunk.model === 'string' && chunk.model !== '') model = chunk.model
    if (chunk.usage !== undefined && chunk.usage !== null) usage = chunk.usage
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined
    if (choice === undefined) return
    const delta = choice.delta ?? choice.message ?? {}
    if (typeof delta.content === 'string') content += delta.content
    if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content
    if (Array.isArray(delta.tool_calls)) mergeToolCallDeltas(toolCalls, delta.tool_calls)
    if (choice.finish_reason !== undefined && choice.finish_reason !== null) finishReason = choice.finish_reason
  }
  for await (const chunk of upstream.body) {
    buffer += decoder.decode(chunk, { stream: true })
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      handleLine(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
    }
  }
  buffer += decoder.decode()
  if (buffer !== '') handleLine(buffer)
  const message = { role: 'assistant', content: content === '' ? null : content }
  if (reasoning !== '') message.reasoning_content = reasoning
  if (toolCalls.size > 0) message.tool_calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value)
  return {
    id: id ?? `chatcmpl-raccoon-${Date.now()}`,
    object: 'chat.completion',
    created: created ?? Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: finishReason ?? 'stop' }],
    ...(usage === undefined ? {} : { usage }),
  }
}

/** Relay an upstream SSE body to the local client as-is. */
async function relayStream(res, upstream) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  if (res.flushHeaders) res.flushHeaders()
  try {
    for await (const chunk of upstream.body) {
      if (res.destroyed) break
      res.write(Buffer.from(chunk))
    }
  } catch {
    // Aborted client or broken upstream: just end the response below.
  }
  if (!res.destroyed) res.end()
}

/** Turn an aggregate chat.completion JSON into an SSE answer. */
function relayJsonAsStream(res, completion) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  })
  const base = {
    id: completion?.id ?? `chatcmpl-raccoon-${Date.now()}`,
    object: 'chat.completion.chunk',
    created: completion?.created ?? Math.floor(Date.now() / 1000),
    model: completion?.model ?? '',
  }
  const choices = Array.isArray(completion?.choices) ? completion.choices : []
  const message = choices[0]?.message ?? {}
  const delta = { role: 'assistant' }
  if (typeof message.content === 'string') delta.content = message.content
  if (typeof message.reasoning_content === 'string') delta.reasoning_content = message.reasoning_content
  if (Array.isArray(message.tool_calls)) {
    delta.tool_calls = message.tool_calls.map((call, index) => ({ index, ...call }))
  }
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`)
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: choices[0]?.finish_reason ?? 'stop' }] })}\n\n`)
  if (completion?.usage !== undefined) {
    res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: completion.usage })}\n\n`)
  }
  res.write('data: [DONE]\n\n')
  res.end()
}

export function createRaccoonShim(options) {
  const { store, client, catalog, logger } = options
  const sharedSecret = randomBytes(32).toString('base64url')
  const tokenBuf = Buffer.from(sharedSecret)

  const bearerOk = req => {
    const header = req.headers.authorization
    if (typeof header !== 'string') return false
    if (!header.startsWith('Bearer ')) return false
    const presented = Buffer.from(header.slice(7))
    return presented.length === tokenBuf.length && timingSafeEqual(presented, tokenBuf)
  }

  const modelsDocument = () => ({
    object: 'list',
    data: catalog.current().map(model => ({
      id: model.id,
      object: 'model',
      created: 0,
      owned_by: 'raccoon',
      name: model.name,
    })),
  })

  const chatCompletions = async (req, res) => {
    const contentType = String(req.headers['content-type'] ?? '').toLowerCase()
    if (!contentType.startsWith('application/json')) {
      writeOpenAIError(res, 415, 'unsupported_media_type', 'Content-Type must be application/json')
      return
    }
    let raw
    try {
      const buffer = await readBody(req)
      raw = JSON.parse(buffer.toString('utf8'))
    } catch (error) {
      if (error?.statusCode === 413) {
        writeOpenAIError(res, 413, 'request_too_large', 'request body exceeds the 32 MiB shim limit')
        return
      }
      writeOpenAIError(res, 400, 'invalid_request', 'request body is not valid JSON')
      return
    }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      writeOpenAIError(res, 400, 'invalid_request', 'request body must be a JSON object')
      return
    }
    let credential
    try {
      credential = await store.fresh()
    } catch (error) {
      writeOpenAIError(res, 401, 'not_signed_in', safeMessage(error))
      return
    }
    if (credential === undefined) {
      writeOpenAIError(res, 401, 'not_signed_in', '尚未登录小浣熊。请打开 设置 → 插件设置 → 小浣熊连接器 扫码登录或导入 Token。')
      return
    }
    const enabledModels = catalog.current()
    const availableModels = enabledModels.map(model => model.id)
    const body = prepareChatBody(raw, availableModels[0])
    if (availableModels.length === 0) {
      writeOpenAIError(res, 400, 'invalid_model', '连接器当前没有可用模型（模型目录尚未加载，或全部模型已在连接器中停用）。请打开 设置 → 插件设置 → 小浣熊连接器 刷新模型并至少启用一个模型。')
      return
    }
    if (!availableModels.includes(body.model)) {
      writeOpenAIError(res, 400, 'invalid_model', `模型 "${body.model}" 不在小浣熊当前可用模型列表中（可能已下线或在连接器中被停用）。可用模型：${availableModels.join(', ')}。请在连接器里刷新模型后重新选择。`)
      return
    }
    const wantsStream = body.stream === true
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    try {
      let result = await client.chat(credential, body, abort.signal)
      if (!result.ok && result.kind === 'session_dead') {
        // One automatic refresh + retry; the store's write lock decides who
        // rotates when two requests race with the same expired token.
        let next
        try {
          next = await store.refresh(credential.accessToken)
        } catch {
          next = undefined
        }
        if (next !== undefined) {
          credential = next
          result = await client.chat(credential, body, abort.signal)
        }
      }
      if (!result.ok) {
        const kind = classifyFailure(result)
        if (kind === 'session_dead') {
          writeOpenAIError(res, 401, 'not_signed_in', '小浣熊登录已过期，请重新登录。')
          return
        }
        if (kind === 'context_length_exceeded') {
          writeOpenAIError(res, 400, 'context_length_exceeded', result.message)
          return
        }
        let message = result.message
        if (kind === 'account_restricted') {
          message = `小浣熊账号受限：${result.message}`
        } else if (kind === 'hard_credit') {
          message = `小浣熊积分不足：${result.message}`
        } else if (kind === 'soft_rate') {
          message = `小浣熊请求过于频繁：${result.message}`
        } else if (kind === 'rate_limited') {
          // 200109 is an account-level temporary restriction. Keep the exact
          // upstream wording (already user-friendly) and never auto-retry.
          message = result.message
        } else if (kind === 'invalid_model') {
          message = `当前模型不受小浣熊上游支持，请在连接器里刷新模型后重新选择。上游返回：${result.message}`
        }
        const status = kind === 'account_restricted' ? 403
          : kind === 'hard_credit' ? 402
            : kind === 'soft_rate' ? 429
              : kind === 'rate_limited' ? 429
              : kind === 'no_such_model' ? 404
                : KIND_STATUS[kind] ?? 502
        writeOpenAIError(res, status, kind, message)
        return
      }
      const upstream = result.response
      const upstreamType = String(upstream.headers.get('content-type') ?? '').toLowerCase()
      if (wantsStream) {
        if (upstreamType.includes('text/event-stream')) {
          await relayStream(res, upstream)
          return
        }
        let completion
        try {
          completion = await upstream.json()
        } catch {
          writeOpenAIError(res, 502, 'server', '小浣熊返回了无法解析的响应')
          return
        }
        if (res.headersSent) {
          res.end()
          return
        }
        relayJsonAsStream(res, completion)
        return
      }
      // Non-streaming client: upstream may answer JSON or (rarely) SSE.
      if (upstreamType.includes('text/event-stream')) {
        const completion = await collectCompletion(upstream, body.model)
        writeJson(res, 200, completion)
        return
      }
      let completion
      try {
        completion = await upstream.json()
      } catch {
        writeOpenAIError(res, 502, 'server', '小浣熊返回了无法解析的响应')
        return
      }
      writeJson(res, 200, completion)
    } catch (error) {
      if (res.destroyed) return
      logger?.warn?.('dsh-raccoon-connect: chat request failed', error)
      writeOpenAIError(res, 502, 'server', safeMessage(error))
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const host = req.headers.host
      if (!hostIsLoopback(host)) {
        writeOpenAIError(res, 403, 'host_not_allowed', 'the raccoon shim only answers loopback requests')
        return
      }
      const origin = req.headers.origin
      if (origin !== undefined && !originIsLoopback(origin)) {
        writeOpenAIError(res, 403, 'origin_not_allowed', 'cross-origin requests are not allowed')
        return
      }
      if (!bearerOk(req)) {
        writeOpenAIError(res, 401, 'unauthorized', 'missing or invalid shim bearer token')
        return
      }
      const path = String(req.url ?? '/').split('?')[0].replace(/\/+$/u, '') || '/'
      if (req.method === 'GET' && path === '/healthz') {
        writeJson(res, 200, { ok: true, provider: 'raccoon' })
        return
      }
      if (req.method === 'GET' && (path === '/v1/models' || path === '/models')) {
        writeJson(res, 200, modelsDocument())
        return
      }
      if (req.method === 'POST' && (path === '/v1/chat/completions' || path === '/chat/completions')) {
        await chatCompletions(req, res)
        return
      }
      writeOpenAIError(res, 404, 'not_found', `no such shim route: ${req.method} ${path}`)
    } catch (error) {
      logger?.warn?.('dsh-raccoon-connect: shim request failed', error)
      if (!res.headersSent) writeOpenAIError(res, 502, 'server', safeMessage(error))
      else res.end()
    }
  })
  server.requestTimeout = 0
  server.headersTimeout = 60_000
  server.unref()

  const ready = new Promise(resolve => {
    let settled = false
    const settle = value => {
      if (settled) return
      settled = true
      resolve(value)
    }
    server.once('error', error => {
      if (error?.code === 'EADDRINUSE') {
        logger?.warn?.(`dsh-raccoon-connect: port ${SHIM_PORT} is in use; listening on an ephemeral loopback port instead`)
        server.listen(0, '127.0.0.1', () => settle(true))
        return
      }
      logger?.warn?.('dsh-raccoon-connect: shim server failed', error)
      settle(false)
    })
    server.listen(SHIM_PORT, '127.0.0.1', () => settle(true))
  })

  const baseUrl = () => `http://127.0.0.1:${server.address()?.port ?? SHIM_PORT}`

  return {
    ready,
    baseUrl,
    token: () => sharedSecret,
    close: () => new Promise(resolve => {
      if (!server.listening) {
        resolve()
        return
      }
      server.closeAllConnections?.()
      server.close(() => resolve())
    }),
  }
}
