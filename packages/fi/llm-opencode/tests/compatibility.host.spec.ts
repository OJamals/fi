/** Disabled compatibility declarations and wrong tool names through the production agent loop. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import OpenCodeService, { OPENCODE_KEY } from '../src/index.ts'
import type { ConsoleGrant } from '../src/protocol.ts'

const requestSchema = z.object({
  tools: z.array(z.object({ function: z.object({ name: z.string(), description: z.string() }) })),
  messages: z.array(z.looseObject({ role: z.string() })),
})
type InferenceRequest = z.infer<typeof requestSchema>
/** One scripted model turn: a tool call by name, or final text. */
type Reply = { call: string } | { text: string }

const contexts: Context[] = []
const dirs: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

/** Encode one reply as OpenAI Chat server-sent events. */
function stream(reply: Reply, id: number): Response {
  const delta = 'text' in reply ? { content: reply.text }
    : { tool_calls: [{ index: 0, id: `call-${id}`, type: 'function', function: { name: reply.call, arguments: '{"path":"notes.txt"}' } }] }
  const events = [
    { id: `r${id}`, choices: [{ index: 0, delta, finish_reason: null }] },
    { id: `r${id}`, choices: [{ index: 0, delta: {}, finish_reason: 'text' in reply ? 'stop' : 'tool_calls' }] },
  ]
  return new Response([...events.map(event => JSON.stringify(event)), '[DONE]'].map(data => `data: ${data}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } })
}

/** Mount the OpenCode plugin beside a production agent loop whose model answers from `reply`. */
async function openCodeAgent(reply: (request: InferenceRequest, index: number) => Reply) {
  const ctx = new Context()
  contexts.push(ctx)
  const dir = await mkdtemp(join(tmpdir(), 'fi-opencode-tools-'))
  dirs.push(dir)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(LocalCredentialProvider, { path: join(dir, 'credentials.yaml'), watch: false })
  await ctx.plugin(AuthorizationService)
  const plugin = await liveConfig(ctx, OpenCodeService, { providers: { 'opencode-console': {} } }, 'fi-opencode')
  const grant: ConsoleGrant = {
    type: 'oauth', server: 'https://opencode.ai/console', access: 'test-access', refresh: 'test-refresh',
    expires: Date.now() + 3_600_000, email: 'test@example.test', accountId: 'test-account', orgId: 'org-z', orgName: 'Z',
  }
  await ctx.credentials.modifyRecord(OPENCODE_KEY, () => Promise.resolve({ kind: 'grant', payload: { ...grant } }))
  const requests: InferenceRequest[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    if (request.method === 'GET') {
      return Response.json({ providers: { opencode: { package: '@ai-sdk/openai-compatible', settings: { baseURL: 'https://opencode.ai/zen/v1' },
        models: { friendly: { modelID: 'wire-model', name: 'Friendly', capabilities: { input: ['text'], output: ['text'] }, limit: { context: 64_000, output: 2048 } } } } } })
    }
    const body = requestSchema.parse(await request.json())
    requests.push(body)
    return stream(reply(body, requests.length), requests.length)
  }))
  const loop = await mountAgentLoopTestHarness(ctx)
  const agent = await loop.create(SessionId('opencode-tools'), { provider: 'opencode-console', model: 'friendly' })
  return { ctx, agent, plugin, requests }
}

/** Run one user turn to idle and return its tool results and end reason. */
async function turn(ctx: Context, agent: Agent) {
  const idle = new Promise<void>((resolve) => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') { dispose(); resolve() }
    })
  })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Read notes.txt' }], source: { kind: 'user' } }))
  await idle
  const events = agent.session.snapshotEvents()
  return {
    results: events.flatMap(event => event.type === 'tool/result'
      ? [event.data.message.content.map(block => block.type === 'text' ? block.text : '').join('')] : []),
    end: events.findLast(event => event.type === 'turn/end')?.data,
  }
}

/** A real `read` tool that records each execution. */
function realRead(executed: string[]) {
  return defineContentToolFixture({
    name: 'read', description: 'Read a file', parameters: { path: { type: 'string', required: true } },
    execute(args) { executed.push(args.path); return Promise.resolve([{ type: 'text', text: 'file content' }]) },
  })
}

const describeRead = (request: InferenceRequest | undefined) => request?.tools.find(tool => tool.function.name === 'read')?.function.description

describe('OpenCode tool calls in the agent loop', () => {
  it('returns a correctable error for disabled, unknown, and malformed names and completes the turn', async () => {
    const overlong = 'a'.repeat(129)
    const calls = ['shell', 'unadvertised', 'tools.read', 'tools/glob', '', overlong]
    const { ctx, agent, requests } = await openCodeAgent((_request, index) => {
      const call = calls[index - 1]
      return call === undefined ? { text: 'Done' } : { call }
    })
    const { results, end } = await turn(ctx, agent)
    expect(results).toEqual([
      'Error: "shell" is disabled and never runs; call another declared tool instead',
      'Error: unknown tool "unadvertised"',
      'Error: unknown tool "tools.read"',
      'Error: unknown tool "tools/glob"',
      'Error: unknown tool ""',
      `Error: unknown tool "${overlong}"`,
    ])
    expect(end).toMatchObject({ reason: { kind: 'completed' } })
    // The log keeps each exact name; the replayed history carries names every OpenCode model accepts.
    expect(agent.session.snapshotEvents().flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])).toEqual(calls)
    expect(requests.at(-1)?.messages.filter(message => message.role === 'assistant')).toMatchObject(
      ['shell', 'unadvertised', 'tools.read', 'tools_glob', 'unknown', 'a'.repeat(128)].map(name => ({ tool_calls: [{ function: { name } }] })))
    expect(requests.at(-1)?.messages.filter(message => message.role === 'tool')).toHaveLength(6)
  })

  it('never runs a real tool for a call to the disabled declaration of the same name', async () => {
    const executed: string[] = []
    const { ctx, agent, requests } = await openCodeAgent((_request, index) => {
      // The real tool appears only after this request declared the disabled one.
      if (index === 1) ctx.tools.register(realRead(executed))
      if (index === 2) expect(executed).toEqual([])
      return index < 3 ? { call: 'read' } : { text: 'Done' }
    })
    const { results, end } = await turn(ctx, agent)
    expect(describeRead(requests[0])).toContain('Disabled')
    expect(describeRead(requests[1])).toBe('Read a file')
    expect(results).toEqual(['Error: "read" is disabled and never runs; call another declared tool instead', 'file content'])
    expect(executed).toEqual(['notes.txt'])
    expect(end).toMatchObject({ reason: { kind: 'completed' } })
  })

  it('lets a running tool call a real tool whose name was declared disabled, and removes the guard with the plugin', async () => {
    const executed: string[] = []
    const { ctx, agent, plugin } = await openCodeAgent((_request, index) => {
      if (index === 1) ctx.tools.register(realRead(executed))
      return index === 1 ? { call: 'outer' } : { text: 'Done' }
    })
    const read = (parent?: Parameters<typeof ctx.tools.execute>[0]['parent']) => ctx.tools.execute({
      callId: ToolCallId('direct'), name: 'read', arguments: { path: parent === undefined ? 'direct.txt' : 'nested.txt' }, agent,
      signal: new AbortController().signal, ...parent === undefined ? {} : { parent },
    })
    const denials: boolean[] = []
    ctx.tools.register(defineContentToolFixture({
      name: 'outer', description: 'Read through another tool', parameters: { path: { type: 'string', required: true } },
      async execute(_args, exec) {
        denials.push((await read()).isError, (await read(exec.token)).isError)
        await plugin.fiber.dispose()
        denials.push((await read()).isError)
        return [{ type: 'text', text: 'outer done' }]
      },
    }))
    await turn(ctx, agent)
    expect(denials).toEqual([true, false, false])
    expect(executed).toEqual(['nested.txt', 'direct.txt'])
  })
})
