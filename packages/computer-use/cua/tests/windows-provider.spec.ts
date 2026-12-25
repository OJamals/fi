/** The Windows provider prepares its helper and hands it to the shared CUA pipeline; its transport reports bridge failures. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { once } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import type { SubprocessHandle, SubprocessOutcome, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { NativeClientConfig } from '../src/native-client.ts'
import { installCua, type CuaBackend } from '../src/runtime.ts'
import { apply, Config, inject, name } from '../src/windows/index.ts'
import { connectWindowsPipe } from '../src/windows/native-transport.ts'
import { prepareWsl, retainWslHelper, windowsHost } from '../src/windows/windows-host.ts'

const runtimes = vi.hoisted(() => [] as {
  args: unknown[]
  connect: ReturnType<typeof import('vitest').vi.fn>
  dispose: ReturnType<typeof import('vitest').vi.fn>
}[])

vi.mock('../src/runtime.ts', async original => ({
  ...await original<typeof import('../src/runtime.ts')>(),
  installCua: vi.fn(),
}))
vi.mock('../src/windows/native-runtime.ts', () => ({
  WindowsNativeRuntime: class {
    connect = vi.fn(() => 'channel')
    dispose = vi.fn(async () => {})
    constructor(...args: unknown[]) { runtimes.push({ args, connect: this.connect, dispose: this.dispose }) }
  },
}))
vi.mock('../src/windows/windows-host.ts', () => ({
  windowsHost: vi.fn(), prepareWsl: vi.fn(), retainWslHelper: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(installCua).mockReset()
  vi.mocked(windowsHost).mockReset().mockReturnValue('windows')
  vi.mocked(prepareWsl).mockReset().mockResolvedValue({ architecture: 'arm64', cacheDirectory: '/cache' })
  vi.mocked(retainWslHelper).mockReset().mockResolvedValue('/cache/retained.exe')
  runtimes.length = 0
})

function stubProcess(key: 'platform' | 'arch', value: string) {
  const original = Object.getOwnPropertyDescriptor(process, key)!
  Object.defineProperty(process, key, { value, configurable: true })
  onTestFinished(() => { Object.defineProperty(process, key, original) })
}

/** An installed package holding one helper per requested architecture. */
async function installedPackage(architecture: 'x64' | 'arm64') {
  const root = await mkdtemp(join(tmpdir(), 'cua-windows-provider-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const directory = join(root, 'windows', 'bin', `win-${architecture}`)
  await mkdir(directory, { recursive: true })
  const helper = join(directory, 'dsh-cua-windows.exe')
  await writeFile(helper, 'helper')
  return { root, helper }
}

function context() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const spawn = vi.fn<SubprocessRuntime['spawn']>()
  const subprocess: Partial<Context['subprocess']> = { spawn }
  ctx.provide('subprocess', subprocess as Context['subprocess'])
  return { ctx, spawn }
}

function installedBackend(): CuaBackend {
  expect(installCua).toHaveBeenCalledOnce()
  return vi.mocked(installCua).mock.calls[0]![2]
}

it('declares its loader identity and the services preparation needs', () => {
  expect(name).toBe('cua-windows')
  expect(inject).toEqual(['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents'])
})

it('defaults Windows deadlines and waiting policy', () => {
  expect(Config({})).toMatchObject({
    timeoutMs: 60_000, connectTimeoutMs: 600_000, screenshotTimeoutMs: 60_000, axTimeoutMs: 60_000, graceMs: 60_000,
    windowsPowerShellPath: 'powershell.exe', pollIntervalMs: 25, maxControlMatches: 20, textEventIntervalMs: 0,
  })
})

it.each(['maxRequestBytes', 'maxResponseBytes', 'maxClipboardBytes'] as const)('limits %s to a signed 32-bit size', (field) => {
  expect(() => Config({ [field]: 2 ** 31 })).toThrow()
})

it('installs the bundled helper with native controls, OCR and a lazily disposed pipe runtime', async () => {
  const pkg = await installedPackage('x64')
  stubProcess('platform', 'win32')
  stubProcess('arch', 'x64')
  const { ctx } = context()
  const config = Config({ maxDiffNotifications: 9, maxControlMatches: 3 })
  await apply(ctx, config, pkg.root)
  const backend = installedBackend()
  expect(backend).toMatchObject({ helperPath: pkg.helper, nativeControls: true, maxControlMatches: 3, ocr: true,
    heldInputState: true, capabilities: { platform: 'windows', systemInput: true, coordinateSpace: 'screenshot-pixels' } })
  expect(backend.capabilities.methods).toContain('screenshot')
  expect(runtimes).toHaveLength(1)
  expect(runtimes[0]!.args).toEqual([ctx, 25, 'pipe'])
  const native = { helperPath: pkg.helper } as NativeClientConfig
  expect(backend.createChannel({ subprocess: ctx.subprocess }, native)).toBe('channel')
  expect(runtimes[0]!.connect).toHaveBeenCalledWith({
    helperPath: pkg.helper, inputGap: config.inputGap, recentActivityWindowMs: 'off', maxDiffNotifications: 9,
  })
  expect(backend.permissionParameters('requestPermission', 'accessibility', 'en')).toEqual({ permission: 'accessibility' })
  await backend.disposeNative!()
  expect(runtimes[0]!.dispose).toHaveBeenCalledOnce()
  expect(prepareWsl).not.toHaveBeenCalled()
})

it('uses an absolute helper override without native controls or OCR', async () => {
  const { ctx, spawn } = context()
  const helperPath = join(tmpdir(), 'custom-helper.exe')
  await apply(ctx, Config({ helperPath }), join(tmpdir(), 'unused-package'))
  const backend = installedBackend()
  expect(backend).toMatchObject({ helperPath, ocr: false })
  expect(backend).not.toHaveProperty('nativeControls')
  expect(backend).not.toHaveProperty('maxControlMatches')
  expect(spawn).not.toHaveBeenCalled()
})

it('refuses a relative helper override before any preparation', async () => {
  const { ctx } = context()
  vi.mocked(windowsHost).mockReturnValue('wsl')
  await expect(apply(ctx, Config({ helperPath: 'helper.exe' }), tmpdir())).rejects.toThrow('helperPath must be absolute')
  expect(prepareWsl).not.toHaveBeenCalled()
  expect(installCua).not.toHaveBeenCalled()
})

it('retains the WSL helper for the Windows architecture and connects through the stdio bridge', async () => {
  const pkg = await installedPackage('arm64')
  vi.mocked(windowsHost).mockReturnValue('wsl')
  const { ctx } = context()
  await apply(ctx, Config({ windowsPowerShellPath: 'pwsh.exe', timeoutMs: 1234, graceMs: 56 }), pkg.root)
  expect(prepareWsl).toHaveBeenCalledWith(expect.objectContaining({
    subprocess: ctx.subprocess, powershellPath: 'pwsh.exe', timeoutMs: 1234, graceMs: 56,
  }))
  expect(retainWslHelper).toHaveBeenCalledWith(pkg.helper, '/cache', expect.any(AbortSignal))
  expect(installedBackend().helperPath).toBe('/cache/retained.exe')
  expect(runtimes[0]!.args).toEqual([ctx, 25, 'stdio'])
})

it('propagates a preparation failure without installing anything, and still disposes cleanly', async () => {
  const { ctx } = context()
  vi.mocked(windowsHost).mockReturnValue('wsl')
  vi.mocked(prepareWsl).mockRejectedValue(new Error('interop disabled'))
  await expect(apply(ctx, Config({}), tmpdir())).rejects.toThrow('interop disabled')
  expect(installCua).not.toHaveBeenCalled()
  await ctx.fiber.dispose()
})

it('aborts preparation on disposal, waits for it and never installs', async () => {
  const { ctx } = context()
  vi.mocked(windowsHost).mockReturnValue('wsl')
  const gate = Promise.withResolvers<{ architecture: 'x64'; cacheDirectory: string }>()
  vi.mocked(prepareWsl).mockReturnValue(gate.promise)
  const pending = expect(apply(ctx, Config({ helperPath: join(tmpdir(), 'helper.exe') }), tmpdir()))
    .rejects.toMatchObject({ name: 'AbortError' })
  const { signal } = vi.mocked(prepareWsl).mock.calls[0]![0]
  let disposed = false
  const disposal = ctx.fiber.dispose().then(() => { disposed = true })
  await vi.waitFor(() => { expect(signal.aborted).toBe(true) })
  expect(disposed).toBe(false)
  gate.resolve({ architecture: 'x64', cacheDirectory: '/cache' })
  await Promise.all([pending, disposal])
  expect(installCua).not.toHaveBeenCalled()
})

describe('Windows bridge transport', () => {
  const config: NativeClientConfig = { helperPath: '/helper.exe', cwd: '/work', timeoutMs: 1000, connectTimeoutMs: 2000,
    screenshotTimeoutMs: 1000, axTimeoutMs: 1000, maxRequestBytes: 1024, maxResponseBytes: 1024, graceMs: 3000,
    textEventIntervalMs: 0, maxClickHoldMs: 0 }

  function bridge(options: { stderr?: string; exited?: boolean } = {}) {
    const stdin = new PassThrough(), stdout = new PassThrough()
    const done = Promise.withResolvers<SubprocessOutcome>()
    const terminate = vi.fn()
    const handle: SubprocessHandle = {
      stdin, stdout, stderr: undefined, control: undefined,
      collected: options.stderr === undefined ? {}
        : { stderr: { readFrom: () => ({ text: options.stderr!, nextOffset: 0, lossy: false }) } },
      done: done.promise, terminate, waitForExit: async () => options.exited ?? true,
    }
    const spawn = vi.fn(() => handle)
    const connection = connectWindowsPipe({ spawn }, config, 'endpoint', 'key', 'stdio')
    return { connection, spawn, stdin, stdout, done, terminate }
  }

  it('starts the helper in bridge mode and ends its input when its output ends', async () => {
    const f = bridge()
    expect(f.spawn).toHaveBeenCalledWith(expect.objectContaining({
      argv: ['/helper.exe', '--bridge', '--runtime-key', 'key', '--connect-timeout-ms', '2000', '--grace-ms', '3000'],
      cwd: '/work', graceMs: 3000,
    }))
    await expect(f.connection.connected).resolves.toBeUndefined()
    const finished = once(f.stdin, 'finish')
    f.connection.stream.resume()
    f.stdout.end()
    await finished
    f.done.resolve({ exitCode: 0, signal: null })
    await expect(f.connection.dispose()).resolves.toBeUndefined()
    expect(f.terminate).not.toHaveBeenCalled()
  })

  it.each([
    { label: 'exit code with diagnostics', outcome: { exitCode: 2, signal: null }, stderr: 'pipe refused', detail: 'pipe refused' },
    { label: 'exit code without diagnostics', outcome: { exitCode: 3, signal: null }, detail: 'failed: 3' },
    { label: 'signal', outcome: { exitCode: 0, signal: 'SIGKILL' as const }, detail: 'failed: 0' },
  ])('fails the stream and disposal on a bridge $label', async ({ outcome, stderr, detail }) => {
    const f = bridge(stderr === undefined ? {} : { stderr })
    const failed = once(f.connection.stream, 'error')
    f.done.resolve(outcome)
    const [error] = await failed as [Error]
    expect(error).toMatchObject({ code: 'NATIVE_EXITED', message: expect.stringContaining(detail) as string })
    await expect(f.connection.dispose()).rejects.toMatchObject({ code: 'NATIVE_CLEANUP',
      message: expect.stringContaining(`(${String(outcome.exitCode)}, ${String(outcome.signal)})`) as string })
  })

  it.each([new Error('spawn denied'), 'spawn denied'])('surfaces a provider rejection %o as a stream error', async (reason) => {
    const f = bridge()
    const failed = once(f.connection.stream, 'error')
    f.done.reject(reason)
    const [error] = await failed as [Error]
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toBe('spawn denied')
    await expect(f.connection.dispose()).rejects.toBe(reason)
  })

  it('terminates a bridge that outlives the grace period', async () => {
    vi.useFakeTimers()
    onTestFinished(() => { vi.useRealTimers() })
    const f = bridge()
    const disposal = f.connection.dispose()
    await vi.advanceTimersByTimeAsync(2999)
    expect(f.terminate).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(f.terminate).toHaveBeenCalledOnce()
    f.done.resolve({ exitCode: 0, signal: null })
    await expect(disposal).resolves.toBeUndefined()
  })

  it('reports a direct pipe that cannot connect', async () => {
    const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\cua-missing-endpoint' : join(tmpdir(), 'cua-missing.sock')
    const spawn = vi.fn()
    const connection = connectWindowsPipe({ spawn }, config, endpoint, 'key', 'pipe')
    connection.stream.on('error', () => {})
    await expect(connection.connected).rejects.toMatchObject({ code: 'ENOENT' })
    await connection.dispose()
    expect(spawn).not.toHaveBeenCalled()
  })
})
