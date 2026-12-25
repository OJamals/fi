/** Windows helper resolution: installed payloads are only located; source checkouts publish with dotnet. */
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { expect, it, onTestFinished, vi } from 'vitest'
import { nativeExecutablePath, nativeHostArchitecture, prepareNativeExecutable } from '../src/windows/native-build.ts'

it.each(['x64', 'arm64'])('accepts a Windows %s host', (architecture) => {
  expect(nativeHostArchitecture('win32', architecture)).toBe(architecture)
})

it.each([['linux', 'x64'], ['darwin', 'arm64'], ['win32', 'ia32']])('refuses a %s %s host', (platform, architecture) => {
  expect(() => nativeHostArchitecture(platform, architecture)).toThrow('requires Windows on x64 or ARM64')
})

it.each([
  ['/opt/pkg', '/opt/pkg'],
  ['/opt/resources/app.asar/node_modules/cua', '/opt/resources/app.asar.unpacked/node_modules/cua'],
  ['/opt/app.asar-copy/cua', '/opt/app.asar-copy/cua'],
])('locates the payload of %s', (packageRoot, expected) => {
  expect(nativeExecutablePath(packageRoot, 'arm64')).toBe(join(expected, 'windows', 'bin', 'win-arm64', 'dsh-cua-windows.exe'))
})

async function temporary() {
  const root = await mkdtemp(join(tmpdir(), 'cua-windows-build-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

/** A compiler that records its launch and, on success, writes the published helper. */
function compiler(output: string | undefined, outcome = { exitCode: 0 }) {
  const reader = (text: string) => ({ readFrom: () => ({ text, nextOffset: 0, lossy: false }) })
  const spawn = vi.fn<SubprocessRuntime['spawn']>(() => {
    const done = (async () => {
      if (output) {
        await mkdir(dirname(output), { recursive: true })
        await writeFile(output, 'built', { mode: 0o644 })
      }
      return { exitCode: outcome.exitCode, signal: null }
    })()
    const handle: SubprocessHandle = {
      stdin: undefined, stdout: undefined, stderr: undefined, control: undefined,
      collected: { stdout: reader('restore failed; '), stderr: reader('missing SDK') },
      done, terminate: vi.fn(), waitForExit: async () => true,
    }
    return handle
  })
  return { spawn }
}

function request(packageRoot: string, subprocess: Pick<SubprocessRuntime, 'spawn'>, signal = new AbortController().signal) {
  return { packageRoot, architecture: 'x64' as const, subprocess, signal, timeoutMs: 60_000, graceMs: 100 }
}

async function sourceCheckout() {
  const root = await temporary()
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-root' }))
  const packageRoot = join(root, 'packages', 'computer-use', 'cua')
  await mkdir(packageRoot, { recursive: true })
  const directory = join(packageRoot, 'windows', 'bin', 'win-x64')
  return { packageRoot, directory, executable: join(directory, 'dsh-cua-windows.exe') }
}

it('returns an installed payload without running a compiler', async () => {
  const root = await temporary()
  const executable = nativeExecutablePath(root, 'x64')
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(executable, 'installed')
  const { spawn } = compiler(undefined)
  await expect(prepareNativeExecutable(request(root, { spawn }))).resolves.toBe(executable)
  expect(spawn).not.toHaveBeenCalled()
})

it('rejects an installed package without a payload', async () => {
  const root = await temporary()
  const { spawn } = compiler(undefined)
  await expect(prepareNativeExecutable(request(root, { spawn }))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(spawn).not.toHaveBeenCalled()
})

it('publishes a source checkout with dotnet and marks the helper executable', async () => {
  const f = await sourceCheckout()
  const { spawn } = compiler(f.executable)
  await expect(prepareNativeExecutable(request(f.packageRoot, { spawn }))).resolves.toBe(f.executable)
  expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
    cwd: f.packageRoot,
    argv: ['dotnet', 'publish', join(f.packageRoot, 'windows', 'entry', 'CuaWindows.csproj'),
      '--configuration', 'Release', '--runtime', 'win-x64', '--self-contained', 'true',
      '--output', f.directory, '-p:EnableWindowsTargeting=true'],
  }))
  // Windows reports no execute bits.
  if (process.platform !== 'win32') expect((await stat(f.executable)).mode & 0o777).toBe(0o755)
})

it('reports compiler output when the publish fails', async () => {
  const f = await sourceCheckout()
  const { spawn } = compiler(undefined, { exitCode: 1 })
  await expect(prepareNativeExecutable(request(f.packageRoot, { spawn })))
    .rejects.toThrow('(1, null): restore failed; missing SDK')
})

it('rejects a successful publish that produced no helper', async () => {
  const f = await sourceCheckout()
  const { spawn } = compiler(undefined)
  await expect(prepareNativeExecutable(request(f.packageRoot, { spawn }))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('does nothing when already cancelled', async () => {
  const f = await sourceCheckout()
  const { spawn } = compiler(f.executable)
  await expect(prepareNativeExecutable(request(f.packageRoot, { spawn }, AbortSignal.abort())))
    .rejects.toMatchObject({ name: 'AbortError' })
  expect(spawn).not.toHaveBeenCalled()
})
