/** A scripted native connection exercises application and input consent without desktop access. */
import { PassThrough, Writable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import { CuaConfig, installCua } from '../src/runtime.ts'
import { Config } from '../src/index.ts'
import type { NativeChannel } from '../src/native-client.ts'

const request = z.object({ method: z.string(), id: z.string(), params: z.object({
  selector: z.string().optional(), windowId: z.string().optional(), showDiff: z.boolean().optional(),
}) })

async function setup(blockSystemInput: boolean, answers: string[]) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const agents = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(UserQuestions)
  const prompts: string[] = []
  const calls: string[] = []
  ctx.on('user-questions/request', async ({ questions }) => {
    const id = questions[0]!.id
    prompts.push(id)
    return { answers: [{ id, selected: [answers.shift() ?? 'Deny'] }] }
  })
  const connect = (): NativeChannel => {
    const stdout = new PassThrough()
    const done = Promise.withResolvers<undefined>()
    const stdin = new Writable({ write(chunk, _encoding, callback) {
      const { method, id, params } = request.parse(JSON.parse(String(chunk)))
      calls.push(method)
      if (method === 'getState') {
        const result = { appHandle: 'fixture', windowId: params.windowId, snapshotId: 'fresh',
          windows: [], tree: params.showDiff ? 'changes' : 'full', truncated: false }
        const error = { code: 'STALE_WINDOW', message: 'Closed' }
        callback()
        stdout.write(JSON.stringify(params.windowId === 'closed' ? { id, error } : { id, result }) + '\n')
        return
      }
      const result = method === 'getApp'
        ? { running: true, name: params.selector, appHandle: 'fixture', authorization: { id: (params.selector === 'Other' ? 'b' : 'a').repeat(64), name: params.selector } }
        : method === 'listWindows' ? [] : { dispatched: true }
      callback()
      stdout.write(JSON.stringify({ id, result }) + '\n')
    } })
    return { stdin, stdout, done: done.promise, close() { done.resolve(undefined) }, waitForClose: () => done.promise }
  }
  installCua(ctx, CuaConfig({ blockSystemInput }), {
    helperPath: '/fixture', createChannel: connect, permissionParameters: () => ({}),
    capabilities: { platform: 'macos', systemInput: true, keyboard: ['app'], appLevelAccessibility: true,
      methods: ['getApp', 'pressKey', 'listWindows', 'getState'], browser: false, coordinateSpace: 'screenshot-pixels' },
  })
  const agent = await agents.create(SessionId('fixture'))
  let serial = 0
  const call = (method: string, params: Record<string, unknown>, caller = agent, observe?: string) => ctx.tools.execute({
    signal: new AbortController().signal, callId: ToolCallId('call-' + String(++serial)), name: 'cua', arguments: { method, params, ...observe ? { observe } : {} }, agent: caller,
  })
  return { ctx, agents, call, prompts, calls }
}

const selection = { selector: 'Example' }
const key = { appHandle: 'fixture', key: 'return' }

it('starts disabled and withholds system input and unapproved handles from native dispatch', async () => {
  expect(Config({})).toMatchObject({ enabled: false, blockSystemInput: true })
  const { ctx, call, prompts, calls } = await setup(true, ['Deny'])
  expect(JSON.stringify(ctx.tools.get('cua')?.parameters)).not.toContain('useSystemInput')
  const prompt = (await ctx.systemPrompt.assemble()).sections.find(section => section.name === 'computer-use:cua')
  expect(prompt?.text).toContain('New fi tab')
  expect(prompt?.text).toContain('You may use existing tabs. Leave their groups unchanged unless asked.')
  expect((await call('pressKey', key)).isError).toBe(true)
  expect((await call('getApp', selection)).isError).toBe(true)
  expect((await call('pressKey', { ...key, useSystemInput: true })).isError).toBe(true)
  expect((await call('pressKey', key)).isError).toBe(true)
  expect(calls).toEqual(['getApp'])
  expect(prompts).toEqual(['cua-app-access'])
})

it('keeps independent chats and system input approvals separate', async () => {
  const { call, agents, calls, prompts } = await setup(false, ['Allow for this session', 'Deny', 'Deny'])
  expect((await call('getApp', selection)).isError).toBe(false)
  expect((await call('pressKey', key)).isError).toBe(false)
  expect((await call('pressKey', { ...key, useSystemInput: true })).isError).toBe(true)
  const second = await agents.create(SessionId('second'))
  expect((await call('pressKey', key, second)).isError).toBe(true)
  expect((await call('getApp', selection, second)).isError).toBe(true)
  expect(calls).toEqual(['getApp', 'pressKey', 'getApp'])
  expect(prompts).toEqual(['cua-app-access', 'cua-system-input', 'cua-app-access'])
})

it('rejects a handle rebound to a different application and retires its authority', async () => {
  const { call, calls, prompts } = await setup(true, ['Allow for this session', 'Deny'])
  expect((await call('getApp', selection)).isError).toBe(false)
  expect((await call('getApp', selection)).isError).toBe(false)
  const other = { selector: 'Other' }
  expect(await call('getApp', other)).toMatchObject({ isError: true, error: { info: { code: 'NATIVE_PROTOCOL' } } })
  expect((await call('pressKey', key)).isError).toBe(true)
  expect((await call('getApp', other)).isError).toBe(true)
  expect(calls).toEqual(['getApp', 'getApp', 'getApp', 'getApp'])
  expect(prompts).toEqual(['cua-app-access', 'cua-app-access'])
})

it('returns a fresh read with the accepted action and keeps an observation failure separate', async () => {
  const { call, calls } = await setup(true, ['Allow for this session'])
  expect(await call('getApp', selection, undefined, 'windows')).toMatchObject({
    isError: false, value: { result: { appHandle: 'fixture' }, observation: [] },
  })
  for (const [mode, tree] of [['state', 'full'], ['changes', 'changes']]) {
    expect(await call('pressKey', { ...key, windowId: '7' }, undefined, mode)).toMatchObject({
      isError: false, value: { result: { dispatched: true }, observation: { tree, windowId: '7', snapshotId: 'fresh' } },
    })
  }
  expect(await call('pressKey', { ...key, windowId: 'closed' }, undefined, 'changes')).toMatchObject({
    isError: false, value: { result: { dispatched: true }, observationError: 'STALE_WINDOW' },
  })
  expect(calls).toEqual(['getApp', 'listWindows', 'pressKey', 'getState', 'pressKey', 'getState', 'pressKey', 'getState'])
})

it('rejects invalid observation combinations before dispatch and never observes a denied app', async () => {
  const { call, calls } = await setup(true, ['Deny'])
  expect((await call('getApp', selection, undefined, 'changes')).isError).toBe(true)
  expect((await call('pressKey', key, undefined, 'state')).isError).toBe(true)
  expect((await call('pressKey', { ...key, windowId: '7' }, undefined, 'windows')).isError).toBe(true)
  expect((await call('getApp', selection, undefined, 'windows')).isError).toBe(true)
  expect(calls).toEqual(['getApp'])
})
