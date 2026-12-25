/** Publisher catalogs behind the plugin directory: listing, popularity, images and pinned downloads. */
import z from 'zod'
import { initialCatalog, VENDORED_OWNERS } from './catalog.ts'
import { httpsLink } from './contents.ts'
import type { Config, DirectoryConfig } from './index.ts'
import { COMMIT, directory, download, repositoryName } from './repositories.ts'
import type { DirectoryEntry, DirectoryImage, DirectorySource, ManagedPluginOrigin, PluginDirectory } from './types.ts'

/** Where the Host downloads one plugin. `ref` is `HEAD` or the full commit the catalog pins. */
export interface PluginLocation { readonly repo: string; readonly path: string; readonly ref: string }

/** One catalog row with the Host-only facts the client never supplies. */
interface Row {
  readonly entry: DirectoryEntry
  readonly location?: PluginLocation
  /** Image addresses in order of preference. */
  readonly images: readonly string[]
}

interface Page { readonly at: number; readonly state: PluginDirectory['state']; readonly ranking: PluginDirectory['ranking']; readonly rows: readonly Row[] }

const person = z.union([z.string(), z.object({ name: z.string().optional() })]).optional().catch(undefined)
const text = z.string().trim().min(1).optional().catch(undefined)
const catalog = z.object({ name: z.string().optional(), plugins: z.array(z.unknown()) })
const row = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/i),
  displayName: text, description: text, category: text, homepage: text, author: person,
  policy: z.object({ installation: z.string().optional() }).optional().catch(undefined),
  source: z.unknown(),
})
const remote = z.object({
  source: z.enum(['url', 'git-subdir', 'github', 'local']),
  url: z.string().optional(), repo: z.string().optional(), path: z.string().optional(), sha: z.string().regex(COMMIT).optional(),
})
const installs = z.object({ plugins: z.array(z.object({ plugin: z.string(), unique_installs: z.number().nonnegative() })) })
const codexManifest = z.object({
  description: text, homepage: text, author: person,
  interface: z.object({
    displayName: text, shortDescription: text, developerName: text, websiteURL: text, logo: text, composerIcon: text,
  }).optional().catch(undefined),
})
const npmSearch = z.object({ objects: z.array(z.unknown()) })
const npmResult = z.object({
  downloads: z.object({ monthly: z.number().nonnegative() }).optional().catch(undefined),
  package: z.object({
    name: z.string().regex(/^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/),
    description: text,
    maintainers: z.array(z.object({ username: z.string() })).optional().catch(undefined),
    links: z.object({ homepage: text, repository: text, npm: text }).optional().catch(undefined),
  }),
})
const npmManifest = z.object({ version: z.string().regex(/^[0-9A-Za-z.+-]+$/), icon: z.string() })

/** Reads each publisher's catalog at most once per freshness period and keeps the last good copy. */
export class PluginDirectories {
  private readonly pages = new Map<DirectorySource, Page>()
  private readonly reads = new Map<DirectorySource, Promise<Page>>()

  /**
   * @param limits - archive, file and time limits of the owning service.
   * @param config - catalog addresses and directory limits.
   * @param lifetime - aborts every read when the service unloads.
   */
  constructor(private readonly limits: Config, private readonly config: DirectoryConfig, private readonly lifetime: AbortSignal) {}

  /**
   * List one publisher's plugins. A failed read returns the previous list, then the list shipped with fi.
   * @param source - publisher catalog.
   * @returns entries with the state of the read that produced them.
   * @throws when the read fails and fi has no list to show.
   */
  async list(source: DirectorySource): Promise<PluginDirectory> {
    const { state, ranking, rows } = await this.page(source)
    return { source, state, ranking, entries: rows.map(item => item.entry) }
  }

  /**
   * Find where a listed plugin is downloaded from.
   * @param source - Claude or Codex catalog.
   * @param name - catalog name.
   * @returns the location recorded by the Host.
   * @throws when the catalog does not list the plugin or offers no safe download.
   */
  async locate(source: ManagedPluginOrigin, name: string): Promise<PluginLocation> {
    const { rows } = this.pages.get(source) ?? await this.page(source)
    const location = rows.find(item => item.entry.name === name)?.location
    if (!location) throw new Error('This plugin is not available from the directory. Refresh and retry.')
    return location
  }

