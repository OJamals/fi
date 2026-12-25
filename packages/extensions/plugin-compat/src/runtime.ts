/** Mount resolved Claude and Codex compatibility contributions on one agent. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, SessionStartSource } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-skill'
import type { Config as McpClientConfigValue } from '@deepseek-ai/dsh-mcp-client'
import type { HookCommand, ManualHook, ManualServer, ManagedPluginItemId, ManagedPluginOrigin } from './types.ts'
import type { PluginHook, PluginInventory, PluginMcpServer, PluginSkill } from './manifest.ts'
import type { StoredPlugin } from './document.ts'
import type { ResolvedManagedPlugin } from './index.ts'

/** Services the scoped skill contribution requires from its prepared Agent. */
const skillInject = ['skills']

/**
 * Mount each enabled, scanner-supported contribution in `resolved` on `agent`.
 * Child plugin readiness is awaited so `agent/created` rejects before publication.
 * @param agent - prepared agent whose scoped context owns every contribution.
 * @param resolved - global and workspace-local plugins selected for this agent.
 * @param signal - creation-time cancellation. An MCP server's connection attempt has no
 *   natural completion deadline of its own, so it is the one mount awaited here that must
 *   react to it directly; a disposed-while-pending Fiber settles its own `await()`, and
 *   `throwIfAborted()` then reports the caller's exact reason instead of that settlement.
 * @param settings - host-only server credentials and overrides, keyed by plugin ID.
 * @param source - session lifecycle event that is already in progress.
 * @returns fulfillment after all selected child plugins have become ready.
 */
export async function mountManagedPlugins(
  agent: Agent,
  resolved: readonly ResolvedManagedPlugin[],
  signal?: AbortSignal,
  settings?: ReadonlyMap<string, StoredPlugin['items']>,
  source: SessionStartSource = 'startup',
): Promise<void> {
  for (const plugin of resolved) {
    if (!plugin.enabled) continue
    await mountSkills(agent, plugin)
    for (const server of plugin.inventory.mcpServers) {
      if (!selected(plugin, server.id) || !supported(plugin.inventory, server.id)) continue
      const { Config, inject: mcpClientInject, apply } = await import('@deepseek-ai/dsh-mcp-client')
      signal?.throwIfAborted()
      requireServices(agent, plugin, 'MCP server', server.id, server.name, mcpClientInject)
      await mountCancelable(agent.ctx.plugin({
        name: `managed-mcp-${token(plugin, server.id)}`,
        Config, inject: mcpClientInject, apply,
      }, mcpConfig(plugin, server, Config, settings?.get(plugin.pluginId)?.find(item => item.id === server.id)?.mcp)), signal)
    }
    const hooks = plugin.inventory.hooks.filter(hook => selected(plugin, hook.id) && supported(plugin.inventory, hook.id))
    if (hooks.length > 0) await mountHooks(agent, plugin.inventory.dialect, hooks, source, signal, plugin)
  }
}

/**
 * Resolve a manual entry identically for connection tests and live sessions.
 * @param server - approved public fields.
 * @param values - host-only environment or header values.
 * @param resolve - schema from the lazily imported client.
 * @param query - private query string from the plugin manifest.
 * @returns resolved MCP client settings.
 */
export function manualConfig(
  server: ManualServer,
  values: Record<string, string>,
  resolve: typeof McpClientConfigValue,
  query = '',
): McpClientConfigValue {
  const disabledTools = [...server.disabledTools ?? []]
  return resolve(server.transport === 'stdio'
    ? { ...server, disabledTools, args: [...server.args], env: values }
    : { ...server, url: server.url + query, disabledTools, headers: values })
}

/**
 * Activate independent manual servers in the new agent's scope. Each client owns its reconnect policy.
 * @param agent - prepared agent that owns the clients.
 * @param servers - validated host settings with explicit activation choices.
 * @param signal - cancels connections if session creation stops.
 * @returns completion of the initial connection attempts.
 */
