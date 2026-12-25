/** Stdio frontend lifecycle, and server projection cases not reached through the ordinary wire tests. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { internals } from '@deepseek-ai/dsh-cmdline'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import UserQuestions, { type AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { apply } from '../src/index.ts'
import type * as Server from '../src/server.ts'
import { createServer } from '../src/server.ts'

const frontend = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('../src/server.ts', async (original) => {
  const actual = await original<typeof Server>()
  frontend.create.mockImplementation(actual.createServer)
  return { ...actual, createServer: frontend.create }
})
vi.mock('@modelcontextprotocol/server/stdio', () => ({ StdioServerTransport: vi.fn() }))

beforeEach(() => { frontend.create.mockReset() })

function launch(args: string[] = []) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const exit = vi.fn()
  const ready: Array<() => void> = []
  const unsubscribe = vi.fn()
  const stdin = { readableEnded: false, once: vi.fn(), off: vi.fn() }
  const output: string[] = []
  const original = { ...internals }
  const write = { write: (chunk: string) => { output.push(chunk) } }
  Object.assign(internals, { stdin, stdout: write, stderr: write })
  onTestFinished(() => { Object.assign(internals, original) })
  ctx.provide('cmdlineArgs', { get: () => args })
  ctx.provide('appExit', exit)
  ctx.provide('appReady', { onReady: (listener: () => void) => { ready.push(listener); return unsubscribe } })
  ctx.provide('profileContext', { name: 'cua-mcp' } as never)
  return { ctx, exit, unsubscribe, stdin, output, start: () => { for (const listener of ready) listener() } }
}

function server() {
  return { server: { connect: vi.fn().mockResolvedValue(undefined) }, dispose: vi.fn().mockResolvedValue(undefined) }
}

it('requires the launcher services', () => {
  expect(() => { apply(new Context()) }).toThrow('Computer Use MCP requires fi-cli')
})

it('prints help without opening a connection', () => {
  const f = launch(['--help'])
  apply(f.ctx)
  f.start()
  expect(f.output.join('')).toContain('fi-cli --profile cua-mcp')
  expect(f.exit).toHaveBeenCalledWith(0)
  expect(f.stdin.once).not.toHaveBeenCalled()
  expect(frontend.create).not.toHaveBeenCalled()
})

it('connects after readiness, binds stdin EOF and disposes the connection', async () => {
  const f = launch()
  const connection = server()
  frontend.create.mockResolvedValue(connection)
  apply(f.ctx)
  expect(frontend.create).not.toHaveBeenCalled()
  expect(f.stdin.once).toHaveBeenCalledWith('end', expect.any(Function))
  f.start()
  await vi.waitFor(() => { expect(connection.server.connect).toHaveBeenCalledOnce() })
  await f.ctx.fiber.dispose()
  expect(f.unsubscribe).toHaveBeenCalled()
  expect(connection.dispose).toHaveBeenCalledOnce()
  expect(f.exit).not.toHaveBeenCalled()
})

it('reports a startup failure and requests a failing exit', async () => {
  const f = launch()
  frontend.create.mockRejectedValue(new Error('no provider'))
  apply(f.ctx)
  f.start()
  await vi.waitFor(() => { expect(f.exit).toHaveBeenCalledWith(1) })
  expect(f.output.join('')).toBe('fi-cli: MCP startup failed. Error: no provider\n')
})

it('disposes a connection that opens after shutdown began without connecting it', async () => {
  const f = launch()
  const opening = Promise.withResolvers<ReturnType<typeof server>>()
  const connection = server()
  frontend.create.mockReturnValue(opening.promise)
  apply(f.ctx)
  f.start()
  const disposal = f.ctx.fiber.dispose()
  await vi.waitFor(() => { expect(f.unsubscribe).toHaveBeenCalled() })
  opening.resolve(connection)
  await disposal
  expect(connection.server.connect).not.toHaveBeenCalled()
  expect(connection.dispose).toHaveBeenCalledOnce()
  expect(f.exit).not.toHaveBeenCalled()
})

async function host() {
  const actual = await vi.importActual<typeof Server>('../src/server.ts')
  frontend.create.mockImplementation(actual.createServer)
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(UserQuestions)
  const agents: Agent[] = []
  const register = (parameters?: Record<string, unknown>) => {
    const tool = defineTool({
      name: 'cua', description: 'Operate a fixture.', parameters: {},
      output: { schema: { type: 'string' }, render: (_input, value) => [{ type: 'text', text: value }] },
      execute: async (_input, { agent }) => {
        agents.push(agent!)
        return 'done'
      },
    })
    return ctx.tools.register(parameters ? { ...tool, parameters } : tool)
  }
  const connect = async (form = true) => {
    const controller = new AbortController()
    const connection = await createServer(ctx, controller.signal)
    const client = new Client({ name: 'fixture', version: '1' }, { capabilities: form ? { elicitation: { form: {} } } : {} })
    const messages: string[] = []
    if (form) client.setRequestHandler('elicitation/create', async (request) => {
      messages.push(request.params.message)
      return { action: 'accept', content: { decision: 'Allow for this session' } }
    })
    const [outbound, inbound] = InMemoryTransport.createLinkedPair()
    await connection.server.connect(inbound)
    await client.connect(outbound)
    onTestFinished(async () => {
      controller.abort()
      await connection.dispose()
      await client.close()
    })
    return { client, messages, invoke: () => client.callTool({ name: 'cua_execute', arguments: {} }) }
  }
  return { ctx, register, connect, agents }
}

it('reports an unavailable provider when no native tool was registered at startup', async () => {
  const { connect } = await host()
  const { client, invoke } = await connect()
  expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['cua_get_api_reference', 'cua_reset'])
  expect(await invoke()).toMatchObject({ isError: true, content: [{
    text: 'Computer Use requires an enabled fi native provider on macOS or Windows.',
  }] })
})

it('refuses to list a native tool whose parameters are not an MCP input schema', async () => {
  const { register, connect } = await host()
  register({ type: 'string' })
  const { client } = await connect()
  await expect(client.listTools()).rejects.toThrow('incompatible MCP schema')
})

it('returns images and deferred context, and names omitted block types', async () => {
  const { ctx, register, connect } = await host()
  const readImage = vi.fn().mockResolvedValue({ ref: { mediaType: 'image/png' }, data: new Uint8Array([1, 2, 3]) })
  ctx.provide('attachments', { readImage } as never)
  register()
  ctx.on('tools/post-execute', async () => ({
    kind: 'accept',
    content: [{ type: 'text', text: 'window' }, { type: 'image', attachment: {} as never }, { type: 'reasoning', text: 'hidden' }],
    additionalContexts: [createUserMessage({ source: { kind: 'user-input' } as never, content: [{ type: 'text', text: 'notice' }] })],
  }))
  const { invoke } = await connect()
  expect((await invoke()).content).toEqual([
    { type: 'text', text: 'window' }, { type: 'image', mimeType: 'image/png', data: 'AQID' },
    { type: 'text', text: '[reasoning omitted]' }, { type: 'text', text: 'notice' },
  ])
})

const allow = [{ label: 'Allow for this session' }, { label: 'Deny' }]
const systemInput = { id: 'cua-system-input', question: 'Allow system input?', detail: 'Moves the pointer.', options: allow }

async function asking() {
  const fixture = await host()
  fixture.register()
  const connection = await fixture.connect()
  await connection.invoke()
  const agent = fixture.agents[0]!
  const ask = (questions: AskUserQuestionRequest['questions'], caller: Agent = agent) =>
    fixture.ctx.userQuestions.ask({ agent: caller, questions })
  return { ...connection, ask, agent }
}

it('shows the whole system input explanation in the consent form', async () => {
  const { ask, messages } = await asking()
  await expect(ask([systemInput])).resolves.toEqual({ answers: [{ id: 'cua-system-input', selected: ['Allow for this session'] }] })
  expect(messages).toEqual(['Allow system input?\nMoves the pointer.\nApproval expires at reset or disconnect.'])
})

it.each([
  ['another question id', [{ id: 'other', question: 'Continue?', options: allow }]],
  ['two questions at once', [systemInput, { ...systemInput, id: 'cua-app-access' }]],
])('leaves %s to other answerers', async (_name, questions) => {
  const { ask, messages } = await asking()
  await expect(ask(questions)).rejects.toMatchObject({ code: 'NO_PROVIDER' })
  expect(messages).toEqual([])
})

it.each([
  ['no options', undefined],
  ['no Deny option', [{ label: 'Allow for this session' }]],
  ['no session approval', [{ label: 'Deny' }]],
])('rejects a consent form with %s', async (_name, options) => {
  const { ask, messages } = await asking()
  await expect(ask([{ id: 'cua-app-access', question: 'Allow?', ...options ? { options } : {} }]))
    .rejects.toThrow('Unsupported Computer Use consent form')
  expect(messages).toEqual([])
})
