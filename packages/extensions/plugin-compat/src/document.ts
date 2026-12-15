/** Load the persisted registry validators only when the host has integration settings. */
import z from 'zod'
import { manualServers } from './servers.ts'

export { updateServers } from './servers.ts'

const diagnostic = z.object({
  code: z.enum(['unsupported-component', 'unsupported-hook', 'invalid-configuration', 'activation-failed']),
  message: z.string(),
}).strict()
const item = z.object({
  id: z.string().min(1),
  kind: z.enum(['skill', 'mcp', 'hook']),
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
  servers: manualServers.optional(),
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
