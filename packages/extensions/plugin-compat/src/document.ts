/** Load the persisted registry validators only when the host has integration settings. */
import { randomUUID } from 'node:crypto'
import z from 'zod'
import type { HookChange } from './types.ts'
import { manualServers, storedServer } from './servers.ts'

export { requireInputs, updateServers } from './servers.ts'

const diagnostic = z.object({
  code: z.enum(['unsupported-component', 'unsupported-hook', 'invalid-configuration', 'activation-failed']),
  message: z.string(),
}).strict()
const command = z.strictObject({
  command: z.string().refine(value => value.trim() !== '' && !value.includes('\0')),
  matcher: z.string().optional(),
  timeoutSec: z.number().nonnegative().optional(),
})
const manual = command.extend({
  dialect: z.enum(['claude', 'codex']),
  event: z.enum(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SubagentStart', 'SubagentStop']),
  timeoutSec: z.number().min(0.001).max(2_147_483.647).optional(),
})
const saved = manual.extend({ id: z.uuid(), enabled: z.boolean() })
function validHook(value: z.infer<typeof manual>): boolean {
  if (value.dialect === 'codex' && value.event.startsWith('Subagent')) return false
  if (!value.matcher) return true
  if (value.event === 'UserPromptSubmit' || value.event === 'Stop') return false
  if (value.matcher === '*') return true
  try { new RegExp(value.matcher) } catch (_error) { return false }
  return true
}
const hooks = z.strictObject({
  paused: z.boolean(),
  commands: z.array(saved.refine(validHook)).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
})

/**
 * Update only a reviewed command. New and edited commands require a separate enable action.
 * @param doc - registry protected by the revision check and writer lock.
 * @param change - settings action.
 */
export function updateHooks(doc: Document, change: HookChange): void {
  if (change.action === 'remove-imported') {
    const plugin = doc.global.find(row => row.id === change.pluginId)
    const item = plugin?.items.find(row => row.kind === 'hook' && row.id === change.itemId)
    if (!plugin || !item) throw new Error('Unknown plugin hook. Refresh and retry.')
    plugin.items = plugin.items.filter(row => row !== item)
    clearItemOverrides(doc, plugin.id, item.id)
    return
  }
  const settings = doc.hooks ??= { paused: false, commands: [] }
  if (change.action === 'pause') {
    settings.paused = change.paused
    return
  }
  const index = settings.commands.findIndex(row => row.id === change.id)
  if (index < 0 && (change.action !== 'save' || change.id !== undefined)) throw new Error('Unknown hook. Refresh and retry.')
  switch (change.action) {
    case 'save': {
      const result = manual.refine(validHook).safeParse(change.hook)
      if (!result.success) throw new Error('Check the hook event, command, matcher and timeout.')
      settings.commands[index < 0 ? settings.commands.length : index] = {
        ...result.data, id: change.id ?? randomUUID(), enabled: false,
      }
      return
    }
    case 'toggle': {
      const command = settings.commands[index]
      if (!command) throw new Error('Unknown hook. Refresh and retry.')
      command.enabled = change.enabled
      return
    }
    case 'delete': settings.commands.splice(index, 1); return
  }
}

/**
 * Clear workspace decisions for a removed or replaced global component.
 * @param doc - Locked registry.
 * @param pluginId - Parent global plugin.
 * @param itemId - Component whose approval no longer applies.
 */
export function clearItemOverrides(doc: Document, pluginId: string, itemId: string): void {
  for (const workspace of Object.values(doc.workspaces)) {
    const override = workspace.overrides[pluginId]
    if (!override?.items) continue
    Reflect.deleteProperty(override.items, itemId)
    if (override.enabled === undefined && !Object.keys(override.items).length) {
      Reflect.deleteProperty(workspace.overrides, pluginId)
    }
  }
}

const item = z.object({
  hook: command.optional(),
  mcp: storedServer.optional(),
  id: z.string().min(1),
  kind: z.enum(['skill', 'prompt', 'agent', 'mcp', 'lsp', 'hook']),
  name: z.string(),
  enabled: z.boolean(),
  diagnostics: z.array(diagnostic),
}).strict()
const plugin = z.object({
  id: z.uuid(),
  identity: z.string().min(1),
  name: z.string(),
  origin: z.enum(['claude', 'codex']),
  path: z.string(),
  fingerprint: z.string(),
  /** Digest of the reviewed commands and agents. Absent for plugins installed before fi could activate them. */
  documentsFingerprint: z.string().optional(),
  /** Digest of the reviewed language server files. Absent when there were none or fi could not use them yet. */
  languageServersFingerprint: z.string().optional(),
  enabled: z.boolean(),
  items: z.array(item),
  diagnostics: z.array(diagnostic),
}).strict()
const workspace = z.object({
  plugins: z.array(plugin),
  overrides: z.record(z.string(), z.object({
    enabled: z.boolean().optional(),
    items: z.record(z.string(), z.boolean()).optional(),
  }).strict()),
}).strict()
const documentSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().min(0),
  global: z.array(plugin),
  hooks: hooks.optional(),
  servers: manualServers.optional(),
  repositories: z.array(z.strictObject({
    repo: z.string(), origin: z.enum(['claude', 'codex']),
    plugins: z.array(z.strictObject({ name: z.string(), path: z.string(), description: z.string().optional() })),
  })).optional(),
  workspaces: z.record(z.string(), workspace),
}).strict()
/** One pinned plugin and its approved components. */
export type StoredPlugin = z.infer<typeof plugin>
/** Workspace imports and optional overrides for global plugins. */
export type StoredWorkspace = z.infer<typeof workspace>
/** Validated host settings with private server values. */
export type Document = z.infer<typeof documentSchema>

