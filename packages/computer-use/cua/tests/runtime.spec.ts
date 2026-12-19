/** A scripted native connection exercises application and input consent without desktop access. */
import { PassThrough, Writable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import { LlmAdapter, ToolCallId, type PreparedAdapterCall } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { CuaConfig, installCua } from '../src/runtime.ts'
import { findControls } from '../src/control-search.ts'
import { StateResult } from '../src/protocol.ts'
import { NativeError } from '../src/native-client.ts'
import { CuaPermissionStore } from '../src/permission-store.ts'
import { parseSequence, runSequence } from '../src/sequence.ts'
import { Config } from '../src/index.ts'
import type { CuaStartupCapabilities } from '../src/types.ts'
import type { NativeChannel } from '../src/native-client.ts'

const request = z.object({ method: z.string(), id: z.string(), params: z.looseObject({
  selector: z.string().optional(), windowId: z.string().optional(), showDiff: z.boolean().optional(),
}) })

const windowRecord = {
  appName: 'Fixture', title: 'Form', windowId: '7', bounds: { x: 30, y: 10, width: 800, height: 600 },
  isOnScreen: true, onCurrentSpace: true,
}
const capabilities = {
  platform: 'macos', systemInput: true, keyboard: ['app' as const], appLevelAccessibility: true,
  methods: ['getApp', 'pressKey', 'typeText', 'listWindows', 'getState', 'scroll', 'getCapabilities'], browser: false as const,
  coordinateSpace: 'screenshot-pixels' as const,
}
const hoverProvider = { ...capabilities, methods: [...capabilities.methods, 'mouseMove'] }

async function setup(blockSystemInput: boolean, answers: string[], windows: (typeof windowRecord)[] = [],
  provider: CuaStartupCapabilities = capabilities) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const agents = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(UserQuestions)
  const inputs: Array<Record<string, unknown>> = []
  const prompts: string[] = []
  const calls: string[] = []
  ctx.on('user-questions/request', async ({ questions }) => {
    const id = questions[0]!.id
    prompts.push(id)
    return { answers: [{ id, selected: [answers.shift() ?? 'Deny'] }] }
  })
  const connect = (): NativeChannel => {
    const stdout = new PassThrough()
    let hovered = false
    const done = Promise.withResolvers<undefined>()
    const stdin = new Writable({ write(chunk, _encoding, callback) {
      const { method, id, params } = request.parse(JSON.parse(String(chunk)))
      inputs.push(params)
      calls.push(method)
      if (method === 'mouseMove' && params.elementId === '262' && params.snapshotId === 'fresh') hovered = true
      if (method === 'getState') {
        const result = { appHandle: 'fixture', windowId: params.windowId ?? null, snapshotId: hovered ? 'after' : 'fresh',
          elements: hovered
            ? [{ elementId: '267', description: 'Start new chat in fi', role: 'AXButton' }]
            : [{ elementId: '262', title: 'fi', role: 'AXButton' }, { elementId: '88', title: 'Files', role: 'AXButton' }],
          windows, tree: hovered ? '267 AXButton "Start new chat in fi"' : params.showDiff ? 'changes' : 'full', truncated: false }
        const error = { code: 'STALE_WINDOW', message: 'Closed' }
        callback()
        stdout.write(JSON.stringify(params.windowId === 'closed' ? { id, error } : { id, result }) + '\n')
        return
      }
      const result = method === 'getApp'
        ? { running: true, name: params.selector, appHandle: 'fixture', authorization: { id: (params.selector === 'Other' ? 'b' : 'a').repeat(64), name: params.selector } }
        : method === 'activate' ? { windowId: windows[0]?.windowId ?? null, dispatched: true }
          : method === 'listWindows' ? windows : { dispatched: true }
      callback()
      stdout.write(JSON.stringify({ id, result }) + '\n')
    } })
    return { stdin, stdout, done: done.promise, close() { done.resolve(undefined) }, waitForClose: () => done.promise }
  }
  installCua(ctx, CuaConfig({ blockSystemInput }), {
    helperPath: '/fixture', createChannel: connect, permissionParameters: () => ({}),
    ...provider.platform === 'macos' ? { maxControlMatches: 2, viewport: true } : {},
    capabilities: provider, controlOverlay: provider.platform === 'macos',
  })
  const agent = await agents.create(SessionId('fixture'))
  let serial = 0
  const call = (
    method: string, params: Record<string, unknown>, caller = agent, observe?: string, find?: unknown, batch?: string,
  ) => ctx.tools.execute({
    signal: new AbortController().signal, callId: ToolCallId('call-' + String(++serial)), name: 'cua', agent: caller,
    ...batch ? { rootCallId: ToolCallId(batch) } : {},
    arguments: { method, params, ...observe ? { observe } : {}, ...find === undefined ? {} : { find } },
  })
  return { ctx, agent, agents, call, prompts, calls, inputs }
}

