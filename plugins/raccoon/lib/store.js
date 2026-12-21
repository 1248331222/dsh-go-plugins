/**
 * The raccoon account credential, stored as a DSH credential record
 * (`dsh-raccoon-connect/account`) so the secret never touches plugin config or
 * a plain file of its own.
 *
 * Record payload: `{ accessToken, refreshToken, expiresAt }` where expiresAt is
 * milliseconds since the epoch (0 when the token carries no readable `exp`).
 *
 * @module dsh-raccoon-connect/store
 */
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { RaccoonError, credentialFromTokens, decodeJwtExpMs, isRateLimitError, normalizeAccessToken } from './upstream.js'

const REFRESH_WINDOW_MS = 60_000

/** The record key this plugin owns. */
export const RACCOON_CREDENTIAL_KEY = credentialKey('dsh-raccoon-connect', 'account')

function credentialFromRecord(record) {
  if (record === undefined || record === null) return undefined
  if (record.kind !== 'grant') return undefined
  const payload = record.payload
  if (payload === null || typeof payload !== 'object') return undefined
  if (typeof payload.accessToken !== 'string' || payload.accessToken === '') return undefined
  return {
    accessToken: payload.accessToken,
    refreshToken: typeof payload.refreshToken === 'string' ? payload.refreshToken : '',
    expiresAt: typeof payload.expiresAt === 'number' && Number.isFinite(payload.expiresAt) ? payload.expiresAt : 0,
  }
}

function recordFromCredential(credential) {
  return {
    kind: 'grant',
    payload: {
      accessToken: credential.accessToken,
      refreshToken: credential.refreshToken ?? '',
      expiresAt: credential.expiresAt ?? 0,
    },
  }
}

export class RaccoonCredentialStore {
  /**
   * @param {{ credentials: object, client: object, logger?: object, now?: () => number }} options
   */
  constructor(options) {
    this.credentials = options.credentials
    this.client = options.client
    this.logger = options.logger
    this.now = options.now ?? (() => Date.now())
  }

  /** The stored credential, or undefined when signed out. */
  async read() {
    const record = await this.credentials.readRecord(RACCOON_CREDENTIAL_KEY)
    return credentialFromRecord(record)
  }

  async save(credential) {
    await this.credentials.modifyRecord(RACCOON_CREDENTIAL_KEY, async () => recordFromCredential(credential))
  }

  async clear() {
    await this.credentials.deleteRecord(RACCOON_CREDENTIAL_KEY)
  }

  /**
   * A usable credential: refreshes first when the stored token is expired or
   * about to expire. Throws an auth-kind RaccoonError when the session cannot
   * be recovered, so callers can tell "signed out" from "expired".
   */
  async fresh() {
    const credential = await this.read()
    if (credential === undefined) return undefined
    if (!(credential.expiresAt > 0) || this.now() < credential.expiresAt - REFRESH_WINDOW_MS) return credential
    try {
      const next = await this.refresh(credential.accessToken)
      if (next !== undefined) return next
    } catch (error) {
      // A 200109 account restriction is not an expired login. Pass its
      // friendly message through untouched so the user does not re-scan.
      if (isRateLimitError(error)) throw error
      throw new RaccoonError(
        `登录已过期，自动续期失败：${error instanceof Error ? error.message : String(error)}`,
        { kind: 'auth' },
      )
    }
    return credential
  }

  /**
   * Rotate the token under the credential store's write lock. Returns the
   * refreshed credential, the already-rotated one when another caller won, or
   * undefined when the session was cleared meanwhile.
   *
   * @param {string} staleAccessToken The token the caller found unusable.
   */
  async refresh(staleAccessToken) {
    let outcome
    await this.credentials.modifyRecord(RACCOON_CREDENTIAL_KEY, async record => {
      const current = credentialFromRecord(record)
      if (current === undefined) {
        outcome = undefined
        return undefined
      }
      if (current.accessToken !== staleAccessToken) {
        // Another caller already rotated (or the upstream rejected a token that
        // was replaced meanwhile): keep the newer record untouched.
        outcome = current
        return undefined
      }
      if (current.refreshToken === '') {
        throw new RaccoonError('没有 refresh_token，请重新登录小浣熊', { kind: 'auth' })
      }
      const next = await this.client.refresh(current.refreshToken)
      outcome = {
        accessToken: next.accessToken,
        refreshToken: next.refreshToken,
        expiresAt: next.expiresAt || decodeJwtExpMs(next.accessToken),
      }
      return recordFromCredential(outcome)
    })
    return outcome
  }

  /** Import a raw access token (with or without a `Bearer ` prefix). */
  async importToken(rawToken, rawRefreshToken = '') {
    const accessToken = normalizeAccessToken(rawToken)
    if (accessToken === '') throw new RaccoonError('access_token 不能为空')
    const credential = credentialFromTokens(accessToken, normalizeAccessToken(rawRefreshToken))
    try {
      await this.client.userInfo(credential)
    } catch (error) {
      if (error?.httpStatus === 401 || error?.httpStatus === 403 || error?.code === 401 || error?.code === 403) {
        throw new RaccoonError('token 无效或已过期，请重新登录小浣熊后复制', { kind: 'auth', httpStatus: 401 })
      }
      throw error
    }
    await this.save(credential)
    return credential
  }
}
