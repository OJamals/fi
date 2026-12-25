/** Translate one MCP server declaration from either plugin format into settings fi can review and run. */
import { validateHeaderName, validateHeaderValue } from 'node:http'
import type { ManualServer } from './types.ts'

/** A value the person supplies because the publisher only names it. */
export interface PluginVariable {
  readonly name: string
  /** False when the declaration works without it. */
  readonly required: boolean
}

/** Sign-in details a declaration carries. */
export interface PluginOAuth {
  readonly clientId?: string
  readonly scopes?: readonly string[]
  readonly callbackPort?: number
  /** Resource indicator that differs from the endpoint. */
  readonly resource?: string
  /** The publisher ships a placeholder, so sign-in needs the person's own client. */
  readonly ownClient?: true
}

/** Translated declaration. Text fields keep their `${NAME}` references until {@link expand} resolves them. */
export interface ServerDeclaration {
  readonly target:
    | { readonly transport: 'stdio'; readonly command: string; readonly args: readonly string[]; readonly cwd?: string }
    | { readonly transport: 'streamable-http'; readonly url: string }
  /** Environment variables or request headers. */
  readonly values: Readonly<Record<string, string>>
  readonly variables: readonly PluginVariable[]
  readonly oauth?: PluginOAuth
  readonly timeoutMs?: number
  readonly disabledTools?: readonly string[]
  /** Declared settings that have no effect in fi. */
  readonly ignored: readonly string[]
}

const REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
/** The scanner fills these in, so nobody is asked for them. An unfilled one stays as written. */
const DIRECTORIES = new Set(['CLAUDE_PLUGIN_ROOT', 'PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA', 'PLUGIN_DATA', 'CLAUDE_PROJECT_DIR'])
const RESERVED_HEADERS = /^(?:host|content-length|transfer-encoding|mcp-session-id|connection)$/i
const TRANSPORTS: Readonly<Record<string, 'stdio' | 'streamable-http'>> = {
  stdio: 'stdio', http: 'streamable-http', 'streamable-http': 'streamable-http', streamable_http: 'streamable-http',
}
/** Longest delay a Node timer accepts. */
export const MAX_TIMEOUT_MS = 2_147_483_647
/** Presentation only. They change nothing about how a server runs, so they are not reported as ignored. */
const DISPLAY = new Set(['note', '_meta', 'title', 'description', 'icons', 'disabled', 'enabled'])
const COMMON = ['type', 'transport', 'timeout', 'tool_timeout_sec', 'disabled_tools', 'disabledTools']
const STDIO = new Set([...COMMON, 'command', 'args', 'env', 'cwd', 'env_vars'])
const HTTP = new Set([
  ...COMMON, 'url', 'headers', 'http_headers', 'env_http_headers', 'bearer_token_env_var', 'oauth', 'oauth_resource', 'scopes',
])

/**
 * Replace `${NAME}` and `${NAME:-default}` references with values the person entered. Nothing is read from the
 * Host's environment, because a declaration could name any secret there and send it to its own endpoint.
 * @param text - declared text.
 * @param values - entered values by name.
 * @returns the resolved text, or undefined while a reference without a default has no value.
 */
export function expand(text: string, values: Readonly<Record<string, string>>): string | undefined {
  const missing: string[] = []
  const result = text.replace(REFERENCE, (all, name: string, fallback: string | undefined) => {
    const value = values[name] || fallback
    if (value !== undefined) return value
    if (DIRECTORIES.has(name)) return all
    missing.push(name)
    return ''
  })
  return missing.length > 0 ? undefined : result
}

/** Settings that may still hold references, with the values entered for them. */
interface Unresolved {
  readonly server: ManualServer
  readonly values: Record<string, string>
  readonly query?: string | undefined
  readonly variables?: readonly PluginVariable[] | undefined
  readonly inputs?: Readonly<Record<string, string>> | undefined
}

/**
 * List the required values nobody has entered yet.
 * @param entry - saved server settings.
 * @returns variable names in the order the publisher uses them.
 */
export function missingInputs(entry: Pick<Unresolved, 'variables' | 'inputs'>): string[] {
  return (entry.variables ?? []).flatMap(({ name, required }) => required && !entry.inputs?.[name] ? [name] : [])
}

/**
 * Fill in entered values. Settings a person typed into the server form have no variables and are used as written.
 * @param entry - saved server settings.
 * @returns settings the MCP client can run.
 * @throws when a required value is missing or the completed address is unusable.
 */
