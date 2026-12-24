/** Regression tests for Loader's `_pendingInitCount` fast-path counter. */
import { Context, Service } from '@deepseek-ai/cordis'
import { Entry, Loader } from '@deepseek-ai/cordis-plugin-loader'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createEntry(loader: Loader, id: string, name: string): Entry {
  const entry = new Entry(loader)
  entry.parent = loader.root
  entry.options = { id, name }
  loader.store[id] = entry
  return entry
}

describe('Loader pending-init counter', () => {
  it('increments once across concurrent Entry.init() calls and skips getTasks() while pending', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(Loader)
    const loader = ctx.loader
    const importGate = deferred<{ apply: () => void }>()
    vi.spyOn(loader, 'import').mockImplementation(() => importGate.promise)
    const getTasksSpy = vi.spyOn(loader, 'getTasks')

    const entry = createEntry(loader, 'slow', 'slow-plugin')
    const first = entry.init()
    const second = entry.init()
    expect(loader._pendingInitCount).toBe(1)

    // With await enabled, Service.check() must short-circuit via _pendingInitCount without calling getTasks().
    const resolveSpy = vi.spyOn(Service.prototype, Service.resolveConfig).mockReturnValue({ await: true })
    onTestFinished(() => { resolveSpy.mockRestore() })
    expect(loader[Service.check]()).toBe(false)
    expect(getTasksSpy).not.toHaveBeenCalled()

    importGate.resolve({ apply() {} })
    await Promise.all([first, second])
    expect(loader._pendingInitCount).toBe(0)
    expect(loader[Service.check]()).toBe(true)
  })

  it('decrements on import failure and skips getTasks() in notify while another entry is initializing', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(Loader)
    const loader = ctx.loader
    const secondGate = deferred<{ apply: () => void }>()
    vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
    vi.spyOn(loader, 'import').mockImplementation((name) => {
      if (name === 'broken-plugin') return Promise.reject(new Error('boom'))
      if (name === 'slow-plugin') return secondGate.promise
      return Promise.resolve({ apply() {} })
    })

    const broken = createEntry(loader, 'broken', 'broken-plugin')
    await broken.init()
    expect(loader._pendingInitCount).toBe(0)

    const getTasksSpy = vi.spyOn(loader, 'getTasks')
    const notifySpy = vi.spyOn(ctx.reflect, 'notify')
    const slow = createEntry(loader, 'slow', 'slow-plugin')
    const slowInit = slow.init()
    const fast = createEntry(loader, 'fast', 'fast-plugin')
    await fast.init()
    await fast.fiber?.await()

    expect(loader._pendingInitCount).toBe(1)
    expect(getTasksSpy).not.toHaveBeenCalled()
    expect(notifySpy).not.toHaveBeenCalledWith(['loader'])

    secondGate.resolve({ apply() {} })
    await slowInit
    await slow.fiber?.await()
    expect(loader._pendingInitCount).toBe(0)
    expect(notifySpy).toHaveBeenCalledWith(['loader'])
  })
})
