/** macOS application resolution from build receipts, source-checkout detection and developer signing. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  buildNativeExecutable, isSourcePackage, nativeExecutablePath, nativeHostArchitecture, prepareNativeExecutable,
  type SourceSigning,
} from '../src/macos/native-build.ts'

const bundle = 'a'.repeat(64)

it.each(['x64', 'arm64'])('accepts a macOS %s host', (architecture) => {
  expect(nativeHostArchitecture('darwin', architecture)).toBe(architecture)
})

it.each([['linux', 'arm64'], ['win32', 'x64'], ['darwin', 'ia32']])('refuses a %s %s host', (platform, architecture) => {
  expect(() => nativeHostArchitecture(platform, architecture)).toThrow('requires macOS')
})

async function temporary() {
  const root = await mkdtemp(join(tmpdir(), 'cua-macos-build-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

/** Write the receipt and application that a build or installation leaves in `directory`. */
async function application(directory: string, variant: 'release' | 'dev') {
  const executable = join(directory, bundle, variant === 'dev' ? 'fi Computer Use Dev.app' : 'fi Computer Use.app',
    'Contents', 'MacOS', 'dsh-cua-native')
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(executable, 'app', { mode: 0o755 })
  await writeFile(join(directory, 'current.json'), JSON.stringify({ bundle }))
  return executable
}

it.each(['release', 'dev'] as const)('selects the %s application named by the receipt', async (variant) => {
  const directory = await temporary()
  const executable = await application(directory, variant)
  await expect(nativeExecutablePath(directory, variant)).resolves.toBe(executable)
})

it.each([{ bundle: '../escape' }, { bundle, extra: true }])('rejects the invalid receipt %o', async (receipt) => {
  const directory = await temporary()
  await writeFile(join(directory, 'current.json'), JSON.stringify(receipt))
  await expect(nativeExecutablePath(directory, 'release')).rejects.toMatchObject({ name: 'ZodError' })
})

async function checkout(rootName = '@deepseek-ai/dsh-root') {
  const root = await temporary()
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: rootName }))
  const packageRoot = join(root, 'packages', 'computer-use', 'cua')
  await mkdir(packageRoot, { recursive: true })
  return { root, packageRoot }
}

it('treats only the CUA directory of a DSH checkout as source', async () => {
  const { root, packageRoot } = await checkout()
  await expect(isSourcePackage(packageRoot)).resolves.toBe(true)
  await expect(isSourcePackage(join(root, 'packages', 'computer-use', 'other'))).resolves.toBe(false)
})

it('does not treat another repository with the same layout as source', async () => {
  const { packageRoot } = await checkout('someone-else')
  await expect(isSourcePackage(packageRoot)).resolves.toBe(false)
})

it('does not treat a directory without a root manifest as source', async () => {
  const { root, packageRoot } = await checkout()
  await rm(join(root, 'package.json'))
  await expect(isSourcePackage(packageRoot)).resolves.toBe(false)
})

it('reports a root manifest that cannot be read', async () => {
  const { root, packageRoot } = await checkout()
  await rm(join(root, 'package.json'))
  await mkdir(join(root, 'package.json'))
  await expect(isSourcePackage(packageRoot)).rejects.toMatchObject({ code: 'EISDIR' })
})

/** A build script that, when it runs, leaves the dev application in its output directory. */
function buildScript(output: string) {
  const spawn = vi.fn<SubprocessRuntime['spawn']>(() => {
    const handle: SubprocessHandle = {
      stdin: undefined, stdout: undefined, stderr: undefined, control: undefined, collected: {},
      done: application(output, 'dev').then(() => ({ exitCode: 0, signal: null })),
      terminate: vi.fn(), waitForExit: async () => true,
    }
    return handle
  })
  return spawn
}

function request(packageRoot: string, spawn: SubprocessRuntime['spawn'], sourceSigning: SourceSigning = 'ad-hoc',
  architecture: 'x64' | 'arm64' = 'arm64', signal = new AbortController().signal) {
  return { packageRoot, architecture, sourceSigning, subprocess: { spawn }, signal, timeoutMs: 60_000, graceMs: 100 }
}

it.each([
  { architecture: 'arm64' as const, arch: 'arm64', signing: 'ad-hoc' as const, args: ['--identity', '-'] },
  { architecture: 'x64' as const, arch: 'x86_64', signing: { identity: 'Dev Cert', keychain: '/keys/dev.keychain' },
    args: ['--identity', 'Dev Cert', '--keychain', '/keys/dev.keychain'] },
])('builds a $architecture source application with the selected signature', async ({ architecture, arch, signing, args }) => {
  const { packageRoot } = await checkout()
  const native = join(packageRoot, 'native')
  const output = join(native, '.build', 'prepared', architecture)
  const spawn = buildScript(output)
  await expect(buildNativeExecutable(request(packageRoot, spawn, signing, architecture))).resolves
    .toBe(join(output, bundle, 'fi Computer Use Dev.app', 'Contents', 'MacOS', 'dsh-cua-native'))
  expect(spawn.mock.calls[0]![0].argv).toEqual(['/usr/bin/xcrun', 'python3', join(native, 'build_app.py'),
    '--scratch-path', join(native, '.build', `runtime-${architecture}`), '--output-directory', output,
    '--arch', arch, '--variant', 'dev', ...args])
})

it('compiles when preparing a source checkout', async () => {
  const { packageRoot } = await checkout()
  const spawn = buildScript(join(packageRoot, 'native', '.build', 'prepared', 'arm64'))
  await expect(prepareNativeExecutable(request(packageRoot, spawn))).resolves.toContain('fi Computer Use Dev.app')
  expect(spawn).toHaveBeenCalledOnce()
})

it.each([
  ['installed', ['pkg'], ['pkg']],
  ['Electron archive', ['app.asar', 'cua'], ['app.asar.unpacked', 'cua']],
])('resolves the release application of an %s package without compiling', async (_label, packaged, unpacked) => {
  const root = await temporary()
  const executable = await application(join(root, ...unpacked, 'native', 'bin', 'darwin-arm64'), 'release')
  const spawn = vi.fn()
  await expect(prepareNativeExecutable(request(join(root, ...packaged), spawn))).resolves.toBe(executable)
  expect(spawn).not.toHaveBeenCalled()
})

it('names the expected directory when an installed package has no receipt', async () => {
  const root = await temporary()
  const directory = join(root, 'native', 'bin', 'darwin-arm64')
  await expect(prepareNativeExecutable(request(root, vi.fn()))).rejects.toMatchObject({
    message: `Computer use helper application is missing from ${directory}; this installation does not include the signed helper`,
    cause: expect.objectContaining({ code: 'ENOENT' }) as Error,
  })
})

it('keeps the original error when the receipt names a missing application', async () => {
  const root = await temporary()
  const directory = join(root, 'native', 'bin', 'darwin-arm64')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'current.json'), JSON.stringify({ bundle }))
  await expect(prepareNativeExecutable(request(root, vi.fn()))).rejects.toMatchObject({
    code: 'ENOENT', path: join(directory, bundle, 'fi Computer Use.app', 'Contents', 'MacOS', 'dsh-cua-native'),
  })
})

it('honours cancellation after resolving an installed application', async () => {
  const root = await temporary()
  await application(join(root, 'native', 'bin', 'darwin-arm64'), 'release')
  await expect(prepareNativeExecutable(request(root, vi.fn(), 'ad-hoc', 'arm64', AbortSignal.abort())))
    .rejects.toMatchObject({ name: 'AbortError' })
})
