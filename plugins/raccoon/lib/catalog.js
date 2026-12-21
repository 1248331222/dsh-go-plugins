/**
 * The live model catalog: which raccoon models exist (from the upstream
 * `model_catalog` or the pinned fallback table), which the user disabled, and
 * the cached snapshot that lets the card render before the first refresh.
 *
 * Settings and the catalog snapshot live in `<data dir>/state/` and are
 * rebuildable; the credential is elsewhere (the DSH credential store).
 *
 * @module dsh-raccoon-connect/catalog
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fallbackModels } from './upstream.js'

const CATALOG_FILE = 'catalog.json'
const SETTINGS_FILE = 'settings.json'

function readJson(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

function writeJson(dir, name, value) {
  try {
    mkdirSync(dir, { recursive: true })
    const target = join(dir, name)
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
    renameSync(tmp, target)
  } catch {
    // A cache that cannot be written must never break the model channel.
  }
}

function sanitizeModels(raw) {
  if (!Array.isArray(raw)) return []
  const models = []
  // Older live snapshots predate the capability fields. Fill any missing ones
  // from the pinned specs so upgrading never regresses window/vision/thinking
  // metadata before the next successful catalog refresh.
  const fallbackById = new Map(fallbackModels().map(model => [model.id, model]))
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    if (typeof item.id !== 'string' || item.id === '') continue
    const fallback = fallbackById.get(item.id)
    models.push({
      id: item.id,
      name: typeof item.name === 'string' && item.name !== '' ? item.name : item.id,
      free: item.free === true,
      rate: typeof item.rate === 'number' ? item.rate : undefined,
      rateBase: typeof item.rateBase === 'number' ? item.rateBase : undefined,
      ...sanitizeCapabilities({
        contextWindow: item.contextWindow ?? fallback?.contextWindow,
        maxTokens: item.maxTokens ?? fallback?.maxTokens,
        vision: item.vision === undefined ? fallback?.vision : item.vision,
        thinking: item.thinking ?? fallback?.thinking,
      }),
    })
  }
  return models
}

function sanitizePositiveInteger(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined
}

function sanitizeThinking(raw) {
  if (raw === null || typeof raw !== 'object' || raw.supported !== true) return undefined
  if (!Array.isArray(raw.levels)) return undefined
  const levels = []
  const seen = new Set()
  for (const item of raw.levels) {
    if (item === null || typeof item !== 'object') continue
    if (typeof item.value !== 'string' || item.value === '' || seen.has(item.value)) continue
    seen.add(item.value)
    levels.push({
      value: item.value,
      label: typeof item.label === 'string' && item.label !== '' ? item.label : item.value,
    })
  }
  if (levels.length === 0) return undefined
  const defaultLevel = typeof raw.defaultLevel === 'string' &&
    (raw.defaultLevel === 'off' || seen.has(raw.defaultLevel))
    ? raw.defaultLevel
    : undefined
  return {
    supported: true,
    canDisable: raw.canDisable === true,
    ...(defaultLevel === undefined ? {} : { defaultLevel }),
    levels,
  }
}

function sanitizeCapabilities(item) {
  const contextWindow = sanitizePositiveInteger(item.contextWindow)
  const maxTokens = sanitizePositiveInteger(item.maxTokens)
  const thinking = sanitizeThinking(item.thinking)
  return {
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    vision: item.vision === true,
    ...(thinking === undefined ? {} : { thinking }),
  }
}

function capabilityFields(model) {
  return {
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
    vision: model.vision === true,
    ...(model.thinking === undefined ? {} : {
      thinking: {
        ...model.thinking,
        levels: model.thinking.levels.map(level => ({ ...level })),
      },
    }),
  }
}

export class RaccoonCatalog {
  /**
   * @param {{ stateDir: string, logger?: object }} options
   */
  constructor(options) {
    this.stateDir = options.stateDir
    this.logger = options.logger
    this.entries = []
    this.source = 'fallback'
    this.fetchedAt = 0
    this.error = undefined
    this.disabledModels = new Set()
    this.visible = false
    // Single-flight guard: one upstream catalog request at a time. The startup
    // pass, the periodic timer and the manual "refresh" button can all fire at
    // once; without this they each hit the upstream and overwrite each other.
    this.inFlight = undefined
  }

  /** Whether the model list is shown at all (only while signed in). */
  isVisible() {
    return this.visible
  }

  setVisible(visible) {
    this.visible = visible === true
  }

  /** Load the cached catalog snapshot and the saved model settings. */
  load() {
    const snapshot = readJson(join(this.stateDir, CATALOG_FILE))
    if (snapshot !== undefined && snapshot.source === 'live') {
      const models = sanitizeModels(snapshot.models)
      if (models.length > 0) {
        this.entries = models
        this.source = 'live'
        this.fetchedAt = typeof snapshot.fetchedAt === 'number' ? snapshot.fetchedAt : 0
      }
    }
    if (this.entries.length === 0) this.applyFallback()
    const settings = readJson(join(this.stateDir, SETTINGS_FILE))
    if (settings !== undefined && Array.isArray(settings.disabledModels)) {
      this.disabledModels = new Set(settings.disabledModels.filter(id => typeof id === 'string'))
    }
  }

  applyFallback() {
    this.entries = fallbackModels()
    this.source = 'fallback'
    this.fetchedAt = 0
  }

  /** Every model the upstream listed, enabled or not. */
  all() {
    return this.entries
  }

  /** Models the user has kept enabled — what the adapter publishes. */
  current() {
    if (!this.visible) return []
    return this.entries.filter(model => !this.disabledModels.has(model.id))
  }

  disabled() {
    return [...this.disabledModels]
  }

  setDisabledModels(ids) {
    this.disabledModels = new Set(ids.filter(id => typeof id === 'string'))
    this.saveSettings()
  }

  saveSettings() {
    writeJson(this.stateDir, SETTINGS_FILE, { disabledModels: [...this.disabledModels] })
  }

  saveSnapshot() {
    writeJson(this.stateDir, CATALOG_FILE, {
      source: this.source,
      fetchedAt: this.fetchedAt,
      models: this.entries.map(model => ({
        id: model.id,
        name: model.name,
        free: model.free === true,
        ...(model.rate === undefined ? {} : { rate: model.rate }),
        ...(model.rateBase === undefined ? {} : { rateBase: model.rateBase }),
        ...capabilityFields(model),
      })),
    })
  }

  /** Replace the catalog with a successful upstream answer. */
  apply(models, source) {
    this.entries = models
    this.source = source
    this.fetchedAt = source === 'live' ? Date.now() : 0
    this.error = undefined
    if (source === 'live') this.saveSnapshot()
  }

  /** Refresh from the upstream; keep a previous or fallback catalog on failure. */
  async refresh(client, credential) {
    // If a refresh is already running, share its promise instead of starting a
    // second request. Every caller then sees the same result.
    if (this.inFlight !== undefined) return this.inFlight
    const task = (async () => {
      try {
        const result = await client.modelCatalog(credential)
        this.apply(result.models, result.source)
        return true
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error)
        if (this.entries.length === 0) this.applyFallback()
        return false
      }
    })()
    this.inFlight = task
    try {
      return await task
    } finally {
      this.inFlight = undefined
    }
  }

  snapshot() {
    const disabled = this.disabledModels
    return {
      source: this.source,
      fetchedAt: this.fetchedAt,
      error: this.error,
      models: this.entries.map(model => ({
        id: model.id,
        name: model.name,
        free: model.free === true,
        ...(model.rate === undefined ? {} : { rate: model.rate }),
        ...(model.rateBase === undefined ? {} : { rateBase: model.rateBase }),
        ...capabilityFields(model),
        enabled: !disabled.has(model.id),
      })),
    }
  }
}
