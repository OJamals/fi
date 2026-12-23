/** MCP wire tests with real Cordis Agent ownership, restrictions and human question routing. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { defineTool } from '@deepseek-ai/dsh-tools'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { expect, it, onTestFinished } from 'vitest'
import { createServer } from '../src/server.ts'

async function host() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(UserQuestions)
  const calls: string[] = []
  const started = Promise.withResolvers<AbortSignal>()
  const register = (name: string) => ctx.tools.register(defineTool({
    name, description: 'Operate a fixture.',
    parameters: { method: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_input, value) => [{ type: 'text', text: value }] },
    execute: async ({ method }, { agent, signal }) => {
      if (!agent) throw new Error('An agent must own the call')
      calls.push(method)
      if (method === 'hold') {
        started.resolve(signal)
        await new Promise((_, reject) => {
          signal.addEventListener('abort', () => { reject(new Error('Cancelled')) }, { once: true })
        })
      }
      if (method === 'getApp') {
        const response = await ctx.userQuestions.ask({ agent, signal, questions: [{
          id: 'cua-app-access', question: 'Allow Fixture?', detail: '/Fixture.app\nRemember for future chats.',
          options: ['Deny', 'Allow for this session', 'Always allow'].map(label => ({ label })),
        }] })
        if (response.answers[0]?.selected[0] !== 'Allow for this session') throw new Error('Denied')
      }
      return agent.id
    },
  }))
  register('other')
  const connect = async (decision?: 'accept' | 'decline' | 'cancel') => {
    const controller = new AbortController()
    const connection = await createServer(ctx, controller.signal)
    const client = new Client({ name: 'fixture', version: '1' }, { capabilities: decision ? { elicitation: { form: {} } } : {} })
    const questions: string[] = []
    if (decision) client.setRequestHandler('elicitation/create', async (request) => {
      questions.push(request.params.message)
      expect(request.params).toMatchObject({ requestedSchema: {
        properties: { decision: { enum: ['Deny', 'Allow for this session'] } },
      } })
      return { action: decision, content: { decision: 'Allow for this session' } }
    })
    const [outbound, inbound] = InMemoryTransport.createLinkedPair()
    await connection.server.connect(inbound)
    await client.connect(outbound)
    onTestFinished(async () => {
      controller.abort()
      await connection.dispose()
      await client.close()
    })
    const invoke = (method: string, signal?: AbortSignal) => client.callTool(
      { name: 'cua_execute', arguments: { method } }, signal ? { signal } : {})
    const reset = () => client.callTool({ name: 'cua_reset' })
    return { client, questions, invoke, reset, controller }
  }
  return { ctx, register, connect, calls, started: started.promise }
}

it('exposes only the scoped Computer Use tool and leaves other registrations inaccessible', async () => {
  const { connect, register, calls } = await host()
  const unregister = register('cua')
  const { client } = await connect()
  expect((await client.listTools()).tools.map(t => t.name)).toEqual(['cua_get_api_reference', 'cua_execute', 'cua_reset'])
  expect(JSON.stringify((await client.callTool({ name: 'cua_get_api_reference' })).content)).toContain('method')
  for (const name of ['cua_run_code', 'run_code', 'other', 'cua', 'cua_reset', 'cua_get_api_reference']) {
    expect((await client.callTool({ name, arguments: { method: 'call' } })).isError).toBe(true)
  }
  unregister()
  expect((await client.listTools()).tools.map(t => t.name)).toEqual(['cua_get_api_reference', 'cua_reset'])
  expect((await client.callTool({ name: 'cua_execute', arguments: { method: 'call' } })).isError).toBe(true)
  expect(calls).toEqual([])
})

it('keeps permissions and consent prompts isolated to each MCP connection', async () => {
  const { ctx, register, connect } = await host()
  register('cua')
  const first = await connect('accept')
  const second = await connect('decline')
  expect((await first.invoke('getApp')).isError).toBeFalsy()
  expect((await second.invoke('getApp')).isError).toBe(true)
  expect(first.questions).toEqual(['Allow Fixture?\n/Fixture.app\nApproval expires at reset or disconnect.'])
  expect(second.questions).toEqual(first.questions)
  expect((await first.invoke('read')).content).not.toEqual((await second.invoke('read')).content)
  const lift = ctx.tools.guard(() => 'Blocked by the host')
  expect((await first.invoke('read')).isError).toBe(true)
  lift()
  expect((await first.invoke('read')).isError).toBeFalsy()
})

it('fails closed when no elicitation client exists or the client cancels', async () => {
  const { register, connect } = await host()
  register('cua')
  expect((await (await connect()).invoke('getApp')).isError).toBe(true)
  expect((await (await connect('cancel')).invoke('getApp')).isError).toBe(true)
})

it('interrupts the active call and skips queued requests on reset before accepting a new session', async () => {
  const { connect, register, calls, started } = await host()
  register('cua')
  const { invoke, reset } = await connect()
  const old = await invoke('read')
  const pending = invoke('hold')
  const signal = await started
  const queued = invoke('stale')
  const replacement = reset()
  const next = invoke('new')
  expect((await pending).isError).toBe(true)
  expect(signal.aborted).toBe(true)
  expect((await queued).isError).toBe(true)
  expect((await replacement).isError).toBeFalsy()
  expect((await next).content).not.toEqual(old.content)
  expect(calls).toEqual(['read', 'hold', 'new'])
})

it('propagates protocol cancellation to the executing tool and releases its queue', async () => {
  const { connect, register, started } = await host()
  register('cua')
  const { invoke } = await connect()
  const cancel = new AbortController()
  const call = invoke('hold', cancel.signal)
  const signal = await started
  cancel.abort()
  await expect(call).rejects.toThrow()
  expect((await invoke('read')).isError).toBeFalsy()
  expect(signal.aborted).toBe(true)
})