const selection = { selector: 'Example' }
const key = { appHandle: 'fixture', key: 'return' }

it('uses Full Access for an unsaved app only while that chat stays in Full Access', async () => {
  const { ctx, call, prompts, calls, agents } = await setup(true, ['Deny', 'Allow for this session'])
  const current = vi.fn().mockReturnValue('danger-full-access')
  ctx.provide('permissionPresets', { current } as never)
  expect((await call('getApp', selection, undefined, 'windows')).isError).toBe(false)
  expect((await call('getApp', selection)).isError).toBe(false)
  expect((await call('pressKey', key)).isError).toBe(false)
  expect(prompts).toEqual([])
  expect(await ctx.cuaAccess.applications()).toMatchObject({ allowedApps: [], blockedApps: [] })
  current.mockReturnValue('auto')
  expect(await call('pressKey', key)).toMatchObject({ isError: true, error: { info: { code: 'APP_ACCESS_REVOKED' } } })
  expect(calls).toEqual(['getApp', 'listWindows', 'getApp', 'pressKey'])
  expect((await call('getApp', selection)).isError).toBe(true)
  const other = await agents.create(SessionId('other'))
  expect((await call('getApp', selection, other)).isError).toBe(false)
  expect(prompts).toEqual(['cua-app-access', 'cua-app-access'])
})

it('honors a saved app block in Full Access until the user forgets it', async () => {
  const { ctx, agents, call, prompts } = await setup(true, ['Always deny'])
  const persistent = vi.spyOn(CuaPermissionStore.prototype, 'persistent', 'get').mockReturnValue(true)
  onTestFinished(() => { persistent.mockRestore() })
  expect((await call('getApp', selection)).isError).toBe(true)
  const other = await agents.create(SessionId('full'))
  ctx.provide('permissionPresets', { current: () => 'danger-full-access' } as never)
  expect(await call('getApp', selection, other)).toMatchObject({ isError: true, error: { info: { code: 'APP_ACCESS_DENIED' } } })
  const { blockedApps } = await ctx.cuaAccess.applications()
  expect(blockedApps).toHaveLength(1)
  await ctx.cuaAccess.retryApproval(blockedApps[0]!.id)
  expect((await call('getApp', selection, other)).isError).toBe(false)
  expect(prompts).toEqual(['cua-app-access'])
})

it('keeps system input separate from Full Access and rejects a changed native identity', async () => {
  const { ctx, call, prompts } = await setup(false, ['Deny'])
  ctx.provide('permissionPresets', { current: () => 'danger-full-access' } as never)
  expect((await call('getApp', selection)).isError).toBe(false)
  expect((await call('pressKey', { ...key, useSystemInput: true })).isError).toBe(true)
  expect(await call('getApp', { selector: 'Other' })).toMatchObject({ isError: true, error: { info: { code: 'NATIVE_PROTOCOL' } } })
  expect(prompts).toEqual(['cua-system-input'])
})

