/** Scoped persistent compatibility-plugin registry. */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { mkdir, readFile, realpath, rm } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import schema from '@deepseek-ai/schemastery'
import type { PluginInventory } from './manifest.ts'
import { initialCatalog } from './catalog.ts'
import type { PluginDirectories } from './directory.ts'
import type { Grant, Login } from './oauth.ts'
import { missingInputs, references, resolveInputs } from './server-manifest.ts'
import type { Document, StoredPlugin, StoredWorkspace } from './document.ts'
import type {
  DirectoryImage, DirectorySource, IntegrationRequest, IntegrationSettings, ManagedPluginOrigin, ManualHookId, McpConnectionView,
  PluginContents, PluginContentsTarget, PluginDirectory,
} from './types.ts'
import { findProgram, hookPreview, manualConfig, mountServers, mountManagedPlugins, mountManualHooks, pluginConfig, pluginServer } from './runtime.ts'
import type { ManagedPlugin, ManagedPluginId, ManagedPluginItemId, ManagedPluginMutation, ManagedPluginOverrideTarget, ManagedPluginScope, ManagedPluginSnapshot } from './types.ts'
export type * from './types.ts'
export { mountManagedPlugins } from './runtime.ts'

/** A session keeps the access token it starts with, so one with less time left than this is renewed first. */
const RENEW_BEFORE_MS = 1_800_000

/** Resolve an opaque workspace id to its canonical filesystem path. */
export type WorkspacePathResolver = (workspaceId: WorkspaceId) => string | undefined | Promise<string | undefined>
/** Catalog addresses and limits for the plugin directory. */
export interface DirectoryConfig {
  /** GitHub repository holding the Claude plugin marketplace. */
  readonly claudeRepository: string
  /** Address of the published install counts for the Claude marketplace. */
  readonly claudeInstallsUrl: string
  /** GitHub repository holding the Codex plugin marketplace. */
  readonly codexRepository: string
  /** npm registry searched for fi plugins. */
  readonly npmRegistry: string
  /** Address that serves single files of a published npm package, used for package icons. */
  readonly npmFiles: string
  /** Number of npm packages listed. The npm search API allows at most 250. */
  readonly npmEntries: number
  /** Milliseconds before a catalog is read again. */
  readonly ttlMs: number
  /** Simultaneous requests for plugin manifests and images. */
  readonly requests: number
  /** Largest accepted plugin image in bytes. */
  readonly maxImageBytes: number
  /** Largest total of Markdown characters in one plugin's contents. */
  readonly maxTextChars: number
}
/** Host configuration for the compatibility document and bounded scans. */
export interface Config {
  /** Directory containing the Host-owned compatibility document. */
  readonly home?: string
  /** Maximum compressed and expanded repository archive size in bytes. */
  readonly maxArchiveBytes?: number
  /** Deadline for a repository download in milliseconds. */
  readonly repositoryTimeoutMs?: number
  /** Deadline for interactive MCP authorization in milliseconds. */
  readonly oauthTimeoutMs?: number
  /** Maximum number of source files read during one scan. */
  readonly maxFiles?: number
  /** Maximum bytes read from one source file. */
  readonly maxFileBytes?: number
  /** Maximum aggregate bytes read during one scan. */
  readonly maxTotalBytes?: number
  /** Maximum directory entries visited during one scan. */
  readonly maxEntries?: number
  /** Catalogs offered in the plugin directory. */
  readonly directory?: Partial<DirectoryConfig>
}
const DirectoryConfig: schema<Partial<DirectoryConfig>, DirectoryConfig> = schema.object({
  claudeRepository: schema.string().min(1).default('anthropics/claude-plugins-official'),
  claudeInstallsUrl: schema.string().min(1)
    .default('https://raw.githubusercontent.com/anthropics/claude-plugins-official/refs/heads/stats/stats/plugin-installs.json'),
  codexRepository: schema.string().min(1).default('openai/plugins'),
  npmRegistry: schema.string().min(1).default('https://registry.npmjs.org'),
  npmFiles: schema.string().min(1).default('https://cdn.jsdelivr.net/npm'),
  npmEntries: schema.natural().min(1).max(250).default(100),
  ttlMs: schema.natural().default(21_600_000),
  requests: schema.natural().min(1).default(8),
  maxImageBytes: schema.natural().min(1).default(262_144),
  maxTextChars: schema.natural().min(1).default(1_048_576),
})
/** Cordis loader schema for compatibility management bounds. */
export const Config: schema<Config, Config & { readonly directory: DirectoryConfig }> = schema.object({
  directory: DirectoryConfig,
  maxArchiveBytes: schema.natural().min(1).required(false),
  repositoryTimeoutMs: schema.natural().min(1).max(2_147_483_647).required(false),
  oauthTimeoutMs: schema.natural().min(1).max(2_147_483_647).required(false),
  home: schema.string().min(1).required(false),
  maxFiles: schema.natural().min(1).required(false),
  maxFileBytes: schema.natural().min(1).required(false),
  maxTotalBytes: schema.natural().min(1).required(false),
  maxEntries: schema.natural().min(1).required(false),
})
/** One compatibility plugin resolved for a newly composed agent. */
export interface ResolvedManagedPlugin {
  readonly pluginId: ManagedPluginId
  readonly root: string
  readonly dataDir: string
  readonly inventory: PluginInventory
  readonly enabled: boolean
  readonly enabledItemIds: ReadonlySet<ManagedPluginItemId>
}
declare module '@deepseek-ai/cordis' { interface Context { pluginCompat: PluginCompatService } }

