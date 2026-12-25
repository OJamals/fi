/** Settings-page controls over a scripted native connection: dispatch order, reconnection, disposal and saved decisions. */
import { PassThrough, Writable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { installCuaAccess } from '../src/access.ts'
import type { CuaApplicationId } from '../src/access-types.ts'
import type { NativeChannel, NativeClientConfig } from '../src/native-client.ts'
import type { CuaPermissionStore, PermissionTransaction } from '../src/permission-store.ts'

const Frame = z.union([
  z.object({ type: z.literal('cancel'), id: z.string() }),
  z.object({ id: z.string(), method: z.string(), params: z.record(z.string(), z.json()) }),
])
const mac = {
  platform: 'darwin', accessibility: true, screenRecording: false,
  helper: { pid: 10, name: 'helper' }, parent: { pid: 9, path: '/fixture/host' },
}
const windows = { platform: 'windows', sessionLocked: null, captureAvailable: true, elevated: false, helper: {} }
const nativeConfig: NativeClientConfig = {
  helperPath: '/fixture/helper', cwd: '/fixture', timeoutMs: 60_000, connectTimeoutMs: 5000, screenshotTimeoutMs: 5000,
  axTimeoutMs: 1000, maxRequestBytes: 4096, maxResponseBytes: 4096, graceMs: 1000, textEventIntervalMs: 1, maxClickHoldMs: 5000,
}

function connection(closeError?: Error) {
  const stdout = new PassThrough()
  const done = Promise.withResolvers<undefined>()
  const requests: Array<{ id: string; method: string; params: Record<string, JsonValue> }> = []
  const reply = (result: JsonValue) => { stdout.write(JSON.stringify({ id: requests.at(-1)!.id, result }) + '\n') }
  const stdin = new Writable({ write(chunk, _encoding, callback) {
    const frame = Frame.parse(JSON.parse(String(chunk)))
    callback()
    if ('type' in frame) stdout.write(JSON.stringify({ id: frame.id, error: { code: 'NATIVE_CANCELLED', message: 'Cancelled' } }) + '\n')
    else requests.push(frame)
  } })
  const channel: NativeChannel = {
    stdin, stdout, done: done.promise, close() { done.resolve(undefined) },
    waitForClose: () => closeError ? Promise.reject(closeError) : done.promise,
  }
  return { channel, requests, reply, exit: () => { done.resolve(undefined) } }
}

function setup(connections = [connection()]) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const pending = [...connections]
  const createChannel = vi.fn(() => pending.shift()!.channel)
  const grant = { id: 'a'.repeat(64) as CuaApplicationId, name: 'Fixture' }
  let state: PermissionTransaction['state'] = {
    applications: { [grant.id]: { revoked: 0, always: grant, sessions: {} } },
  }
  const store: Partial<CuaPermissionStore> = {
    persistent: true,
    drain: () => Promise.resolve(),
    withState: async <T>(_signal: AbortSignal, operation: (transaction: PermissionTransaction) => T | Promise<T>) =>
      operation({ state, save: async (next) => { state = next } }),
  }
  const permissionParameters = vi.fn((method: string, permission: string, locale: string) => ({ method, permission, locale }))
  const access = installCuaAccess(ctx, {
    native: nativeConfig, createChannel, permissionParameters, preview: false,
    limits: { previewSize: 640, previewIntervalMs: 750, previewIdleMs: 30_000 },
    store: store as CuaPermissionStore,
  })
  return { ctx, access, createChannel, grant }
}

/** Wait until the scripted helper has received its given number of requests. */
const received = (helper: ReturnType<typeof connection>, count: number) =>
  vi.waitFor(() => { expect(helper.requests).toHaveLength(count) })

it.each([mac, windows])('reports $platform permission observations from the native helper', async (observation) => {
  const helper = connection()
  const { ctx } = setup([helper])
  const status = ctx.cuaAccess.systemStatus()
  await received(helper, 1)
  expect(helper.requests[0]).toMatchObject({ method: 'permissionStatus', params: {} })
  helper.reply(observation)
  await expect(status).resolves.toEqual(observation)
})

