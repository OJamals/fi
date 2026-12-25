/** A scripted native helper exercises screenshots, held input, lifecycle cleanup and failure reporting. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import { assembleContextFor } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { AttachmentError, AttachmentId, isAttachmentError, type ImageAttachmentRef, type RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import { LlmAdapter, ToolCallId, type LlmImageRequestPricing } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ToolExecution, ToolRunContext } from '@deepseek-ai/dsh-tools'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { verificationPlan, verifyControl } from '../src/control-verification.ts'
import type { NativeChannel } from '../src/native-client.ts'
import { CuaConfig, installCua, type CuaBackend } from '../src/runtime.ts'
import { parseSequence } from '../src/sequence.ts'
import type { CuaStartupCapabilities } from '../src/types.ts'

const frameSchema = z.object({
  type: z.string().optional(), id: z.string(), method: z.string().default('cancel'),
  params: z.record(z.string(), z.json()).default({}),
})
type Params = Record<string, z.core.util.JSONType>
type Reply = { result: unknown } | { error: { code: string; message: string } } | 'hold' | undefined

const capabilities: CuaStartupCapabilities = {
  platform: 'macos', systemInput: true, keyboard: ['app'], appLevelAccessibility: true, browser: false,
  coordinateSpace: 'screenshot-pixels',
  methods: ['getApp', 'findApps', 'listApps', 'launchApp', 'activate', 'listWindows', 'getState', 'getCapabilities', 'screenshot',
    'click', 'drag', 'scroll', 'mouseMove', 'paste', 'pressKey', 'typeText', 'sendKeyEvent', 'toggleMouse'],
}
const windowRecord = {
  appName: 'Fixture', title: 'Form', windowId: '7', bounds: { x: 0, y: 0, width: 800, height: 600 },
  isOnScreen: true, onCurrentSpace: true,
}
const png = Buffer.from('fixture png').toString('base64')
const shot = {
  windowId: '7', bounds: windowRecord.bounds, pixelWidth: 1600, pixelHeight: 1200, mimeType: 'image/png', data: png,
  coordinateSpace: 'window-points',
}
const imageRef: ImageAttachmentRef = {
  attachmentId: AttachmentId('full'), mediaType: 'image/png', bytes: 11, width: 1600, height: 1200,
}
const app = { appHandle: 'fixture' }
const target = { ...app, windowId: '7' }

function state(params: Params) {
  return { appHandle: 'fixture', windowId: params.windowId ?? null, snapshotId: 's', tree: 'tree', truncated: false,
    windows: [windowRecord], elements: [{ elementId: '1', title: 'Save', role: 'AXButton' }] }
}

function defaultReply(method: string, params: Params): unknown {
  switch (method) {
    case 'getApp': return { running: true, name: 'Example', appHandle: 'fixture', authorization: { id: 'a'.repeat(64), name: 'Example' } }
    case 'listWindows': return [windowRecord]
    case 'listApps': case 'findApps': return []
    case 'getState': return state(params)
    case 'screenshot': return shot
    case 'getHeldInputs': case 'releaseHeldInputs': return [{ kind: 'key', appHandle: 'fixture', mode: 'window', key: 'shift' }]
    default: return { dispatched: true }
  }
}

interface Options {
  backend?: Partial<CuaBackend>
  provider?: Partial<CuaStartupCapabilities>
  config?: Partial<CuaConfig>
  reply?: (method: string, params: Params) => Reply
  closeFailure?: () => Error | undefined
}

async function setup(options: Options = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(ComputerUseRegistry)
  await ctx.plugin(UserQuestions)
  const sent: Array<{ method: string; params: Params }> = []
  const prompts: string[] = []
  const channels: Array<{ stdout: PassThrough }> = []
  ctx.on('user-questions/request', async ({ questions }) => {
    const id = questions[0]!.id
    prompts.push(id)
    return { answers: [{ id, selected: ['Allow for this session'] }] }
  })
  const connect = (): NativeChannel => {
    const stdout = new PassThrough()
    const done = Promise.withResolvers<undefined>()
    channels.push({ stdout })
    const stdin = new Writable({ write(chunk, _encoding, callback) {
      const { type, id, method, params } = frameSchema.parse(JSON.parse(String(chunk)))
      callback()
      if (type === 'cancel') {
        stdout.write(JSON.stringify({ id, error: { code: 'NATIVE_CANCELLED', message: 'Cancelled' } }) + '\n')
        return
      }
      sent.push({ method, params })
      const reply = options.reply?.(method, params) ?? { result: defaultReply(method, params) }
      if (reply !== 'hold') stdout.write(JSON.stringify({ id, ...reply }) + '\n')
    } })
    return { stdin, stdout, done: done.promise, close() { done.resolve(undefined) }, waitForClose: async () => {
      await done.promise
      const failure = options.closeFailure?.()
      if (failure) throw failure
    } }
  }
  const provider = { ...capabilities, ...options.provider }
  installCua(ctx, { ...CuaConfig({ blockSystemInput: false }), ...options.config }, {
    helperPath: '/fixture', createChannel: connect, permissionParameters: () => ({}), capabilities: provider, ...options.backend,
  })
  const agent = await harness.create(SessionId('fixture'), { provider: 'vision', model: 'see' })
  let serial = 0
  const run = (args: Record<string, unknown>, caller = agent, signal = new AbortController().signal) => ctx.tools.execute({
    signal, callId: ToolCallId(`call-${++serial}`), name: 'cua', agent: caller, arguments: args,
  })
  const call = (method: string, params: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    run({ method, params, ...extra })
  const select = async (caller = agent) => {
    expect((await run({ method: 'getApp', params: { selector: 'Example' } }, caller)).isError).toBe(false)
  }
  const methods = () => sent.map(item => item.method)
  return { ctx, agent, harness, run, call, select, sent, methods, prompts, channels }
}

const failed = (code: string) => ({ isError: true, error: { info: { code } } })

/** Offer one image-capable route and an attachment store that keeps nothing on disk. */
function vision(ctx: Context, extra: { pricing?: LlmImageRequestPricing; store?: Record<string, () => Promise<unknown>> } = {}) {
  class Vision extends LlmAdapter {
    override stream(): never { throw new Error('Unexpected generation') }
    override async resolveModel(provider: string, model: string) {
      return { provider, id: model, name: model, inputModalities: ['text' as const, 'image' as const] }
    }
    override imageRequestPricing() { return extra.pricing }
  }
  const adapter = new Vision()
  ctx.effect(() => ctx.llm.registerAdapter(['vision'], adapter))
  const saveImage = vi.fn(async () => ({ ...imageRef, attachmentId: AttachmentId('resized'), width: 800, height: 600 }))
  const prepared: Partial<RequestImageAttachment> = { data: Buffer.from('small'), mediaType: 'image/jpeg', width: 800, height: 600 }
  const readImageRequest = vi.fn(async () => prepared as RequestImageAttachment)
  const store = { isAttachmentError, saveImages: async () => [imageRef], saveImage, readImageRequest, ...extra.store }
  ctx.provide('attachments', store as Partial<Context['attachments']> as Context['attachments'])
  return { adapter, saveImage, readImageRequest }
}