/** Owns a versioned, Host-owned document; existing agents retain prior composition. */
export class PluginCompatService extends Service {
  static Config = Config
  static inject = []
  private readonly path: string
  private readonly scanBounds: Pick<Config, 'maxFiles' | 'maxFileBytes' | 'maxTotalBytes' | 'maxEntries'>
  private readonly limits: Config & { readonly directory: DirectoryConfig }
  private directories: Promise<PluginDirectories> | undefined
  private readonly metadata = new Map<string, URL>()
  private readonly logins = new Map<string, { readonly pending: Promise<Login>; readonly own: boolean }>()
  private readonly renewals = new Map<string, Promise<void>>()
  private tail = Promise.resolve()
  private readonly lifetime = new AbortController()
  private revisionChanged = new AbortController()
  private readonly checks = new Map<string, Promise<IntegrationSettings>>()
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'pluginCompat')
    let parsed: Config & { readonly directory: DirectoryConfig }
    try { parsed = Config(config) } catch (error) { throw new TypeError('plugin compatibility configuration is invalid', { cause: error }) }
    this.limits = parsed
    this.path = join(resolveDshHome(parsed.home), 'plugin-compat.json')
    this.scanBounds = {
      ...(parsed.maxFiles === undefined ? {} : { maxFiles: parsed.maxFiles }),
      ...(parsed.maxFileBytes === undefined ? {} : { maxFileBytes: parsed.maxFileBytes }),
      ...(parsed.maxTotalBytes === undefined ? {} : { maxTotalBytes: parsed.maxTotalBytes }),
      ...(parsed.maxEntries === undefined ? {} : { maxEntries: parsed.maxEntries }),
    }
    ctx.effect(() => async () => {
      this.lifetime.abort()
      const logins = [...this.logins.values()].map(async ({ pending }) => (await pending).grant)
      await Promise.allSettled([this.tail, ...this.checks.values(), ...this.renewals.values(), ...logins])
    }, 'plugin-compat.dispose')
    ctx.on('agent/created', async ({ agent, source, signal }) => {
      if (!existsSync(this.path)) return
      const doc = await this.renewLogins(await this.read())
      if (doc.hooks && !doc.hooks.paused) await mountManualHooks(agent, doc.hooks.commands, source, signal)
      if (doc.global.length || Object.keys(doc.workspaces).length) {
        const plugins = await this.resolvePlugins(doc, agent.session.header.cwd)
        await mountManagedPlugins(agent, plugins, signal, new Map(doc.global.map(plugin => [plugin.id, plugin.items])), source)
      }
      if (doc.servers?.length) await mountServers(agent, doc.servers, signal)
    })
  }
  /** Read the effective managed plugin snapshot for one scope.
   * @param scope - global or workspace document plane.
   * @param resolver - workspace identity resolver.
   * @returns authoritative snapshot and revision.
   */
  async list(scope: ManagedPluginScope, resolver: WorkspacePathResolver): Promise<ManagedPluginSnapshot> {
    this.assertOpen()
    return await this.snapshot(await this.read(), scope, resolver)
  }
  /** Resolve enabled records for a session cwd without reading repository configuration.
   * @param cwd - session working directory, when available.
   * @returns validated enabled plugin records for agent setup.
   */
  async resolveForWorkspace(cwd: string | undefined): Promise<readonly ResolvedManagedPlugin[]> {
    this.assertOpen()
    return this.resolvePlugins(await this.read(), cwd)
  }

  private async resolvePlugins(doc: Document, cwd: string | undefined): Promise<readonly ResolvedManagedPlugin[]> {
    let local: StoredWorkspace = { plugins: [], overrides: {} }
    if (cwd !== undefined && Object.keys(doc.workspaces).length > 0) {
      const canonical = await realpath(cwd).catch(() => undefined)
      if (canonical !== undefined) local = doc.workspaces[canonical] ?? local
    }
    const candidates = [...doc.global, ...local.plugins]
    if (!candidates.length) return []
    const { scanPluginRoot } = await import('./manifest.ts')
    return candidates.flatMap((value) => {
      const applied = view(value, local.overrides[value.id])
      if (!applied.enabled) return []
      const waiting = new Set(value.items.filter(item => item.mcp && missingInputs(item.mcp).length > 0).map(item => item.id))
      const enabledItems = applied.items.filter(item =>
        item.enabled && !waiting.has(item.id) && !(doc.hooks?.paused && item.kind === 'hook'))
      if (enabledItems.length === 0) return []
      const dataDir = this.dataDir(value.id)
      const inventory = scanPluginRoot({
        root: value.path,
        dialect: value.origin,
        pluginDataDir: dataDir,
        ...(cwd === undefined ? {} : { projectDir: cwd }),
        ...this.scanBounds,
      })
      if (!unchanged(value, inventory)) {
        throw new Error(`plugin compatibility activation refused: ${value.name} changed or is invalid; reimport it before activation`)
      }
      const enabledItemIds = new Set(enabledItems.map(item => item.id))
      if (enabledItems.some(item => item.kind === 'mcp' || item.kind === 'lsp' || item.kind === 'hook')) {
        mkdirSync(dataDir, { recursive: true, mode: 0o700 })
      }
      return [{ pluginId: applied.id, root: value.path, dataDir, inventory, enabled: applied.enabled, enabledItemIds }]
    })
  }
  /**
   * Read or change the global integrations selected in Plugins.
   * @param request - user action with the last observed revision on every write.
   * @returns the committed global settings without environment or header values.
   */
  async integrations(request: IntegrationRequest): Promise<IntegrationSettings> {
    this.assertOpen()
    if (request.action === 'test') {
      const key = JSON.stringify([request.revision, request.serverName])
      const existing = this.checks.get(key)
      if (existing) return existing
      const check = this.checkServer(request.revision, request.serverName).finally(() => { this.checks.delete(key) })
      this.checks.set(key, check)
      return check
    }
    const scope = { kind: 'global' } as const
    const resolver = () => undefined
    let authorizationUrl: string | undefined
    const apply = async (): Promise<ManagedPluginSnapshot> => {
      switch (request.action) {
        case 'list': return this.list(scope, resolver)
        case 'repository':
        case 'install': {
          const { repositoryName, discover, materialize } = await import('./repositories.ts')
          const repo = repositoryName(request.repo)
          const signal = AbortSignal.any([this.lifetime.signal, this.revisionChanged.signal,
            AbortSignal.timeout(this.limits.repositoryTimeoutMs ?? 60_000)])
          const doc = await this.read()
          if (doc.revision !== request.revision) throw new Error('Repository settings changed. Refresh and retry.')
          const catalog = doc.repositories ?? initialCatalog()
          const existing = catalog.find(item => item.repo === repo)
          if (request.action === 'install') {
            const plugin = existing?.plugins.find(item => item.name === request.name)
            if (!existing || !plugin) throw new Error('Unknown marketplace plugin.')
            const root = await materialize(this.installations, repo, plugin.path, this.limits, signal)
            return this.installFrom(root, existing.origin, request.revision, (_inventory, name) => {
              if (name !== plugin.name) throw new Error('This plugin has no compatible components or its manifest is invalid.')
            })
          }
          if (request.operation === 'add' && existing) throw new Error('This repository is already listed.')
          if (request.operation !== 'add' && !existing) throw new Error('Unknown repository.')
          const next = request.operation === 'remove' ? undefined : await discover(repo, this.limits, signal)
          return (await this.mutate(scope, request.revision, resolver, (doc) => {
            doc.repositories = [...catalog.filter(item => item !== existing), ...next ? [next] : []]
              .map(item => ({ ...item, plugins: [...item.plugins] }))
          })).snapshot
        }
        case 'add': {
          if ((await this.read()).revision !== request.revision) throw new Error('Plugin settings changed. Refresh and retry.')
          const root = await this.fetchListed(request.source, request.name, this.installations)
          const { reviewedFingerprint } = await import('./contents.ts')
          return this.installFrom(root, request.source, request.revision, (inventory) => {
            if (reviewedFingerprint(inventory) !== request.fingerprint) throw new Error('This plugin changed after you opened it. Review it again before installing.')
          })
        }
        case 'authorize':
        case 'finish': {
          const key = JSON.stringify([request.revision, request.serverName])
          if (request.action === 'authorize') {
            const doc = await this.read()
            const entry = serverEntries(doc).find(row => row.server.serverName === request.serverName)
            if (!entry || doc.revision !== request.revision || entry.server.transport !== 'streamable-http') {
              throw new Error('Refresh the server settings before signing in.')
            }
            const signal = AbortSignal.any([this.lifetime.signal, this.revisionChanged.signal,
              AbortSignal.timeout(this.limits.oauthTimeoutMs ?? 300_000)])
            const { signIn } = await import('./oauth.ts')
            const declared = entry.signIn
            const own = request.clientId
              ? { client_id: request.clientId, ...request.clientSecret && { client_secret: request.clientSecret } }
              : entry.login?.own && entry.login.client
            if (!own && declared?.ownClient) throw new Error('Enter the client ID of an OAuth client you registered with this provider.')
            const login = this.logins.get(key) ?? { own: Boolean(own), pending: signIn(endpoint(entry), signal, {
              client: own || (declared?.clientId ? { client_id: declared.clientId } : undefined),
              scopes: declared?.scopes, resource: declared?.resource,
              callback: callbackAddress(doc, entry), metadataUrl: this.metadata.get(key),
            }) }
            this.logins.set(key, login)
            try {
              authorizationUrl = (await login.pending).url
              signal.addEventListener('abort', () => { this.logins.delete(key) }, { once: true })
            } catch (error) {
              this.logins.delete(key)
              throw error
            }
            return this.list(scope, resolver)
          }
          const login = this.logins.get(key)
          if (!login) throw new Error('Start sign-in again.')
          let grant: Grant
          try { grant = await (await login.pending).grant }
          catch (_error) { throw new Error('Sign-in was cancelled or expired. Try again.') }
          finally { this.logins.delete(key) }
          return (await this.mutate(scope, request.revision, resolver, (doc) => {
            const entry = serverEntries(doc).find(row => row.server.serverName === request.serverName)
            if (!entry || entry.server.transport !== 'streamable-http') throw new Error('Unknown MCP server')
            const updated = signedIn(entry, grant, login.own)
            const linked = linkedServer(doc, request.serverName)
            saveEntry(doc, entry.server.serverName, { ...updated, enabled: linked?.item.enabled ?? entry.enabled })
          })).snapshot
        }
        case 'import':
          if (!isAbsolute(request.path)) throw new Error('Choose an absolute plugin directory on the host')
          return (await this.importLocal(scope, request.path, request.revision, resolver)).snapshot
        case 'rescan': {
          const { inspectLocalPlugin } = await import('./manifest.ts')
          return (await this.mutate(scope, request.revision, resolver, (doc, plane) => {
            const current = plane.find(entry => entry.id === request.id)
            if (!current) throw new Error('Unknown local plugin')
            const scanned = inspectLocalPlugin(current.path, { ...this.scanBounds, dialect: current.origin })
            if (!scanned.valid || scanned.id !== current.identity || scanned.root !== current.path) {
              throw new Error('The plugin is invalid or its identity changed. Check the manifest before importing it again.')
            }
            const next = record(scanned)
            if (unchanged(current, scanned)) {
              // The files are the reviewed ones, but this version of fi may support more of them.
              const known = new Set(current.items.map(item => item.id))
              const added = next.items.filter(item => !known.has(item.id)
                && (item.kind === 'skill' || item.kind === 'prompt' || item.kind === 'agent' || item.kind === 'lsp'))
              if (added.length === 0) return false
              current.items.push(...added.map(item => ({ ...item, enabled: false })))
              current.documentsFingerprint = next.documentsFingerprint
              current.languageServersFingerprint = next.languageServersFingerprint
              current.diagnostics = next.diagnostics
              return
            }
            // Keep the data directory, but no component inherits approval for new bytes.
            current.fingerprint = next.fingerprint
            current.documentsFingerprint = next.documentsFingerprint
            current.languageServersFingerprint = next.languageServersFingerprint
            current.items = next.items.map(item => ({ ...item, enabled: false }))
            current.diagnostics = next.diagnostics
            for (const workspace of Object.values(doc.workspaces)) {
              const override = workspace.overrides[current.id]
              if (override?.enabled === undefined) Reflect.deleteProperty(workspace.overrides, current.id)
              else workspace.overrides[current.id] = { enabled: override.enabled }
            }
          })).snapshot
        }
        case 'remove': return (await this.remove(scope, request.id, request.revision, resolver)).snapshot
        case 'enable': return (await this.setEnabled(scope, request.target, request.enabled, request.revision, resolver)).snapshot
        case 'hook': {
          const { updateHooks } = await import('./document.ts')
          return (await this.mutate(scope, request.revision, resolver, (doc) => { updateHooks(doc, request.change) })).snapshot
        }
        case 'server': {
          const { clearItemOverrides, updateServers } = await import('./document.ts')
          return (await this.mutate(scope, request.revision, resolver, (doc) => {
            const change = request.change
            const name = change.action === 'save' ? change.server.serverName : change.serverName
            const linked = linkedServer(doc, name)
            if (!linked) {
              doc.servers = updateServers(doc.servers ?? [], change)
              return
            }
            const entry = linked.item.mcp
            if (!entry) throw new Error('Missing plugin server')
            const [next] = updateServers([{ ...entry, enabled: linked.item.enabled }], change)
            if (next) saveEntry(doc, name, next)
            else linked.plugin.items = linked.plugin.items.filter(item => item !== linked.item)
            if (!next || change.action === 'save') {
              clearItemOverrides(doc, linked.plugin.id, linked.item.id)
            }
          })).snapshot
        }
      }
    }
    const { revision, plugins, hooks, servers = [], repositories = initialCatalog() } = await apply()
    return { revision, plugins, servers, repositories, ...hooks && { hooks }, ...authorizationUrl && { authorizationUrl } }
  }

  /**
   * List one publisher's plugins for the directory.
   * @param source - publisher catalog.
   * @returns entries, their order and whether they come from an older copy.
   */
  async directory(source: DirectorySource): Promise<PluginDirectory> {
    return (await this.catalogs()).list(source)
  }

  /**
   * Fetch images for the directory entries a page displays.
   * @param source - publisher catalog.
   * @param names - displayed entry names.
   * @param signal - ends when the page stops displaying them.
   * @returns each image as it arrives. Entries without a usable image are omitted.
   */
  async *directoryImages(source: DirectorySource, names: readonly string[], signal: AbortSignal): AsyncIterable<DirectoryImage> {
    yield* (await this.catalogs()).images(source, names, signal)
  }

  /**
   * Describe what a plugin declares. Nothing runs, and a listed plugin's temporary copy is deleted afterwards.
   * @param target - installed plugin or directory entry.
   * @returns details, components and the reasons it cannot be installed.
   */
  async contents(target: PluginContentsTarget): Promise<PluginContents> {
    this.assertOpen()
    const [{ inspectLocalPlugin }, { describePlugin }] = await Promise.all([import('./manifest.ts'), import('./contents.ts')])
    const describe = async (inventory: PluginInventory) =>
      describePlugin(inventory, this.limits.directory.maxTextChars, await this.missingPrograms(inventory))
    if (target.kind === 'installed') {
      const plugin = (await this.read()).global.find(item => item.id === target.id)
      if (!plugin) throw new Error('Unknown local plugin')
      const inventory = inspectLocalPlugin(plugin.path, { ...this.scanBounds, dialect: plugin.origin })
      return { ...await describe(inventory), ...!reviewed(plugin, inventory) && { changed: true } }
    }
    const root = await this.fetchListed(target.source, target.name, join(this.path, '..', 'plugin-previews'))
    try { return await describe(inspectLocalPlugin(root, { ...this.scanBounds, dialect: target.source })) }
    finally { await rm(root, { recursive: true, force: true }) }
  }

  /** Look for each language server's program. Nothing is saved, because a person can install one at any time. */
  private async missingPrograms({ languageServers }: PluginInventory): Promise<ReadonlySet<string>> {
    const missing = await Promise.all(languageServers.map(async ({ id, declaration }) => {
      // A failed lookup, such as one over a lost remote connection, says nothing about the program.
      const path = await findProgram(this.ctx, declaration, this.lifetime.signal).catch(() => '')
      return path === undefined ? [id] : []
    }))
    return new Set(missing.flat())
  }

  /**
   * Observe running profile clients and sessions matching the reviewed manual settings.
   * @param revision - registry revision displayed by the caller.
   * @param signal - ends observation when the page closes.
   * @returns complete snapshots until the registry changes or the caller disconnects.
   */
  async *watchMcp(revision: number, signal: AbortSignal): AsyncIterable<readonly McpConnectionView[]> {
    this.assertOpen()
    const lifetime = AbortSignal.any([signal, this.lifetime.signal, this.revisionChanged.signal])
    const doc = await this.read()
    if (doc.revision !== revision) throw new Error('plugin compatibility update rejected: revision conflict')
    const { Config, watchMcpServers } = await import('@deepseek-ai/dsh-mcp-client')
    const manual = serverEntries(doc).filter(entry => entry.enabled)
      .map((entry) => {
        const { server, values, query } = resolveInputs(entry)
        return { ...manualConfig(server, values, Config, query), ...linkedServer(doc, server.serverName) && { failOnStartupError: true } }
      })
    yield* watchMcpServers(this.ctx, manual, lifetime)
  }

  private dataDir(id: string): string { return join(this.path, '..', 'plugin-data', id) }

  /**
   * Renew sign-ins that would end soon. A failed renewal keeps the old token, and the server then reports the
   * expired sign-in itself. The revision stays the same because nothing visible to a client changes.
   */
  private async renewLogins(doc: Document): Promise<Document> {
    const due = serverEntries(doc).filter(({ enabled, login }) =>
      enabled && login?.refreshToken !== undefined && login.expiresAt !== undefined && login.expiresAt - Date.now() < RENEW_BEFORE_MS)
    if (due.length === 0) return doc
    await Promise.all(due.map(async (entry) => {
      const name = entry.server.serverName
      const renewal = this.renewals.get(name) ?? this.renewLogin(entry).catch((error: unknown) => {
        this.ctx.logger.warn(`could not renew the sign-in for MCP server ${name}: ${String(error)}`)
      }).finally(() => { this.renewals.delete(name) })
      this.renewals.set(name, renewal)
      await renewal
    }))
    return this.read()
  }

  private async renewLogin(entry: StoredServer): Promise<void> {
    const { login } = entry
    if (!login?.refreshToken) return
    const { renew } = await import('./oauth.ts')
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(entry.server.toolCallTimeoutMs)])
    const grant = await renew(endpoint(entry), login.client, login.refreshToken, signal, entry.signIn?.resource)
    await this.locked(async () => {
      const latest = await this.read()
      const current = serverEntries(latest).find(row => row.server.serverName === entry.server.serverName)
      // Signing in again or disconnecting in the meantime wins.
      if (!current || current.login?.refreshToken !== login.refreshToken) return
      saveEntry(latest, entry.server.serverName, {
        ...signedIn(current, grant, login.own), enabled: linkedServer(latest, entry.server.serverName)?.item.enabled ?? current.enabled,
      })
      await this.save(latest)
    })
  }

  private get installations(): string { return join(this.path, '..', 'plugin-installations') }

  private async catalogs(): Promise<PluginDirectories> {
    this.assertOpen()
    this.directories ??= import('./directory.ts').then(({ PluginDirectories }) =>
      new PluginDirectories(this.limits, this.limits.directory, this.lifetime.signal))
    return this.directories
  }

  /** Download a listed plugin from the location the Host recorded, never from one the client names. */
  private async fetchListed(source: ManagedPluginOrigin, name: string, parent: string): Promise<string> {
    const { repo, path, ref } = await (await this.catalogs()).locate(source, name)
    const { materialize } = await import('./repositories.ts')
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.limits.repositoryTimeoutMs ?? 60_000)])
    return materialize(parent, repo, path, this.limits, signal, ref)
  }

  /** Register a downloaded plugin, or delete its directory when registration fails. */
  private async installFrom(
    root: string, dialect: ManagedPluginOrigin, revision: number, accept: (inventory: PluginInventory, name: string) => void,
  ): Promise<ManagedPluginSnapshot> {
    try {
      const { inspectLocalPlugin } = await import('./manifest.ts')
      return (await this.mutate({ kind: 'global' }, revision, () => undefined, (doc, plane) => {
        const inventory = inspectLocalPlugin(root, { ...this.scanBounds, dialect })
        const added = record(inventory)
        accept(inventory, added.name)
        if (!inventory.valid || !added.items.length) {
          throw new Error('This plugin has no compatible components or its manifest is invalid.')
        }
        insertPlugin(doc, plane, plane, added)
      })).snapshot
    } catch (error) {
      await rm(root, { recursive: true, force: true })
      throw error
    }
  }

  private async checkServer(revision: number, serverName: string): Promise<IntegrationSettings> {
    const lifetime = AbortSignal.any([this.lifetime.signal, this.revisionChanged.signal])
    const doc = await this.renewLogins(await this.read())
    if (doc.revision !== revision) throw new Error('plugin compatibility update rejected: revision conflict')
    const entry = serverEntries(doc).find(row => row.server.serverName === serverName)
    if (!entry) throw new Error('Unknown MCP server')
    const { Config, inspectMcpServer } = await import('@deepseek-ai/dsh-mcp-client')
    const link = linkedServer(doc, serverName)
    const resolved = resolveInputs(entry)
    let config = manualConfig(resolved.server, resolved.values, Config, resolved.query)
    if (link) {
      const { inspectLocalPlugin } = await import('./manifest.ts')
      const pluginDataDir = this.dataDir(link.plugin.id)
      const inventory = inspectLocalPlugin(link.plugin.path, { ...this.scanBounds, dialect: link.plugin.origin, pluginDataDir })
      const server = inventory.mcpServers.find(row => row.id === link.item.id)
      if (!unchanged(link.plugin, inventory) || !server) throw new Error('Review the changed plugin before testing its server.')
      await mkdir(pluginDataDir, { recursive: true, mode: 0o700 })
      config = pluginConfig(inventory, server, Config, link.item.mcp)
    }
    const challengeInfo: { oauth?: boolean } = {}
    const result = await inspectMcpServer(config, lifetime, (response) => {
      const challenge = response.headers.get('www-authenticate') ?? ''
      if (!/\bBearer\b/i.test(challenge)) return
      challengeInfo.oauth = true
      const metadata = /resource_metadata="([^"]+)"/i.exec(challenge)?.[1]
      if (metadata && URL.canParse(metadata) && !lifetime.aborted) {
        this.metadata.set(JSON.stringify([revision, serverName]), new URL(metadata))
      }
    })
    lifetime.throwIfAborted()
    const { plugins, servers = [], repositories = initialCatalog() } = this.snapshotFor(doc, { kind: 'global' }, { plugins: [], overrides: {} })
    const test = typeof result === 'string' ? { serverName, result } : { serverName, result: result.length, tools: result }
    return { revision, plugins, servers, repositories, test: { ...test, ...challengeInfo } }
  }

  /** Import one existing local plugin root after a bounded compatibility scan.
   * @param scope - global or workspace document plane.
   * @param path - existing local plugin directory.
   * @param revision - expected document revision.
   * @param resolver - workspace identity resolver.
   * @returns authoritative mutation snapshot.
   */
  async importLocal(
    scope: ManagedPluginScope,
    path: string,
    revision: number,
    resolver: WorkspacePathResolver,
  ): Promise<ManagedPluginMutation> {
    this.assertOpen()
    const { inspectLocalPlugin } = await import('./manifest.ts')
    return await this.mutate(scope, revision, resolver, (doc, plane, all) => {
      const scanned = inspectLocalPlugin(resolve(path), this.scanBounds)
      if (!scanned.valid) throw new Error('plugin compatibility import rejected: invalid manifest')
      const added = record(scanned)
      insertPlugin(doc, plane, all, added)
    })
  }
  /** Remove a managed association and any references owned by its scope.
   * @param scope - global or workspace document plane.
   * @param id - opaque managed plugin id.
   * @param revision - expected document revision.
   * @param resolver - workspace identity resolver.
   * @returns authoritative mutation snapshot.
   */
  async remove(
    scope: ManagedPluginScope,
    id: ManagedPluginId,
    revision: number,
    resolver: WorkspacePathResolver,
  ): Promise<ManagedPluginMutation> {
    this.assertOpen()
    return await this.mutate(scope, revision, resolver, (doc, plane, _all, local) => {
      const at = plane.findIndex(value => value.id === id)
      if (at < 0) throw new Error('plugin compatibility remove rejected: inherited plugin')
      plane.splice(at, 1)
      if (scope.kind === 'global') {
        for (const workspace of Object.values(doc.workspaces)) {
          Reflect.deleteProperty(workspace.overrides, id)
        }
      } else {
        Reflect.deleteProperty(local.overrides, id)
      }
    })
  }
  /** Set or clear a plugin or component enablement selection.
   * @param scope - global or workspace document plane.
   * @param target - plugin or component selection target.
   * @param enabled - selected state, or null to clear a workspace override.
   * @param revision - expected document revision.
   * @param resolver - workspace identity resolver.
   * @returns authoritative mutation snapshot.
   */
  async setEnabled(
    scope: ManagedPluginScope,
    target: ManagedPluginOverrideTarget,
    enabled: boolean | null,
    revision: number,
    resolver: WorkspacePathResolver,
  ): Promise<ManagedPluginMutation> {
    this.assertOpen()
    return await this.mutate(scope, revision, resolver, (_doc, plane, all, local) => {
      const current = (scope.kind === 'workspace' ? all : plane).find(value => value.id === target.pluginId)
      if (current === undefined) throw new Error('plugin compatibility update rejected: unknown plugin')
      const found = target.kind === 'plugin'
        ? undefined
        : current.items.find(value => value.id === target.itemId && value.kind === target.kind)
      if (target.kind !== 'plugin' && found === undefined) throw new Error('plugin compatibility update rejected: unknown item')
      if (enabled && found?.mcp && missingInputs(found.mcp).length > 0) {
        throw new Error(`Enter ${missingInputs(found.mcp).join(', ')} in the MCP server settings before turning this server on.`)
      }
      if (scope.kind === 'workspace') {
        const override = local.overrides[target.pluginId] ?? { items: {} }
        if (target.kind === 'plugin') {
          if (enabled === null) Reflect.deleteProperty(override, 'enabled')
          else override.enabled = enabled
        } else {
          const items = override.items ?? {}
          if (enabled === null) Reflect.deleteProperty(items, target.itemId)
          else items[target.itemId] = enabled
          override.items = items
        }
        if (override.enabled === undefined && Object.keys(override.items ?? {}).length === 0) {
          Reflect.deleteProperty(local.overrides, target.pluginId)
        }
        else local.overrides[target.pluginId] = override
        return
      }
      if (enabled === null) throw new Error('plugin compatibility reset rejected: global has no inherited value')
      if (found === undefined) current.enabled = enabled
      else found.enabled = enabled
    })
  }
  /** Clear a workspace-local selection so it uses the imported baseline value.
   * @param scope - workspace document plane.
   * @param target - plugin or component selection target.
   * @param revision - expected document revision.
   * @param resolver - workspace identity resolver.
   * @returns authoritative mutation snapshot.
   */
  async resetOverride(
    scope: Extract<ManagedPluginScope, { kind: 'workspace' }>,
    target: ManagedPluginOverrideTarget,
    revision: number,
    resolver: WorkspacePathResolver,
  ): Promise<ManagedPluginMutation> {
    this.assertOpen()
    return await this.setEnabled(scope, target, null, revision, resolver)
  }
  private async mutate(
    scope: ManagedPluginScope,
    revision: number,
    resolver: WorkspacePathResolver,
    op: (doc: Document, plane: StoredPlugin[], all: StoredPlugin[], local: StoredWorkspace) => void | false,
  ): Promise<ManagedPluginMutation> {
    let result!: ManagedPluginMutation
    await this.locked(async () => {
      const doc = await this.read()
      if (doc.revision !== revision) throw new Error('plugin compatibility update rejected: revision conflict')
      const local = await this.local(doc, scope, resolver)
      const plane = scope.kind === 'global' ? doc.global : local.plugins
      const changed = op(doc, plane, [...doc.global, ...local.plugins], local) !== false
      if (changed) {
        doc.revision++
        const { parseDocument } = await import('./document.ts')
        parseDocument(doc)
      }
      result = { snapshot: this.snapshotFor(doc, scope, local) }
      if (!changed) return
      await this.save(doc)
      this.metadata.clear()
      this.revisionChanged.abort()
      this.revisionChanged = new AbortController()
    })
    return result
  }

  /** Run one read-and-write step after every earlier one, alone across processes. */
  private async locked(step: () => Promise<void>): Promise<void> {
    // A failed prior step must not poison the queue; its own promise still rejects to its caller.
    const run = this.tail.catch(() => {}).then(async () => {
      this.assertOpen()
      await mkdir(join(this.path, '..'), { recursive: true, mode: 0o700 })
      await withFileLock(this.path, step)
    })
    this.tail = run
    await run
  }

  private async save(doc: Document): Promise<void> {
    await writeFileAtomic(this.path, JSON.stringify(doc, undefined, 2) + '\n', { mode: 0o600, dirMode: 0o700 })
  }

  private async local(doc: Document, scope: ManagedPluginScope, resolver: WorkspacePathResolver): Promise<StoredWorkspace> {
    if (scope.kind === 'global') return { plugins: [], overrides: {} }
    const path = await resolver(scope.workspaceId)
    if (path === undefined) throw new Error('plugin compatibility operation rejected: unknown workspace')
    const canonical = await realpath(path)
    return doc.workspaces[canonical] ??= { plugins: [], overrides: {} }
  }

  private async snapshot(doc: Document, scope: ManagedPluginScope, resolver: WorkspacePathResolver): Promise<ManagedPluginSnapshot> {
    const local = await this.local(doc, scope, resolver)
    return this.snapshotFor(doc, scope, local)
  }

  private snapshotFor(
    doc: Document,
    scope: ManagedPluginScope,
    local: StoredWorkspace,
  ): ManagedPluginSnapshot {
    const globals = doc.global.map(value => view(value, local.overrides[value.id], scope.kind === 'global'))
    const locals = scope.kind === 'global' ? [] : local.plugins.map(value => view(value, local.overrides[value.id], true))
    const servers = scope.kind === 'global' ? serverEntries(doc).map((entry) => {
      const { server, enabled, values, oauth, variables, inputs, login, signIn } = entry
      const linked = linkedServer(doc, server.serverName)
      const callback = callbackAddress(doc, entry)
      return {
        server, enabled, keys: Object.keys(values), ...oauth && { oauth },
        ...variables?.length && { variables: variables.map(item => ({ ...item, set: Boolean(inputs?.[item.name]) })) },
        ...oauth && signIn && { signIn: {
          needsClient: signIn.ownClient === true && !login?.own,
          ...callback && { callback }, ...signIn.scopes && { scopes: signIn.scopes },
        } },
        ...linked && { plugin: {
          id: linked.plugin.id as ManagedPluginId, name: linked.plugin.name, enabled: linked.plugin.enabled, item: linked.item.name,
        } },
      }
    }) : undefined
    const hooks = scope.kind === 'global' && doc.hooks && {
      paused: doc.hooks.paused,
      commands: doc.hooks.commands.map(row => ({ ...row, id: row.id as ManualHookId })),
    }
    return { scope, ...hooks && { hooks }, revision: doc.revision, activation: 'new-session-required', plugins: [...globals, ...locals], ...servers && { servers, repositories: doc.repositories ?? initialCatalog() } }
  }

  private async read(): Promise<Document> {
    if (!existsSync(this.path)) return { version: 1, revision: 0, global: [], workspaces: {} }
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(this.path, 'utf8'))
    } catch (error) {
      throw new Error('plugin compatibility state is invalid JSON', { cause: error })
    }
    const { parseDocument } = await import('./document.ts')
    const doc = parseDocument(raw)
    for (const { items } of doc.global) {
      for (const item of items) {
        if (!item.mcp?.fromManifest || item.mcp.variables) continue
        // Servers saved before fi asked for these values would send the placeholder itself.
        const { server, values, query = '' } = item.mcp
        const variables = references([
          ...server.transport === 'stdio' ? [server.command, ...server.args, server.cwd] : [server.url, query], ...Object.values(values),
        ])
        if (variables.length === 0) continue
        item.mcp.variables = variables
        item.enabled = false
      }
    }
    for (const plugin of doc.global) {
      if (!plugin.items.some(item => (item.kind === 'mcp' && !item.mcp) || (item.kind === 'hook' && !item.hook))) continue
      const { inspectLocalPlugin } = await import('./manifest.ts')
      const inventory = inspectLocalPlugin(plugin.path, { ...this.scanBounds, dialect: plugin.origin })
      if (!inventory.valid || inventory.fingerprint !== plugin.fingerprint) continue
      for (const item of plugin.items) {
        const hook = inventory.hooks.find(row => row.id === item.id)
        if (hook && !item.hook) item.hook = hookPreview(hook)
        const server = inventory.mcpServers.find(row => row.id === item.id)
        if (server && !item.mcp) item.mcp = pluginServer(inventory, server)
      }
    }
    return doc
  }

  private assertOpen(): void {
    if (this.lifetime.signal.aborted) throw new Error('plugin compatibility service is disposed')
  }
}

