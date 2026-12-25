/** GitHub marketplace discovery and bounded, script-free plugin installation. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { extract } from 'tar'
import z from 'zod'
import type { Config } from './index.ts'
import type { PluginRepository } from './types.ts'

/** Accept public GitHub repositories without credentials, refs or arbitrary download hosts.
 * @param input - owner/repository or a GitHub HTTPS URL.
 * @returns the canonical, case-insensitive repository name.
 */
export function repositoryName(input: string): string {
  const repo = input.trim().replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '').replace(/\.git$/i, '').toLowerCase()
  if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9_-][a-z0-9_.-]*$/.test(repo)) throw new Error('Enter a GitHub repository as owner/name.')
  return repo
}

/**
 * Normalize a repository directory without parent, hidden or empty segments.
 * @param source - path as written in a catalog.
 * @returns the relative directory, or undefined when it is unsafe.
 */
export function directory(source: string): string | undefined {
  const path = source.replace(/^\.\//, '').replace(/\/$/, '')
  return path.split('/').every(segment => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(segment)) ? path : undefined
}

/**
 * Read one response body within a byte limit. Redirects fail so a listed host cannot forward the request.
 * @param url - address on a host the caller chose.
 * @param limit - maximum body size in bytes.
 * @param signal - deadline and registry lifetime.
 * @returns the body, or undefined for HTTP 404.
 */
export async function download(url: string, limit: number, signal: AbortSignal): Promise<Buffer | undefined> {
  const response = await fetch(url, { signal, redirect: 'error' })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    if (response.status === 404) return
    throw new Error(`${new URL(url).host} returned HTTP ${response.status}. Try again later.`)
  }
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > limit) throw new Error('The download exceeds the size limit.')
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks, bytes)
}

/** Full commit hash. Abbreviated hashes and branch names can move. */
export const COMMIT = /^[0-9a-f]{40}$/

const marketplace = z.object({ plugins: z.array(z.unknown()) })
const entry = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/i),
  description: z.string().optional(),
  source: z.union([z.string(), z.object({ source: z.literal('local'), path: z.string() })]),
  policy: z.object({ installation: z.string().optional() }).optional(),
})

/** Read only in-repository sources. External references require adding the target repository directly.
 * @param repo - GitHub marketplace.
 * @param config - host scan limits.
 * @param signal - deadline and registry lifetime.
 * @returns recognized, uniquely named plugin directories.
 */
export async function discover(repo: string, config: Config, signal: AbortSignal): Promise<PluginRepository> {
  const base = 'https://raw.githubusercontent.com/' + repositoryName(repo) + '/HEAD/'
  for (const [origin, path] of [['claude', '.claude-plugin/marketplace.json'], ['codex', '.agents/plugins/marketplace.json']] as const) {
    const raw = await download(base + path, config.maxFileBytes ?? 1_048_576, signal)
    if (!raw) continue
    const manifest = marketplace.parse(JSON.parse(raw.toString('utf8')))
    const names = new Set<string>()
    const plugins = manifest.plugins.flatMap((candidate) => {
      const parsed = entry.safeParse(candidate)
      if (!parsed.success) return []
      const { source, name, description, policy } = parsed.data
      const path = directory(typeof source === 'string' ? source : source.path)
      if (!path || names.has(name) || policy?.installation === 'NOT_AVAILABLE') return []
      names.add(name)
      return [{ name, path, ...description && { description } }]
    })
    if (!plugins.length) throw new Error('This marketplace has no installable plugin directories.')
    return { repo: repositoryName(repo), origin, plugins }
  }
  throw new Error('No Claude or Codex marketplace was found on the default branch.')
}

/** Extract regular files in one selected directory. The caller owns the directory on success.
 * A link inside a marketplace directory rejects the plugin. A whole repository often links its own agent
 * instructions, so its links are left out instead. No link is ever written to disk.
 * @param home - private installation parent.
 * @param repo - registered GitHub repository.
 * @param path - marketplace directory, or an empty string for a whole repository at a pinned commit.
 * @param config - scan and archive limits.
 * @param signal - deadline and registry lifetime.
 * @param ref - `HEAD` or the full commit the catalog pins.
 * @returns a new private plugin root.
 */
export async function materialize(
  home: string, repo: string, path: string, config: Config, signal: AbortSignal, ref = 'HEAD',
): Promise<string> {
  if (ref !== 'HEAD' && !COMMIT.test(ref)) throw new Error('Invalid plugin commit.')
  if (path ? directory(path) !== path : ref === 'HEAD') throw new Error('Invalid plugin directory.')
  const limit = config.maxArchiveBytes ?? 134_217_728
  const archive = await download('https://codeload.github.com/' + repositoryName(repo) + '/tar.gz/' + ref, limit, signal)
  if (!archive) throw new Error('GitHub could not find the plugin repository.')
  const tar = gunzipSync(archive, { maxOutputLength: limit })
  await mkdir(home, { recursive: true, mode: 0o700 })
  const root = await mkdtemp(join(home, 'plugin-'))
  try {
    let size = 0
    const scan = { rejected: false, oversized: false }
    const files = new Set<string>()
    const unpack = extract({
      cwd: root, strict: true, strip: path ? path.split('/').length + 1 : 1, preserveOwner: false,
      filter(file, item) {
        if (!('type' in item)) return false
        const relative = file.slice(file.indexOf('/') + 1)
        if ((path && !relative.startsWith(path + '/')) || item.type === 'Directory') return false
        if (!path && (item.type === 'SymbolicLink' || item.type === 'Link')) return false
        const segments = relative.split('/')
        size += item.size
        if (item.type !== 'File' || segments.some(part => !part || part === '.' || part === '..' || /[\\:\0]/.test(part))
          || files.has(relative.toLowerCase())) {
          scan.rejected = true
          return false
        }
        if (files.size >= (config.maxEntries ?? 4096) || size > (config.maxTotalBytes ?? 8_388_608)
          || item.size > (config.maxFileBytes ?? 1_048_576)) {
          scan.oversized = true
          return false
        }
        files.add(relative.toLowerCase())
        return true
      },
    })
    await new Promise<void>((resolve, reject) => {
      unpack.once('error', reject).once('close', resolve)
      unpack.end(tar)
    })
    signal.throwIfAborted()
    if (scan.oversized) throw new Error('This plugin is larger than the configured scan limits allow.')
    if (scan.rejected || !files.size) throw new Error('The plugin directory is missing or contains unsafe files.')
    return root
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}