describe('screenshots', () => {
  it('delivers the resized image and keeps its bytes out of the rendered text', async () => {
    const { ctx, call, select, sent } = await setup()
    const { saveImage } = vision(ctx)
    await select()
    const result = await call('screenshot', target)
    expect(result).toMatchObject({ isError: false, value: {
      mimeType: 'image/jpeg', data: Buffer.from('small').toString('base64'), pixelWidth: 800, pixelHeight: 600,
      coordinateSpace: 'screenshot-pixels', attachment: { attachmentId: 'resized' },
    } })
    expect(result.content[1]).toMatchObject({ type: 'image', attachment: { attachmentId: 'resized' } })
    const [text] = result.content
    expect(text).toMatchObject({ type: 'text' })
    expect(JSON.stringify(text)).not.toContain('mimeType')
    expect(saveImage).toHaveBeenCalledOnce()
    await call('click', { ...target, x: 400, y: 300 })
    expect(sent.at(-1)?.params).toMatchObject({ x: 400, y: 300 })
  })

  it('omits an unchanged repeat only when changes are requested', async () => {
    const { ctx, call, select } = await setup()
    const { saveImage } = vision(ctx, { store: {
      readImageRequest: vi.fn(async () => ({ data: Buffer.from('same'), mediaType: 'image/png' as const, width: 1600, height: 1200 })),
    } })
    await select()
    expect(await call('screenshot', target, { observe: 'changes' })).toMatchObject({ value: { attachment: { attachmentId: 'full' } } })
    const repeat = await call('screenshot', target, { observe: 'changes' })
    expect(repeat.value).toEqual({
      unchanged: true, windowId: '7', bounds: windowRecord.bounds, pixelWidth: 1600, pixelHeight: 1200,
      coordinateSpace: 'screenshot-pixels',
    })
    expect(repeat.content).toEqual([{ type: 'text', text: JSON.stringify(repeat.value) }])
    expect(await call('screenshot', target)).toMatchObject({ value: { attachment: { attachmentId: 'full' } } })
    expect(saveImage).not.toHaveBeenCalled()
  })

  const budget = { width: 640, height: 480, maxBytes: 999 }
  const fixed = { longEdge: 1000, maxBytes: 500 }
  const priced: LlmImageRequestPricing = { target: () => budget, priceImages: () => [] }
  it.each([
    ['the route price', priced, undefined, budget],
    ['the source size', undefined, undefined, { width: 1600, height: 1200, maxBytes: CuaConfig({}).maxResponseBytes }],
    ['the smaller of the fixed and route limits', priced, fixed, { width: 640, height: 480, maxBytes: 500 }],
    ['the fixed target alone', undefined, fixed, { width: 1000, height: 750, maxBytes: 500 }],
  ])('requests the image at %s', async (_name, pricing, screenshotTarget, expected) => {
    const { ctx, call, select } = await setup({ config: { screenshotTarget } })
    const { readImageRequest } = vision(ctx, pricing ? { pricing } : {})
    await select()
    expect((await call('screenshot', target)).isError).toBe(false)
    expect(readImageRequest).toHaveBeenCalledWith(imageRef, expected, expect.any(AbortSignal))
  })

  it('uses the fixed target for the standalone MCP client, which has no model route', async () => {
    const { ctx, run, harness } = await setup({ config: { screenshotTarget: fixed } })
    const { readImageRequest } = vision(ctx)
    ctx.provide('profileContext', {
      name: 'cua-mcp', dir: '/fixture', cwd: '/fixture', home: '/fixture', installAnchor: '/fixture', patchPath: '/fixture/patch',
      startedBundles: ['@deepseek-ai/dsh-cua-mcp'], overlays: [], telemetryDisabledEnv: undefined,
    })
    ctx.provide('permissionPresets', { current: () => 'danger-full-access' } as Partial<Context['permissionPresets']> as Context['permissionPresets'])
    const agent = await harness.create(SessionId('mcp'))
    await run({ method: 'getApp', params: { selector: 'Example' } }, agent)
    expect((await run({ method: 'screenshot', params: target }, agent)).isError).toBe(false)
    expect(readImageRequest).toHaveBeenCalledWith(imageRef, { width: 1000, height: 750, maxBytes: 500 }, expect.any(AbortSignal))
  })

  it('reports a generic reason when preparing the route fails unexpectedly', async () => {
    const { ctx, call } = await setup()
    const { adapter } = vision(ctx)
    vi.spyOn(adapter, 'imageRequestPricing').mockImplementation(() => { throw new Error('private detail') })
    const result = await call('getCapabilities', {})
    expect(result.value).toMatchObject({ screenshotUnavailableReason: 'CUA could not prepare screenshots for the current model' })
    expect(JSON.stringify(result.value)).not.toContain('private detail')
  })

  it.each([
    ['another window', { ...shot, windowId: '8' }, {}],
    ['other dimensions than the stored image', { ...shot, pixelWidth: 2 }, {}],
    ['other dimensions than the original image', shot, {
      saveImages: async () => [{ ...imageRef, originalDimensions: { width: 3200, height: 2400 } }],
    }],
  ])('rejects a capture reporting %s', async (_name, reply, store) => {
    const { ctx, call, select } = await setup({ reply: method => method === 'screenshot' ? { result: reply } : undefined })
    vision(ctx, { store })
    await select()
    expect(await call('screenshot', target)).toMatchObject(failed('NATIVE_PROTOCOL'))
  })

  it.each([
    ['saveImages', 'image admission', new AttachmentError('too large', 'IMAGE_TOO_LARGE', { cause: new Error('limit 5') }),
      'IMAGE_TOO_LARGE', ['too large Cause: limit 5']],
    ['readImageRequest', 'model image preparation', new Error('codec missing'), 'SCREENSHOT_IMAGE_FAILED', ['codec missing No screenshot']],
    ['saveImage', 'image storage', 'disk', 'SCREENSHOT_IMAGE_FAILED', ['Image processing failed']],
  ])('names the failed stage when %s rejects', async (operation, stage, error, code, details) => {
    const { ctx, call, select } = await setup()
    vision(ctx, { store: { [operation]: async () => { throw error } } })
    await select()
    const result = await call('screenshot', target)
    expect(result).toMatchObject(failed(code))
    const text = JSON.stringify(result.content)
    for (const detail of [`Screenshot ${stage} failed for window 7 (1600x1200`, ...details]) expect(text).toContain(detail)
  })
})

