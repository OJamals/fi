/** Server declarations as published by popular Claude and Codex plugins. */
import { describe, expect, it } from 'vitest'
import { readServer, resolveInputs, type ServerDeclaration } from '../src/server-manifest.ts'
import type { ManualServer } from '../src/types.ts'

const accept = (entry: Record<string, unknown>): ServerDeclaration => {
  const result = readServer(entry)
  if ('problem' in result) throw new Error(result.problem)
  return result
}

describe('server declarations', () => {
  it('ignores presentation fields without reporting them, and reports settings that have no effect', () => {
    const { target, ignored } = accept({
      type: 'http', url: 'https://mcp.figma.com/mcp', _meta: { 'com.figma/icon': 'x' }, title: 'Figma', description: 'Design',
      icons: [], note: 'Sign in first', disabled: true, startup_timeout_sec: 20, headersHelper: './headers.sh',
    })
    expect(target).toEqual({ transport: 'streamable-http', url: 'https://mcp.figma.com/mcp' })
    expect(ignored).toEqual(['startup_timeout_sec', 'headersHelper'])
  })

  it('accepts a sign-in resource that contains the endpoint and refuses any other', () => {
    const url = 'https://mcp.notion.com/mcp'
    expect(accept({ url, oauth_resource: 'https://mcp.notion.com' }).oauth).toEqual({ resource: 'https://mcp.notion.com' })
    expect(accept({ url, oauth_resource: url }).oauth).toEqual({})
    for (const resource of ['https://mcp.notion.com/m', 'https://notion.com', 'http://mcp.notion.com', 'nonsense', 7]) {
      expect(readServer({ url, oauth_resource: resource })).toEqual({ problem: 'it asks to sign in for a different server than the one it connects to' })
    }
  })

  it('reads sign-in details in either spelling and recognizes a client each person must register', () => {
    const url = 'https://example.test/mcp'
    expect(accept({ url, scopes: ['mail.read'], oauth: {
      callback_port: 12798, client_id: '<GMAIL_PUBLIC_CLIENT_ID>', client_secret: '<GMAIL_CLIENT_SECRET>',
    } }).oauth).toEqual({ ownClient: true, scopes: ['mail.read'], callbackPort: 12798 })
    expect(accept({ url, oauth: { clientId: 'public', callbackPort: 3118, scopes: 'read  write' } }).oauth)
      .toEqual({ clientId: 'public', scopes: ['read', 'write'], callbackPort: 3118 })
    expect(accept({ url, oauth: { clientId: 'public', callbackPort: 80 } }).oauth).toEqual({ clientId: 'public' })
    expect(accept({ url }).oauth).toBeUndefined()
    expect(readServer({ url, oauth: true })).toEqual({ problem: 'its sign-in settings must be an object' })
  })

  it('lists the values a publisher leaves to the person', () => {
    expect(accept({
      url: 'https://${DOMAIN:-not-setup}/mcp', headers: { Authorization: 'token ${TOKEN}', 'X-Set': '${SET:-core}' },
      http_headers: { 'X-Kind': 'codex' }, env_http_headers: { 'X-Team': 'TEAM', 'X-Bad': 'not a name' },
    })).toMatchObject({
      values: { Authorization: 'token ${TOKEN}', 'X-Set': '${SET:-core}', 'X-Kind': 'codex', 'X-Team': '${TEAM}' },
      variables: [{ name: 'DOMAIN', required: false }, { name: 'TOKEN', required: true }, { name: 'SET', required: false }, { name: 'TEAM', required: true }],
    })
    expect(accept({ url: 'https://example.test/mcp', bearer_token_env_var: 'KEY' }).values).toEqual({ Authorization: 'Bearer ${KEY}' })
    expect(accept({ command: 'run', args: ['${CLAUDE_PLUGIN_DATA}', '${KEY}'], env: { A: '${KEY:-x}' }, env_vars: ['OPTIONAL', { name: 'A' }, 'bad name', 7] })).toMatchObject({
      values: { A: '${KEY:-x}', OPTIONAL: '${OPTIONAL}' }, variables: [{ name: 'KEY', required: true }, { name: 'OPTIONAL', required: false }],
    })
  })

  it('reads timeouts in the unit each format uses and the tools a publisher turns off', () => {
    expect(accept({ command: 'run', timeout: 120_000 }).timeoutMs).toBe(120_000)
    expect(accept({ command: 'run', timeout: 1, tool_timeout_sec: 1.5 }).timeoutMs).toBe(1500)
    expect(accept({ command: 'run', timeout: 1e12 }).timeoutMs).toBe(2_147_483_647)
    expect(accept({ command: 'run', timeout: 0 }).timeoutMs).toBeUndefined()
    expect(accept({ command: 'run', disabled_tools: ['b', 'a', 'b', ''] }).disabledTools).toEqual(['a', 'b'])
    expect(accept({ command: 'run', disabledTools: [''] }).disabledTools).toBeUndefined()
  })

  it.each([
    [{}, 'either a command or a URL'], [{ command: 'run', url: 'https://a.test' }, 'either a command or a URL'],
    [{ url: 'https://a.test', type: 'sse' }, 'transport "sse"'], [{ url: 'https://a.test', auth: {} }, 'authentication settings'],
    [{ url: 'https://user@a.test' }, 'contains credentials'], [{ url: 'a b' }, 'not a valid URL'],
    [{ url: 'https://a.test', headers: { Host: 'b.test' } }, 'headers have an invalid name'],
    [{ url: 'https://a.test', headers: { A: 'x\r\nB: y' } }, 'headers have an invalid name or value'],
    [{ command: 'run', env: { 'A-B': 'x' } }, 'environment has an invalid name'],
  ])('refuses %j', (entry, problem) => {
    expect(readServer(entry)).toEqual({ problem: expect.stringContaining(problem) as string })
  })
})