export async function mountServers(
  agent: Agent,
  servers: readonly { server: ManualServer; enabled: boolean; values: Record<string, string> }[],
  signal?: AbortSignal,
): Promise<void> {
  const enabled = servers.filter(entry => entry.enabled)
  if (enabled.length === 0) return
  if (!agent.ctx.get('tools')) throw new Error('Manual MCP servers require the tools service')
  const { Config, inject, apply } = await import('@deepseek-ai/dsh-mcp-client')
  await Promise.all(enabled.map(async ({ server, values }) => {
    signal?.throwIfAborted()
    const config = manualConfig(server, values, Config)
    await mountCancelable(agent.ctx.plugin({
      name: `manual-mcp-${server.serverName}`,
      Config, inject, apply,
    }, config), signal)
  }))
}

/** A started Cordis Fiber, narrowed to the two operations {@link mountCancelable} needs. */
interface CancelableFiber {
  await(): Promise<unknown>
  dispose(): Promise<void>
}

/**
 * Await one child plugin's activation, disposing it as soon as `signal` aborts so a still-
 * connecting process is never left running past the creation it was rejected under.
 * @param fiber - the Fiber returned by mounting the child plugin.
 * @param signal - creation-time cancellation; omitted when the caller applies none.
 * @returns fulfillment once the fiber activates, before `signal` next aborts.
 * @throws `signal`'s abort reason once it has fired, in place of whatever error disposing
 *   mid-activation left the fiber's own `await()` settled with.
 */
