/** Provider selection and macOS preparation with the compiler, helper connection and executor replaced. */
import { Context } from '@deepseek-ai/cordis'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { apply as applyProvider, Config as ProviderConfig } from '../src/index.ts'
import { apply, Config } from '../src/macos/index.ts'
import type { NativeClientConfig } from '../src/native-client.ts'
import type { CuaBackend } from '../src/runtime.ts'

const native = vi.hoisted(() => ({
  install: vi.fn(), channel: vi.fn(), prepare: vi.fn(), architecture: vi.fn(() => 'arm64'), windows: vi.fn(),
}))
vi.mock('../src/runtime.ts', async original => ({ ...await original<typeof import('../src/runtime.ts')>(), installCua: native.install }))
vi.mock('../src/macos/shared-native.ts', () => ({ createSharedNativeChannel: native.channel }))
vi.mock('../src/macos/native-build.ts', () => ({ prepareNativeExecutable: native.prepare, nativeHostArchitecture: native.architecture }))
vi.mock('../src/windows/index.ts', () => ({ apply: native.windows, Config: (value: object) => value }))

beforeEach(() => { vi.clearAllMocks() })

function host() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const subprocess: Partial<SubprocessRuntime> = { spawn: vi.fn() }
  ctx.provide('subprocess', subprocess as SubprocessRuntime)
  return ctx
}

/** The backend handed to the shared executor by the last installation. */
const backend = () => native.install.mock.lastCall![2] as CuaBackend

/** Open a connection through the installed factory and return its activity settings. */
function activitySettings() {
  const owner = { subprocess: { spawn: vi.fn() } }
  const config = {} as NativeClientConfig
  backend().createChannel(owner, config)
  expect(native.channel).toHaveBeenLastCalledWith(owner, config, expect.anything())
  return native.channel.mock.lastCall![2] as Record<string, unknown>
}

it('uses a trusted custom helper with only the original helper features', async () => {
  const config = Config({ helperPath: '/fixture/helper' })
  const ctx = host()
  await apply(ctx, config, '/fixture/package')
  expect(native.prepare).not.toHaveBeenCalled()
  expect(backend()).toMatchObject({
    helperPath: '/fixture/helper', controlOverlay: false, viewport: false, nativeControls: false, ocr: false,
    heldInputState: true, acceptsPidSelector: true, capabilities: { platform: 'macos', systemInput: true },
  })
  expect(backend()).not.toHaveProperty('windowActivity')
  expect(activitySettings()).toEqual({ inputGap: config.inputGap, recentActivityWindowMs: 'off' })
})

it('rejects a relative custom helper path', async () => {
  await expect(apply(host(), Config({ helperPath: 'bin/helper' }), '/fixture/package')).rejects.toThrow('helperPath must be absolute')
  expect(native.install).not.toHaveBeenCalled()
})

it.each([30_000, 'off'] as const)('prepares the bundled helper with a recent activity window of %s', async (window) => {
  native.prepare.mockResolvedValue('/fixture/built')
  const config = Config({ recentActivityWindowMs: window, controlOverlayIdleMs: 25 })
  await apply(host(), config, '/fixture/package')
  expect(native.prepare).toHaveBeenCalledWith(expect.objectContaining({
    packageRoot: '/fixture/package', architecture: 'arm64', sourceSigning: 'ad-hoc',
    timeoutMs: config.buildTimeoutMs, graceMs: config.graceMs,
  }))
  expect(backend()).toMatchObject({ helperPath: '/fixture/built', controlOverlay: true, viewport: true, nativeControls: true, ocr: true })
  expect('windowActivity' in backend()).toBe(window !== 'off')
  expect(activitySettings()).toEqual({ inputGap: config.inputGap, recentActivityWindowMs: window, controlOverlayIdleMs: 25 })
})

it.each(['resolves', 'rejects'])('aborts preparation on disposal and waits until it %s', async (outcome) => {
  const build = Promise.withResolvers<string>()
  native.prepare.mockReturnValue(build.promise)
  const ctx = host()
  const applied = expect(apply(ctx, Config({}), '/fixture/package')).rejects.toThrow(/aborted|build stopped/)
  const { signal } = native.prepare.mock.lastCall![0] as { signal: AbortSignal }
  let disposed = false
  const disposal = ctx.fiber.dispose().then(() => { disposed = true })
  await vi.waitFor(() => { expect(signal.aborted).toBe(true) })
  expect(disposed).toBe(false)
  if (outcome === 'resolves') build.resolve('/fixture/built')
  else build.reject(new Error('build stopped'))
  await Promise.all([disposal, applied])
  expect(native.install).not.toHaveBeenCalled()
})

function onPlatform(platform: NodeJS.Platform) {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...original, value: platform })
  onTestFinished(() => { Object.defineProperty(process, 'platform', original) })
}

it('prepares nothing while Computer Use is disabled', async () => {
  await applyProvider(host(), ProviderConfig({}))
  expect(native.prepare).not.toHaveBeenCalled()
  expect(native.install).not.toHaveBeenCalled()
  expect(native.windows).not.toHaveBeenCalled()
})

it('passes profile preferences to the macOS provider on macOS', async () => {
  onPlatform('darwin')
  native.prepare.mockResolvedValue('/fixture/built')
  await applyProvider(host(), ProviderConfig({ enabled: true, blockSystemInput: false, native: { maxControlMatches: 3 } }))
  expect(native.install.mock.lastCall![1]).toMatchObject({ blockSystemInput: false, maxControlMatches: 3 })
  expect(native.windows).not.toHaveBeenCalled()
})

it('passes profile preferences to the Windows provider elsewhere', async () => {
  onPlatform('win32')
  const ctx = host()
  await applyProvider(ctx, ProviderConfig({ enabled: true, native: { helperPath: '/fixture/helper.exe' } }))
  expect(native.windows).toHaveBeenCalledWith(ctx, { helperPath: '/fixture/helper.exe', blockSystemInput: true },
    expect.stringContaining('cua'))
  expect(native.install).not.toHaveBeenCalled()
})
