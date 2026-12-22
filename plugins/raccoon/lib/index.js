/**
 * dsh-raccoon-connect — host half.
 *
 * Registers a `raccoon` LLM provider whose models are served by 商汤小浣熊
 * (www.xiaohuanxiong.com). pi-ai speaks plain OpenAI-completions to a loopback
 * shim, and the shim speaks the Raccoon protocol to the upstream using the
 * account bearer token from the DSH credential store.
 *
 * The credential is obtained by the settings card: QR-code login (or a pasted
 * token), refreshed on demand.
 *
 * @module dsh-raccoon-connect
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { RaccoonCatalog } from './catalog.js'
import { createRaccoonAdapter, RACCOON_DISPLAY_NAME, RACCOON_PROVIDER_ID } from './adapter.js'
import { createRaccoonShim } from './shim.js'
import { RaccoonCredentialStore } from './store.js'
import {
  credentialFromTokens,
  qrLoginUrl,
  RACCOON_LOGIN_PAGE_URL,
  RaccoonClient,
  RaccoonError,
} from './upstream.js'
import { qrSvgDataUrl } from './qr.js'
import { raccoonStateDir } from './paths.js'
import { createNative } from './native.js'

export const name = 'llm-raccoon'
export const inject = ['llm', 'credentials']

const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  } catch {
    return '0.0.0'
  }
})()

/** How often the model catalog and account credits are refreshed. */
const CATALOG_REFRESH_MS = 30 * 60_000
const ACCOUNT_CACHE_MS = 10_000

/** Base path of this plugin's same-origin card routes. */
const ROUTE_BASE = '/plugins/dsh-raccoon-connect'

const CONTROL_KEY_HEADER = 'x-dsh-raccoon-connect-key'
const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i
const LOOPBACK_ORIGIN = /^https?:\/\/(localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i

/** Per-process control keys, minted once so a fiber hot-reload does not 403 the open card. */
let processKeys
function controlKeys() {
  processKeys ??= {
    login: randomBytes(24).toString('hex'),
    models: randomBytes(24).toString('hex'),
    auth: randomBytes(24).toString('hex'),
  }
  return processKeys
}

/** The guard every state-changing card route shares: a loopback Host and Origin, plus the in-process key. */
function routeGuard(req, key) {
  const host = req.headers.host
  if (typeof host !== 'string' || !LOOPBACK_HOST.test(host)) return false
  const origin = req.headers.origin
  if (origin !== undefined && !LOOPBACK_ORIGIN.test(String(origin))) return false
  const presented = req.headers[CONTROL_KEY_HEADER]
  if (typeof presented !== 'string') return false
  const a = Buffer.from(presented)
  const b = Buffer.from(key)
  return a.length === b.length && timingSafeEqual(a, b)
}

function loopbackRequest(req) {
  const host = req.headers.host
  if (typeof host !== 'string' || !LOOPBACK_HOST.test(host)) return false
  const origin = req.headers.origin
  if (origin !== undefined && !LOOPBACK_ORIGIN.test(String(origin))) return false
  return true
}

/** Read a route body with a hard ceiling. */
async function readRouteBody(req, limit = 65_536) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > limit) return undefined
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Strip token-like content from a message before it reaches the browser. */
function safeMessage(error) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, '[redacted token]')
    .replace(/(\b(?:code|token|pat)=)[^&\s]+/giu, '$1[redacted]')
    .replace(/\bBearer\s+[^\s,]+/giu, 'Bearer [redacted]')
    .replace(/((?:access[_-]?token|refresh[_-]?token|api[_-]?key|password|token)["']?\s*[:=]\s*["']?)[^"'\s,}&]+/giu, '$1[redacted]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu, '[redacted email]')
    .slice(0, 500)
}

function writeJson(res, status, value) {
  if (res.headersSent) {
    res.end()
    return
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(value))
}

