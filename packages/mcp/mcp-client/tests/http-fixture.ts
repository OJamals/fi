import { z } from 'zod'
/** Keyless stateless Streamable HTTP MCP fixture for integration tests. */

import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createMcpHandler, McpServer, type CallToolResult } from '@modelcontextprotocol/server'
import { toNodeHandler, type NodeIncomingMessageLike } from '@modelcontextprotocol/node'

/** Running HTTP fixture and the request headers it observed. */
export interface HttpMcpFixture {
  url: string
  calls: string[]
  authorization: Array<string | undefined>
  activeSessions: () => number
  expireSessions: () => void
  failAfterCall: () => void
  close: () => Promise<void>
}

/** Start a local stateless MCP endpoint exposing one `ping` tool. */
export async function startHttpMcpFixture(options: {
  sessions?: boolean
  onInitialize?: () => Promise<void>
} = {}): Promise<HttpMcpFixture> {
  const calls: string[] = []
  const authorization: Array<string | undefined> = []
  const handler = createMcpHandler(() => {
    const mcp = new McpServer(
      { name: 'http-fixture', version: '1.0.0' },
      { capabilities: { tools: {} } },
    )
    mcp.registerTool('ping', { description: 'Replies pong.', inputSchema: z.object({}) }, async (): Promise<CallToolResult> => {
      calls.push('ping')
      return { content: [{ type: 'text', text: 'pong' }] }
    })
    return mcp
  })
  let fail = false
  const sessions = new Set<string>()
  const handle = toNodeHandler({
    async fetch(request, context) {
      if (!options.sessions) return handler.fetch(request, context)
      const body: unknown = request.method === 'POST' ? await request.clone().json() : undefined
      const method = body !== null && typeof body === 'object' && 'method' in body ? body.method : undefined
      if (method === 'initialize') {
        await options.onInitialize?.()
        const response = await handler.fetch(request, context)
        const headers = new Headers(response.headers)
        const id = randomUUID()
        sessions.add(id)
        headers.set('mcp-session-id', id)
        return new Response(response.body, { status: response.status, headers })
      }
      if (!sessions.has(request.headers.get('mcp-session-id') ?? '')) return new Response('Session not found', { status: 404 })
      if (request.method === 'DELETE') {
        sessions.delete(request.headers.get('mcp-session-id')!)
        return new Response(null, { status: 204 })
      }
      if (method === 'tools/call' && fail) {
        calls.push('ping')
        return new Response('Session unavailable', { status: 502 })
      }
      return handler.fetch(request, context)
    },
  })
  const handleRequest = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    authorization.push(request.headers.authorization)
    // The adapter excludes explicit undefined on Node's optional HTTP fields.
    await handle(request as NodeIncomingMessageLike, response)
  }
  const server = createServer((request, response) => {
    handleRequest(request, response).catch((error: unknown) => {
      response.writeHead(500).end(String(error))
    })
  })
  const listening: PromiseWithResolvers<void> = Promise.withResolvers()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('HTTP MCP fixture has no TCP address')
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    authorization,
    calls,
    activeSessions: () => sessions.size,
    expireSessions: () => { sessions.clear() },
    failAfterCall: () => { fail = true },
    close: async () => {
      await handler.close()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => { if (error === undefined) resolve(); else reject(error) })
      })
    },
  }
}