describe('native parameters', () => {
  it('adds the configured limits to each operation that needs them', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'cua-paste-'))
    onTestFinished(async () => { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }) })
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, directory)
    const config = CuaConfig({})
    const { call, select, sent } = await setup({ backend: { nativeControls: true, maxControlMatches: 2 } })
    await select()
    await call('findApps', { query: 'ex' })
    expect(sent.at(-1)?.params).toEqual({ query: 'ex', maxAppMatches: config.maxAppMatches })
    expect((await call('paste', { ...target, text: 'hi' })).isError).toBe(false)
    expect(sent.at(-1)?.params).toMatchObject({
      text: 'hi', maxClipboardBytes: config.maxClipboardBytes, pasteReadTimeoutMs: config.pasteReadTimeoutMs,
      maxElements: config.maxElements, maxDepth: config.maxDepth,
    })
    await call('getState', target)
    await call('drag', { ...target, fromX: 0, fromY: 0, toX: 10, toY: 10, relative: true })
    expect(sent.at(-1)?.params).toMatchObject({ durationMs: config.dragDurationMs, steps: config.dragSteps })
    await call('getState', target, { find: { name: 'Save', role: 'AXButton' } })
    expect(sent.at(-1)?.params).toMatchObject({ findName: 'Save', findRole: 'AXButton' })
    await call('getState', target, { find: { name: 'Save' } })
    expect(sent.at(-1)?.params).toMatchObject({ findName: 'Save' })
    expect(sent.at(-1)?.params).not.toHaveProperty('findRole')
  })

  it.each([
    [undefined, [{ name: 'Example' }]],
    [true, [{ name: 'Example', pid: 42 }]],
  ])('exposes discovery PIDs only to a provider accepting PID selectors (%s)', async (acceptsPidSelector, expected) => {
    const { call } = await setup({
      backend: acceptsPidSelector ? { acceptsPidSelector } : {},
      reply: method => method === 'listApps' ? { result: [{ name: 'Example', pid: 42 }] } : undefined,
    })
    expect((await call('listApps', {})).value).toEqual(expected)
  })

  it.each([
    [{ windowId: '7', dispatched: true }, { dispatched: true }],
    ['activated', 'activated'],
  ])('returns an unobserved activation without the window id (%j)', async (reply, expected) => {
    const { call, select } = await setup({ reply: method => method === 'activate' ? { result: reply } : undefined })
    await select()
    expect((await call('activate', app)).value).toEqual(expected)
  })

  it.each([
    ['windows', { onCurrentSpace: true }],
    ['state', { onCurrentSpace: null }],
  ])('keeps the accepted selection when the %s read returns an invalid reply', async (observe, override) => {
    const { call } = await setup({ reply: method => method === 'getState' ? { result: {} }
      : method === 'listWindows' ? { result: [{ ...windowRecord, ...override }] } : undefined })
    const result = await call('getApp', { selector: 'Example' }, { observe })
    expect(result.isError).toBe(false)
    if (observe === 'state') expect(result.value).toMatchObject({ observationError: 'OBSERVATION_FAILED' })
    else expect(result.value).toMatchObject({ observation: [windowRecord] })
  })

  it('reports an invalid follow-up read without failing the dispatched input', async () => {
    const { call, select } = await setup({ reply: method => method === 'getState' ? { result: {} } : undefined })
    await select()
    expect((await call('pressKey', { ...target, key: 'a' }, { observe: 'state' })).value)
      .toEqual({ result: { dispatched: true }, observationError: 'OBSERVATION_FAILED' })
  })

  it('launches a selected application that is not running', async () => {
    const { call, methods } = await setup({ reply: method => method === 'getApp' || method === 'launchApp'
      ? { result: { ...defaultReply('getApp', {}) as object, running: method === 'launchApp' } } : undefined })
    expect((await call('getApp', { selector: 'Example' })).value).toMatchObject({ appHandle: 'fixture', running: true })
    expect(methods()).toEqual(['getApp', 'launchApp'])
  })

  it('rejects a launch that returns another handle', async () => {
    const { call } = await setup({ reply: method => method === 'getApp' || method === 'launchApp'
      ? { result: { ...defaultReply('getApp', {}) as object, running: false, ...method === 'launchApp' ? { appHandle: 'other' } : {} } }
      : undefined })
    expect(await call('getApp', { selector: 'Example' })).toMatchObject(failed('NATIVE_PROTOCOL'))
  })

  it('refuses a tool call that no agent owns', async () => {
    const { ctx, sent } = await setup()
    const result = await ctx.tools.execute({
      signal: new AbortController().signal, callId: ToolCallId('orphan'), name: 'cua', arguments: { method: 'listApps', params: {} },
    })
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain('requires an agent-owned execution')
    expect(sent).toEqual([])
  })

  it('checks coordinates before asking for system input', async () => {
    const { call, select, prompts, methods } = await setup()
    await select()
    expect(await call('click', { ...target, x: 1, y: 1, useSystemInput: true })).toMatchObject(failed('STALE_SNAPSHOT'))
    expect(prompts).toEqual(['cua-app-access'])
    expect(methods()).toEqual(['getApp'])
  })

  it('reports caller cancellation of an in-flight request as an abort', async () => {
    const { ctx, agent, methods } = await setup({ reply: method => method === 'listApps' ? 'hold' : undefined })
    const controller = new AbortController()
    const execution: Partial<ToolRunContext> = {
      signal: controller.signal, callId: ToolCallId('held'), rootCallId: ToolCallId('held'), name: 'cua', agent,
      token: Symbol() as ToolExecution['token'], arguments: {},
    }
    const pending = ctx.tools.get('cua')!.execute({ method: 'listApps', params: {} }, execution as ToolRunContext)
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError', cause: { code: 'NATIVE_CANCELLED' } })
    await vi.waitFor(() => { expect(methods()).toEqual(['listApps']) })
    controller.abort()
    await rejected
  })
})

