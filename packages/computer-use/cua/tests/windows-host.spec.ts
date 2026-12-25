/** Host detection, WSL interoperation queries and the retained Windows helper copy. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { prepareWsl, retainWslHelper, windowsHost } from '../src/windows/windows-host.ts'

const kernel = vi.hoisted(() => ({ release: '' }))
vi.mock('node:os', async original => ({
  ...await original<typeof import('node:os')>(),
  release: () => kernel.release,
}))

function stubPlatform(value: NodeJS.Platform) {
  const spy = vi.spyOn(process, 'platform', 'get').mockReturnValue(value)
  onTestFinished(() => { spy.mockRestore() })
}

it.each([
  { platform: 'win32', release: '10.0.26100', host: 'windows' },
  { platform: 'linux', release: '5.15.167.4-microsoft-standard-WSL2', host: 'wsl' },
  { platform: 'linux', release: '4.4.0-19041-Microsoft', host: 'wsl' },
] as const)('resolves $platform $release as $host', ({ platform, release, host }) => {
  kernel.release = release
  stubPlatform(platform)
  expect(windowsHost()).toBe(host)
})

it.each([
  { platform: 'linux', release: '6.8.0-generic' },
  { platform: 'darwin', release: '24.0.0-microsoft' },
] as const)('refuses $platform $release as unsupported', ({ platform, release }) => {
  kernel.release = release
  stubPlatform(platform)
  expect(() => windowsHost()).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }))
})

interface Reply { stdout?: string; stderr?: string; exitCode?: number; signal?: NodeJS.Signals; exited?: boolean }

function preparation(replies: Reply[], signal = new AbortController().signal) {
  const terminations: ReturnType<typeof vi.fn<() => void>>[] = []
  const spawn = vi.fn<SubprocessRuntime['spawn']>((_spec: SubprocessSpawnSpec) => {
    const reply = replies[terminations.length]!
    const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: 0, lossy: false }) })
    const terminate = vi.fn<() => void>()
    const handle: SubprocessHandle = {
      stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
      collected: { ...reply.stdout === undefined ? {} : { stdout: reader(reply.stdout) },
        ...reply.stderr === undefined ? {} : { stderr: reader(reply.stderr) } },
      done: Promise.resolve({ exitCode: reply.exitCode ?? 0, signal: reply.signal ?? null }),
      terminate, waitForExit: vi.fn(async () => reply.exited ?? true),
    }
    terminations.push(terminate)
    return handle
  })
  const spec = { subprocess: { spawn }, signal, timeoutMs: 60_000, graceMs: 100, powershellPath: 'pwsh.exe' }
  return { spec, spawn, terminations }
}

const windows = (architecture: string, cache = 'C:\\Users\\dev\\AppData\\Local\\DeepSeekHarness\\cua') =>
  ({ stdout: `${JSON.stringify({ architecture, cache })}\r\n` })

describe('WSL preparation', () => {
  it.each(['x64', 'arm64'] as const)('returns the %s architecture and translated cache directory', async (architecture) => {
    const f = preparation([windows(architecture), { stdout: '/mnt/c/Users/dev/cua\n' }])
    await expect(prepareWsl(f.spec)).resolves.toEqual({ architecture, cacheDirectory: '/mnt/c/Users/dev/cua' })
    expect(f.spawn.mock.calls[0]![0].argv.slice(0, 4)).toEqual(['pwsh.exe', '-NoProfile', '-NonInteractive', '-Command'])
    expect(f.spawn.mock.calls[1]![0].argv).toEqual(['wslpath', '-u', 'C:\\Users\\dev\\AppData\\Local\\DeepSeekHarness\\cua'])
    for (const terminate of f.terminations) expect(terminate).toHaveBeenCalledOnce()
  })

  it.each([
    { label: 'a failing command with diagnostics', replies: [{ exitCode: 1, stderr: 'interop disabled' }], cause: 'interop disabled' },
    { label: 'a failing command without diagnostics', replies: [{ exitCode: 9 }], cause: 'failed: 9' },
    { label: 'a signalled command', replies: [{ signal: 'SIGKILL' as const }], cause: 'failed: 0' },
    { label: 'non-JSON output', replies: [{ stdout: 'not json' }], cause: 'JSON' },
    { label: 'an unsupported architecture', replies: [windows('x86')], cause: 'architecture' },
    { label: 'a relative cache directory', replies: [windows('x64', 'relative\\cache')], cause: 'cache' },
    { label: 'a relative translated path', replies: [windows('x64'), { stdout: 'mnt/c' }], cause: 'absolute cache directory' },
    { label: 'no translated path', replies: [windows('x64'), {}], cause: 'absolute cache directory' },
    { label: 'a process that does not exit', replies: [{ ...windows('x64'), exited: false }], cause: 'did not exit' },
  ])('reports $label as a WSL interoperation failure', async ({ replies, cause }) => {
    const f = preparation(replies)
    await expect(prepareWsl(f.spec)).rejects.toMatchObject({ code: 'WSL_INTEROP',
      cause: expect.objectContaining({ message: expect.stringContaining(cause) as string }) as Error })
  })

  it('does not start a command after the provider is disposed', async () => {
    const reason = new Error('disposed')
    const f = preparation([], AbortSignal.abort(reason))
    await expect(prepareWsl(f.spec)).rejects.toBe(reason)
    expect(f.spawn).not.toHaveBeenCalled()
  })
})

describe('retained WSL helper', () => {
  async function fixture() {
    const root = await mkdtemp(join(tmpdir(), 'cua-retain-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const helper = join(root, 'helper.exe')
    await writeFile(helper, 'helper bytes')
    const cache = join(root, 'cache')
    const digest = createHash('sha256').update('helper bytes').digest('hex')
    return { helper, cache, retained: join(cache, digest, 'dsh-cua-windows.exe') }
  }
  const signal = () => new AbortController().signal

  it('copies the helper to a content-addressed executable and reuses it', async () => {
    const f = await fixture()
    await expect(retainWslHelper(f.helper, f.cache, signal())).resolves.toBe(f.retained)
    expect(await readFile(f.retained, 'utf8')).toBe('helper bytes')
    // Windows reports no execute bits.
    if (process.platform !== 'win32') expect((await stat(f.retained)).mode & 0o777).toBe(0o755)
    const first = await stat(f.retained)
    await expect(retainWslHelper(f.helper, f.cache, signal())).resolves.toBe(f.retained)
    expect((await stat(f.retained)).ino).toBe(first.ino)
  })

  it('refuses a cached file whose contents differ and leaves it unchanged', async () => {
    const f = await fixture()
    await mkdir(join(f.retained, '..'), { recursive: true })
    await writeFile(f.retained, 'tampered')
    await expect(retainWslHelper(f.helper, f.cache, signal())).rejects.toMatchObject({ code: 'NATIVE_STARTUP' })
    expect(await readFile(f.retained, 'utf8')).toBe('tampered')
  })

  it('propagates a cache read failure other than a missing file', async () => {
    const f = await fixture()
    await mkdir(f.retained, { recursive: true })
    await expect(retainWslHelper(f.helper, f.cache, signal())).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('writes nothing once preparation is cancelled', async () => {
    const f = await fixture()
    await expect(retainWslHelper(f.helper, f.cache, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    await expect(stat(f.cache)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
