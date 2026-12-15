/** Scoped persistent compatibility-plugin registry. */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { mkdir, readFile, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import schema from '@deepseek-ai/schemastery'
import type { PluginInventory } from './manifest.ts'
import type { Document, StoredPlugin, StoredWorkspace } from './document.ts'
import type { IntegrationRequest, IntegrationSettings, McpConnectionView } from './types.ts'
import { manualConfig, mountServers, mountManagedPlugins } from './runtime.ts'
import type { ManagedPlugin, ManagedPluginId, ManagedPluginItemId, ManagedPluginMutation, ManagedPluginOverrideTarget, ManagedPluginScope, ManagedPluginSnapshot } from './types.ts'
export type * from './types.ts'
export { mountManagedPlugins } from './runtime.ts'

/** Resolve an opaque workspace id to its canonical filesystem path. */
export type WorkspacePathResolver = (workspaceId: WorkspaceId) => string | undefined | Promise<string | undefined>
/** Host configuration for the compatibility document and bounded scans. */
export interface Config {
  /** Directory containing the Host-owned compatibility document. */
  readonly home?: string
  /** Maximum number of source files read during one scan. */
  readonly maxFiles?: number
  /** Maximum bytes read from one source file. */
  readonly maxFileBytes?: number
  /** Maximum aggregate bytes read during one scan. */
  readonly maxTotalBytes?: number
  /** Maximum directory entries visited during one scan. */
  readonly maxEntries?: number
}
/** Cordis loader schema for compatibility management bounds. */
export const Config: schema<Config> = schema.object({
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
  private tail = Promise.resolve()
  private readonly lifetime = new AbortController()
  private revisionChanged = new AbortController()
  private readonly checks = new Map<string, Promise<IntegrationSettings>>()
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'pluginCompat')
    let parsed: Config
    try { parsed = Config(config) } catch (error) { throw new TypeError('plugin compatibility configuration is invalid', { cause: error }) }
    this.path = join(resolveDshHome(parsed.home), 'plugin-compat.json')
    this.scanBounds = {
      ...(parsed.maxFiles === undefined ? {} : { maxFiles: parsed.maxFiles }),
      ...(parsed.maxFileBytes === undefined ? {} : { maxFileBytes: parsed.maxFileBytes }),
      ...(parsed.maxTotalBytes === undefined ? {} : { maxTotalBytes: parsed.maxTotalBytes }),
      ...(parsed.maxEntries === undefined ? {} : { maxEntries: parsed.maxEntries }),
    }
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await Promise.allSettled([this.tail, ...this.checks.values()])
    }, 'plugin-compat.dispose')
    ctx.on('agent/created', async ({ agent, signal }) => {
      if (!existsSync(this.path)) return
      const doc = await this.read()
      if (doc.global.length || Object.keys(doc.workspaces).length) {
        const plugins = await this.resolvePlugins(doc, agent.session.header.cwd)
        await mountManagedPlugins(agent, plugins, signal)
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
      const enabledItems = applied.items.filter(item => item.enabled)
      if (enabledItems.length === 0) return []
      const dataDir = join(this.path, '..', 'plugin-data', value.id)
      const inventory = scanPluginRoot({
        root: value.path,
        dialect: value.origin,
        pluginDataDir: dataDir,
        ...(cwd === undefined ? {} : { projectDir: cwd }),
        ...this.scanBounds,
      })
      if (!inventory.valid || inventory.fingerprint !== value.fingerprint) {
        throw new Error(`plugin compatibility activation refused: ${value.name} changed or is invalid; reimport it before activation`)
      }
      const enabledItemIds = new Set(enabledItems.map(item => item.id))
      if (enabledItems.some(item => item.kind === 'mcp' || item.kind === 'hook')) {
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
    const apply = async (): Promise<ManagedPluginSnapshot> => {
      switch (request.action) {
        case 'list': return this.list(scope, resolver)
        case 'import':
          if (!isAbsolute(request.path)) throw new Error('Choose an absolute plugin directory on the host')
          return (await this.importLocal(scope, request.path, request.revision, resolver)).snapshot
        case 'rescan': {
          const { inspectLocalPlugin } = await import('./manifest.ts')
          return (await this.mutate(scope, request.revision, resolver, (doc, plane) => {
            const current = plane.find(entry => entry.id === request.id)
            if (!current) throw new Error('Unknown local plugin')
            const scanned = inspectLocalPlugin(current.path, this.scanBounds)
            if (!scanned.valid || scanned.id !== current.identity || scanned.root !== current.path) {
              throw new Error('The plugin is invalid or its identity changed. Check the manifest before importing it again.')
            }
            if (current.fingerprint === scanned.fingerprint) return false
            const next = record(scanned)
            // Keep the data directory, but no component inherits approval for new bytes.
            current.fingerprint = next.fingerprint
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
        case 'server': {
          const { updateServers } = await import('./document.ts')
          return (await this.mutate(scope, request.revision, resolver, (doc) => {
            doc.servers = updateServers(doc.servers ?? [], request.change)
          })).snapshot
        }
      }
    }
    const { revision, plugins, servers = [] } = await apply()
    return { revision, plugins, servers }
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
    const manual = (doc.servers ?? []).filter(entry => entry.enabled)
      .map(({ server, values }) => manualConfig(server, values, Config))
    yield* watchMcpServers(this.ctx, manual, lifetime)
  }

  private async checkServer(revision: number, serverName: string): Promise<IntegrationSettings> {
    const lifetime = AbortSignal.any([this.lifetime.signal, this.revisionChanged.signal])
    const doc = await this.read()
    if (doc.revision !== revision) throw new Error('plugin compatibility update rejected: revision conflict')
    const entry = doc.servers?.find(row => row.server.serverName === serverName)
    if (!entry) throw new Error('Unknown MCP server')
    const { Config, inspectMcpServer } = await import('@deepseek-ai/dsh-mcp-client')
    const result = await inspectMcpServer(manualConfig(entry.server, entry.values, Config), lifetime)
    lifetime.throwIfAborted()
    const { plugins, servers = [] } = this.snapshotFor(doc, { kind: 'global' }, { plugins: [], overrides: {} })
    const test = typeof result === 'string' ? { serverName, result } : { serverName, result: result.length, tools: result }
    return { revision, plugins, servers, test }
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
      const workspacePlugins = Object.values(doc.workspaces).flatMap(workspace => workspace.plugins)
      const duplicate = all.some(current => current.path === added.path || current.identity === added.identity)
        || (scope.kind === 'global' && workspacePlugins.some(current => current.path === added.path || current.identity === added.identity))
      if (duplicate) throw new Error('plugin compatibility import rejected: directory or plugin identity already associated')
      plane.push(added)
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
    // A failed prior mutation must not poison the queue; its own promise still rejects to its caller.
    const run = this.tail.catch(() => {}).then(async () => {
      this.assertOpen()
      await mkdir(join(this.path, '..'), { recursive: true, mode: 0o700 })
      await withFileLock(this.path, async () => {
        const doc = await this.read()
        if (doc.revision !== revision) throw new Error('plugin compatibility update rejected: revision conflict')
        const local = await this.local(doc, scope, resolver)
        const plane = scope.kind === 'global' ? doc.global : local.plugins
        const changed = op(doc, plane, [...doc.global, ...local.plugins], local) !== false
        if (changed) doc.revision++
        result = { snapshot: this.snapshotFor(doc, scope, local) }
        if (!changed) return
        await writeFileAtomic(this.path, JSON.stringify(doc, undefined, 2) + '\n', { mode: 0o600, dirMode: 0o700 })
        this.revisionChanged.abort()
        this.revisionChanged = new AbortController()
      })
    })
    this.tail = run
    await run
    return result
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
    const servers = scope.kind === 'global' ? doc.servers?.map(({ server, enabled, values }) => ({
      server, enabled, keys: Object.keys(values),
    })) : undefined
    return { scope, revision: doc.revision, activation: 'new-session-required', plugins: [...globals, ...locals], ...servers && { servers } }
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
    return parseDocument(raw)
  }

  private assertOpen(): void {
    if (this.lifetime.signal.aborted) throw new Error('plugin compatibility service is disposed')
  }
}

/** Project a scanner-validated inventory; valid scans give every retained skill a name. */
function record(value: PluginInventory): StoredPlugin {
  const diagnostics = value.diagnostics.map(entry => ({
    code: 'unsupported-component' as const,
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
    enabled: true,
    items: [
      ...value.skills
        .filter(skill => supported.has(skill.id))
        .map(skill => ({ id: skill.id, kind: 'skill' as const, name: skill.name as string, enabled: true, diagnostics: [] })),
      ...value.mcpServers
        .filter(server => supported.has(server.id))
        .map(server => ({ id: server.id, kind: 'mcp' as const, name: server.name, enabled: false, diagnostics: [] })),
      ...value.hooks
        .filter(hook => supported.has(hook.id))
        .map(hook => ({ id: hook.id, kind: 'hook' as const, name: hook.event, enabled: false, diagnostics: [] })),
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
      name: current.name,
      enabled: override?.items?.[current.id] ?? current.enabled,
      ...(override?.items?.[current.id] === undefined ? {} : { override: override.items[current.id] }),
      diagnostics: current.diagnostics,
    })),
    diagnostics: value.diagnostics,
  }
}
export default PluginCompatService