type StoredServer = NonNullable<Document['servers']>[number]

/** Whether the plugin is usable and every file it can activate is still the reviewed one. */
function unchanged(plugin: StoredPlugin, inventory: PluginInventory): boolean {
  return inventory.valid && reviewed(plugin, inventory)
}

/** Commands, agents and language server files count only once they have been reviewed. */
function reviewed(plugin: StoredPlugin, inventory: PluginInventory): boolean {
  return inventory.fingerprint === plugin.fingerprint
    && (plugin.documentsFingerprint === undefined || plugin.documentsFingerprint === inventory.documentsFingerprint)
    && (plugin.languageServersFingerprint === undefined || plugin.languageServersFingerprint === inventory.languageServersFingerprint)
}

/** Redirect address to register. Claude Code and Codex use different names for the same loopback interface. */
function callbackAddress(doc: Document, { server, signIn }: StoredServer): string | undefined {
  if (signIn?.callbackPort === undefined) return undefined
  const host = linkedServer(doc, server.serverName)?.plugin.origin === 'claude' ? 'localhost' : '127.0.0.1'
  return `http://${host}:${signIn.callbackPort}/callback`
}

/** Endpoint with the entered values filled in. */
function endpoint(entry: StoredServer): string {
  const { server, query } = resolveInputs(entry)
  if (server.transport !== 'streamable-http') throw new Error('Only a remote MCP server has a sign-in.')
  return server.url + (query ?? '')
}