  /**
   * Fetch images for visible entries. Entries that share an address share one request.
   * @param source - publisher catalog.
   * @param names - visible catalog names. Unknown names are ignored.
   * @param signal - ends when the page stops displaying the entries.
   * @returns each image as it arrives. Entries without a usable image are omitted.
   */
  async *images(source: DirectorySource, names: readonly string[], signal: AbortSignal): AsyncIterable<DirectoryImage> {
    const { rows } = this.pages.get(source) ?? await this.page(source)
    const wanted = new Set(names)
    const deadline = AbortSignal.any([signal, this.deadline()])
    const shared = new Map<string, Promise<string | undefined>>()
    const load = (address: string) => {
      const pending = shared.get(address) ?? this.image(address, deadline)
      shared.set(address, pending)
      return pending
    }
    const queue = rows.filter(item => wanted.has(item.entry.name))
    yield* inParallel(queue, this.config.requests, async ({ entry, images }) => {
      const packaged = source === 'dsh' ? await this.packageIcon(entry.name, deadline) : undefined
      for (const address of [...packaged ? [packaged] : [], ...images]) {
        const image = await load(address)
        if (image) return { name: entry.name, image }
      }
      return undefined
    })
    signal.throwIfAborted()
  }

  private deadline(): AbortSignal {
    return AbortSignal.any([this.lifetime, AbortSignal.timeout(this.limits.repositoryTimeoutMs ?? 60_000)])
  }

  private async page(source: DirectorySource): Promise<Page> {
    const known = this.pages.get(source)
    if (known?.state === 'current' && Date.now() - known.at < this.config.ttlMs) return known
    const existing = this.reads.get(source)
    if (existing) return existing
    const read = this.read(source).then((rows): Page => ({ at: Date.now(), state: 'current', ...rows }), (error: unknown): Page => {
      this.lifetime.throwIfAborted()
      if (known) return known.state === 'current' ? { ...known, state: 'stale' } : known
      const starter = starterRows(source)
      if (!starter.length) throw error
      return { at: 0, state: 'starter', ranking: 'catalog', rows: starter }
    }).then((page) => {
      this.pages.set(source, page)
      return page
    }).finally(() => { this.reads.delete(source) })
    this.reads.set(source, read)
    return read
  }

  private async read(source: DirectorySource): Promise<Pick<Page, 'ranking' | 'rows'>> {
    const signal = this.deadline()
    if (source === 'dsh') return { ranking: 'downloads', rows: await this.npm(signal) }
    const repo = repositoryName(source === 'claude' ? this.config.claudeRepository : this.config.codexRepository)
    const file = source === 'claude' ? '.claude-plugin/marketplace.json' : '.agents/plugins/marketplace.json'
    const listed = catalog.parse(await this.json(raw(repo, file), signal))
    const names = new Set<string>()
    const plugins = listed.plugins.flatMap((candidate) => {
      const parsed = row.safeParse(candidate)
      if (!parsed.success || names.has(parsed.data.name) || parsed.data.policy?.installation === 'NOT_AVAILABLE') return []
      names.add(parsed.data.name)
      return [{ ...parsed.data, location: locate(repo, parsed.data.source) }]
    })
    if (source === 'codex') return { ranking: 'catalog', rows: await this.codex(plugins, signal) }
    const counts = await this.installs(listed.name ?? '', signal)
    const rows = plugins.map(({ name, displayName, description, category, homepage, author, location }): Row => {
      const vendored = VENDORED_OWNERS.get(name)
      const publisher = nameOf(author) ?? vendored
      const count = counts?.get(name)
      return {
        entry: entry({
          name, title: displayName ?? name, description, category, homepage: httpsLink(homepage), publisher, count,
        }, location),
        ...location && { location }, images: avatar(vendored ?? (location ?? { repo }).repo),
      }
    })
    return { ranking: counts ? 'installs' : 'catalog', rows: byCount(rows) }
  }

