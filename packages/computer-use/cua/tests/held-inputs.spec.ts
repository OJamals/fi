/** Real tool dispatch over a scripted helper client exercises held-input reminders and release. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolExecution, type ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CuaHeldInputs } from '../src/held-inputs.ts'
import { NativeError, type NativeClient } from '../src/native-client.ts'

const held = [
  { kind: 'key', key: 'shift', appHandle: 'editor', mode: 'application' },
  { kind: 'mouse', button: 'left', windowId: '7', appHandle: 'editor', mode: 'window' },
]
const reminder = 'Inputs still held: key "shift" on "editor", mouse button left on window "7". Release on the original target with direction "up" before ending the turn.'

function helper(inputs: unknown[] = held) {
  const cleanups = new Set<(canRequest: boolean) => Promise<void>>()
  const request = vi.fn<NativeClient['request']>(async () => inputs as never)
  const requestCleanup = vi.fn<NativeClient['requestCleanup']>(async () => [])
  const registerCleanup = vi.fn<NativeClient['registerCleanup']>((cleanup) => {
    cleanups.add(cleanup)
    return () => { cleanups.delete(cleanup) }
  })
  const fake: Partial<NativeClient> = { request, requestCleanup, registerCleanup }
  return { client: fake as NativeClient, request, requestCleanup, registerCleanup, cleanups }
}

type Body = (exec: ToolExecution) => Promise<void>

async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const agents = await mountAgentLoopTestHarness(ctx)
  // The committed results are what the model request is built from.
  const committed: ToolExecutionResult[] = []
  ctx.on('tools/result', (_execution, result) => { committed.push(result) })
  const inputs = new CuaHeldInputs(ctx)
  const dispose = ctx.effect(function* () { yield* inputs.install() })
  const script: { body: Body } = { body: async () => {} }
  for (const name of ['cua', 'other']) {
    ctx.tools.register(defineTool({
      name, description: name, parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute(_args, exec) { await script.body(exec); return 'done' },
    }))
  }
  const agent = await agents.create(SessionId('fixture'))
  let serial = 0
  const run = (body: Body = async () => {}, options: Partial<Parameters<Context['tools']['execute']>[0]> = {}) => {
    script.body = body
    return ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('call-' + String(++serial)), name: 'cua', agent, arguments: {}, ...options,
    })
  }
  /** Run one program whose body leaves input held through the helper. */
  const press = (client: NativeClient, owner: Agent = agent) =>
    run(async () => { (await inputs.ready(owner)).track(client) }, { agent: owner })
  const step = (signal: AbortSignal) => ctx.waterfall('agent/pre-step', {
    agent, messages: [], turn: 1, step: 1, modelSelection: { provider: 'test', model: 'test' }, signal,
  }, async () => ({ kind: 'enter' as const, messages: [] }))
  /** Text the model receives from the last completed call: its content, then its additional messages. */
  const delivered = () => text(committed.at(-1)!)
  return { ctx, agents, agent, inputs, run, press, step, dispose, delivered }
}

const text = (result: ToolExecutionResult) =>
  [...result.content, ...result.additionalContexts?.flatMap(message => message.content) ?? []]
    .map(block => block.type === 'text' ? block.text : '').join('\n')

it('reminds the model of held keys and buttons until the helper reports none', async () => {
  const f = await setup()
  const native = helper()
  const first = await f.press(native.client)
  expect(first.isError).toBe(false)
  expect(f.delivered()).toBe(`done\n${reminder}`)
  await f.press(native.client)
  expect(native.registerCleanup).toHaveBeenCalledOnce()
  expect(native.request).toHaveBeenLastCalledWith('getHeldInputs', {}, expect.any(AbortSignal))
  native.request.mockResolvedValue([])
  await f.run()
  expect(f.delivered()).toBe('done')
  expect(native.cleanups.size).toBe(0)
  await f.run()
  expect(native.request).toHaveBeenCalledTimes(3)
  expect(native.requestCleanup).not.toHaveBeenCalled()
})

