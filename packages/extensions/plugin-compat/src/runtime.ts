/** Mount resolved Claude and Codex compatibility contributions on one agent. */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve as resolvePath } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, SessionStartSource } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-lsp'
import type {} from '@deepseek-ai/dsh-skill'
import { SubprocessExecutableNotFoundError } from '@deepseek-ai/dsh-subprocess'
import type { Config as McpClientConfigValue } from '@deepseek-ai/dsh-mcp-client'
import type { HookCommand, ManualHook, ManualServer, ManagedPluginItemId, ManagedPluginOrigin } from './types.ts'
import type { LanguageServerDeclaration } from './language-server-manifest.ts'
import type { PluginDocument, PluginHook, PluginInventory, PluginMcpServer, PluginSkill } from './manifest.ts'
import { MAX_TIMEOUT_MS, resolveInputs, splitQuery } from './server-manifest.ts'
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
      }, pluginConfig(plugin.inventory, server, Config, settings?.get(plugin.pluginId)?.find(item => item.id === server.id)?.mcp)), signal)
    }
    const hooks = plugin.inventory.hooks.filter(hook => selected(plugin, hook.id) && supported(plugin.inventory, hook.id))
    if (hooks.length > 0) await mountHooks(agent, plugin.inventory.dialect, hooks, source, signal, plugin)
  }
  await mountLanguageServers(agent, resolved, signal)
}

/**
 * Give the agent the `lsp` tool with the selected language servers behind it. A server starts with its first query.
 * One without its program is left out, because these plugins do not ship it and its absence must not stop the session.
 */
async function mountLanguageServers(
  agent: Agent, resolved: readonly ResolvedManagedPlugin[], signal: AbortSignal | undefined,
): Promise<void> {
  const chosen = resolved.flatMap(plugin => !plugin.enabled ? [] : plugin.inventory.languageServers
    .filter(server => selected(plugin, server.id) && supported(plugin.inventory, server.id)).map(server => ({ plugin, server })))
  if (chosen.length === 0) return
  const [{ default: Lsp }, provider, tool] = await Promise.all([
    import('@deepseek-ai/dsh-lsp'), import('@deepseek-ai/dsh-lsp-stdio'), import('@deepseek-ai/dsh-tool-lsp'),
  ])
  const inject = [...provider.inject, ...tool.inject].filter(service => service !== 'lsp')
  for (const { plugin, server } of chosen) requireServices(agent, plugin, 'language server', server.id, server.name, inject)
  const servers: Record<string, LanguageServerDeclaration> = {}
  const taken = new Set<string>()
  for (const { plugin, server: { name, declaration } } of chosen) {
    const problem = await findProgram(agent.ctx, declaration, signal)
      .then(path => path === undefined ? `${declaration.command} is not installed` : undefined, (error: unknown) => String(error))
    signal?.throwIfAborted()
    if (problem !== undefined) {
      agent.ctx.logger.warn(`language server "${name}" is not available in this session: ${problem}`)
      continue
    }
    const extensions = Object.entries(declaration.extensionToLanguage)
    const free = extensions.filter(([extension]) => !taken.has(extension))
    if (free.length < extensions.length) {
      const shared = extensions.flatMap(([extension]) => taken.has(extension) ? [extension] : []).join(', ')
      agent.ctx.logger.warn(`language server "${name}" does not handle ${shared} in this session because another one already does`)
    }
    if (free.length === 0) continue
    for (const [extension] of free) taken.add(extension)
    servers[`${plugin.pluginId}/${name}`] = { ...declaration, extensionToLanguage: Object.fromEntries(free) }
  }
  if (taken.size === 0) return
  // Servers join the profile's own ones when it has any. Otherwise the service exists for this agent alone.
  const shared = agent.ctx.get('lsp') !== undefined
  const ctx = shared ? agent.ctx : agent.ctx.isolate('lsp')
  if (!shared) await mountCancelable(ctx.plugin(Lsp), signal)
  await mountCancelable(ctx.plugin(provider, {
    servers: Object.fromEntries(Object.entries(servers).map(([id, { command, args, env, extensionToLanguage, ...server }]) => [id, {
      command, args: [...args], env: { ...env }, extensionToLanguage: { ...extensionToLanguage },
      ...server.initializationOptions !== undefined && { initializationOptions: server.initializationOptions },
      ...server.shutdownTimeoutMs !== undefined && { shutdownTimeoutMs: server.shutdownTimeoutMs },
    }])),
  }), signal)
  // A timed-out first query stops the server, so a slow one would never finish starting within the usual limit.
  const startup = Math.max(0, ...Object.values(servers).map(server => server.startupTimeoutMs ?? 0))
  await mountCancelable(ctx.plugin(tool, { timeoutMs: Math.min(tool.DEFAULT_LSP_TOOL_TIMEOUT_MS + startup, MAX_TIMEOUT_MS) }), signal)
}

