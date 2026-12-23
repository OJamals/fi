/** Scripted app and activity responses exercise grant checks on the real per-agent transport. */
import { PassThrough, Writable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { CuaConfig, installCua } from '../src/runtime.ts'
import { Config } from '../src/macos/index.ts'
import { watchWindowActivity } from '../src/macos/recent-activity.ts'
import type { NativeChannel } from '../src/native-client.ts'

const request = z.object({ method: z.string(), id: z.string(), params: z.record(z.string(), z.json()) })
const target = { appHandle: 'fixture', windowId: '7' }
const user = { ...target, source: 'external-input' }
const peer = { ...target, source: 'agent' }

async function setup(fullAccess = false) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const agents = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(UserQuestions)
  const permission = vi.fn().mockReturnValue('danger-full-access')
  if (fullAccess) ctx.provide('permissionPresets', { current: permission } as never)
  const hooks: { onTake?: () => void } = {}
  const calls: string[] = []
  const inbox: unknown[] = []
  ctx.on('user-questions/request', async ({ questions }) => ({
    answers: [{ id: questions[0]!.id, selected: ['Allow for this session'] }],
  }))
  const connect = (): NativeChannel => {
    const stdout = new PassThrough()
    const done = Promise.withResolvers<undefined>()
    const stdin = new Writable({ write(chunk, _encoding, callback) {
      const { method, id } = request.parse(JSON.parse(String(chunk)))
      calls.push(method)
      if (method === 'takeWindowActivity') hooks.onTake?.()
      const result = method === 'getApp'
        ? { running: true, name: 'Fixture', appHandle: target.appHandle, authorization: { id: 'a'.repeat(64), name: 'Fixture' } }
        : method === 'takeWindowActivity' ? inbox.shift() ?? []
          : { ...target, snapshotId: 's', windows: [], tree: 'Fixture', truncated: false }
      callback()
      stdout.write(JSON.stringify({ id, result }) + '\n')
    } })
    return { stdin, stdout, done: done.promise, close() { done.resolve(undefined) }, waitForClose: () => done.promise }
  }
  installCua(ctx, CuaConfig({}), {
    windowActivity: watchWindowActivity(ctx, 30_000),
    helperPath: '/fixture', createChannel: connect, permissionParameters: () => ({}),
    capabilities: { platform: 'macos', methods: ['getApp', 'getState'], systemInput: false, keyboard: ['app'],
      appLevelAccessibility: true, browser: false, coordinateSpace: 'screenshot-pixels' },
  })
  const agent = await agents.create(SessionId('fixture'))
  let serial = 0
  const call = (method: string, params: Record<string, string>) => ctx.tools.execute({
    signal: new AbortController().signal, callId: ToolCallId('call-' + String(++serial)), name: 'cua', agent, arguments: { method, params },
  })
  const step = (signal = new AbortController().signal, owner = agent) => ctx.waterfall('agent/pre-step', {
    agent: owner, messages: [], turn: 1, step: 2, modelSelection: { provider: 'test', model: 'test' }, signal,
  }, async () => ({ kind: 'enter' as const, messages: [] }))
  expect((await call('getApp', { selector: 'Fixture' })).isError).toBe(false)
  return { ctx, call, step, inbox, calls, agent, agents, hooks, permission }
}

it('only checks accepted steps after using an approved app window on the same connection', async () => {
  const f = await setup()
  expect(await f.step()).toMatchObject({ messages: [] })
  expect(f.calls).toEqual(['getApp'])
  await f.call('getState', target)
  f.inbox.push([peer, peer])
  const other = await f.agents.create(SessionId('other'))
  expect(await f.step(undefined, other)).toMatchObject({ messages: [] })
  const reject = f.ctx.on('agent/pre-step', async () => ({ kind: 'reject' as const }))
  expect(await f.step()).toMatchObject({ kind: 'reject' })
  reject()
  expect(f.calls).toEqual(['getApp', 'getState'])
  expect(await f.step()).toMatchObject({ messages: [{ source: { kind: 'cua-activity' }, content: [{
    type: 'text', text: '<system-reminder>\nAnother agent interacted with window 7. Check its current state before acting on an earlier observation.\n</system-reminder>',
  }] }] })
  expect(await f.step()).toMatchObject({ messages: [] })
})

it('deduplicates hits by actor and only names windows with current permission', async () => {
  const f = await setup()
  await f.call('getState', target)
  f.inbox.push([peer, user, { ...peer, windowId: '10' }, peer, { ...user, appHandle: 'unapproved', windowId: '50' }])
  expect(await f.step()).toMatchObject({ messages: [{ content: [{ text: [
    '<system-reminder>',
    'A user or an automated program interacted with window 7.',
    'Another agent interacted with windows 7 and 10.',
    'Recheck any listed window before relying on an earlier observation.',
    '</system-reminder>',
  ].join('\n') }] }] })
  expect(f.calls).toEqual(['getApp', 'getState', 'takeWindowActivity'])
})

it('drops pending hits when the chat leaves the Full Access mode used for selection', async () => {
  const f = await setup(true)
  await f.call('getState', target)
  f.inbox.push([user])
  f.permission.mockReturnValue('default')
  expect(await f.step()).toMatchObject({ messages: [] })
  expect(f.calls.at(-1)).toBe('takeWindowActivity')
})

it('preserves the result of a destructive read when cancellation arrives before the reply', async () => {
  const f = await setup()
  await f.call('getState', target)
  const cancel = new AbortController()
  f.hooks.onTake = () => { cancel.abort() }
  f.inbox.push([user])
  expect(await f.step(cancel.signal)).toMatchObject({ messages: [] })
  delete f.hooks.onTake
  f.inbox.push([{ ...peer, windowId: 'invalid' }])
  expect(await f.step()).toMatchObject({ messages: [{ source: { kind: 'cua-activity' } }] })
  expect(await f.step()).toMatchObject({ messages: [] })
})

it('rejects unexpected window identifiers and stops polling after the final expiry drain', async () => {
  const f = await setup()
  await f.call('getState', target)
  f.inbox.push([{ ...peer, windowId: '7\nextra' }], [peer])
  expect(await f.step()).toMatchObject({ messages: [] })
  const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 30_001)
  try {
    expect(await f.step()).toMatchObject({ messages: [{ source: { kind: 'cua-activity' } }] })
    expect(await f.step()).toMatchObject({ messages: [] })
    expect(f.calls.filter(method => method === 'takeWindowActivity')).toHaveLength(2)
  } finally {
    clock.mockRestore()
  }
})

it('accepts a bounded window duration or disables native watches', () => {
  expect(Config({}).recentActivityWindowMs).toBe(30_000)
  expect(Config({ recentActivityWindowMs: 'off' }).recentActivityWindowMs).toBe('off')
  expect(Config({ recentActivityWindowMs: 1 }).recentActivityWindowMs).toBe(1)
  for (const invalid of [0, 1.5, 2 ** 31]) expect(() => Config({ recentActivityWindowMs: invalid })).toThrow()
})