async function mountCancelable(fiber: CancelableFiber, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) { await fiber.await(); return }
  signal.throwIfAborted()
  const onAbort = (): void => { void fiber.dispose() }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    await fiber.await()
    signal.throwIfAborted()
  } catch (error) {
    signal.throwIfAborted()
    throw error
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

async function mountSkills(agent: Agent, plugin: ResolvedManagedPlugin): Promise<void> {
  const skills = plugin.inventory.skills.filter(skill => selected(plugin, skill.id) && supported(plugin.inventory, skill.id))
  if (skills.length === 0) return
  for (const skill of skills) {
    requireServices(agent, plugin, 'skill', skill.id, skill.name ?? skill.id, skillInject)
  }
  await agent.ctx.plugin({
    name: `managed-skills-${token(plugin, 'skills')}`,
    inject: skillInject,
    apply(ctx: Context) {
      for (const skill of skills) registerSkill(ctx, plugin, skill)
    },
  }).await()
}

function registerSkill(ctx: Context, plugin: ResolvedManagedPlugin, skill: PluginSkill): void {
  ctx.skills.register({
    name: skillAlias(plugin, skill),
    description: skill.description ?? 'Imported compatibility plugin skill',
    source: plugin.inventory.dialect === 'claude' ? 'claude-plugin' : 'codex-plugin',
    content: skillBody(skill),
    path: skill.path,
    resourceBase: { kind: 'directory', path: dirname(skill.path) },
    metadata: {
      dialect: plugin.inventory.dialect,
      managedPluginId: plugin.pluginId,
      originalName: skill.name ?? skill.id,
    },
  })
}

type HookEntry = HookCommand & Pick<PluginHook, 'event' | 'id' | 'template'>

/**
 * Bind approved settings commands to the composing agent, grouped by protocol.
 * @param agent - owner of the new session.
 * @param commands - reviewed settings entries, including disabled rows.
 * @param source - creation or resume reason.
 * @param signal - creation cancellation.
 * @returns completion of startup hooks before the first model request.
 */
export async function mountManualHooks(
  agent: Agent,
  commands: readonly (ManualHook & { id: string; enabled: boolean })[],
  source: SessionStartSource,
  signal?: AbortSignal,
): Promise<void> {
  for (const dialect of ['claude', 'codex'] as const) {
    const hooks = commands.filter(row => row.enabled && row.dialect === dialect)
    if (hooks.length) await mountHooks(agent, dialect, hooks, source, signal)
  }
}

async function mountHooks(
  agent: Agent,
  dialect: ManagedPluginOrigin,
  hooks: readonly HookEntry[],
  source: SessionStartSource,
  signal: AbortSignal | undefined,
  plugin?: ResolvedManagedPlugin,
): Promise<void> {
  const bridge = dialect === 'claude'
    ? await import('@deepseek-ai/dsh-hooks-claude-code')
    : await import('@deepseek-ai/dsh-hooks-codex')
  const { inject } = bridge
  signal?.throwIfAborted()
  if (plugin) {
    for (const hook of hooks) requireServices(agent, plugin, 'hook', hook.id, hook.event, inject)
  } else if (inject.some(service => !agent.ctx.get(service))) {
    throw new Error('Hooks require the shell and session projection services.')
  }
  const id = plugin ? token(plugin, 'hooks') : 'manual-' + dialect
  let directory!: string
  await agent.ctx.effect(async function* () {
    directory = await mkdtemp(join(tmpdir(), `dsh-managed-hooks-${id}-`))
    yield async () => { await rm(directory, { recursive: true, force: true }) }
    await writeFile(join(directory, 'hooks.json'), JSON.stringify({ hooks: hookConfig(hooks) }), { encoding: 'utf8', mode: 0o600 })
  }, `managed-hooks-cleanup(${id})`)
  signal?.throwIfAborted()
  const configPath = join(directory, 'hooks.json')
  const env = plugin && {
    CLAUDE_PLUGIN_ROOT: plugin.root, CLAUDE_PLUGIN_DATA: plugin.dataDir,
    PLUGIN_ROOT: plugin.root, PLUGIN_DATA: plugin.dataDir,
  }
  await agent.ctx.plugin({
    name: `managed-${dialect}-hooks-${id}`,
    inject,
    async apply(ctx: Context) {
      await bridge.registerHooks(ctx, { configPath }, { agent, source, ...signal && { signal }, ...env && { env } })
    },
  }).await()
  signal?.throwIfAborted()
}

/**
 * Reject an enabled component before Cordis creates a child plugin that would
 * remain pending while it waits for an unavailable service.
 * @param agent - prepared Agent providing the scoped service lookup.
 * @param plugin - imported plugin that owns the selected component.
 * @param kind - human-readable selected component kind.
 * @param id - stable inventory item identifier.
 * @param name - scanner-provided component name for diagnostics.
 * @param inject - services declared by the native implementation.
 * @returns nothing when all declared services are available.
 * @throws when the Agent scope lacks a declared service.
 */
function requireServices(
  agent: Agent,
  plugin: ResolvedManagedPlugin,
  kind: string,
  id: string,
  name: string,
  inject: readonly string[],
): void {
  const missing = inject.filter(service => agent.ctx.get(service) === undefined)
  if (missing.length === 0) return
  throw new Error(
    `managed plugin "${plugin.pluginId}" ${kind} "${name}" (${id}) cannot activate: `
    + `missing required services ${missing.join(', ')}`,
  )
}

/**
 * Convert a scanned hook to the command shown before approval.
 * @param hook - scanned hook.
 * @returns the original command text with its matcher and timeout.
 */
export function hookPreview(hook: PluginHook): HookCommand {
  return {
    command: hook.template ?? hook.command,
    ...hook.matcher !== undefined && { matcher: hook.matcher },
    ...hook.timeoutSec !== undefined && { timeoutSec: hook.timeoutSec },
  }
}

/** Derive the editable server from a scanned declaration, preserving its scoped namespace.
 * @param inventory - verified plugin root and identity.
 * @param server - scanner-validated MCP declaration.
 * @returns private settings, with the server disabled until approved.
 */
export function pluginServer(inventory: PluginInventory, server: PluginMcpServer): NonNullable<StoredPlugin['items'][number]['mcp']> {
  const config = object(server.config)
  const common = {
    serverName: 'pc_' + identityToken(inventory.id, server.id), toolLoading: 'eager' as const, toolCallTimeoutMs: 60_000,
  }
  if (typeof config.command === 'string') {
    return {
      server: {
        ...common, transport: 'stdio', command: config.command, args: strings(config.args),
        cwd: typeof config.cwd === 'string' ? resolvePath(inventory.root, config.cwd) : inventory.root,
      },
      fromManifest: true, enabled: false, values: stringMap(config.env),
    }
  }
  if (typeof config.url !== 'string') throw new Error(`managed MCP server "${server.name}" has no supported transport`)
  const url = new URL(config.url)
  if (url.username || url.password || url.hash) throw new Error('Use headers for MCP credentials.')
  return {
    fromManifest: true, ...url.search && { query: url.search },
    server: { ...common, transport: 'streamable-http', url: config.url.replace(/\?.*$/, '') },
    enabled: false, values: stringMap(config.headers),
    ...config.oauth !== undefined || config.oauth_resource !== undefined ? { oauth: 'available' as const } : {},
  }
}

function mcpConfig(
  plugin: ResolvedManagedPlugin,
  server: PluginMcpServer,
  McpClientConfig: typeof McpClientConfigValue,
  saved: StoredPlugin['items'][number]['mcp'],
): McpClientConfigValue {
  // The fresh scan resolves project and data directory variables for this session.
  const entry = saved && !saved.fromManifest ? saved : pluginServer(plugin.inventory, server)
  const settings = { ...entry.server, ...saved?.server.disabledTools && { disabledTools: saved.server.disabledTools } }
  const values = saved?.oauth === 'connected' ? saved.values : entry.values
  return { ...manualConfig(settings, values, McpClientConfig, entry.query), failOnStartupError: true }
}

function hookConfig(hooks: readonly HookEntry[]): Record<string, unknown[]> {
  const result: Record<string, unknown[]> = {}
  for (const hook of hooks) {
    const group = {
      ...hook.matcher === undefined ? {} : { matcher: hook.matcher },
      hooks: [{
        type: 'command',
        command: hook.template ?? hook.command,
        ...hook.timeoutSec ? { timeout: hook.timeoutSec } : {},
      }],
    }
    ;(result[hook.event] ??= []).push(group)
  }
  return result
}

function selected(plugin: ResolvedManagedPlugin, id: string): boolean {
  return plugin.enabledItemIds.has(id as ManagedPluginItemId)
}

function supported(inventory: PluginInventory, id: string): boolean {
  return inventory.capabilities.some(capability => capability.id === id && capability.status === 'supported')
}

function token(plugin: ResolvedManagedPlugin, itemId: string): string {
  return identityToken(pluginIdentity(plugin), itemId)
}

function identityToken(identity: string, itemId: string): string {
  return createHash('sha256').update(`${identity}\0${itemId}`).digest('hex').slice(0, 20)
}

function skillAlias(plugin: ResolvedManagedPlugin, skill: PluginSkill): string {
  const declaredName = plugin.inventory.manifest?.name
  const pluginName = normalizeSkillSegment(typeof declaredName === 'string' ? declaredName : basename(plugin.root))
  const skillName = normalizeSkillSegment(skill.name ?? skill.id)
  return `managed-${pluginName}-${skillName}-${token(plugin, skill.id).slice(0, 8)}`
}

function pluginIdentity(plugin: ResolvedManagedPlugin): string {
  return plugin.inventory.id
}

function normalizeSkillSegment(value: string): string {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return normalized === '' ? 'plugin' : normalized
}

function skillBody(skill: PluginSkill): string {
  return skill.source.text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim()
}

function object(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('managed MCP configuration is invalid')
  return value as Readonly<Record<string, unknown>>
}

function strings(value: unknown): string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string') ? value : []
}

function stringMap(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}