it('leaves other tools, agentless calls, and programs without held input alone', async () => {
  const f = await setup()
  const native = helper()
  await f.run()
  expect(f.delivered()).toBe('done')
  await f.press(native.client)
  await f.run(undefined, { name: 'other' })
  await f.ctx.tools.execute({ signal: new AbortController().signal, callId: ToolCallId('agentless'), name: 'cua', arguments: {} })
  expect(native.request).toHaveBeenCalledOnce()
  expect(native.requestCleanup).not.toHaveBeenCalled()
})

it('adds the reminder only to the outermost program, and releases when a nested result is an error', async () => {
  const f = await setup()
  const native = helper()
  await f.press(native.client)
  await f.run(async (exec) => {
    const nested = await f.run(undefined, { parent: exec.token })
    expect(nested.isError).toBe(false)
    expect(f.delivered()).toBe('done')
  }, { name: 'other' })
  expect(native.request).toHaveBeenCalledOnce()
  f.ctx.on('tools/post-execute', async () => ({ kind: 'block' as const, feedback: [{ type: 'text' as const, text: 'blocked' }] }))
  await f.run(async (exec) => { await f.run(undefined, { parent: exec.token }) }, { name: 'other' })
  await vi.waitFor(() => { expect(native.requestCleanup).toHaveBeenCalledExactlyOnceWith('releaseHeldInputs', {}) })
})

it('releases the input when a later policy rejects a successful program', async () => {
  const f = await setup()
  const native = helper()
  f.ctx.on('tools/post-execute', async () => ({ kind: 'block' as const, feedback: [{ type: 'text' as const, text: 'blocked' }] }))
  expect((await f.press(native.client)).isError).toBe(true)
  await vi.waitFor(() => { expect(native.requestCleanup).toHaveBeenCalledExactlyOnceWith('releaseHeldInputs', {}) })
  expect(native.cleanups.size).toBe(0)
})

it('does not release a newer owner when policy rejects the older program', async () => {
  const f = await setup()
  const older = helper()
  const newer = helper()
  f.ctx.on('tools/post-execute', async () => {
    await f.inputs.release(f.agent)
    ;(await f.inputs.ready(f.agent)).track(newer.client)
    return { kind: 'block' as const, feedback: [{ type: 'text' as const, text: 'blocked' }] }
  })
  await f.press(older.client)
  expect(older.requestCleanup).toHaveBeenCalledOnce()
  expect(newer.requestCleanup).not.toHaveBeenCalled()
})

it.each(['tool body', 'dispatch wrapper'])('releases held input when the %s fails', async (source) => {
  const f = await setup()
  const native = helper()
  await f.press(native.client)
  if (source === 'dispatch wrapper') f.ctx.on('tools/execute', async () => { throw new Error('boom') })
  const result = await f.run(async () => { throw new Error('boom') })
  expect(result).toMatchObject({ isError: true, error: { message: 'boom' } })
  expect(native.requestCleanup).toHaveBeenCalledExactlyOnceWith('releaseHeldInputs', {})
  expect(native.request).toHaveBeenCalledOnce()
})

it.each([
  ['the program returns an error', 'boom. Held-input cleanup failed: Error: stuck', async () => { throw new Error('boom') }],
  ['dispatch throws', 'Program failed: Error: boom. Held-input cleanup failed: Error: stuck', undefined],
])('disables CUA for the task when release fails after %s', async (_name, message, body) => {
  const f = await setup()
  const native = helper()
  const errors: unknown[] = []
  f.ctx.on('agent/error', ({ error }) => { errors.push(error) })
  await f.press(native.client)
  const stuck = new Error('stuck')
  native.requestCleanup.mockRejectedValue(stuck)
  if (!body) f.ctx.on('tools/execute', async () => { throw new Error('boom') })
  const result = await f.run(body)
  expect(result).toMatchObject({ isError: true, error: { message: `INPUT_CLEANUP_UNCONFIRMED: ${message}` } })
  expect(errors).toEqual([stuck])
  await expect(f.inputs.ready(f.agent)).rejects.toMatchObject({ code: 'INPUT_CLEANUP_UNCONFIRMED', cause: stuck })
  const other = await f.agents.create(SessionId('other'))
  await expect(f.inputs.ready(other)).resolves.toBeDefined()
})

