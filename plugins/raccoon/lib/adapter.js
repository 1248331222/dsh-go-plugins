/**
 * The 小浣熊 (Raccoon) pi-ai provider: one loopback-backed adapter registered
 * into the Harness LLM seam.
 *
 * The profile is assembled by hand rather than through dsh-llm-pi-ai's internal
 * `resolveProfiles()`: that helper is not part of the package's public export
 * surface, so hand-assembly is the only supported path.
 *
 * @module dsh-raccoon-connect/adapter
 */
import { createProvider } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'

/** Provider / registry / model identity of the raccoon route. */
export const RACCOON_PROVIDER_ID = 'raccoon'
export const RACCOON_DISPLAY_NAME = '小浣熊'
export const RACCOON_MODEL_IDENTITY = 'raccoon'

/** Provider idle ceiling while one stream read is outstanding. */
const RACCOON_STREAM_IDLE_TIMEOUT_MS = 300_000

/** Defaults for catalog entries that do not declare their own limits. */
const RACCOON_CONTEXT_WINDOW = 128_000
const RACCOON_MAX_TOKENS = 8_192

/**
 * Image-request budgets at the dsh-llm-pi-ai defaults, required by the adapter
 * profile contract whenever any published model declares image input.
 */
const REQUEST_IMAGE_BUDGETS = {
  maxRequestImageBytes: 20971520,
  requestImageBudgetCount: 20,
  maxRequestImages: 50,
  imageOffloadCountQuantum: 10,
  requestImagePixelBudget: 4194304,
  requestImageMaxBytes: 1048576,
}

/**
 * Inert pi-ai auth plane: the raccoon route authenticates only through the
 * shim shared secret resolved per request by `resolveApiKey`, so pi-ai's own
 * credential lifecycle and ambient discovery must never manufacture one.
 */
const INERT_AUTH = {
  credentials: {
    async read() {},
    async list() {
      return []
    },
    async modify() {
      throw new Error('dsh-raccoon-connect: the raccoon route has no pi-ai credential lifecycle')
    },
    async delete() {},
  },
  authContext: {
    async env() {},
    async fileExists() {
      return false
    },
  },
}

/** No per-token pricing is knowable for a points balance; report zero. */
const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

const LABEL_TO_THINKING_LEVEL = {
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  max: 'max',
}

const LEVEL_NUMBER_TO_THINKING_LEVEL = {
  1: 'minimal',
  2: 'low',
  3: 'medium',
  4: 'high',
  5: 'max',
}

/**
 * Map the upstream `raccoon_thinking` ladder onto pi-ai's thinking-level keys.
 * Display levels are an exact subset of the DSH ladder, so expose only the
 * levels the model actually offers. `off` is offered only when the provider
 * says it can be disabled; otherwise pi-ai omits the field and upstream keeps
 * its own default level.
 */
function thinkingLevelMapFor(thinking) {
  if (thinking?.supported !== true || !Array.isArray(thinking.levels)) return undefined
  const map = {
    off: thinking.canDisable === true ? 'off' : null,
    minimal: null,
    low: null,
    medium: null,
    high: null,
    xhigh: null,
    max: null,
  }
  let mapped = 0
  for (const level of thinking.levels) {
    if (level === null || typeof level !== 'object') continue
    if (typeof level.value !== 'string' || level.value === '') continue
    const label = typeof level.label === 'string' ? level.label.trim().toLowerCase() : ''
    const numbered = /^level_(\d+)$/.exec(level.value)
    const dshLevel = LABEL_TO_THINKING_LEVEL[label] ?? LEVEL_NUMBER_TO_THINKING_LEVEL[numbered?.[1]]
    if (dshLevel === undefined || map[dshLevel] !== null) continue
    map[dshLevel] = level.value
    mapped += 1
  }
  return mapped > 0 ? map : undefined
}

/** Build one pi-ai model descriptor pointing at the loopback shim. */
function toPiModel(info, baseUrl, modelIdentity) {
  const contextWindow = Number.isFinite(info.contextWindow) && info.contextWindow > 0
    ? info.contextWindow
    : RACCOON_CONTEXT_WINDOW
  const maxTokens = Number.isFinite(info.maxTokens) && info.maxTokens > 0
    ? info.maxTokens
    : RACCOON_MAX_TOKENS
  const thinkingLevelMap = thinkingLevelMapFor(info.thinking)
  const reasoning = thinkingLevelMap !== undefined
  return {
    id: info.id,
    name: info.name,
    api: 'openai-completions',
    provider: modelIdentity,
    baseUrl,
    input: info.vision === true ? ['text', 'image'] : ['text'],
    reasoning,
    ...(reasoning ? { thinkingLevelMap } : {}),
    cost: NO_COST,
    contextWindow,
    maxTokens,
    compat: {
      maxTokensField: 'max_tokens',
      supportsReasoningEffort: false,
      ...(reasoning ? { thinkingFormat: 'string-thinking' } : {}),
    },
  }
}

/**
 * Assemble the raccoon adapter.
 *
 * @param {object} options
 * @param {object} options.shim The running loopback shim.
 * @param {object} options.catalog The live catalog.
 * @param {() => object|undefined} [options.resolveAttachments] Attachment service lookup.
 */
export function createRaccoonAdapter(options) {
  const { shim, catalog } = options
  const providerId = RACCOON_PROVIDER_ID
  const displayName = RACCOON_DISPLAY_NAME
  const modelIdentity = RACCOON_MODEL_IDENTITY

  const buildModels = () => {
    const baseUrl = `${shim.baseUrl()}/v1`
    return catalog.current().map(info => toPiModel(info, baseUrl, modelIdentity))
  }

  const base = createProvider({
    id: providerId,
    name: displayName,
    auth: {
      apiKey: {
        name: '小浣熊 shim shared secret',
        async resolve({ credential }) {
          const apiKey = credential?.key
          return apiKey === undefined || apiKey.length === 0 ? undefined : { auth: { apiKey }, source: displayName }
        },
      },
    },
    models: buildModels(),
    api: openAICompletionsApi(),
  })

  // `getModels` is delegated to a live read: stream dispatch still runs through
  // the constructed provider, while the catalog answer tracks the refresh.
  const provider = { ...base, getModels: () => buildModels() }

  const profileFor = key => ({
    provider: key,
    displayName,
    streamIdleTimeoutMs: RACCOON_STREAM_IDLE_TIMEOUT_MS,
    retryPolicy: resolveRetryPolicy({ mode: 'normal', maxRetries: 1 }, 'dsh-raccoon-connect retryPolicy'),
    configuredMaxTokens: new Map(),
    modelErrors: new Map(),
    ...REQUEST_IMAGE_BUDGETS,
    piProvider: provider,
  })

  const buildProfiles = () => new Map([[providerId, profileFor(providerId)]])
  let profiles = buildProfiles()

  const adapter = new PiAiAdapter({
    profiles: () => profiles,
    auth: INERT_AUTH,
    // The shim validates this before forwarding and resolves the real 小浣熊
    // token itself via the store, so the secret never reaches upstream.
    resolveApiKey: async () => shim.token(),
    ...options.resolveAttachments === undefined ? {} : { resolveAttachments: options.resolveAttachments },
  })

  return {
    adapter,
    invalidate: () => {
      profiles = buildProfiles()
    },
  }
}