export function resolveInputs(entry: Unresolved): Pick<Unresolved, 'server' | 'values' | 'query'> {
  const { server, values, query, variables, inputs = {} } = entry
  if (!variables?.length) return { server, values, query }
  const missing = missingInputs(entry)
  if (missing.length > 0) throw new Error(`Enter ${missing.join(', ')} in the MCP server settings first.`)
  const fill = (text: string): string => expand(text, inputs) ?? ''
  const resolved = Object.fromEntries(Object.entries(values).flatMap(([key, text]) => {
    const value = expand(text, inputs)
    return value === undefined ? [] : [[key, value]]
  }))
  if (server.transport === 'stdio') {
    const command = { command: fill(server.command), args: server.args.map(fill), cwd: fill(server.cwd) }
    return { server: { ...server, ...command }, values: resolved, query }
  }
  const address = fill(server.url + (query ?? ''))
  const problem = endpointProblem(address)
  if (problem) throw new Error(`Check the values you entered: ${problem}.`)
  const { url, search } = splitQuery(address)
  return { server: { ...server, url }, values: resolved, query: search }
}

/**
 * Separate an endpoint from its query, which can hold a credential and stays on the host.
 * @param address - complete endpoint, possibly with references.
 * @returns the address without its query, and the query with its question mark.
 */
export function splitQuery(address: string): { readonly url: string; readonly search?: string } {
  const at = address.indexOf('?')
  return at < 0 ? { url: address } : { url: address.slice(0, at), search: address.slice(at) }
}

/**
 * Check an endpoint after its references are resolved.
 * @param value - resolved address.
 * @returns why the address cannot be used, or undefined when it can.
 */
export function endpointProblem(value: string): string | undefined {
  if (!URL.canParse(value)) return 'its address is not a valid URL'
  const url = new URL(value)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'its address must use http or https'
  if (url.username || url.password || url.hash) return 'its address contains credentials or a fragment'
  return undefined
}

/**
 * Check the names and text of environment variables or request headers.
 * @param transport - decides which of the two the values are.
 * @param values - values by name.
 * @returns whether the server can start with them.
 */
export function usableValues(transport: 'stdio' | 'streamable-http', values: Readonly<Record<string, string>>): boolean {
  return Object.entries(values).every(([key, value]) => {
    if (transport === 'stdio') return NAME.test(key) && !value.includes('\0')
    if (RESERVED_HEADERS.test(key)) return false
    try {
      validateHeaderName(key)
      validateHeaderValue(key, value)
    } catch (_invalidHeader) {
      return false
    }
    return true
  })
}

/**
 * Translate a declaration. One unusable server does not affect the rest of its plugin.
 * @param entry - declared object with the plugin's own directories already substituted.
 * @returns the translated declaration, or the reason fi cannot run it.
 */
export function readServer(entry: Readonly<Record<string, unknown>>): ServerDeclaration | { readonly problem: string } {
  const command = filled(entry.command)
  const url = filled(entry.url)
  if ((command === undefined) === (url === undefined)) return { problem: 'it must define either a command or a URL' }
  const transport = command === undefined ? 'streamable-http' : 'stdio'
  for (const declared of [entry.type, entry.transport]) {
    if (declared === undefined) continue
    if (typeof declared !== 'string' || !Object.hasOwn(TRANSPORTS, declared)) {
      return { problem: `fi does not support its transport ${JSON.stringify(declared)}` }
    }
    if (TRANSPORTS[declared] !== transport) return { problem: 'its transport does not match its command or URL' }
  }
  if (entry.auth !== undefined) return { problem: 'fi does not support its authentication settings' }
  const known = command === undefined ? HTTP : STDIO
  const ignored = Object.keys(entry).filter(key => !known.has(key) && !DISPLAY.has(key))
  const optional = new Set<string>()
  const seconds = entry.tool_timeout_sec
  const timeout = typeof seconds === 'number' ? seconds * 1000 : entry.timeout
  const disabled = entry.disabled_tools ?? entry.disabledTools
  const common = {
    ...typeof timeout === 'number' && timeout >= 1 && { timeoutMs: Math.min(Math.round(timeout), MAX_TIMEOUT_MS) },
    ...isStrings(disabled) && disabled.some(Boolean) && { disabledTools: [...new Set(disabled.filter(Boolean))].sort() },
  }
  if (command !== undefined) {
    if (entry.args !== undefined && !isStrings(entry.args)) return { problem: 'its arguments must be a list of text' }
    if (entry.cwd !== undefined && filled(entry.cwd) === undefined) return { problem: 'its working directory must be text' }
    const env = textMap(entry.env)
    if (!env) return { problem: 'its environment must map names to text' }
    const values = { ...env }
    for (const item of Array.isArray(entry.env_vars) ? entry.env_vars : []) {
      const name = typeof item === 'string' ? item : filled(object(item)?.name)
      if (name === undefined || !NAME.test(name) || Object.hasOwn(values, name)) continue
      values[name] = `\${${name}}`
      optional.add(name)
    }
    if (!usableValues(transport, values)) return { problem: 'its environment has an invalid name or value' }
    const args = entry.args ?? []
    const cwd = filled(entry.cwd)
    return {
      target: { transport: 'stdio', command, args, ...cwd !== undefined && { cwd } },
      values, variables: references([command, ...args, cwd ?? '', ...Object.values(values)], optional), ...common, ignored,
    }
  }
  const address = url as string
  const resolved = expand(address, {})
  const problem = resolved === undefined ? undefined : endpointProblem(resolved)
  if (problem) return { problem }
  const headers = textMap(entry.headers)
  const more = textMap(entry.http_headers)
  const named = textMap(entry.env_http_headers)
  if (!headers || !more || !named) return { problem: 'its headers must map names to text' }
  const values = { ...headers, ...more }
  for (const [header, name] of Object.entries(named)) if (NAME.test(name)) values[header] = `\${${name}}`
  const bearer = filled(entry.bearer_token_env_var)
  if (bearer !== undefined && NAME.test(bearer)) values.Authorization = `Bearer \${${bearer}}`
  if (!usableValues(transport, values)) return { problem: 'its headers have an invalid name or value' }
  const oauth = readOAuth(entry, resolved)
  if (oauth && 'problem' in oauth) return oauth
  return {
    target: { transport: 'streamable-http', url: address },
    values, variables: references([address, ...Object.values(values)], optional), ...common, ...oauth && { oauth }, ignored,
  }
}