it('releases held input as soon as a running program is cancelled', async () => {
  const f = await setup()
  const native = helper()
  await f.press(native.client)
  const cancel = new AbortController()
  const result = await f.run(async () => {
    cancel.abort()
    await vi.waitFor(() => { expect(native.requestCleanup).toHaveBeenCalledWith('releaseHeldInputs', {}) })
  }, { signal: cancel.signal })
  expect(result.isError).toBe(true)
  expect(native.requestCleanup).toHaveBeenCalledOnce()
  expect(native.request).toHaveBeenCalledOnce()
})

it('releases a successful program whose wrapper saw cancellation', async () => {
  const f = await setup()
  const native = helper()
  await f.press(native.client)
  const cancel = new AbortController()
  native.requestCleanup.mockRejectedValue(new Error('stuck'))
  f.ctx.on('tools/execute', async (_execution, next) => { const result = await next(); cancel.abort(); return result })
  const result = await f.run(undefined, { signal: cancel.signal })
  expect(result).toMatchObject({ error: { message: 'INPUT_CLEANUP_UNCONFIRMED: Program cancelled. Held-input cleanup failed: Error: stuck' } })
})

it('releases and drops the reminder when cancellation arrives with the held-input reply', async () => {
  const f = await setup()
  const native = helper()
  const cancel = new AbortController()
  native.request.mockImplementation(async () => { cancel.abort(); return held })
  await f.run(async () => { (await f.inputs.ready(f.agent)).track(native.client) }, { signal: cancel.signal })
  expect(f.delivered()).toBe('Error: tool call aborted')
  expect(native.requestCleanup).toHaveBeenCalledExactlyOnceWith('releaseHeldInputs', {})
})

it('omits the reminder when a release starts while the query is in flight', async () => {
  const f = await setup()
  const native = helper()
  native.request.mockImplementation(async () => { void f.inputs.release(f.agent); return held })
  await f.press(native.client)
  expect(f.delivered()).toBe('done')
  expect(native.requestCleanup).toHaveBeenCalledOnce()
})

it.each([
  { cancelled: false, releaseFails: false, message: 'NATIVE_TIMEOUT: query' },
  { cancelled: false, releaseFails: true, message: 'INPUT_CLEANUP_UNCONFIRMED: Held-input query failed: NativeError: NATIVE_TIMEOUT: query. Held-input cleanup failed: Error: stuck' },
  { cancelled: true, releaseFails: true, message: 'INPUT_CLEANUP_UNCONFIRMED: Program cancelled. Held-input cleanup failed: Error: stuck' },
])('releases when the held-input query fails (cancelled=$cancelled, releaseFails=$releaseFails)', async ({ cancelled, releaseFails, message }) => {
  const f = await setup()
  const native = helper()
  const cancel = new AbortController()
  native.request.mockImplementation(async () => {
    if (cancelled) cancel.abort()
    throw new NativeError('NATIVE_TIMEOUT', 'query')
  })
  if (releaseFails) native.requestCleanup.mockRejectedValue(new Error('stuck'))
  const result = await f.run(async () => { (await f.inputs.ready(f.agent)).track(native.client) }, { signal: cancel.signal })
  expect(result.isError && result.error.message).toContain(message)
  expect(native.requestCleanup).toHaveBeenCalledExactlyOnceWith('releaseHeldInputs', {})
})

it('shares one release, makes new operations wait for it, and then issues a fresh owner', async () => {
  const f = await setup()
  const native = helper()
  const owner = await f.inputs.ready(f.agent)
  expect(await f.inputs.ready(f.agent)).toBe(owner)
  owner.track(native.client)
  const acknowledged = Promise.withResolvers<[]>()
  native.requestCleanup.mockReturnValue(acknowledged.promise)
  const releases = [f.inputs.release(f.agent), f.inputs.release(f.agent)]
  expect(owner.controller.signal.aborted).toBe(true)
  expect(() => { owner.track(native.client) }).toThrow(expect.objectContaining({ name: 'AbortError' }))
  let admitted = false
  const next = Promise.all([f.inputs.ready(f.agent), f.inputs.ready(f.agent)]).then((owners) => { admitted = true; return owners })
  await vi.waitFor(() => { expect(native.requestCleanup).toHaveBeenCalled() })
  expect(admitted).toBe(false)
  acknowledged.resolve([])
  const [fresh, concurrent] = await next
  await Promise.all(releases)
  expect(fresh).not.toBe(owner)
  expect(concurrent).toBe(fresh)
  expect(native.requestCleanup).toHaveBeenCalledOnce()
})