it('rejects a permission observation that is not a known platform record', async () => {
  const helper = connection()
  const { ctx } = setup([helper])
  const status = ctx.cuaAccess.systemStatus()
  await received(helper, 1)
  helper.reply({ platform: 'linux' })
  await expect(status).rejects.toThrow(z.ZodError)
})

it('sends provider-owned parameters for a permission request', async () => {
  const helper = connection()
  const { ctx } = setup([helper])
  const result = ctx.cuaAccess.requestPermission('screenRecording', 'de-DE')
  await received(helper, 1)
  expect(helper.requests[0]).toMatchObject({
    method: 'requestPermission', params: { method: 'requestPermission', permission: 'screenRecording', locale: 'de-DE' },
  })
  helper.reply(mac)
  await expect(result).resolves.toEqual(mac)
})

it('sends queued controls one at a time over one connection', async () => {
  const helper = connection()
  const { ctx, createChannel } = setup([helper])
  const first = ctx.cuaAccess.systemStatus()
  const second = ctx.cuaAccess.systemStatus()
  await received(helper, 1)
  helper.reply(mac)
  await first
  await received(helper, 2)
  helper.reply(windows)
  await expect(second).resolves.toEqual(windows)
  expect(createChannel).toHaveBeenCalledOnce()
})

it('opens a new connection after a request fails with the helper', async () => {
  const broken = connection(), replacement = connection()
  const { ctx, createChannel } = setup([broken, replacement])
  const failed = ctx.cuaAccess.systemStatus()
  await received(broken, 1)
  broken.exit()
  await expect(failed).rejects.toMatchObject({ code: 'NATIVE_EXITED' })
  const next = ctx.cuaAccess.systemStatus()
  await received(replacement, 1)
  replacement.reply(mac)
  await expect(next).resolves.toEqual(mac)
  expect(createChannel).toHaveBeenCalledTimes(2)
})

it.each(['closes', 'fails to close'])('replaces a helper that exited while idle when it %s', async (outcome) => {
  const error = new Error('close failed')
  const idle = connection(outcome === 'closes' ? undefined : error), replacement = connection()
  const { ctx } = setup([idle, replacement])
  const first = ctx.cuaAccess.systemStatus()
  await received(idle, 1)
  idle.reply(mac)
  await first
  idle.exit()
  if (outcome === 'fails to close') await expect(ctx.cuaAccess.systemStatus()).rejects.toBe(error)
  const next = ctx.cuaAccess.systemStatus()
  await received(replacement, 1)
  replacement.reply(windows)
  await expect(next).resolves.toEqual(windows)
})

it('cancels the active control, refuses queued and later ones, and closes the helper on disposal', async () => {
  const helper = connection()
  const close = vi.spyOn(helper.channel, 'close')
  const { ctx, access } = setup([helper])
  const cua = ctx.cuaAccess
  const active = expect(cua.systemStatus()).rejects.toMatchObject({ code: 'NATIVE_CANCELLED' })
  const queued = expect(cua.systemStatus()).rejects.toThrow('This operation was aborted')
  await received(helper, 1)
  await access.dispose()
  await Promise.all([active, queued])
  expect(close).toHaveBeenCalled()
  await expect(cua.systemStatus()).rejects.toThrow('This operation was aborted')
  expect(helper.requests).toHaveLength(1)
})

it('lists a saved grant and removes it on revoke without a native helper', async () => {
  const { ctx, grant, createChannel } = setup()
  expect(await ctx.cuaAccess.applications()).toEqual({ allowedApps: [grant], blockedApps: [], persistentAvailable: true })
  await ctx.cuaAccess.revoke(grant.id)
  expect(await ctx.cuaAccess.applications()).toMatchObject({ allowedApps: [], blockedApps: [] })
  expect(createChannel).not.toHaveBeenCalled()
})
