/** Preview bookkeeping over a fake application policy and native connection. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { expect, it, onTestFinished, vi } from 'vitest'
import { LivePreview } from '../src/live-preview.ts'
import type { ApplicationAccess } from '../src/application-access.ts'
import type { NativeClient } from '../src/native-client.ts'
import type { CuaAppHandle } from '../src/types.ts'

const handle = 'app' as CuaAppHandle
const frame = {
  mimeType: 'image/png', data: 'AAAA', pixelWidth: 1, pixelHeight: 1, windowId: '7',
  bounds: { x: 0, y: 0, width: 1, height: 1 }, coordinateSpace: 'window-points',
}
const agent = (id: string) => ({ id }) as Agent

function setup() {
  const lifetime = new AbortController()
  const viewer = new AbortController()
  const preview = vi.fn<NativeClient['preview']>().mockResolvedValue(frame)
  const client: Partial<NativeClient> = { disposed: false, preview }
  const run: ApplicationAccess['run'] = (_client, _handle, signal, dispatch) => dispatch(signal)
  const monitor = new LivePreview({ run, consentSession: owner => owner.id },
    { previewSize: 64, previewIntervalMs: 10, previewIdleMs: 60_000 }, true, lifetime.signal)
  const owner = agent('session')
  const native = client as NativeClient
  onTestFinished(() => { lifetime.abort(); viewer.abort() })
  const watch = (selection: Parameters<LivePreview['watch']>[1] = null, session = owner.id) =>
    monitor.watch(session, selection, viewer.signal)[Symbol.asyncIterator]()
  /** Select the application and return the preview identifier of its window. */
  const select = async () => {
    monitor.selected(owner, native, handle, 'Editor')
    monitor.record(owner, native, handle, '7', 'getState')
    const status = await watch().next()
    if (status.done || !status.value?.preview) throw Error('Missing window selection')
    return status.value.preview
  }
  return { monitor, lifetime, viewer, preview, client, native, owner, watch, select }
}

it.each([
  ['getState', 'reading'], ['listWindows', 'reading'], ['typeText', 'typing'], ['setValue', 'typing'],
  ['scroll', 'scrolling'], ['invoke', 'pointing'], ['drag', 'pointing'], ['toggleMouse', 'pointing'], ['activate', 'working'],
])('labels %s as %s', async (method, action) => {
  const f = setup()
  f.monitor.selected(f.owner, f.native, handle, 'Editor')
  f.monitor.record(f.owner, f.native, handle, '7', method)
  expect((await f.watch().next()).value).toMatchObject({ application: 'Editor', action })
})

it('notifies a viewer only when the action label changes', async () => {
  const f = setup()
  await f.select()
  const status = f.watch()
  await status.next()
  const next = status.next()
  let settled = false
  void next.then(() => { settled = true })
  f.monitor.record(f.owner, f.native, handle, '7', 'screenshot')
  f.monitor.selected(f.owner, f.native, handle, 'Editor')
  await Promise.resolve()
  expect(settled).toBe(false)
  f.monitor.record(f.owner, f.native, handle, '7', 'click')
  expect((await next).value).toMatchObject({ action: 'pointing' })
})

it.each(['unapproved handle', 'closed connection', 'disposed provider'])('records no activity for an %s', async (reason) => {
  const f = setup()
  if (reason !== 'unapproved handle') f.monitor.selected(f.owner, { disposed: false } as NativeClient, handle, 'Other')
  if (reason === 'closed connection') Object.assign(f.client, { disposed: true })
  if (reason === 'disposed provider') f.lifetime.abort()
  if (reason !== 'unapproved handle') f.monitor.selected(f.owner, f.native, handle, 'Editor')
  else f.monitor.record(f.owner, f.native, handle, '7', 'click')
  const status = await f.watch(null, agent('session').id).next()
  if (reason === 'disposed provider') expect(status.done).toBe(true)
  else if (reason === 'closed connection') expect(status.value).toMatchObject({ application: 'Other' })
  else expect(status.value).toBeNull()
})

it('ends only the activity of the disposed session or delegated owner', async () => {
  const f = setup()
  const delegated = agent('child')
  const unrelated = agent('unrelated')
  await f.select()
  f.monitor.end(unrelated)
  expect((await f.watch().next()).value).toMatchObject({ application: 'Editor' })
  f.monitor.end(f.owner)
  expect((await f.watch().next()).value).toBeNull()
  f.monitor.record(delegated, f.native, handle, '7', 'click')
  f.monitor.end(delegated)
  expect((await f.watch(null, delegated.id).next()).value).toBeNull()
})

it('ends activity one idle period after the latest call', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const f = setup()
  await f.select()
  await vi.advanceTimersByTimeAsync(59_999)
  f.monitor.record(f.owner, f.native, handle, '7', 'getState')
  await vi.advanceTimersByTimeAsync(59_999)
  expect((await f.watch().next()).value).toMatchObject({ application: 'Editor' })
  await vi.advanceTimersByTimeAsync(1)
  expect((await f.watch().next()).value).toBeNull()
})

it('waits for the next interval when the helper is busy', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const f = setup()
  f.preview.mockResolvedValueOnce(undefined)
  const stream = f.watch(await f.select())
  const next = stream.next()
  await vi.advanceTimersByTimeAsync(10)
  expect((await next).value).toMatchObject({ png: 'AAAA' })
  expect(f.preview).toHaveBeenCalledTimes(2)
})

it.each(['returns', 'rejects'])('discards a capture that %s after its window was replaced', async (outcome) => {
  const f = setup()
  const capture = Promise.withResolvers<typeof frame>()
  f.preview.mockReturnValueOnce(capture.promise)
  const stream = f.watch(await f.select())
  const next = stream.next()
  await vi.waitFor(() => { expect(f.preview).toHaveBeenCalled() })
  f.monitor.record(f.owner, f.native, handle, '8', 'getState')
  if (outcome === 'returns') capture.resolve(frame)
  else capture.reject(new Error('closed'))
  const result = await next
  if (result.done) throw Error('The viewer ended')
  const { value } = result
  expect(value).toMatchObject({ application: 'Editor' })
  expect(value).not.toHaveProperty('png')
  expect(value).not.toHaveProperty('unavailable')
})

it('marks an oversized frame unavailable and stops capturing', async () => {
  const f = setup()
  f.preview.mockResolvedValue({ ...frame, pixelWidth: 65 })
  const stream = f.watch(await f.select())
  expect((await stream.next()).value).toMatchObject({ unavailable: true })
  const next = stream.next()
  f.monitor.end(f.owner)
  expect((await next).value).toBeNull()
  expect(f.preview).toHaveBeenCalledOnce()
})