export async function apply(ctx) {
  const stateDir = raccoonStateDir()
  const client = new RaccoonClient()
  const store = new RaccoonCredentialStore({
    credentials: ctx.credentials,
    client,
    logger: ctx.logger,
  })
  const catalog = new RaccoonCatalog({ stateDir, logger: ctx.logger })
  catalog.load()

  const { login: loginKey, models: modelsKey, auth: authKey } = controlKeys()

  const disposers = []
  let shimFailed = false
  let pendingLogin
  let accountCache

  const refresh = () => {
    built.invalidate()
    ctx.emit?.('llm/adapters-updated')
  }

  const shim = createRaccoonShim({ store, client, catalog, logger: ctx.logger })
  const built = createRaccoonAdapter({
    shim,
    catalog,
    resolveAttachments: () => ctx.get('attachments'),
  })

  try {
    disposers.push(ctx.llm.registerAdapter([RACCOON_PROVIDER_ID], built.adapter))
  } catch (error) {
    ctx.logger?.error?.('dsh-raccoon-connect: registerAdapter failed', error)
  }
  try {
    disposers.push(ctx.llm.registerConfigurableProviders([{
      provider: RACCOON_PROVIDER_ID,
      displayName: RACCOON_DISPLAY_NAME,
      settingsNs: ctx.fiber?.entry?.options?.id ?? RACCOON_PROVIDER_ID,
      settingsPath: [],
      declared: false,
    }]))
  } catch (error) {
    ctx.logger?.error?.('dsh-raccoon-connect: provider settings failed', error)
  }
  ctx.effect(() => () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // A disposer that throws must not stop the others.
      }
    }
  })
  ctx.effect(() => async () => {
    await shim.close()
  })
  ctx.effect(() => {
    const timer = setInterval(() => {
      void refreshCatalog()
      accountCache = undefined
    }, CATALOG_REFRESH_MS)
    timer.unref?.()
    return () => clearInterval(timer)
  })

  const readSession = async () => {
    try {
      const credential = await store.fresh()
      if (credential === undefined) return { state: 'signed-out' }
      return { state: 'signed-in', credential }
    } catch (error) {
      return { state: 'expired', error: safeMessage(error) }
    }
  }

  const syncVisibility = async session => {
    const visible = session.state === 'signed-in'
    if (catalog.isVisible() !== visible) {
      catalog.setVisible(visible)
      refresh()
    }
    return visible
  }

  const refreshCatalog = async () => {
    const session = await readSession()
    if (!(await syncVisibility(session))) return false
    const ok = await catalog.refresh(client, session.credential)
    refresh()
    return ok
  }

  const accountInfo = async credential => {
    if (accountCache !== undefined && Date.now() - accountCache.at < ACCOUNT_CACHE_MS) return accountCache
    const next = { at: Date.now(), profile: null, profileError: undefined, credits: null, creditsError: undefined }
    try {
      next.profile = await client.userInfo(credential)
    } catch (error) {
      next.profileError = safeMessage(error)
    }
    try {
      next.credits = await client.balance(credential)
    } catch (error) {
      next.creditsError = safeMessage(error)
    }
    accountCache = next
    return next
  }

  const statusDocument = async () => {
    const session = await readSession()
    const visible = await syncVisibility(session)
    const account = visible ? await accountInfo(session.credential) : {}
    return {
      status: 'ok',
      version: PLUGIN_VERSION,
      provider: RACCOON_PROVIDER_ID,
      displayName: RACCOON_DISPLAY_NAME,
      auth: {
        state: session.state,
        ...(session.error === undefined ? {} : { error: session.error }),
      },
      profile: account.profile ?? null,
      profileError: account.profileError,
      credits: account.credits ?? null,
      creditsError: account.creditsError,
      catalog: catalog.snapshot(),
      shimFailed,
      loginKey,
      modelsKey,
      authKey,
    }
  }

  // First pass: restore visibility and upgrade the cached catalog to live.
  void (async () => {
    const session = await readSession()
    if (await syncVisibility(session)) {
      await catalog.refresh(client, session.credential)
      refresh()
    }
  })().catch(error => ctx.logger?.warn?.('dsh-raccoon-connect: startup refresh failed', error))
  void shim.ready.then(up => {
    shimFailed = !up
    if (up) refresh()
  })

  //#region card routes
  const statusHandler = (req, res) => {
    if (req.method !== 'GET') {
      res.statusCode = 405
      res.end()
      return
    }
    if (!loopbackRequest(req)) {
      res.statusCode = 403
      res.end()
      return
    }
    void statusDocument().then(doc => writeJson(res, 200, doc)).catch(error => {
      ctx.logger?.warn?.('dsh-raccoon-connect: status route failed', error)
      if (!res.headersSent) writeJson(res, 500, { error: safeMessage(error) })
    })
  }

  const createPendingLogin = async () => {
    const qr = await client.createQr()
    const authUrl = qrLoginUrl(qr.scanPath, qr.qrcodeCode)
    let qrImage
    try {
      qrImage = qrSvgDataUrl(authUrl)
    } catch (error) {
      ctx.logger?.warn?.('dsh-raccoon-connect: QR render failed', error)
    }
    return {
      code: qr.qrcodeCode,
      authUrl,
      qrImage,
      startedAt: Date.now(),
      expiresAt: Date.now() + qr.expiresIn * 1000,
      pollInterval: qr.pollInterval,
      stage: 'waiting',
    }
  }

  const pendingLoginPayload = pending => ({
    status: 'pending',
    stage: pending.stage ?? 'waiting',
    authUrl: pending.authUrl,
    qrImage: pending.qrImage,
    loginPageUrl: RACCOON_LOGIN_PAGE_URL,
    ...(pending.pollInterval === undefined ? {} : { pollInterval: pending.pollInterval }),
  })

  /** Best-effort server-side invalidation of a QR code we are dropping. */
  const cancelPendingQr = pending => {
    if (pending === undefined) return
    void client.cancelQr(pending.code).catch(error => {
      ctx.logger?.warn?.('dsh-raccoon-connect: QR cancel failed', error)
    })
  }

  const loginHandler = async (req, res) => {
    if (req.method !== 'POST' || !routeGuard(req, loginKey)) {
      res.statusCode = req.method === 'POST' ? 403 : 405
      res.end()
      return
    }
    let action
    try {
      action = JSON.parse((await readRouteBody(req)) ?? '')
    } catch {
      res.statusCode = 400
      res.end()
      return
    }
    try {
      switch (action?.action) {
        case 'begin': {
          cancelPendingQr(pendingLogin)
          pendingLogin = undefined
          try {
            pendingLogin = await createPendingLogin()
          } catch (error) {
            writeJson(res, 200, { status: 'error', code: 'qr_create_failed', error: safeMessage(error) })
            return
          }
          writeJson(res, 200, pendingLoginPayload(pendingLogin))
          return
        }
        case 'poll': {
          if (pendingLogin === undefined) {
            writeJson(res, 200, { status: 'error', code: 'no_login', error: '登录已取消，请重新开始' })
            return
          }
          let result
          try {
            result = await client.pollQr(pendingLogin.code)
          } catch (error) {
            ctx.logger?.warn?.('dsh-raccoon-connect: login poll failed', error)
            // An expired QR code is terminal: rotate to a fresh one instead of
            // leaving the card stuck on a dead code.
            if (error instanceof RaccoonError && error.code === 'AUTH_QRCODE_EXPIRED') {
              pendingLogin = undefined
              try {
                pendingLogin = await createPendingLogin()
              } catch (createError) {
                writeJson(res, 200, { status: 'error', code: 'qr_create_failed', error: safeMessage(createError) })
                return
              }
              writeJson(res, 200, { ...pendingLoginPayload(pendingLogin), stage: 'refreshed', reason: 'expired' })
              return
            }
            // Keep the login alive across a transient upstream failure, but tell the
            // card what happened so a stuck scan never looks like a frozen UI.
            writeJson(res, 200, { ...pendingLoginPayload(pendingLogin), warning: safeMessage(error) })
            return
          }
          const status = result.status
          if (status === 'success') {
            if (result.accessToken === '') {
              cancelPendingQr(pendingLogin)
              pendingLogin = undefined
              writeJson(res, 200, { status: 'error', code: 'no_token', error: '上游登录成功但没有返回 Token，请重新扫码' })
              return
            }
            pendingLogin = undefined
            try {
              await client.confirmSession(result.accessToken)
            } catch (error) {
              writeJson(res, 200, { status: 'error', code: 'confirm_failed', error: safeMessage(error) })
              return
            }
            const credential = credentialFromTokens(result.accessToken, result.refreshToken)
            await store.save(credential)
            accountCache = undefined
            catalog.setVisible(true)
            refresh()
            void catalog.refresh(client, credential).then(() => refresh()).catch(() => {})
            writeJson(res, 200, { status: 'complete' })
            return
          }
          // Mirror the site's own flow: `logging` means waiting for phone
          // confirmation; `canceled` (or the server-side expiry) rotates the
          // code immediately.
          if (result.pollInterval !== undefined) pendingLogin.pollInterval = result.pollInterval
          const shouldRotate = status === 'canceled' ||
            Date.now() >= pendingLogin.expiresAt
          if (shouldRotate) {
            const reason = status === 'canceled' ? 'canceled' : 'expired'
            cancelPendingQr(pendingLogin)
            try {
              pendingLogin = await createPendingLogin()
            } catch (error) {
              pendingLogin = undefined
              writeJson(res, 200, { status: 'error', code: 'qr_create_failed', error: safeMessage(error) })
              return
            }
            writeJson(res, 200, { ...pendingLoginPayload(pendingLogin), stage: 'refreshed', reason })
            return
          }
          pendingLogin.stage = status === 'logging' ? 'confirm' : 'waiting'
          writeJson(res, 200, pendingLoginPayload(pendingLogin))
          return
        }
        case 'cancel': {
          cancelPendingQr(pendingLogin)
          pendingLogin = undefined
          res.statusCode = 204
          res.end()
          return
        }
        default: {
          res.statusCode = 400
          res.end()
        }
      }
    } catch (error) {
      writeJson(res, 500, { status: 'error', error: safeMessage(error) })
    }
  }

  const modelsHandler = async (req, res) => {
    if (req.method !== 'POST' || !routeGuard(req, modelsKey)) {
      res.statusCode = req.method === 'POST' ? 403 : 405
      res.end()
      return
    }
    let action
    try {
      action = JSON.parse((await readRouteBody(req)) ?? '')
    } catch {
      res.statusCode = 400
      res.end()
      return
    }
    try {
      switch (action?.action) {
        case 'set-model': {
          if (typeof action.model !== 'string' || action.model === '') {
            res.statusCode = 400
            res.end()
            return
          }
          const disabled = new Set(catalog.disabled())
          if (action.enabled === true) disabled.delete(action.model)
          else disabled.add(action.model)
          catalog.setDisabledModels([...disabled])
          refresh()
          res.statusCode = 204
          res.end()
          return
        }
        case 'set-all': {
          const enabled = action.enabled === true
          catalog.setDisabledModels(enabled ? [] : catalog.all().map(model => model.id))
          refresh()
          res.statusCode = 204
          res.end()
          return
        }
        case 'refresh': {
          await refreshCatalog()
          res.statusCode = 204
          res.end()
          return
        }
        default: {
          res.statusCode = 400
          res.end()
        }
      }
    } catch (error) {
      writeJson(res, 500, { error: safeMessage(error) })
    }
  }

  const authHandler = async (req, res) => {
    if (req.method !== 'POST' || !routeGuard(req, authKey)) {
      res.statusCode = req.method === 'POST' ? 403 : 405
      res.end()
      return
    }
    let action
    try {
      action = JSON.parse((await readRouteBody(req)) ?? '')
    } catch {
      res.statusCode = 400
      res.end()
      return
    }
    try {
      switch (action?.action) {
        case 'logout': {
          cancelPendingQr(pendingLogin)
          pendingLogin = undefined
          await store.clear()
          accountCache = undefined
          catalog.setVisible(false)
          refresh()
          res.statusCode = 204
          res.end()
          return
        }
        case 'import-token': {
          const credential = await store.importToken(action.token, typeof action.refreshToken === 'string' ? action.refreshToken : '')
          accountCache = undefined
          catalog.setVisible(true)
          refresh()
          void catalog.refresh(client, credential).then(() => refresh()).catch(() => {})
          res.statusCode = 204
          res.end()
          return
        }
        case 'reward': {
          const credential = await store.fresh()
          if (credential === undefined) {
            writeJson(res, 401, { error: '尚未登录小浣熊' })
            return
          }
          const result = await client.grantLoginReward(credential)
          accountCache = undefined
          writeJson(res, 200, result)
          return
        }
        case 'refresh': {
          cancelPendingQr(pendingLogin)
          pendingLogin = undefined
          accountCache = undefined
          writeJson(res, 200, await statusDocument())
          return
        }
        default: {
          res.statusCode = 400
          res.end()
        }
      }
    } catch (error) {
      writeJson(res, 400, { error: safeMessage(error) })
    }
  }

  // dsh-go native interface: composer capsule + login/account panel. The native
  // module reuses the client/store/catalog above, so it shares one credential
  // and one model catalog with the web card and the shim.
  ctx.inject(['dshGo'], (dshCtx) => {
    try {
      createNative({ ctx: dshCtx, client, store, catalog, credentialFromTokens, qrLoginUrl, shim }).attach(dshCtx.dshGo)
    } catch (error) {
      ctx.logger?.warn?.('dsh-raccoon-connect: native UI setup failed', error)
    }
  })

  // Deferred injection: a headless host without the webServer service simply
  // runs without the settings card.
  ctx.inject(['webServer'], webCtx => {
    webCtx.effect(() => {
      const a = webCtx.webServer.register({ kind: 'exact', path: `${ROUTE_BASE}/status`, handler: statusHandler })
      const b = webCtx.webServer.register({ kind: 'exact', path: `${ROUTE_BASE}/login`, handler: loginHandler })
      const c = webCtx.webServer.register({ kind: 'exact', path: `${ROUTE_BASE}/models`, handler: modelsHandler })
      const d = webCtx.webServer.register({ kind: 'exact', path: `${ROUTE_BASE}/auth`, handler: authHandler })
      return () => {
        a()
        b()
        c()
        d()
      }
    }, 'dsh-raccoon-connect: web routes')
  })
  //#endregion
}

export default { name, inject, apply }