describe('held input', () => {
  const held = { backend: { heldInputState: true } }

  it.each([
    ['sendKeyEvent', { ...app, key: 'shift', direction: 'down' }],
    ['toggleMouse', { ...target, mouseButton: 'left', direction: 'down' }],
  ])('releases input held through %s when the turn ends', async (method, params) => {
    const { agent, call, select, methods } = await setup(held)
    await select()
    expect((await call(method, params)).isError).toBe(false)
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await vi.waitFor(() => { expect(methods()).toContain('releaseHeldInputs') })
  })

  it('releases a held button through the route of its press without asking again', async () => {
    const { call, select, sent, prompts } = await setup(held)
    await select()
    await call('toggleMouse', { ...target, mouseButton: 'left', direction: 'down' })
    expect((await call('toggleMouse', { ...target, mouseButton: 'left', direction: 'up', useSystemInput: true })).isError).toBe(false)
    const release = sent.filter(item => item.method === 'toggleMouse').at(-1)
    expect(release?.params).not.toHaveProperty('useSystemInput')
    expect(prompts).toEqual(['cua-app-access'])
  })
})

describe('lifecycle', () => {
  it('logs a failed shared-transport shutdown', async () => {
    const disposeNative = vi.fn(async () => { throw new Error('socket stuck') })
    const { ctx } = await setup({ backend: { disposeNative } })
    const logged = vi.spyOn(ctx.logger, 'error').mockImplementation(() => ctx.logger)
    await ctx.fiber.dispose()
    expect(disposeNative).toHaveBeenCalledOnce()
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ message: 'dsh-cua helper cleanup failed' }))
  })

  it('logs a failed connection close at provider shutdown', async () => {
    const { ctx, call } = await setup({ closeFailure: () => new Error('helper stuck') })
    const logged = vi.spyOn(ctx.logger, 'error').mockImplementation(() => ctx.logger)
    await call('listApps', {})
    await ctx.fiber.dispose()
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ message: 'dsh-cua helper cleanup failed' }))
  })

  it('warns when the control overlay cannot be dismissed', async () => {
    const { ctx, agent, select, call } = await setup({
      backend: { controlOverlay: true },
      reply: method => method === 'dismissControlOverlay' ? { error: { code: 'NO_OVERLAY', message: 'gone' } } : undefined,
    })
    const warned = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => ctx.logger)
    await select()
    await call('getState', target)
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await vi.waitFor(() => {
      expect(warned).toHaveBeenCalledWith('Failed to dismiss the CUA control overlay: %s', expect.objectContaining({ code: 'NO_OVERLAY' }))
    })
  })

  it('ignores other session events and a turn end from a session without this agent', async () => {
    const { ctx, agent, select, call, methods } = await setup({ backend: { controlOverlay: true } })
    await select()
    await call('getState', target)
    agent.session.append('turn/start', { turn: 1 })
    ctx.sessions.create(SessionId('bare')).append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await call('getState', target)
    expect(methods()).not.toContain('dismissControlOverlay')
  })

  it('cancels and closes a disposed agent’s pending call, then refuses the agent', async () => {
    const { ctx, run, methods } = await setup({ reply: method => method === 'listApps' ? 'hold' : undefined })
    const handle = await ctx.agents.create({ sessionId: SessionId('short') })
    const request = { method: 'listApps', params: {} }
    const pending = run(request, handle.agent)
    await vi.waitFor(() => { expect(methods()).toEqual(['listApps']) })
    await handle.dispose()
    expect((await pending).isError).toBe(true)
    const late = await run(request, handle.agent)
    expect(late.isError).toBe(true)
    expect(JSON.stringify(late.content)).toContain('agent has been disposed')
    expect(methods()).toEqual(['listApps'])
  })

  it('finishes disposing an agent only after its admitted capture settles', async () => {
    const saving = Promise.withResolvers<ImageAttachmentRef[]>()
    const saveImages = vi.fn(() => saving.promise)
    const { ctx, run } = await setup()
    vision(ctx, { store: { saveImages } })
    const handle = await ctx.agents.create({ sessionId: SessionId('capture'), agentOptions: { provider: 'vision', model: 'see' } })
    await run({ method: 'getApp', params: { selector: 'Example' } }, handle.agent)
    const capture = run({ method: 'screenshot', params: target }, handle.agent)
    await vi.waitFor(() => { expect(saveImages).toHaveBeenCalled() })
    let disposed = false
    const disposal = handle.dispose().then(() => { disposed = true })
    await new Promise(resolve => setImmediate(resolve))
    expect(disposed).toBe(false)
    saving.resolve([imageRef])
    await disposal
    expect((await capture).isError).toBe(true)
  })

  it.each([
    ['replaces a lost connection for discovery', undefined, false],
    ['reports a failed close and replaces the connection afterwards', new Error('helper stuck'), true],
  ])('%s', async (_name, failure, firstRetryFails) => {
    let fail = failure
    const { call, channels } = await setup({ closeFailure: () => fail })
    await call('listApps', {})
    channels[0]!.stdout.end()
    await vi.waitFor(() => { expect(channels[0]!.stdout.readableEnded).toBe(true) })
    const retry = await call('listApps', {})
    expect(retry.isError).toBe(firstRetryFails)
    fail = undefined
    expect((await call('listApps', {})).isError).toBe(false)
    expect(channels).toHaveLength(2)
  })

  it('leaves a newer state alone when a second call on a lost connection settles', async () => {
    const answer = Promise.withResolvers<undefined>()
    const { ctx, call, channels, methods } = await setup({ reply: method => method === 'getCapabilities' ? 'hold' : undefined })
    ctx.on('user-questions/request', async ({ questions }) => {
      await answer.promise
      return { answers: [{ id: questions[0]!.id, selected: ['Allow for this session'] }] }
    }, { prepend: true })
    const selecting = call('getApp', { selector: 'Example' })
    await vi.waitFor(() => { expect(methods()).toEqual(['getApp']) })
    await new Promise(resolve => setImmediate(resolve))
    const lost = call('getCapabilities', {})
    await vi.waitFor(() => { expect(methods()).toEqual(['getApp', 'getCapabilities']) })
    channels[0]!.stdout.end()
    expect(await lost).toMatchObject(failed('NATIVE_EOF'))
    answer.resolve(undefined)
    expect((await selecting).isError).toBe(true)
    expect(await call('getState', target)).toMatchObject(failed('APP_ACCESS_REQUIRED'))
  })
})

