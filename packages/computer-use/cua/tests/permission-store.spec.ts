/** A validating in-memory domain over real profile directories exercises permission storage and its file locks. */
import { createHash } from 'node:crypto'
import { access, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { DomainSpec } from '@deepseek-ai/dsh-storage-domain'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { CuaApplicationId } from '../src/application-types.ts'
import { CuaPermissionStore, type PermissionState } from '../src/permission-store.ts'

const appId = 'a'.repeat(64) as CuaApplicationId
const otherId = 'b'.repeat(64) as CuaApplicationId
const signal = new AbortController().signal
const identity = (id = appId) => ({ id, name: 'Fixture' })
const granted: PermissionState = { applications: { [appId]: { revoked: 0, always: identity(), sessions: {} } } }

/** Keeps raw documents by domain name and parses them through the spec on every open. */
function domains() {
  const documents = new Map<string, unknown>()
  const specs: DomainSpec[] = []
  const close = vi.fn(async () => {})
  const open = async (spec: DomainSpec) => {
    specs.push(spec)
    const schema = spec.global!.schema
    let value: unknown = schema.parse(documents.get(spec.name) ?? spec.global!.initial)
    const global = { get: () => value, set: async (next: unknown) => { value = next; documents.set(spec.name, next) } }
    return { global, close } as never
  }
  return { documents, specs, close, open: open as Context['storageDomain']['open'] }
}

async function setup(options: { profile?: boolean; storage?: boolean; waitMs?: number } = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const dir = await mkdtemp(join(tmpdir(), 'cua-permissions-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const storage = domains()
  if (options.profile ?? true) {
    const profile: Partial<Context['profileContext']> = { dir: `${dir}${sep}.` }
    ctx.provide('profileContext', profile as Context['profileContext'])
  }
  if (options.storage ?? true) {
    const facility: Partial<Context['storageDomain']> = { open: storage.open }
    ctx.provide('storageDomain', facility as Context['storageDomain'])
  }
  const real = await realpath(dir)
  const name = `cua_permissions_${createHash('sha256').update(real).digest('hex')}`
  return { store: new CuaPermissionStore(ctx, options.waitMs ?? 5_000), storage, dir: real, name }
}

const exists = (path: string) => access(path).then(() => true, () => false)
const read = (store: CuaPermissionStore) => store.withState(signal, transaction => transaction.state)

it.each([
  { profile: true, storage: true, persistent: true },
  { profile: true, storage: false, persistent: false },
  { profile: false, storage: true, persistent: false },
])('retains grants across restarts only with profile=$profile and storage=$storage', async ({ profile, storage, persistent }) => {
  const f = await setup({ profile, storage })
  expect(f.store.persistent).toBe(persistent)
})

it('keeps decisions in this process without a profile', async () => {
  const f = await setup({ profile: false })
  await f.store.withState(signal, transaction => transaction.save(granted))
  expect(await read(f.store)).toEqual(granted)
  expect(f.storage.specs).toEqual([])
  expect(await f.store.withApplication(appId, signal, async () => 'sent')).toBe('sent')
})

it('runs in-process operations one at a time and continues after one fails', async () => {
  const f = await setup({ profile: false })
  const gate = Promise.withResolvers<undefined>()
  const order: string[] = []
  const first = f.store.withState(signal, async () => { order.push('first'); await gate.promise; throw new Error('refused') })
  const failed = expect(first).rejects.toThrow('refused')
  const second = f.store.withState(signal, () => { order.push('second') })
  const cancel = new AbortController()
  const skipped = vi.fn()
  const third = expect(f.store.withState(cancel.signal, skipped)).rejects.toMatchObject({ name: 'AbortError' })
  cancel.abort()
  await vi.waitFor(() => { expect(order).toEqual(['first']) })
  gate.resolve(undefined)
  await Promise.all([failed, second, third])
  expect(order).toEqual(['first', 'second'])
  expect(skipped).not.toHaveBeenCalled()
})

it('refuses profile permissions when domain storage is missing', async () => {
  const f = await setup({ storage: false })
  const operation = vi.fn()
  await expect(f.store.withState(signal, operation)).rejects.toThrow('require storageDomain')
  expect(operation).not.toHaveBeenCalled()
})

it('reads and saves a profile-named domain under the profile lock', async () => {
  const f = await setup()
  const lock = join(f.dir, 'cua-permissions.lock')
  await f.store.withState(signal, async (transaction) => {
    expect(transaction.state).toEqual({ applications: {} })
    expect(await exists(lock)).toBe(true)
    await transaction.save(granted)
  })
  expect(await exists(lock)).toBe(false)
  expect(f.storage.documents.get(f.name)).toEqual(granted)
  expect(f.storage.specs[0]).toMatchObject({ name: f.name, version: 1 })
  expect(await read(f.store)).toEqual(granted)
  expect(f.storage.close).toHaveBeenCalledTimes(2)
})

it('closes the domain and releases the lock when the operation fails', async () => {
  const f = await setup()
  await expect(f.store.withState(signal, () => { throw new Error('refused') })).rejects.toThrow('refused')
  expect(f.storage.close).toHaveBeenCalledOnce()
  expect(await exists(join(f.dir, 'cua-permissions.lock'))).toBe(false)
})

const session = { identity: identity(otherId), decision: 'allow' as const, revision: 0 }
it.each([
  ['an always grant for another application', { always: identity(otherId) }, 'does not match its stored key'],
  ['an always denial for another application', { alwaysDeny: identity(otherId) }, 'does not match its stored key'],
  ['a Session decision for another application', { sessions: { s: session } }, 'does not match its stored key'],
  ['both an always grant and denial', { always: identity(), alwaysDeny: identity() }, 'both always allowed and always denied'],
])('rejects stored state holding %s', async (_name, fields, message) => {
  const f = await setup()
  f.storage.documents.set(f.name, { applications: { [appId]: { revoked: 0, sessions: {}, ...fields } } })
  const operation = vi.fn()
  await expect(f.store.withState(signal, operation)).rejects.toThrow(message)
  expect(operation).not.toHaveBeenCalled()
})

it('accepts matching denial and Session records', async () => {
  const f = await setup()
  const stored: PermissionState = { applications: { [appId]: {
    revoked: 1, alwaysDeny: identity(), sessions: { s: { ...session, identity: identity() } },
  } } }
  f.storage.documents.set(f.name, stored)
  expect(await read(f.store)).toEqual(stored)
})

it('holds a lease per application and does not block other applications', async () => {
  const f = await setup({ waitMs: 0 })
  const gate = Promise.withResolvers<undefined>()
  const entered = Promise.withResolvers<undefined>()
  const held = f.store.withApplication(appId, signal, async () => { entered.resolve(undefined); await gate.promise })
  await entered.promise
  expect(await exists(join(f.dir, `cua-application-${appId}.lock`))).toBe(true)
  const contender = vi.fn(async () => {})
  await expect(f.store.withApplication(appId, signal, contender)).rejects.toThrow('timed out waiting')
  expect(contender).not.toHaveBeenCalled()
  expect(await f.store.withApplication(otherId, signal, async () => 'other')).toBe('other')
  gate.resolve(undefined)
  await held
  expect(await exists(join(f.dir, `cua-application-${appId}.lock`))).toBe(false)
})

it('does not dispatch an application operation that was cancelled before admission', async () => {
  const f = await setup()
  const operation = vi.fn(async () => {})
  await expect(f.store.withApplication(appId, AbortSignal.abort(), operation)).rejects.toMatchObject({ name: 'AbortError' })
  expect(operation).not.toHaveBeenCalled()
})

it('drains accepted state and application operations, including failing ones', async () => {
  const f = await setup({ profile: false })
  const state = Promise.withResolvers<undefined>()
  const application = Promise.withResolvers<undefined>()
  const failed = expect(f.store.withState(signal, () => state.promise.then(() => { throw new Error('refused') }))).rejects.toThrow('refused')
  const sent = f.store.withApplication(appId, signal, () => application.promise)
  let drained = false
  const drain = f.store.drain().then(() => { drained = true })
  state.resolve(undefined)
  await failed
  expect(drained).toBe(false)
  application.resolve(undefined)
  await Promise.all([sent, drain])
  expect(drained).toBe(true)
})