it('rejects a waiting operation when the release it waits for fails', async () => {
  const f = await setup()
  const native = helper()
  ;(await f.inputs.ready(f.agent)).track(native.client)
  native.requestCleanup.mockRejectedValue(new Error('stuck'))
  const release = expect(f.inputs.release(f.agent)).rejects.toThrow('stuck')
  await expect(f.inputs.ready(f.agent)).rejects.toMatchObject({ code: 'INPUT_CLEANUP_UNCONFIRMED' })
  await release
})

it('has nothing to send for an agent that never pressed input', async () => {
  const f = await setup()
  await expect(f.inputs.release(f.agent)).resolves.toBeUndefined()
  await f.inputs.ready(f.agent)
  await expect(f.inputs.release(f.agent)).resolves.toBeUndefined()
})

it.each([true, false])('releases on helper disposal only while the helper accepts requests (%s)', async (canRequest) => {
  const f = await setup()
  const native = helper()
  ;(await f.inputs.ready(f.agent)).track(native.client)
  const [cleanup] = native.cleanups
  if (canRequest) await cleanup!(true)
  else await expect(cleanup!(false)).rejects.toMatchObject({ code: 'INPUT_CLEANUP_UNCONFIRMED' })
  expect(native.requestCleanup).toHaveBeenCalledTimes(canRequest ? 1 : 0)
  expect(native.cleanups.size).toBe(0)
})

it('releases when the current turn is cancelled and ignores superseded turn signals', async () => {
  const f = await setup()
  const native = helper()
  const first = new AbortController()
  const second = new AbortController()
  await f.step(first.signal)
  await f.step(first.signal)
  await f.step(second.signal)
  await f.press(native.client)
  first.abort()
  await Promise.resolve()
  expect(native.requestCleanup).not.toHaveBeenCalled()
  second.abort()
  await vi.waitFor(() => { expect(native.requestCleanup).toHaveBeenCalledOnce() })
})

it('releases at turn end only for the agent owning that session', async () => {
  const f = await setup()
  const native = helper()
  const turn = new AbortController()
  await f.step(turn.signal)
  await f.press(native.client)
  const detached = f.ctx.sessions.create(SessionId('detached'))
  detached.append('turn/start', { turn: 1 })
  detached.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  f.agent.session.append('turn/start', { turn: 1 })
  expect(native.requestCleanup).not.toHaveBeenCalled()
  f.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await vi.waitFor(() => { expect(native.requestCleanup).toHaveBeenCalledOnce() })
  const removed = vi.spyOn(turn.signal, 'removeEventListener')
  turn.abort()
  expect(removed).not.toHaveBeenCalled()
})

it('stops observing turn cancellation once disposed', async () => {
  const f = await setup()
  const native = helper()
  const turn = new AbortController()
  await f.step(turn.signal)
  ;(await f.inputs.ready(f.agent)).track(native.client)
  await f.dispose()
  turn.abort()
  await Promise.resolve()
  expect(native.requestCleanup).not.toHaveBeenCalled()
})

it.each([
  { projected: true, turn: 1 },
  { projected: false, turn: 0 },
])('reports an unconfirmed release against turn $turn (turn projection available: $projected)', async ({ projected, turn }) => {
  const f = await setup()
  const native = helper()
  f.agent.session.append('turn/start', { turn: 1 })
  if (!projected) vi.spyOn(f.ctx.sessionProjections, 'stateOf').mockReturnValue(undefined)
  const errors: unknown[] = []
  f.ctx.on('agent/error', (event) => { errors.push(event) })
  ;(await f.inputs.ready(f.agent)).track(native.client)
  native.requestCleanup.mockRejectedValue(new Error('stuck'))
  await expect(f.inputs.release(f.agent)).rejects.toThrow('stuck')
  expect(errors).toEqual([expect.objectContaining({ turn, step: 0 })])
})