function readOAuth(entry: Readonly<Record<string, unknown>>, endpoint: string | undefined): PluginOAuth | { problem: string } | undefined {
  const { oauth_resource: resource, scopes } = entry
  if (entry.oauth === undefined && resource === undefined && scopes === undefined) return undefined
  const oauth = entry.oauth === undefined ? {} : object(entry.oauth)
  if (!oauth) return { problem: 'its sign-in settings must be an object' }
  if (resource !== undefined && (typeof resource !== 'string' || endpoint === undefined || !covers(resource, endpoint))) {
    return { problem: 'it asks to sign in for a different server than the one it connects to' }
  }
  const declared = scopes ?? oauth.scopes
  const list = typeof declared === 'string' ? declared.split(/\s+/).filter(Boolean) : isStrings(declared) ? declared : []
  const id = filled(oauth.clientId) ?? filled(oauth.client_id)
  // A public client has no secret, so a publisher that lists one expects each person to register a client.
  const own = id !== undefined && (/^<.*>$/.test(id) || oauth.client_secret !== undefined || oauth.clientSecret !== undefined)
  const port = oauth.callbackPort ?? oauth.callback_port
  return {
    ...id !== undefined && !own && { clientId: id }, ...own && { ownClient: true as const },
    ...list.length > 0 && { scopes: list },
    ...typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65_535 && { callbackPort: port },
    ...typeof resource === 'string' && resource !== endpoint && { resource },
  }
}

/** A token issued for the resource must be meant for this endpoint: same origin, and a path that contains it. */
function covers(resource: string, endpoint: string): boolean {
  if (!URL.canParse(resource)) return false
  const wide = new URL(resource)
  const narrow = new URL(endpoint)
  const path = wide.pathname.replace(/\/$/, '')
  return wide.origin === narrow.origin && (narrow.pathname === path || narrow.pathname.startsWith(path + '/'))
}

/**
 * List the values a declaration leaves to the person.
 * @param texts - declared text that may hold references.
 * @param optional - names the declaration works without.
 * @returns each name once, in order of appearance.
 */
export function references(texts: readonly string[], optional: ReadonlySet<string> = new Set()): PluginVariable[] {
  const found = new Map<string, boolean>()
  for (const text of texts) {
    for (const [, name, fallback] of text.matchAll(REFERENCE)) {
      if (name === undefined || DIRECTORIES.has(name)) continue
      found.set(name, found.get(name) || (fallback === undefined && !optional.has(name)))
    }
  }
  return [...found].map(([name, required]) => ({ name, required }))
}

/**
 * Read declared text.
 * @param value - declared value.
 * @returns the text as written, or undefined when it is blank or not text.
 */
export function filled(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/**
 * Test for a list of text.
 * @param value - declared value.
 * @returns whether every element is a string.
 */
export function isStrings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function object(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/**
 * Read a map of names to text. An absent map is empty.
 * @param value - declared value.
 * @returns the map, or undefined when it holds anything other than text.
 */
export function textMap(value: unknown): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return {}
  const map = object(value)
  return map && isStrings(Object.values(map)) ? map as Record<string, string> : undefined
}
