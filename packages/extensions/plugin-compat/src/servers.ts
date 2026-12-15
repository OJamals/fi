/** Validate manual MCP settings at both the disk and user-input boundaries. */
import { isAbsolute } from 'node:path'
import { validateHeaderName, validateHeaderValue } from 'node:http'
import z from 'zod'
import type { ManualServer, ServerChange } from './types.ts'

const text = z.string().refine(value => !value.includes('\0'))
const common = {
  serverName: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  toolLoading: z.enum(['on-demand', 'eager']),
  toolCallTimeoutMs: z.int().min(1).max(2_147_483_647),
}
const settings = z.discriminatedUnion('transport', [
  z.strictObject({
    ...common, transport: z.literal('stdio'), command: text.refine(value => value.trim() !== ''),
    args: z.array(text), cwd: text.refine(value => value === '' || isAbsolute(value)),
  }),
  z.strictObject({
    ...common, transport: z.literal('streamable-http'),
    url: z.url({ protocol: /^https?$/ }).refine((value) => {
      if (!URL.canParse(value)) return false
      const url = new URL(value)
      return !url.username && !url.password && !url.hash && !url.search
    }),
  }),
])

/** Stored credentials are private to the host, including during reads and conflict reporting. */
export const manualServers = z.array(z.strictObject({
  server: settings,
  enabled: z.boolean(),
  values: z.record(z.string(), text),
}).refine(({ server, values }) => {
  for (const [key, value] of Object.entries(values)) {
    if (server.transport === 'stdio') {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) return false
    } else {
      if (/^(?:host|content-length|transfer-encoding|mcp-session-id|connection)$/i.test(key)) return false
      try {
        validateHeaderName(key)
        validateHeaderValue(key, value)
      } catch (_invalidHeader) {
        return false
      }
    }
  }
  return true
})).refine(entries => new Set(entries.map(entry => entry.server.serverName)).size === entries.length)

type Stored = z.infer<typeof manualServers>

function sameTarget(a: ManualServer, b: ManualServer): boolean {
  return a.transport === 'stdio'
    ? b.transport === 'stdio' && a.command === b.command && a.cwd === b.cwd && JSON.stringify(a.args) === JSON.stringify(b.args)
    : b.transport === 'streamable-http' && a.url === b.url
}

/**
 * Change a single entry. Changing the launch target requires fresh credentials and consent.
 * @param servers - validated entries inside the registry write lock.
 * @param change - proposed settings or state change.
 * @returns the validated replacement list.
 */
export function updateServers(servers: Stored, change: ServerChange): Stored {
  const name = change.action === 'save' ? change.server.serverName : change.serverName
  const current = servers.find(entry => entry.server.serverName === name)
  if (change.action === 'save') {
    if (change.replace !== Boolean(current)) throw new Error('MCP server name conflict')
    const parsed = settings.safeParse(change.server)
    if (!parsed.success) throw new Error('Invalid MCP server settings')
    const same = current && sameTarget(current.server, parsed.data)
    if (current && !same && Object.keys(current.values).length && !change.values) throw new Error('Replace credentials for the new MCP target')
    const next = { server: parsed.data, enabled: false, values: change.values ?? current?.values ?? {} }
    const result = manualServers.safeParse(current ? servers.map(entry => entry === current ? next : entry) : [...servers, next])
    if (!result.success) throw new Error('Invalid MCP environment variables or HTTP headers')
    return result.data
  }
  if (!current) throw new Error('Unknown MCP server')
  if (change.action === 'delete') return servers.filter(entry => entry !== current)
  current.enabled = change.enabled
  return servers
}