/**
 * Check syntax, unique identities and workspace references before applying disk settings.
 * @param raw - decoded settings file.
 * @returns the validated registry.
 */
export function parseDocument(raw: unknown): Document {
  const parsed = documentSchema.safeParse(raw)
  if (!parsed.success) throw new Error('plugin compatibility state has unsupported schema', { cause: parsed.error })
  const doc = parsed.data
  const pluginIds = new Set<string>()
  const globalIdentities = new Set<string>()
  const globalPaths = new Set<string>()
  validatePlugins(doc.global, pluginIds, globalIdentities, globalPaths)
  for (const [workspacePath, local] of Object.entries(doc.workspaces)) {
    const identities = new Set(globalIdentities)
    const paths = new Set(globalPaths)
    validatePlugins(local.plugins, pluginIds, identities, paths)
    const available = new Map(doc.global.map(value => [value.id, value]))
    for (const value of local.plugins) available.set(value.id, value)
    validateOverrides(local.overrides, available, workspacePath)
  }
  return doc
}

function validatePlugins(
  plugins: readonly StoredPlugin[],
  pluginIds: Set<string>,
  identities: Set<string>,
  paths: Set<string>,
): void {
  for (const value of plugins) {
    if (pluginIds.has(value.id)) throw new Error('plugin compatibility state has duplicate plugin id')
    pluginIds.add(value.id)
    if (identities.has(value.identity) || paths.has(value.path)) {
      throw new Error('plugin compatibility state has duplicate plugin source')
    }
    identities.add(value.identity)
    paths.add(value.path)
    const itemIds = new Set<string>()
    for (const entry of value.items) {
      if (itemIds.has(entry.id)) throw new Error('plugin compatibility state has duplicate plugin item id')
      itemIds.add(entry.id)
    }
  }
}

function validateOverrides(
  overrides: StoredWorkspace['overrides'],
  available: ReadonlyMap<string, StoredPlugin>,
  workspacePath: string,
): void {
  for (const [pluginId, override] of Object.entries(overrides)) {
    const value = available.get(pluginId)
    if (value === undefined) throw new Error(`plugin compatibility state has dangling override in workspace ${workspacePath}`)
    if (override.enabled === undefined && Object.keys(override.items ?? {}).length === 0) {
      throw new Error(`plugin compatibility state has empty override in workspace ${workspacePath}`)
    }
    for (const itemId of Object.keys(override.items ?? {})) {
      if (!value.items.some(item => item.id === itemId)) {
        throw new Error(`plugin compatibility state has dangling item override in workspace ${workspacePath}`)
      }
    }
  }
}