it('dismisses feedback once per active turn without retiring the application handle', async () => {
  const { agent, call, calls } = await setup(true, ['Allow for this session'], [windowRecord], hoverProvider)
  await call('getApp', selection)
  const target = { appHandle: 'fixture', windowId: '7' }
  await call('getState', target)
  expect((await call('dismissControlOverlay', {})).isError).toBe(true)
  await call('hover', { ...target, snapshotId: 'fresh', elementId: '262' })
  expect(calls).toEqual(['getApp', 'getState', 'mouseMove'])
  agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  expect((await call('getState', target)).isError).toBe(false)
  expect(calls.slice(-2)).toEqual(['dismissControlOverlay', 'getState'])
  agent.session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  agent.session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
  expect(calls.filter(name => name === 'dismissControlOverlay')).toHaveLength(2)
})

it('reveals a project action on hover without clicking the row or moving the system pointer', async () => {
  const { call, calls, inputs } = await setup(true, ['Allow for this session'], [windowRecord], hoverProvider)
  expect(await call('getCapabilities', {})).toMatchObject({ value: { methods: [...hoverProvider.methods, 'hover', 'sequence'] } })
  await call('getApp', selection)
  const target = { appHandle: 'fixture', windowId: '7' }
  await call('getState', target)
  const row = { ...target, snapshotId: 'fresh', elementId: '262' }
  expect(await call('hover', row, undefined, 'changes')).toMatchObject({
    isError: false, value: { observation: { windowId: '7', snapshotId: 'after', tree: '267 AXButton "Start new chat in fi"' } },
  })
  expect(calls).toEqual(['getCapabilities', 'getApp', 'getState', 'mouseMove', 'getState'])
  expect(inputs[3]).toEqual(row)
  expect(inputs[4]).toMatchObject({ ...target, showDiff: true })
})

it('shares validation, coordinate scaling and consent with mouseMove', async () => {
  const { call, calls, inputs, prompts } = await setup(false, ['Allow for this session', 'Deny'], [windowRecord], hoverProvider)
  const target = { appHandle: 'fixture', windowId: '7', x: 250, y: 500, relative: true }
  expect((await call('hover', target)).isError).toBe(true)
  await call('getApp', selection, undefined, 'windows')
  for (const extra of [{ mouseButton: 'left' }, { elementId: '1' }, { x: 1000 }, { useSystemInput: true }]) {
    expect((await call('hover', { ...target, ...extra })).isError).toBe(true)
  }
  for (const method of ['hover', 'mouseMove']) {
    expect((await call(method, target)).isError).toBe(false)
    expect(inputs.at(-1)).toEqual({ appHandle: 'fixture', windowId: '7', x: 200, y: 300, useSystemInput: false })
  }
  expect(calls).toEqual(['getApp', 'listWindows', 'mouseMove', 'mouseMove'])
  expect(prompts).toEqual(['cua-app-access', 'cua-system-input'])
})

it('rejects unsupported hover and blocked system input before dispatch', async () => {
  const target = { appHandle: 'fixture', windowId: '7', snapshotId: 'fresh', elementId: '262' }
  const limited = await setup(true, ['Allow for this session'])
  await limited.call('getApp', selection)
  for (const method of ['hover', 'mouseMove']) expect((await limited.call(method, target)).isError).toBe(true)
  expect(limited.calls).toEqual(['getApp'])
  const { call, calls } = await setup(true, ['Allow for this session'], [windowRecord], hoverProvider)
  await call('getApp', selection)
  expect((await call('hover', { ...target, useSystemInput: true })).isError).toBe(true)
  expect((await call('hover', target, undefined, 'windows')).isError).toBe(true)
  expect((await call('getState', { appHandle: 'fixture' }, undefined, 'state')).isError).toBe(true)
  expect(calls).toEqual(['getApp'])
})