/**
 * Find the program a language server runs, without starting it.
 * @param ctx - context of the session or the Host whose process service runs programs.
 * @param declaration - program and the variables its server receives.
 * @param signal - ends the lookup.
 * @returns the program's path, or undefined when it is not installed. Rejects when that cannot be determined.
 */
export async function findProgram(
  ctx: Context, declaration: LanguageServerDeclaration, signal?: AbortSignal,
): Promise<string | undefined> {
  const subprocess = ctx.get('subprocess')
  if (subprocess === undefined) throw new Error('no process service is loaded')
  try { return await subprocess.resolveExecutable(declaration.command, declaration.env, signal) } catch (error) {
    if (error instanceof SubprocessExecutableNotFoundError) return undefined
    throw error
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
  const documents = plugin.inventory.documents.filter(item => selected(plugin, item.id) && supported(plugin.inventory, item.id))
  if (skills.length + documents.length === 0) return
  for (const item of [...skills, ...documents]) {
    requireServices(agent, plugin, 'skill', item.id, item.name ?? item.id, skillInject)
  }
  await agent.ctx.plugin({
    name: `managed-skills-${token(plugin, 'skills')}`,
    inject: skillInject,
    async apply(ctx: Context) {
      for (const skill of skills) registerSkill(ctx, plugin, skill)
      if (documents.length === 0) return
      const taken = new Set((await ctx.skills.list({ cwd: agent.session.header.cwd, scope: agent })).map(skill => skill.name))
      for (const item of documents) registerDocument(ctx, plugin, item, taken)
    },
  }).await()
}

function registerSkill(ctx: Context, plugin: ResolvedManagedPlugin, skill: PluginSkill): void {
  ctx.skills.register({
    name: skillAlias(plugin, skill),
    description: skill.description ?? 'Imported compatibility plugin skill',
    source: plugin.inventory.dialect === 'claude' ? 'claude-plugin' : 'codex-plugin',
    content: expandDirectories(plugin, skillBody(skill)),
    ...skill.invocation && { invocation: skill.invocation },
    path: skill.path,
    resourceBase: { kind: 'directory', path: dirname(skill.path) },
    metadata: {
      dialect: plugin.inventory.dialect,
      managedPluginId: plugin.pluginId,
      originalName: skill.name ?? skill.id,
    },
  })
}

/**
 * Offer a command or an agent definition as a skill. Only a person can run a command. The name is
 * `<plugin>-<command>` unless another skill already has it, because the person types it.
 */
function registerDocument(ctx: Context, plugin: ResolvedManagedPlugin, item: PluginDocument, taken: Set<string>): void {
  const short = shortName(plugin, item.name)
  const name = taken.has(short) ? skillAlias(plugin, item) : short
  taken.add(name)
  const body = expandDirectories(plugin, item.body)
  ctx.skills.register({
    name,
    description: item.description ?? `${item.name} command from the ${pluginName(plugin)} plugin`,
    source: 'claude-plugin',
    content: item.kind === 'prompt' ? commandContent(body) : agentContent(body, item.tools),
    invocation: { modelInvocable: item.kind === 'agent', userInvocable: true },
    path: item.path,
    resourceBase: { kind: 'directory', path: plugin.root },
    metadata: { dialect: plugin.inventory.dialect, managedPluginId: plugin.pluginId, originalName: item.name },
  })
}

/** Explain the Claude Code notation the command uses. fi leaves it in place because the message holds the arguments. */
function commandContent(body: string): string {
  const notes = [
    ...(/\$(?:ARGUMENTS|\d)/.test(body)
      ? ['In this command, `$ARGUMENTS` is the text after the command name in the user\'s message, and `$1`, `$2` and so on are its words.'] : []),
    ...(/!`/.test(body)
      ? ['Shell commands written as !`command` have not been run. Run them yourself when you need their output.'] : []),
  ]
  return [...notes, body].join('\n\n')
}

function agentContent(body: string, tools: string | undefined): string {
  return [
    'These are the instructions of a specialized agent. When you can start a subagent, give it the task together with the complete '
    + 'instructions below, because it cannot see this conversation. Otherwise, follow them yourself.',
    ...tools === undefined ? [] : [`The agent is meant to use only these tools: ${tools}.`],
    `<agent_instructions>\n${body}\n</agent_instructions>`,
  ].join('\n\n')
}

/** Skill and command text refers to files that ship with the plugin. */
function expandDirectories(plugin: ResolvedManagedPlugin, text: string): string {
  return text.replaceAll('${CLAUDE_PLUGIN_ROOT}', plugin.root).replaceAll('${CLAUDE_PLUGIN_DATA}', plugin.dataDir)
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
  const { target, values, variables, oauth, timeoutMs, disabledTools } = server.declaration
  const common = {
    serverName: 'pc_' + identityToken(inventory.id, server.id), toolLoading: 'eager' as const, toolCallTimeoutMs: timeoutMs ?? 60_000,
    ...disabledTools && { disabledTools: [...disabledTools] },
  }
  const entry = {
    fromManifest: true as const, enabled: false, values: { ...values }, ...variables.length > 0 && { variables: [...variables] },
  }
  if (target.transport === 'stdio') {
    return {
      ...entry, server: {
        ...common, transport: 'stdio', command: target.command, args: [...target.args],
        cwd: target.cwd === undefined ? inventory.root : resolvePath(inventory.root, target.cwd),
      },
    }
  }
  const { url, search } = splitQuery(target.url)
  return {
    ...entry, ...search !== undefined && { query: search }, server: { ...common, transport: 'streamable-http', url },
    ...oauth && { oauth: 'available' as const, signIn: { ...oauth, scopes: oauth.scopes && [...oauth.scopes] } },
  }
}

/**
 * Combine a plugin's current declaration with what the person saved for it.
 * @param inventory - verified scan, with this session's directories filled in.
 * @param server - scanner-validated MCP declaration.
 * @param McpClientConfig - schema from the lazily imported client.
 * @param saved - stored settings, absent for a workspace plugin.
 * @returns resolved MCP client settings.
 */
export function pluginConfig(
  inventory: PluginInventory,
  server: PluginMcpServer,
  McpClientConfig: typeof McpClientConfigValue,
  saved: StoredPlugin['items'][number]['mcp'],
): McpClientConfigValue {
  // The fresh scan resolves project and data directory variables for this session.
  const entry = saved && !saved.fromManifest ? saved : { ...pluginServer(inventory, server), inputs: saved?.inputs }
  const { server: settings, values, query } = resolveInputs({
    ...entry,
    server: { ...entry.server, ...saved?.server.disabledTools && { disabledTools: saved.server.disabledTools } },
    values: saved?.oauth === 'connected' ? saved.values : entry.values,
  })
  return { ...manualConfig(settings, values, McpClientConfig, query), failOnStartupError: true }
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

function pluginName(plugin: ResolvedManagedPlugin): string {
  const declaredName = plugin.inventory.manifest?.name
  return normalizeSkillSegment(typeof declaredName === 'string' ? declaredName : basename(plugin.root))
}

function skillAlias(plugin: ResolvedManagedPlugin, item: { readonly id: string; readonly name?: string }): string {
  return `managed-${pluginName(plugin)}-${normalizeSkillSegment(item.name ?? item.id)}-${token(plugin, item.id).slice(0, 8)}`
}

/** A command named like its plugin needs no prefix. */
function shortName(plugin: ResolvedManagedPlugin, command: string): string {
  const [owner, own] = [pluginName(plugin), normalizeSkillSegment(command)]
  return own === owner || own.startsWith(owner + '-') ? own : `${owner}-${own}`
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