  /** The catalog stays useful without counts, so a failed count read only changes the order. */
  private async installs(marketplace: string, signal: AbortSignal): Promise<ReadonlyMap<string, number> | undefined> {
    const suffix = '@' + marketplace
    try {
      const { plugins } = installs.parse(await this.json(this.config.claudeInstallsUrl, signal))
      return new Map(plugins.flatMap(({ plugin, unique_installs: count }) =>
        plugin.endsWith(suffix) ? [[plugin.slice(0, -suffix.length), count] as const] : []))
    } catch (_error) { return undefined }
  }

  /** Codex keeps titles, descriptions and logos in each plugin, not in its catalog. */
  private async codex(
    plugins: readonly (z.infer<typeof row> & { readonly location: PluginLocation | undefined })[], signal: AbortSignal,
  ): Promise<Row[]> {
    const rows = new Map<string, Row>()
    for await (const item of inParallel(plugins, this.config.requests, async (listed) => {
      const { name, category, description, homepage, author, location } = listed
      const manifest = location && await this.json(raw(location.repo, location.path + '/.codex-plugin/plugin.json', location.ref), signal)
        .then(value => codexManifest.parse(value)).catch(() => undefined)
      const shown = manifest?.interface
      const logo = directory(shown?.logo ?? shown?.composerIcon ?? '')
      return {
        entry: entry({
          name, category, title: shown?.displayName ?? name, description: shown?.shortDescription ?? manifest?.description ?? description,
          publisher: shown?.developerName ?? nameOf(manifest?.author) ?? nameOf(author),
          homepage: httpsLink(shown?.websiteURL) ?? httpsLink(manifest?.homepage) ?? httpsLink(homepage),
        }, location),
        ...location && { location },
        images: [...location && logo ? [raw(location.repo, location.path + '/' + logo, location.ref)] : [], ...location ? avatar(location.repo) : []],
      }
    })) rows.set(item.entry.name, item)
    signal.throwIfAborted()
    return plugins.flatMap(item => rows.get(item.name) ?? [])
  }