it('starts disabled and withholds system input and unapproved handles from native dispatch', async () => {
  expect(Config({})).toMatchObject({ enabled: false, blockSystemInput: true })
  const { ctx, call, prompts, calls } = await setup(true, ['Deny'])
  expect(JSON.stringify(ctx.tools.get('cua')?.parameters)).not.toContain('useSystemInput')
  const prompt = (await ctx.systemPrompt.assemble()).sections.find(section => section.name === 'computer-use:cua')
  expect(prompt?.text).toContain('New fi tab')
  expect(prompt?.text).toContain('use cua even without a page attachment')
  expect(prompt?.text).toContain('browser:false means there is no dedicated browser API')
  expect(prompt?.text).toContain('Select the matching tab with invoke')
  expect(prompt?.text).toContain('Leave existing groups unchanged unless asked.')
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

it('reads only the single visible window after approval and scrolls its center without a capture', async () => {
  const { call, calls, inputs } = await setup(true, ['Allow for this session'], [
    windowRecord, { ...windowRecord, windowId: '8', isOnScreen: false }, { ...windowRecord, windowId: '9', onCurrentSpace: false },
  ])
  expect(await call('getApp', selection, undefined, 'state')).toMatchObject({
    isError: false, value: { result: { appHandle: 'fixture' }, observation: { tree: 'full', windowId: '7' } },
  })
  const target = { appHandle: 'fixture', windowId: '7' }
  expect(await call('scroll', { ...target, deltaLinesY: 4 }, undefined, 'changes')).toMatchObject({
    isError: false, value: { observation: { tree: 'changes' } },
  })
  expect(inputs[3]).toEqual({ ...target, x: 400, y: 300, deltaLinesX: 0, deltaLinesY: 4 })
  for (const params of [{}, { deltaLinesY: 11 }, { x: 1, deltaLinesY: 5 }, { deltaLinesX: 2, relative: false }]) {
    expect((await call('scroll', { ...target, ...params })).isError).toBe(true)
  }
  expect(calls).toEqual(['getApp', 'listWindows', 'getState', 'scroll', 'getState'])
})

it('returns the inventory when selection is ambiguous and preserves it if the sole window closes', async () => {
  const windows = [windowRecord, { ...windowRecord, windowId: 'closed' }]
  const { call, calls } = await setup(true, ['Allow for this session'], windows)
  expect((await call('getApp', selection, undefined, 'state')).value).toEqual({
    result: { appHandle: 'fixture', name: 'Example', running: true }, windows,
  })
  windows.shift()
  expect(await call('getApp', selection, undefined, 'state')).toMatchObject({
    value: { windows, observationError: 'STALE_WINDOW' },
  })
  expect(calls).toEqual(['getApp', 'listWindows', 'getApp', 'listWindows', 'getState'])
})

const edit = { appHandle: 'fixture', steps: [{ key: 'a', modifiers: ['command'] }, { text: 'New title' }, { key: 'tab' }] }

it('edits with app-directed input in order and observes only the final state', async () => {
  const { call, calls, inputs, prompts, agents } = await setup(false, ['Allow for this session'])
  expect((await call('sequence', edit)).isError).toBe(true)
  await call('getApp', selection)
  expect(await call('sequence', edit)).toMatchObject({
    isError: false, value: { result: { completed: 3 }, observation: { tree: 'changes', windowId: null } },
  })
  expect(inputs.slice(1, 4)).toEqual(edit.steps.map(step => ({ ...step, appHandle: 'fixture' })))
  expect((await call('sequence', edit, await agents.create(SessionId('other')))).isError).toBe(true)
  expect(prompts).toEqual(['cua-app-access'])
  expect(calls).toEqual(['getApp', 'pressKey', 'typeText', 'pressKey', 'getState'])
  expect(await call('getCapabilities', {})).toMatchObject({ value: { methods: [...capabilities.methods, 'sequence'] } })
})

it('validates every sequence step before any input, including scope, size and forbidden system fields', async () => {
  const { call, calls } = await setup(false, ['Allow for this session'])
  await call('getApp', selection)
  for (const step of [{ text: '' }, { key: 'a', modifiers: ['win'] }, { key: 'a', useSystemInput: true }, { key: 'a', appHandle: 'different' },
    { key: 'a', direction: 'down' }, { method: 'paste' }, { text: 'a', key: 'b' }]) {
    expect((await call('sequence', { ...edit, steps: [edit.steps[0], step] })).isError).toBe(true)
  }
  for (const params of [{ ...edit, windowId: '7' }, { ...edit, steps: [...edit.steps, ...edit.steps, ...edit.steps] }]) {
    expect((await call('sequence', params)).isError).toBe(true)
  }
  expect((await call('sequence', edit, undefined, 'windows')).isError).toBe(true)
  expect(calls).toEqual(['getApp'])
  const input = { method: 'sequence', params: edit }
  const limits = CuaConfig({})
  expect(() => parseSequence(input, capabilities, { ...limits, maxRequestBytes: 20 }, 'id')).toThrow(/byte limit/u)
  expect(() => parseSequence(input, { ...capabilities, methods: ['typeText'] }, limits, 'id')).toThrow(/support/u)
})

it('requires a Windows target and preserves completion if the final observation fails', async () => {
  const { call, calls } = await setup(true, ['Allow for this session'], [], {
    ...capabilities, platform: 'windows', keyboard: ['window'], appLevelAccessibility: false,
  })
  await call('getApp', selection)
  const steps = [{ key: 'a', modifiers: ['control'] }, { text: 'Draft' }]
  expect((await call('sequence', { ...edit, steps })).isError).toBe(true)
  expect((await call('sequence', { ...edit, windowId: '7' })).isError).toBe(true)
  expect(await call('sequence', { ...edit, windowId: 'closed', steps }, undefined, 'state')).toMatchObject({
    isError: false, value: { result: { completed: 2 }, observationError: 'STALE_WINDOW' },
  })
  expect(calls).toEqual(['getApp', 'pressKey', 'typeText', 'getState'])
})

it('omits sequences from providers without keyboard input', async () => {
  const { call, calls } = await setup(true, [], [], { ...capabilities, keyboard: [] })
  expect(await call('getCapabilities', {})).toMatchObject({ value: { methods: capabilities.methods } })
  expect((await call('sequence', edit)).isError).toBe(true)
  expect(calls).toEqual(['getCapabilities'])
})

it('stops at a negative, missing or failed acknowledgement and never replays earlier input', async () => {
  const { request } = parseSequence({ method: 'sequence', params: { ...edit, windowId: '7' } },
    { ...capabilities, keyboard: ['window'] }, CuaConfig({}), 'id')
  expect(request.actions.every(action => action.params.windowId === '7')).toBe(true)
  for (const [reply, expected] of [
    [{ dispatched: false }, { completed: 1, error: 'NOT_DISPATCHED' }],
    [{}, { completed: 1, error: 'NATIVE_PROTOCOL' }],
    [{ dispatched: true, foregroundChanged: true }, { completed: 2, foregroundChanged: true }],
    [new NativeError('STALE_WINDOW', 'Closed'), { completed: 1, error: 'STALE_WINDOW' }],
    [new Error('Private input details'), { completed: 1, error: 'DISPATCH_FAILED' }],
  ] as const) {
    const dispatch = vi.fn<() => Promise<unknown>>().mockResolvedValueOnce({ dispatched: true })
    if (reply instanceof Error) dispatch.mockRejectedValueOnce(reply)
    else dispatch.mockResolvedValueOnce(reply)
    expect(await runSequence(request, new AbortController().signal, dispatch)).toEqual({ ...expected, stoppedAt: 2 })
    expect(dispatch).toHaveBeenCalledTimes(2)
  }
})

it('honors cancellation between acknowledgements before submitting any more input', async () => {
  const { request } = parseSequence({ method: 'sequence', params: edit }, capabilities, CuaConfig({}), 'id')
  const controller = new AbortController()
  const dispatch = vi.fn(async () => {
    controller.abort(new Error('Cancelled by user'))
    return { dispatched: true }
  })
  await expect(runSequence(request, controller.signal, dispatch)).rejects.toThrow('Cancelled by user')
  expect(dispatch).toHaveBeenCalledOnce()
})

it('finds a row in the activated window and returns the next action target from the hover snapshot', async () => {
  const provider = { ...hoverProvider, methods: [...hoverProvider.methods, 'activate'] }
  const { call, calls, inputs } = await setup(true, ['Allow for this session'], [windowRecord], provider)
  await call('getApp', selection)
  const window = { appHandle: 'fixture', windowId: '7' }
  const row = { ...window, snapshotId: 'fresh', elementId: '262' }
  const search = { name: ' FI ', role: 'AXButton' }
  const activated = await call('activate', { appHandle: 'fixture' }, undefined, undefined, search)
  expect(activated).toMatchObject({ isError: false, value: {
    result: { windowId: '7' }, observation: { count: 1, target: row, complete: true },
  } })
  expect(activated.value).not.toHaveProperty('observation.tree')
  const next = await call('hover', row, undefined, undefined, { name: 'Start new chat in fi' })
  expect(next).toMatchObject({ value: { observation: {
    target: { ...window, snapshotId: 'after', elementId: '267' },
    matches: [{ elementId: '267', role: 'AXButton', name: 'Start new chat in fi' }],
  } } })
  expect(calls).toEqual(['getApp', 'activate', 'getState', 'mouseMove', 'getState'])
  expect(inputs[2]).toMatchObject({ ...window, showDiff: false })
  expect(inputs[2]).not.toHaveProperty('find')
  expect(inputs[3]).toEqual(row)
  expect(inputs[4]).toEqual(inputs[2])
  expect(await call('getState', window, undefined, undefined, { name: 'new chat' })).toMatchObject({
    value: { count: 1, target: null, matches: [{ elementId: '267' }] },
  })
  expect(await call('getApp', selection, undefined, 'state', { name: 'absent' })).toMatchObject({
    value: { observation: { count: 0, target: null, matches: [] } },
  })
})

it('keeps a missing activation window unresolved and rejects invalid searches before input', async () => {
  const provider = { ...hoverProvider, methods: [...hoverProvider.methods, 'activate'] }
  const { call, calls } = await setup(true, ['Allow for this session'], [], provider)
  const search = { name: 'fi' }
  const app = { appHandle: 'fixture' }
  await call('getApp', selection)
  expect(await call('activate', app, undefined, undefined, search)).toMatchObject({ value: { windows: [] } })
  for (const bad of [{ name: ' ' }, { name: 'fi', role: '' }, { regex: '.*' }]) {
    expect((await call('activate', app, undefined, undefined, bad)).isError).toBe(true)
  }
  expect((await call('getState', { ...app, showDiff: true }, undefined, undefined, search)).isError).toBe(true)
  expect((await call('activate', app, undefined, 'changes', search)).isError).toBe(true)
  expect((await call('sequence', app, undefined, undefined, search)).isError).toBe(true)
  expect(calls).toEqual(['getApp', 'activate', 'listWindows'])
  const unsupported = await setup(true, [], [], { ...capabilities, platform: 'windows' })
  expect((await unsupported.call('getApp', selection, undefined, undefined, search)).isError).toBe(true)
  expect(unsupported.calls).toEqual([])
})

it('withholds targets for ambiguous, incomplete, unreadable and app-wide matches even when the list is capped', () => {
  const state = StateResult.parse({ appHandle: 'fixture', windowId: '7', snapshotId: 'fresh', tree: '', truncated: false, windows: [] })
  const item = { role: 'AXButton', title: 'fi', elementId: '1' }
  const elements = [item, { ...item, elementId: '2', role: 'AXGroup' }, { ...item, enabled: false }, { ...item, title: null }]
  expect(findControls({ elements }, state, { name: 'fi' }, 1)).toMatchObject({
    count: 2, target: null, matches: [{ elementId: '1' }],
  })
  for (const overrides of [{ truncated: true }, { hasUnreadableElements: true }, { windowId: null }]) {
    expect(findControls({ elements }, { ...state, ...overrides }, { name: 'fi', role: 'AXButton' }, 2)).toMatchObject({
      count: 1, target: null,
    })
  }
})

it('omits screenshot when the active route lacks an attachment store or model information', async () => {
  const { call, calls } = await setup(true, [], [], { ...capabilities, methods: [...capabilities.methods, 'screenshot'] })
  expect(await call('getCapabilities', {})).toMatchObject({ value: {
    methods: [...capabilities.methods, 'sequence'], screenshotUnavailableReason: 'NO_ATTACHMENT_STORE: CUA screenshots require an attachment store',
  } })
  expect(calls).toEqual(['getCapabilities'])
})

it('refreshes screenshot availability when selecting an app again after model metadata changes', async () => {
  const { ctx, call, agents, calls } = await setup(true, ['Allow for this session'], [windowRecord],
    { ...capabilities, methods: [...capabilities.methods, 'screenshot'] })
  ctx.provide('attachments', {} as never)
  class Gateway extends LlmAdapter {
    override stream(): never { throw new Error('Unexpected generation') }
  }
  const adapter = new Gateway()
  ctx.effect(() => ctx.llm.registerAdapter(['gateway'], adapter))
  const agent = await agents.create(SessionId('refresh'), { provider: 'gateway', model: 'pinned' })
  const model = { provider: 'gateway', id: 'pinned', name: 'Pinned' }
  vi.spyOn(adapter, 'resolveModel').mockResolvedValueOnce({ ...model, inputModalities: ['text'] })
    .mockResolvedValueOnce({ ...model, inputModalities: ['text', 'image'] })
    .mockRejectedValueOnce(new Error('Metadata unavailable'))
  expect(await call('getApp', selection, agent)).toMatchObject({
    value: { screenshotAvailable: false,
      screenshotUnavailableReason: 'MODEL_DOES_NOT_SUPPORT_IMAGES: Model "gateway/pinned" is text-only' },
  })
  expect(await call('getApp', selection, agent, 'windows')).toMatchObject({
    value: { result: { screenshotAvailable: true }, observation: [windowRecord] },
  })
  const failed = await call('getApp', selection, agent)
  expect(failed).toMatchObject({
    value: { screenshotAvailable: false, appHandle: 'fixture',
      screenshotUnavailableReason: 'MODEL_LOOKUP_FAILED: CUA could not verify image input for the current model' },
  })
  expect(JSON.stringify(failed.value)).not.toContain('Metadata unavailable')
  vi.spyOn(adapter, 'resolveModel').mockResolvedValueOnce({ ...model, inputModalities: ['text'] })
  expect(await call('screenshot', { appHandle: 'fixture', windowId: '7' }, agent)).toMatchObject({
    isError: true, error: { info: { code: 'MODEL_DOES_NOT_SUPPORT_IMAGES' } },
  })
  expect(calls).toEqual(['getApp', 'getApp', 'listWindows', 'getApp'])
})

it('reports screenshots for vision models including account-specific inputs without capturing or streaming', async () => {
  const { ctx, agents, call, calls } = await setup(true, [], [], { ...capabilities, methods: [...capabilities.methods, 'screenshot'] })
  ctx.provide('attachments', {} as never)
  class AccountAdapter extends LlmAdapter {
    override async prepareCall(provider: string, model: string): Promise<PreparedAdapterCall> {
      const prepared = await super.prepareCall(provider, model)
      if (model === 'account-image') prepared.model.inputModalities = ['text', 'image']
      if (model === 'account-text') prepared.model.inputModalities = ['text']
      return prepared
    }
    override stream(): never { throw new Error('Unexpected generation') }
  }
  const adapter = new AccountAdapter()
  const prepare = vi.spyOn(adapter, 'prepareCall')
  const stream = vi.spyOn(adapter, 'stream')
  ctx.effect(() => ctx.llm.registerAdapter(['account'], adapter))
  for (const model of ['account-image', 'account-text', 'unknown', 'text', 'image']) {
    const agent = await agents.create(SessionId(model), { provider: 'account', model })
    if (model === 'text' || model === 'image' || model === 'account-text') {
      vi.spyOn(adapter, 'resolveModel').mockResolvedValueOnce({
        provider: 'account', id: model, name: model, inputModalities: model === 'text' ? ['text'] : ['text', 'image'],
      })
    }
    const result = await call('getCapabilities', {}, agent)
    expect(result.isError).toBe(false)
    const { methods } = z.object({ methods: z.array(z.string()) }).parse(result.value)
    expect(methods.includes('screenshot')).toBe(model.endsWith('image'))
    if (model === 'unknown') expect(result.value).toMatchObject({
      screenshotUnavailableReason: 'MODEL_IMAGE_INPUT_UNKNOWN: Model "account/unknown" has unknown image input support',
    })
    if (model.endsWith('image')) expect(result.value).not.toHaveProperty('screenshotUnavailableReason')
  }
  expect(prepare).toHaveBeenCalledTimes(5)
  expect(stream).not.toHaveBeenCalled()
  expect(calls).toEqual(Array(5).fill('getCapabilities'))
})

it('scrolls toward older content in a chosen pane without screenshots and reads the viewport once', async () => {
  const { call, calls, inputs } = await setup(true, ['Allow for this session'], [windowRecord])
  await call('getApp', selection, undefined, 'windows')
  const target = { appHandle: 'fixture', windowId: '7' }
  const result = await call('scroll', { ...target, relative: true, x: 750, y: 500, direction: 'up', lines: 8 }, undefined, 'viewport')
  expect(result).toMatchObject({ value: { observation: { tree: 'full' } } })
  expect(inputs[2]).toEqual({ ...target, x: 600, y: 300, deltaLinesX: 0, deltaLinesY: 8 })
  expect(inputs[3]).toMatchObject({ ...target, viewport: true, showDiff: false })
  expect(await call('getState', target, undefined, 'viewport')).toMatchObject({ value: { tree: 'full' } })
  expect(calls).toEqual(['getApp', 'listWindows', 'scroll', 'getState', 'getState'])
  expect((await call('getState', target, undefined, 'viewport', { name: 'fi' })).isError).toBe(true)
  expect((await call('getState', { ...target, showDiff: true }, undefined, 'viewport')).isError).toBe(true)
  expect((await call('scroll', { ...target, x: 900, y: 450, direction: 'up' })).isError).toBe(true)
  expect(calls).toHaveLength(5)
})

it('stops an unchecked wheel loop until the target is read and keeps batches independent', async () => {
  const { call, calls } = await setup(true, ['Allow for this session'], [windowRecord])
  const target = { appHandle: 'fixture', windowId: '7' }
  await call('getApp', selection, undefined, 'windows')
  const scroll = (batch = 'code') => call('scroll', { ...target, deltaLinesY: -10 }, undefined, undefined, undefined, batch)
  for (let i = 0; i < 3; i++) expect((await scroll()).isError).toBe(false)
  expect(await scroll()).toMatchObject({ isError: true, error: { info: { code: 'SCROLL_OBSERVATION_REQUIRED' } } })
  await call('listWindows', { appHandle: 'fixture' })
  expect((await scroll()).isError).toBe(true)
  await call('getState', target)
  for (let i = 0; i < 3; i++) expect((await scroll()).isError).toBe(false)
  expect((await scroll('next')).isError).toBe(false)
  expect(calls.filter(method => method === 'scroll')).toHaveLength(7)
})

it('withholds viewport observations on other providers before sending input', async () => {
  const { call, calls } = await setup(true, [], [], { ...capabilities, platform: 'windows' })
  expect((await call('getApp', selection, undefined, 'viewport')).isError).toBe(true)
  expect(calls).toEqual([])
})
