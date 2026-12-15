// @vitest-environment jsdom
import type { ModelCatalog } from '@deepseek-ai/dsh-api-remotes/client'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { describe, expect, it, vi } from 'vitest'
import { ModelCatalogDirectory } from '../src/client/catalog.ts'

const catalog = (model: string): ModelCatalog => ({
  default: { provider: 'fixture', model },
  routableProviders: ['fixture'],
  groups: [{ id: 'fixture', name: 'Fixture', models: [{ id: model, name: model }] }],
  failures: [],
})

function directory(models: () => Promise<unknown>): ModelCatalogDirectory {
  // The providing plugin's context, scripted down to the one method it calls.
  return new ModelCatalogDirectory({ remote: { session: { modelCatalog: models } } } as never)
}

describe('ModelCatalogDirectory', () => {
  it('reloads provider-local failures and caches the recovered catalog', async () => {
    const partial = { ...catalog('available'), failures: [{ id: 'cline', name: 'Cline', message: 'fetch failed' }] }
    const recovered = catalog('recovered')
    const pending = Promise.withResolvers<unknown>()
    const models = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: partial })
      .mockReturnValueOnce(pending.promise)
    const subject = directory(models)
    await expect(subject.load()).resolves.toEqual(partial)

    const retry = subject.load()
    expect(subject.load()).toBe(retry)
    expect(models).toHaveBeenCalledTimes(2)
    expect(subject.store.getSnapshot()).toMatchObject({ status: 'loading', value: partial })
    pending.resolve({ ok: true, value: recovered })
    await expect(retry).resolves.toEqual(recovered)
    await expect(subject.load()).resolves.toEqual(recovered)
    expect(models).toHaveBeenCalledTimes(2)
    await expect(JSON.stringify(subject.store.getSnapshot(), null, 2) + '\n')
      .toMatchFileSnapshot('./expected/partial-catalog-retry.txt')
  })

  it('shares one failing request, exposes the RPC error, and permits a retry', async () => {
    const models = vi.fn()
      .mockResolvedValueOnce({
        ok: false, error: new RemoteError('gateway/internal', 'catalog offline', {}),
      })
      .mockResolvedValueOnce({ ok: true, value: catalog('recovered') })
    const subject = directory(models)

    const first = subject.load()
    expect(subject.load()).toBe(first)
    await expect(first).rejects.toThrow('gateway/internal: catalog offline')
    expect(subject.store.getSnapshot()).toMatchObject({ status: 'error', error: 'gateway/internal: catalog offline' })
    await expect(subject.load()).resolves.toEqual(catalog('recovered'))
    expect(models).toHaveBeenCalledTimes(2)
  })

  it('does not publish a successful result from an invalidated generation', async () => {
    const first = Promise.withResolvers<unknown>()
    const second = Promise.withResolvers<unknown>()
    const models = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const subject = directory(models)

    const stale = subject.load()
    subject.resetGeneration()
    first.resolve({ ok: true, value: catalog('stale') })
    await expect(stale).resolves.toEqual(catalog('stale'))
    expect(subject.store.getSnapshot()).toMatchObject({ value: null, status: 'loading' })
    second.resolve({ ok: true, value: catalog('fresh') })
    await vi.waitFor(() => {
      expect(subject.store.getSnapshot()).toMatchObject({ value: catalog('fresh'), status: 'ready' })
    })
  })

  it('does not publish a failure from an invalidated generation', async () => {
    const first = Promise.withResolvers<unknown>()
    const second = Promise.withResolvers<unknown>()
    const models = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const subject = directory(models)

    const stale = subject.load()
    subject.resetGeneration()
    first.reject(new Error('stale failure'))
    await expect(stale).rejects.toThrow('stale failure')
    expect(subject.store.getSnapshot()).toMatchObject({ value: null, status: 'loading', error: null })
    second.resolve({ ok: true, value: catalog('fresh') })
    await vi.waitFor(() => {
      expect(subject.store.getSnapshot()).toMatchObject({ value: catalog('fresh'), status: 'ready' })
    })
  })

  it('contains refresh failures while retaining old data and clears it on a failed Host reset', async () => {
    const models = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: catalog('old') })
      .mockRejectedValueOnce('refresh failed')
      .mockRejectedValueOnce(new Error('reset failed'))
    const subject = directory(models)
    await subject.load()

    subject.refresh()
    await vi.waitFor(() => {
      expect(subject.store.getSnapshot()).toEqual({
        value: catalog('old'), status: 'error', error: 'refresh failed',
      })
    })

    subject.resetGeneration()
    await vi.waitFor(() => {
      expect(subject.store.getSnapshot()).toEqual({
        value: null, status: 'error', error: 'reset failed',
      })
    })
  })
})

it('revalidates once per interval while visible and catches up after an offline period', async () => {
  vi.useFakeTimers()
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  const models = vi.fn().mockResolvedValueOnce({ ok: true, value: { ...catalog('one'), refreshAfterMs: 1000 } })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ ok: true, value: { ...catalog('two'), refreshAfterMs: 1000 } })
  const subject = directory(models)
  const dispose = subject.watch()
  try {
    await subject.load()
    await vi.advanceTimersByTimeAsync(1000)
    expect(subject.store.getSnapshot()).toMatchObject({ status: 'ready', value: catalog('one') })
    online.mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(models).toHaveBeenCalledTimes(2)
    online.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(1)
    expect(subject.store.getSnapshot()).toMatchObject({ value: catalog('two') })
    dispose()
    await vi.advanceTimersByTimeAsync(2000)
    expect(models).toHaveBeenCalledTimes(3)
  } finally { dispose(); online.mockRestore(); vi.useRealTimers() }
})

it('coalesces related change events and drops failed providers from a background result', async () => {
  const first = catalog('one')
  const partial = { ...first, groups: [], routableProviders: [], failures: [{ id: 'fixture', name: 'Fixture', message: 'down' }] }
  const models = vi.fn().mockResolvedValueOnce({ ok: true, value: first }).mockResolvedValueOnce({ ok: true, value: partial })
  const subject = directory(models)
  subject.refresh()
  subject.refresh()
  await Promise.resolve()
  await expect(subject.load()).resolves.toBe(first)
  expect(models).toHaveBeenCalledTimes(1)
  await expect(subject.load(true)).resolves.toBe(partial)
  expect(subject.store.getSnapshot().value).toBe(partial)
})

it('recovers automatically after a failed first load and spaces retries after a failed change event', async () => {
  vi.useFakeTimers()
  const models = vi.fn().mockRejectedValueOnce(new Error('disconnected'))
    .mockResolvedValueOnce({ ok: true, value: { ...catalog('one'), refreshAfterMs: 1000 } })
    .mockRejectedValueOnce(new Error('transient'))
    .mockResolvedValue({ ok: true, value: { ...catalog('two'), refreshAfterMs: 1000 } })
  const subject = directory(models)
  const dispose = subject.watch()
  try {
    await expect(subject.load()).rejects.toThrow('disconnected')
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(1)
    expect(subject.store.getSnapshot().value).toMatchObject(catalog('one'))
    subject.refresh()
    await vi.advanceTimersByTimeAsync(999)
    expect(models).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(subject.store.getSnapshot().value).toMatchObject(catalog('two'))
  } finally { dispose(); vi.useRealTimers() }
})
