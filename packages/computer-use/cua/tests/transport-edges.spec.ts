/** Less common connection states, response transforms and activity-notice cases. */
import { PassThrough, Writable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { NativeClient, type NativeChannel, type NativeClientConfig } from '../src/native-client.ts'
import { watchWindowActivity } from '../src/macos/recent-activity.ts'
import { ActionSchemaResult, DecodedScreenshotResult } from '../src/protocol.ts'
import type { ApplicationAccess } from '../src/application-access.ts'

const Request = z.object({ id: z.string(), method: z.string() })

function connection() {
  const stdout = new PassThrough()
  const done = Promise.withResolvers<undefined>()
  const requests: z.infer<typeof Request>[] = []
  const stdin = new Writable({ write(chunk, _encoding, callback) {
    requests.push(Request.parse(JSON.parse(String(chunk))))
    callback()
  } })
  const channel: NativeChannel = {
    stdin, stdout, done: done.promise, close() { done.resolve(undefined) }, waitForClose: () => done.promise,
  }
  const config = { maxRequestBytes: 1024, maxResponseBytes: 1024, timeoutMs: 60_000, screenshotTimeoutMs: 60_000, graceMs: 1000 }
  const client = new NativeClient({ subprocess: { spawn: vi.fn() } }, config as NativeClientConfig, () => channel)
  onTestFinished(() => client.dispose())
  const reply = (body: object) => { stdout.write(JSON.stringify({ id: requests.at(-1)!.id, ...body }) + '\n') }
  return { client, requests, reply }
}

it('dispatches a waiting request after the preview ahead of it is refused', async () => {
  const f = connection()
  const { signal } = new AbortController()
  const preview = expect(f.client.preview('a', '7', 640, signal)).rejects.toMatchObject({ code: 'WINDOW_GONE' })
  const operation = f.client.request('getState', {}, signal)
  f.reply({ error: { code: 'WINDOW_GONE', message: 'Closed' } })
  await preview
  await vi.waitFor(() => { expect(f.requests.map(request => request.method)).toEqual(['screenshot', 'getState']) })
  f.reply({ result: true })
  await expect(operation).resolves.toBe(true)
})

it('refuses a preview on an invalidated connection without writing', async () => {
  const f = connection()
  f.client.invalidate()
  await expect(f.client.preview('a', '7', 640, new AbortController().signal)).rejects.toMatchObject({ code: 'NATIVE_CLOSED' })
  expect(f.requests).toEqual([])
})

it('keeps a provider action schema and decodes screenshot bytes', () => {
  const schema = { type: 'object', properties: { argument: { type: 'string' } }, required: ['argument'], additionalProperties: false }
  expect(ActionSchemaResult.parse(schema)).toEqual(schema)
  const image = DecodedScreenshotResult.parse({
    mimeType: 'image/png', data: 'AQID', pixelWidth: 1, pixelHeight: 1, windowId: '7',
    bounds: { x: 0, y: 0, width: 1, height: 1 }, coordinateSpace: 'window-pixels',
  })
  expect(image.data).toEqual(Buffer.from([1, 2, 3]))
})

const row = { appHandle: 'fixture', windowId: '7', source: 'agent' }

function activity() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const record = watchWindowActivity(ctx, 30_000)
  const agent = {} as Agent
  const request = vi.fn<NativeClient['request']>().mockResolvedValue([row])
  const client: Partial<NativeClient> = { disposed: false, request }
  const run = vi.fn<(signal: AbortSignal) => Promise<void>>().mockResolvedValue(undefined)
  const access: Pick<ApplicationAccess, 'run'> = {
    run: async <T>(_client: NativeClient, _handle: unknown, signal: AbortSignal, dispatch: (signal: AbortSignal) => Promise<T>) => {
      await run(signal)
      return dispatch(signal)
    },
  }
  const use = () => { record(agent, client as NativeClient, access) }
  const step = (signal = new AbortController().signal) => ctx.waterfall('agent/pre-step', {
    agent, messages: [], turn: 1, step: 2, modelSelection: { provider: 'test', model: 'test' }, signal,
  }, async () => ({ kind: 'enter' as const, messages: [] }))
  use()
  return { ctx, use, step, request, client, run, warn }
}

it('stops polling a connection that has closed', async () => {
  const f = activity()
  Object.assign(f.client, { disposed: true })
  expect(await f.step()).toMatchObject({ messages: [] })
  Object.assign(f.client, { disposed: false })
  expect(await f.step()).toMatchObject({ messages: [] })
  expect(f.request).not.toHaveBeenCalled()
})

it.each([false, true])('logs a failed collection only while the step is live (cancelled: %s)', async (cancelled) => {
  const f = activity()
  const step = new AbortController()
  f.request.mockImplementation(async () => {
    if (cancelled) step.abort()
    throw new Error('helper gone')
  })
  expect(await f.step(step.signal)).toMatchObject({ messages: [] })
  expect(f.warn).toHaveBeenCalledTimes(cancelled ? 0 : 1)
})

it('forgets an expired watch after an empty drain and renews it on the next use', async () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  onTestFinished(() => { clock.mockRestore() })
  const f = activity()
  f.request.mockResolvedValue([])
  clock.mockReturnValue(20_000)
  f.use()
  clock.mockReturnValue(40_000)
  await f.step()
  await f.step()
  expect(f.request).toHaveBeenCalledTimes(2)
  clock.mockReturnValue(50_000)
  await f.step()
  await f.step()
  expect(f.request).toHaveBeenCalledTimes(3)
})

it('keeps hits for the next step when this one is cancelled during the permission check', async () => {
  const f = activity()
  const step = new AbortController()
  f.run.mockImplementationOnce(async () => { step.abort() })
  expect(await f.step(step.signal)).toMatchObject({ messages: [] })
  f.request.mockResolvedValue([])
  expect(await f.step()).toMatchObject({ messages: [{ source: { kind: 'cua-activity' } }] })
})

it('adds no notice when permission for every touched app was withdrawn', async () => {
  const f = activity()
  f.run.mockRejectedValue(new Error('revoked'))
  expect(await f.step()).toMatchObject({ messages: [] })
  expect(f.run).toHaveBeenCalledOnce()
})
