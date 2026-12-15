/** A connection test uses the actual MCP handshake and never invokes a tool. */
import { fileURLToPath } from 'node:url'
import { createServer, type RequestListener } from 'node:http'
import { expect, it, onTestFinished } from 'vitest'
import { checkMcpServer, Config } from '../src/index.ts'
import { startHttpMcpFixture } from './http-fixture.ts'

it('discovers HTTP tools with the saved headers without calling one', async () => {
  const remote = await startHttpMcpFixture({ sessions: true })
  onTestFinished(remote.close)
  const config = Config({ transport: 'streamable-http', serverName: 'notes', url: remote.url, headers: { Authorization: 'Bearer fixture' } })
  expect(await checkMcpServer(config, new AbortController().signal)).toBe(1)
  expect(remote.authorization).toContain('Bearer fixture')
  expect(remote.calls).toEqual([])
  expect(remote.activeSessions()).toBe(0)
})

it('accepts a resources-only server and reports zero tools', async () => {
  const config = Config({
    transport: 'stdio', serverName: 'resources', command: process.execPath,
    args: ['--import', import.meta.resolve('tsx/esm'), fileURLToPath(new URL('./fixtures/resources-server.ts', import.meta.url))],
  })
  expect(await checkMcpServer(config, new AbortController().signal)).toBe(0)
})

async function endpoint(listener: RequestListener): Promise<string> {
  const server = createServer(listener)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  onTestFinished(() => new Promise<void>((resolve) => { server.close(() => { resolve() }) }))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing TCP address')
  return 'http://127.0.0.1:' + String(address.port) + '/mcp'
}

it('keeps private headers and requests on the configured HTTP endpoint', async () => {
  const forwarded: unknown[] = []
  const location = await endpoint((request, response) => {
    forwarded.push(request.headers['x-private-key'])
    response.writeHead(403).end()
  })
  const url = await endpoint((_request, response) => { response.writeHead(307, { location }).end() })
  const config = Config({ transport: 'streamable-http', serverName: 'notes', url, headers: { 'x-private-key': 'fixture' } })
  const result = await checkMcpServer(config, new AbortController().signal)
  expect(forwarded).toEqual([])
  expect(result).toBe('failed')
})

it('reports refused access without returning response text', async () => {
  const url = await endpoint((_request, response) => { response.writeHead(403).end('private header echoed') })
  const config = Config({ transport: 'streamable-http', serverName: 'notes', url })
  expect(await checkMcpServer(config, new AbortController().signal)).toBe('access')
})

it('times out and closes a local process that never responds', async () => {
  const config = Config({
    transport: 'stdio', serverName: 'slow', command: process.execPath, args: ['-e', 'process.stdin.resume()'], toolCallTimeoutMs: 150,
  })
  expect(await checkMcpServer(config, new AbortController().signal)).toBe('timeout')
})

it('declines an unavailable executable and respects host cancellation', async () => {
  const config = Config({ transport: 'stdio', serverName: 'missing', command: 'fi-mcp-nonexistent-command-for-test' })
  expect(await checkMcpServer(config, new AbortController().signal)).toBe('failed')
  const stopped = new Error('Host stopped')
  await expect(checkMcpServer(config, AbortSignal.abort(stopped))).rejects.toBe(stopped)
})
