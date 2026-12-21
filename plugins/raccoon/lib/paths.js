/**
 * The plugin's data directory — the ONE place every file the plugin owns lives.
 *
 * Layout: `<profile>/.dsh-raccoon-connect/` with the rebuildable caches under
 * `state/` (catalog snapshot, model settings). The sign-in credential itself is
 * NOT written here: it lives in the DSH credential store as a record, per the
 * host's configuration rules.
 *
 * The profile is discovered by asking the profiles tree which one declares
 * this package, because a plugin is installed into a profile by link and
 * walking up from this module's own location would miss the profile.
 *
 * Fallbacks, in order: `DSH_RACCOON_DATA_DIR` env override → the discovered
 * profile → the Harness home.
 *
 * @module dsh-raccoon-connect/paths
 */
import { readFileSync, readdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The per-profile directory the plugin's data folder lives under. */
export const RACCOON_DATA_DIR_NAME = '.dsh-raccoon-connect'

/** The directory inside the data dir where rebuildable state files live. */
export const RACCOON_STATE_DIR_NAME = 'state'

/** Environment override for the whole data directory. */
export const RACCOON_DATA_DIR_ENV = 'DSH_RACCOON_DATA_DIR'

const PROFILES_DIR_NAME = 'profiles'

/** The npm name of this package, as a profile's manifest declares it. */
const PLUGIN_PACKAGE_NAME = 'dsh-go-plugin-raccoon'

/** The Harness home: `$DSH_HOME`, else `~/.dsh`. */
export function resolveDshHome() {
  const override = process.env.DSH_HOME
  if (override !== undefined && override.trim() !== '') return override
  return join(homedir(), '.dsh')
}

function pluginPackageRoot() {
  try {
    // `<root>/lib/paths.js` — the package root is one level up.
    return dirname(dirname(fileURLToPath(import.meta.url)))
  } catch {
    return undefined
  }
}

function profileDeclaresPlugin(profileDir) {
  try {
    const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
    return typeof manifest.dependencies?.[PLUGIN_PACKAGE_NAME] === 'string'
      || typeof manifest.devDependencies?.[PLUGIN_PACKAGE_NAME] === 'string'
  } catch {
    return false
  }
}

function profileLinksToThisPackage(profileDir) {
  const own = pluginPackageRoot()
  if (own === undefined) return false
  try {
    return realpathSync(join(profileDir, 'node_modules', PLUGIN_PACKAGE_NAME)) === realpathSync(own)
  } catch {
    return false
  }
}

/**
 * The profile directory this plugin belongs to, or undefined when none can be
 * determined. A single declaring profile is accepted without the link test, so
 * a normal (non-linked) install still resolves.
 */
export function discoverProfileDir() {
  const profilesRoot = join(resolveDshHome(), PROFILES_DIR_NAME)
  let entries
  try {
    entries = readdirSync(profilesRoot, { withFileTypes: true })
  } catch {
    return undefined
  }
  const candidates = []
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    const dir = join(profilesRoot, entry.name)
    if (profileDeclaresPlugin(dir)) candidates.push(dir)
  }
  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0]
  return candidates.find(candidate => profileLinksToThisPackage(candidate))
}

/**
 * The plugin's data directory: `<profile>/.dsh-raccoon-connect`.
 *
 * Falls back to the Harness home when no profile can be discovered, so the
 * plugin always has somewhere to write; `DSH_RACCOON_DATA_DIR` overrides
 * either way.
 */
export function raccoonPluginDataDir() {
  const override = process.env[RACCOON_DATA_DIR_ENV]
  if (override !== undefined && override.trim() !== '') return override
  const base = discoverProfileDir() ?? resolveDshHome()
  return join(base, RACCOON_DATA_DIR_NAME)
}

/** The directory the rebuildable state files live in: `<data dir>/state/`. */
export function raccoonStateDir() {
  return join(raccoonPluginDataDir(), RACCOON_STATE_DIR_NAME)
}