describe('model guidance', () => {
  const section = async (ctx: Context, agent: Parameters<typeof assembleContextFor>[0]) =>
    (await ctx.systemPrompt.assemble(assembleContextFor(agent))).sections.find(item => item.name === 'computer-use:cua')?.text

  it('offers only the guidance a minimal provider supports and defers Chrome tabs to the chrome tool', async () => {
    const { ctx, agent } = await setup({ provider: { platform: 'windows', keyboard: [], methods: ['getApp', 'getState'] } })
    ctx.effect(() => ctx.tools.register({
      name: 'chrome', description: 'Chrome', parameters: { type: 'object', properties: {} },
      output: { schema: {}, render: () => [] }, execute: async () => null,
    }))
    const text = await section(ctx, agent)
    expect(text).toContain('Use the connected chrome tool for Chrome tabs.')
    expect(text).toContain('Verify movement before continuing.')
    for (const absent of ['readText', 'screenshot with appHandle', 'Use sequence', 'viewport', 'find:{name}', 'Use expect', '[42]',
      'Hover a parent row', 'New fi tab']) expect(text).not.toContain(absent)
  })

  it('adds guidance for each capability of a full provider', async () => {
    const { ctx, agent } = await setup({ backend: { nativeControls: true, maxControlMatches: 2, viewport: true, ocr: true } })
    const text = await section(ctx, agent)
    for (const present of ['prefer readText', 'screenshot with appHandle', 'Use sequence', 'observe:"viewport"', 'find:{name}',
      'Use expect', '[42]', 'Hover a parent row', 'Only request useSystemInput']) expect(text).toContain(present)
  })

  it('drops the section for an agent that cannot use the tool', async () => {
    const { ctx, agent } = await setup()
    agent.ctx.effect(() => agent.ctx.tools.restrict({ deny: ['cua'] }))
    expect(await section(ctx, agent)).toBeFalsy()
  })
})

describe('sequence and verification edges', () => {
  it('leaves modifier names to a helper on a platform without a known list', () => {
    const { request } = parseSequence({ method: 'sequence', params: { ...app, steps: [{ key: 'a', modifiers: ['hyper'] }, { text: 'b' }] } },
      { ...capabilities, platform: 'linux' }, CuaConfig({}), 'id')
    expect(request.actions[0]).toEqual({ method: 'pressKey', params: { ...app, key: 'a', modifiers: ['hyper'] } })
  })

  it('discards evidence that arrives after the budget has passed', async () => {
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    onTestFinished(() => { clock.mockRestore() })
    const plan = verificationPlan({ name: 'Save', timeoutMs: 100 }, target)
    const matches = vi.spyOn(plan, 'matches')
    const result = await verifyControl(plan, 10, new AbortController().signal, async () => { now = 100; return 'late' })
    expect(result).toEqual({ verification: 'timeout', observation: 'late' })
    expect(matches).not.toHaveBeenCalled()
  })
})