describe('entered values', () => {
  const common = { serverName: 'notes', toolLoading: 'eager', toolCallTimeoutMs: 1000 } as const
  const remote = (url: string): ManualServer => ({ ...common, transport: 'streamable-http', url })
  const required = (name: string) => ({ name, required: true })

  it('completes the address, query and headers, and checks the result', () => {
    const entry = { server: remote('${HOST}/mcp'), query: '?team=${TEAM}', values: { Authorization: 'token ${KEY}' }, variables: ['HOST', 'TEAM', 'KEY'].map(required) }
    expect(() => resolveInputs({ ...entry, inputs: { HOST: 'https://a.test' } })).toThrow('Enter TEAM, KEY in the MCP server settings first.')
    expect(resolveInputs({ ...entry, inputs: { HOST: 'https://a.test', TEAM: 'one', KEY: '$&' } }))
      .toEqual({ server: remote('https://a.test/mcp'), query: '?team=one', values: { Authorization: 'token $&' } })
    for (const HOST of ['file://etc', 'https://user:pass@a.test', 'nonsense']) {
      expect(() => resolveInputs({ ...entry, inputs: { HOST, TEAM: 'one', KEY: 'k' } })).toThrow('Check the values you entered')
    }
  })

  it('leaves out an optional environment variable without a value and never reads the environment of fi', () => {
    process.env.FI_TEST_SECRET = 'host-secret'
    try {
      const server: ManualServer = { ...common, transport: 'stdio', command: '${BIN:-node}', args: ['${PLUGIN_DATA}'], cwd: '' }
      const entry = { server, values: { SET: '${SET}', FI_TEST_SECRET: '${FI_TEST_SECRET}' }, variables: [{ name: 'SET', required: false }, { name: 'FI_TEST_SECRET', required: false }] }
      expect(resolveInputs({ ...entry, inputs: { SET: 'x' } })).toEqual({ server: { ...server, command: 'node' }, query: undefined, values: { SET: 'x' } })
    } finally { delete process.env.FI_TEST_SECRET }
  })

  it('uses settings a person wrote exactly as written', () => {
    const entry = { server: remote('https://a.test/mcp'), values: { Authorization: '${LITERAL}' } }
    expect(resolveInputs(entry)).toEqual({ ...entry, query: undefined })
  })
})
