/** Validate manual MCP settings at both the disk and user-input boundaries. */
import { isAbsolute } from 'node:path'
import z from 'zod'
import { missingInputs, references, resolveInputs, usableValues } from './server-manifest.ts'
import type { ManualServer, ServerChange } from './types.ts'

const text = z.string().refine(value => !value.includes('\0'))
const common = {
  serverName: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  toolLoading: z.enum(['on-demand', 'eager']),
  disabledTools: z.array(z.string().min(1)).optional(),
  toolCallTimeoutMs: z.int().min(1).max(2_147_483_647),
}
const settings = z.discriminatedUnion('transport', [
  z.strictObject({
    ...common, transport: z.literal('stdio'), command: text.refine(value => value.trim() !== ''),
    args: z.array(text), cwd: text.refine(value => value === '' || isAbsolute(value)),
  }),
  z.strictObject({
    ...common, transport: z.literal('streamable-http'),
    url: z.string().trim().refine((value) => {
      // The address is checked again once its values are entered.
      if (references([value]).length > 0) return !value.includes('?')
      if (!/^https?:/i.test(value) || !URL.canParse(value)) return false
      const url = new URL(value)
      return !url.username && !url.password && !url.hash && !url.search
    }),
  }),
])

/** Stored credentials are private to the host, including during reads and conflict reporting. */
export const storedServer = z.strictObject({
  query: z.string().regex(/^\?[^#\r\n]*$/).optional(),
  fromManifest: z.literal(true).optional(),
  oauth: z.enum(['available', 'connected']).optional(),
  /** Names the publisher leaves to the person. */
  variables: z.array(z.strictObject({ name: z.string().min(1), required: z.boolean() })).optional(),
  /** Entered values by variable name. */
  inputs: z.record(z.string(), text.refine(value => value !== '' && !/[\r\n]/.test(value))).optional(),
  signIn: z.strictObject({
    clientId: z.string().optional(), scopes: z.array(z.string()).optional(), callbackPort: z.int().optional(),
    resource: z.string().optional(), ownClient: z.literal(true).optional(),
  }).optional(),
  login: z.strictObject({
    client: z.strictObject({ client_id: z.string(), client_secret: z.string().optional(), issuer: z.string().optional() }),
    /** The person registered this client, so a later sign-in can reuse it. */
    own: z.literal(true).optional(),
    refreshToken: z.string().optional(),
    expiresAt: z.number().optional(),
  }).optional(),
  server: settings,
  enabled: z.boolean(),
  values: z.record(z.string(), text),
}).refine(({ server, values, variables }) => usableValues(server.transport, values)
  && (server.transport === 'stdio' || variables !== undefined || references([server.url]).length === 0))

/** Standalone server names must be unique within the registry. */
export const manualServers = z.array(storedServer).refine(entries =>
  new Set(entries.map(entry => entry.server.serverName)).size === entries.length)

type Stored = z.infer<typeof manualServers>

function sameTarget(a: ManualServer, b: ManualServer): boolean {
  return a.transport === 'stdio'
    ? b.transport === 'stdio' && a.command === b.command && a.cwd === b.cwd && JSON.stringify(a.args) === JSON.stringify(b.args)
    : b.transport === 'streamable-http' && a.url === b.url
}

/**
 * Refuse to turn on a server that would start with an unfilled value.
 * @param entry - saved server settings.
 */
export function requireInputs(entry: z.infer<typeof storedServer>): void {
  const missing = missingInputs(entry)
  if (missing.length > 0) throw new Error(`Enter ${missing.join(', ')} before turning this server on.`)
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
    const values = change.values ?? current?.values ?? {}
    // Text the person replaced may have held the only use of a variable.
    const used = new Set(references(parsed.data.transport === 'stdio'
      ? [parsed.data.command, ...parsed.data.args, parsed.data.cwd, ...Object.values(values)]
      : [parsed.data.url, current?.query ?? '', ...Object.values(values)]).map(item => item.name))
    const variables = current?.variables?.filter(item => used.has(item.name))
    const next = {
      server: { ...parsed.data, ...current?.server.disabledTools && { disabledTools: current.server.disabledTools } },
      enabled: false, values,
      ...variables?.length && { variables, ...current?.inputs && { inputs: current.inputs } },
      ...same && current.signIn && { signIn: current.signIn },
      ...same && current.login && { login: current.login },
      ...same && current.query && { query: current.query },
      ...same && current.oauth && { oauth: change.values ? 'available' : current.oauth },
    }
    const result = manualServers.safeParse(current ? servers.map(entry => entry === current ? next : entry) : [...servers, next])
    if (!result.success) throw new Error('Invalid MCP environment variables or HTTP headers')
    return result.data
  }
  if (!current) throw new Error('Unknown MCP server')
  if (change.action === 'delete') return servers.filter(entry => entry !== current)
  if (change.action === 'inputs') {
    const known = new Set(current.variables?.map(item => item.name))
    const inputs = { ...current.inputs, ...change.inputs }
    if (Object.keys(change.inputs).some(name => !known.has(name))) throw new Error('Unknown MCP server value')
    current.inputs = Object.fromEntries(Object.entries(inputs).filter(([, value]) => value !== ''))
    current.enabled = false
    if (!storedServer.safeParse(current).success) throw new Error('A value must be a single line of text')
    if (missingInputs(current).length === 0) resolveInputs(current)
    return servers
  }
  if (change.action === 'tool') {
    if (!change.tool) throw new Error('Missing MCP tool name')
    const disabled = new Set(current.server.disabledTools)
    if (change.enabled) disabled.delete(change.tool)
    else disabled.add(change.tool)
    current.server.disabledTools = [...disabled].sort()
  } else if (change.action === 'disconnect') {
    if (current.oauth !== 'connected') throw new Error('MCP server has no OAuth sign-in')
    delete current.values.Authorization
    delete current.login
    current.oauth = 'available'
    current.enabled = false
  } else {
    if (change.enabled) requireInputs(current)
    current.enabled = change.enabled
  }
  return servers
}