function signedIn(entry: StoredServer, { accessToken, client, refreshToken, expiresAt }: Grant, own: boolean | undefined): StoredServer {
  const values = Object.fromEntries(Object.entries(entry.values).filter(([key]) => key.toLowerCase() !== 'authorization'))
  return {
    ...entry, values: { ...values, Authorization: 'Bearer ' + accessToken }, oauth: 'connected',
    login: { client, ...own && { own: true as const }, ...refreshToken && { refreshToken }, ...expiresAt && { expiresAt } },
  }
}

function linkedServer(doc: Document, name: string) {
  for (const plugin of doc.global) {
    const item = plugin.items.find(item => item.mcp?.server.serverName === name)
    if (item) return { plugin, item }
  }
  return undefined
}

function serverEntries(doc: Document): StoredServer[] {
  const linked = doc.global.flatMap(plugin => plugin.items.flatMap(item =>
    item.mcp ? [{ ...item.mcp, enabled: plugin.enabled && item.enabled }] : []))
  return [...doc.servers ?? [], ...linked]
}

function saveEntry(doc: Document, name: string, entry: StoredServer): void {
  const linked = linkedServer(doc, name)
  if (linked) {
    linked.item.mcp = entry
    linked.item.enabled = entry.enabled
  } else {
    doc.servers = (doc.servers ?? []).map(row => row.server.serverName === name ? entry : row)
  }
}