  private async npm(signal: AbortSignal): Promise<Row[]> {
    const url = new URL('/-/v1/search', this.config.npmRegistry)
    url.search = new URLSearchParams({
      text: 'keywords:dsh-plugin', size: String(this.config.npmEntries), popularity: '1.0', quality: '0.0', maintenance: '0.0',
    }).toString()
    const { objects } = npmSearch.parse(await this.json(url.href, signal))
    return byCount(objects.flatMap((candidate) => {
      const parsed = npmResult.safeParse(candidate)
      if (!parsed.success) return []
      const { downloads, package: { name, description, maintainers, links } } = parsed.data
      return [{
        entry: { ...entry({
          name, title: name, description, publisher: maintainers?.[0]?.username, count: downloads?.monthly,
          homepage: httpsLink(links?.repository) ?? httpsLink(links?.homepage) ?? httpsLink(links?.npm),
        }, undefined), available: true },
        images: avatar(/^(?:git\+)?https:\/\/github\.com\/([^/]+\/[^/#]+)/i.exec(links?.repository ?? '')?.[1] ?? ''),
      }]
    }))
  }

  /** The search response omits icons, so only visible packages are read. */
  private async packageIcon(name: string, signal: AbortSignal): Promise<string | undefined> {
    try {
      const manifest = npmManifest.parse(await this.json(new URL('/' + name.replace('/', '%2f') + '/latest', this.config.npmRegistry).href, signal))
      const path = directory(manifest.icon)
      return path && `${this.config.npmFiles.replace(/\/$/, '')}/${name}@${manifest.version}/${path}`
    } catch (_error) { return undefined }
  }

  private async json(url: string, signal: AbortSignal): Promise<unknown> {
    const body = await download(url, this.limits.maxFileBytes ?? 1_048_576, signal)
    if (!body) throw new Error(`${new URL(url).host} has no plugin catalog at the configured address.`)
    return JSON.parse(body.toString('utf8'))
  }

  /** A missing or oversized image leaves the entry without one instead of failing the page. */
  private async image(address: string, signal: AbortSignal): Promise<string | undefined> {
    try {
      let url = address
      if (new URL(address).host === 'github.com') {
        // GitHub answers owner images with one redirect to its image host. Follow only that redirect.
        const response = await fetch(address, { signal, redirect: 'manual' })
        await response.body?.cancel()
        url = response.headers.get('location') ?? ''
        if (new URL(url).origin !== 'https://avatars.githubusercontent.com') return undefined
      }
      const body = await download(url, this.config.maxImageBytes, signal)
      const type = body && imageType(body)
      return type && `data:${type};base64,${body.toString('base64')}`
    } catch (_error) { return undefined }
  }
}

/**
 * Yield results in completion order with a fixed number of tasks in progress. Undefined results are skipped.
 * Leaving the loop early stops new tasks from starting.
 */
async function* inParallel<T, R>(items: readonly T[], width: number, run: (item: T) => Promise<R | undefined>): AsyncGenerator<R> {
  const waiting = [...items]
  const active = new Map<number, Promise<{ id: number; value: R | undefined }>>()
  let id = 0
  while (waiting.length || active.size) {
    while (waiting.length && active.size < width) {
      const task = id++
      active.set(task, run(waiting.shift() as T).then(value => ({ id: task, value })))
    }
    const done = await Promise.race(active.values())
    active.delete(done.id)
    if (done.value !== undefined) yield done.value
  }
}

function raw(repo: string, path: string, ref = 'HEAD'): string {
  return `https://raw.githubusercontent.com/${repo}/${ref}/${path}`
}

function avatar(repo: string): string[] {
  const owner = /^[a-z0-9][a-z0-9-]*/i.exec(repo)?.[0]
  return owner ? [`https://github.com/${owner}.png?size=96`] : []
}

function nameOf(value: z.infer<typeof person>): string | undefined {
  return (typeof value === 'string' ? value : value?.name)?.trim() || undefined
}

/** Drop absent fields so the wire value matches the optional properties of {@link DirectoryEntry}. */
function entry(
  value: { readonly [K in keyof Omit<DirectoryEntry, 'available'>]: DirectoryEntry[K] | undefined } & { name: string; title: string },
  location: PluginLocation | undefined,
): DirectoryEntry {
  const { name, title, description, publisher, category, homepage, count } = value
  return {
    name, title, available: location !== undefined, ...description && { description }, ...publisher && { publisher },
    ...category && { category }, ...homepage && { homepage }, ...count !== undefined && { count },
  }
}

/** Sort counted entries first. The sort is stable, so the rest keep the publisher's order. */
function byCount(rows: readonly Row[]): Row[] {
  return [...rows].sort((a, b) => (b.entry.count ?? -1) - (a.entry.count ?? -1))
}

/** Accept a directory of the catalog's own repository, or a GitHub repository pinned to a full commit. */
function locate(repo: string, source: unknown): PluginLocation | undefined {
  const parsed = typeof source === 'string' ? { source: 'local' as const, path: source } : remote.safeParse(source).data
  if (!parsed) return undefined
  const path = parsed.path === undefined ? '' : directory(parsed.path)
  if (path === undefined) return undefined
  if (parsed.source === 'local') return path ? { repo, path, ref: 'HEAD' } : undefined
  const address = parsed.source === 'github' ? parsed.repo : /^https:\/\/github\.com\//i.test(parsed.url ?? '') ? parsed.url : undefined
  if (!address || !('sha' in parsed) || !parsed.sha) return undefined
  try { return { repo: repositoryName(address), path, ref: parsed.sha } }
  catch (_error) { return undefined }
}

function starterRows(source: DirectorySource): Row[] {
  return initialCatalog().filter(item => item.origin === source).flatMap(({ repo, plugins }) =>
    plugins.map(({ name, path, description }) => {
      const location = { repo, path, ref: 'HEAD' }
      return { entry: entry({ name, title: name, description }, location), location, images: avatar(VENDORED_OWNERS.get(name) ?? repo) }
    }))
}

/** Identify an image by its bytes. The browser renders the result as an image, so SVG scripts never run. */
function imageType(body: Buffer): string | undefined {
  if (body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg'
  if (body.toString('latin1', 0, 4) === 'RIFF' && body.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(body.toString('utf8', 0, 2048)) ? 'image/svg+xml' : undefined
}
