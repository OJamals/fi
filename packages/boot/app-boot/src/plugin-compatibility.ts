/** Evaluate plugin dsh peer requirements without importing plugin code. */

import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

/** Upstream tag merged into fi. Update with the next DSH API sync, independently of fi releases. */
const DSH_API_VERSION = '0.2.0-rc.2'
const rangeOptions = { includePrerelease: true }

/** Incompatible dsh peers and the exact plugin/runtime exemption decision. */
export interface PluginCompatibility {
  name: string
  version: string
  runtimeVersion: string
  /** Unsatisfied requirements, or the conflicting peers when no single release satisfies them. */
  peers: Record<string, string>
  exempted: boolean
}

function objectOf(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${field} must be an object`)
  }
  return value as Record<string, unknown>
}

function runtimeVersionOf(value: unknown): string {
  if (typeof value !== 'string' || semver.valid(value) === null) {
    throw new Error(`Invalid fi runtime version: ${JSON.stringify(value)}; expected a semantic version`)
  }
  return value
}

function identityField(manifest: Record<string, unknown>, field: 'name' | 'version'): string {
  const value = Object.hasOwn(manifest, field) ? manifest[field] : undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Plugin manifest ${field} must be a non-empty string when fi peers are incompatible`)
  }
  return value
}

/**
 * Read this app-boot package's version in both source and bundled installations.
 * @returns the validated runtime semantic version, preserving its exact spelling.
 * @throws if package.json cannot be read or its version is missing or invalid.
 */
export function getDshRuntimeVersion(): string {
  // The executable's virtual filesystem intercepts string paths, not URL arguments.
  const filename = fileURLToPath(new URL('../package.json', import.meta.url))
  const manifest = objectOf(JSON.parse(fs.readFileSync(filename, 'utf8')), 'app-boot package.json')
  return runtimeVersionOf(Object.hasOwn(manifest, 'version') ? manifest.version : undefined)
}

/** An open DSH minimum such as >=0.3 must not pass just because fi has a larger major version. */
function targetsFi(range: string, runtimeVersion: string): boolean {
  return range.split('||').some(branch => semver.satisfies(runtimeVersion, branch, rangeOptions)
    && semver.minVersion(branch)?.major === semver.major(runtimeVersion))
}

/**
 * Require one release to satisfy all @deepseek-ai/dsh and @deepseek-ai/dsh-* peers.
 * The merged DSH release and explicitly targeted fi releases participate in prerelease matching.
 * Workspace shorthands accept either release. Invalid ranges are incompatible.
 * @param manifest - parsed plugin package.json; inherited fields are ignored.
 * @param exemptions - exact plugin name@version keys mapped to exact runtime versions.
 * @param runtimeVersion - exact fi release used for exemptions. A 0.x runtime represents a standalone DSH release.
 * @returns incompatible peers and exemption status, or undefined when none are incompatible.
 * @throws for malformed manifest peer fields, invalid runtime versions, or missing identity on a mismatch.
 */
export function evaluatePluginCompatibility(
  manifest: object,
  exemptions: Readonly<Record<string, readonly string[]>> = {},
  runtimeVersion = getDshRuntimeVersion(),
): PluginCompatibility | undefined {
  runtimeVersionOf(runtimeVersion)
  const fields = objectOf(manifest, 'Plugin manifest')
  if (!Object.hasOwn(fields, 'peerDependencies')) return undefined
  const dependencies = objectOf(fields.peerDependencies, 'Plugin manifest peerDependencies')
  const dshVersion = semver.major(runtimeVersion) === 0 ? runtimeVersion : DSH_API_VERSION
  const unsupported: Record<string, string> = {}
  const dshOnly: Record<string, string> = {}
  const fiOnly: Record<string, string> = {}
  for (const [name, range] of Object.entries(dependencies)) {
    if (typeof range !== 'string') {
      throw new Error(`Plugin manifest peerDependencies[${JSON.stringify(name)}] must be a string`)
    }
    if (name !== '@deepseek-ai/dsh' && !name.startsWith('@deepseek-ai/dsh-')) continue
    if (['workspace:^', 'workspace:~', 'workspace:*'].includes(range)) continue
    if (range.trim() === '') {
      unsupported[name] = range
      continue
    }
    const dsh = semver.satisfies(dshVersion, range, rangeOptions)
    const fi = semver.satisfies(runtimeVersion, range, rangeOptions) && (dsh || targetsFi(range, runtimeVersion))
    if (!dsh && !fi) unsupported[name] = range
    else if (!fi) dshOnly[name] = range
    else if (!dsh) fiOnly[name] = range
  }
  const peers = Object.keys(dshOnly).length > 0 && Object.keys(fiOnly).length > 0
    ? { ...unsupported, ...dshOnly, ...fiOnly } : unsupported
  if (Object.keys(peers).length === 0) return undefined
  const name = identityField(fields, 'name')
  const version = identityField(fields, 'version')
  const key = `${name}@${version}`
  const exemptedVersions = Object.hasOwn(exemptions, key) ? exemptions[key] : undefined
  const exempted = exemptedVersions?.includes(runtimeVersion) === true
  return { name, version, runtimeVersion, peers, exempted }
}

/**
 * Describe incompatible peers, their risk, and the exact-version remedy.
 * Surfaces with their own grant mechanism or locale render the structured result themselves.
 * @param issue - incompatible plugin/runtime result, including exempted mismatches.
 * @returns an English diagnostic for logs and stderr.
 */
export function pluginCompatibilityWarning(issue: PluginCompatibility): string {
  const key = `${issue.name}@${issue.version}`
  return `Plugin ${key} is incompatible with fi ${issue.runtimeVersion}: peerDependencies ${JSON.stringify(issue.peers)}. `
    + 'Running it may cause crashes or data loss. '
    + 'Update the plugin or install a plugin version compatible with this fi runtime. '
    + `To accept this risk explicitly, grant the exact-version exemption for ${key} on fi ${issue.runtimeVersion} with \`fi-cli plugin allow-version\` or the plugin manager, then retry the installation or restart fi. `
    + `Exact-version exemption: ${issue.exempted ? 'active' : 'not active'}.`
}