function insertPlugin(doc: Document, plane: StoredPlugin[], all: StoredPlugin[], added: StoredPlugin): void {
  const candidates = plane === doc.global ? [...all, ...Object.values(doc.workspaces).flatMap(workspace => workspace.plugins)] : all
  if (candidates.some(current => current.path === added.path || current.identity === added.identity)) {
    throw new Error('plugin compatibility import rejected: directory or plugin identity already associated')
  }
  if (added.items.some(item => doc.servers?.some(entry => entry.server.serverName === item.mcp?.server.serverName))) {
    throw new Error('MCP server name conflict')
  }
  plane.push(added)
}

/** Project a scanner-validated inventory; valid scans give every retained skill a name. */
function record(value: PluginInventory): StoredPlugin {
  const diagnostics = value.diagnostics.map(entry => ({
    code: entry.code.includes('hook') ? 'unsupported-hook' as const : 'unsupported-component' as const,
    message: entry.message,
  }))
  const manifestName = value.manifest?.name
  const name = typeof manifestName === 'string' && manifestName.length > 0 ? manifestName : basename(value.root) || 'plugin'
  const supported = new Set(
    value.capabilities
      .filter(capability => capability.status === 'supported')
      .map(capability => capability.id),
  )
  return {
    id: randomUUID(),
    identity: value.id,
    name,
    origin: value.dialect,
    path: value.root,
    fingerprint: value.fingerprint,
    ...value.documentsFingerprint !== undefined && { documentsFingerprint: value.documentsFingerprint },
    ...value.languageServersFingerprint !== undefined && { languageServersFingerprint: value.languageServersFingerprint },
    enabled: true,
    items: [
      ...value.skills
        .filter(skill => supported.has(skill.id))
        .map(skill => ({ id: skill.id, kind: 'skill' as const, name: skill.name as string, enabled: true, diagnostics: [] })),
      ...value.documents
        .filter(item => supported.has(item.id))
        .map(({ id, kind, name }) => ({ id, kind, name, enabled: true, diagnostics: [] })),
      ...value.mcpServers
        .filter(server => supported.has(server.id))
        .map(server => ({ id: server.id, kind: 'mcp' as const, mcp: pluginServer(value, server), name: server.name, enabled: false, diagnostics: [] })),
      ...value.languageServers.map(({ id, name }) => ({ id, kind: 'lsp' as const, name, enabled: false, diagnostics: [] })),
      ...value.hooks
        .filter(hook => supported.has(hook.id))
        .map(hook => ({ id: hook.id, kind: 'hook' as const, hook: hookPreview(hook), name: hook.event, enabled: false, diagnostics: [] })),
    ],
    diagnostics,
  }
}

function view(value: StoredPlugin, override?: StoredWorkspace['overrides'][string], removable = false): ManagedPlugin {
  return {
    id: value.id as ManagedPluginId,
    name: value.name,
    origin: value.origin,
    path: value.path,
    removable,
    enabled: override?.enabled ?? value.enabled,
    ...(override?.enabled === undefined ? {} : { override: override.enabled }),
    items: value.items.map(current => ({
      id: current.id as ManagedPluginItemId,
      kind: current.kind,
      ...current.hook && { hook: current.hook },
      name: current.name,
      enabled: override?.items?.[current.id] ?? current.enabled,
      ...(override?.items?.[current.id] === undefined ? {} : { override: override.items[current.id] }),
      diagnostics: current.diagnostics,
    })),
    diagnostics: value.diagnostics,
  }
}
export default PluginCompatService
