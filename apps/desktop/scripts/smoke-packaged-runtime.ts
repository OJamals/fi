/** Validate the assembled application, including native Office conversion outside ASAR and confined Windows commands. */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { desktopNodeEnvironment } from '../src/node-environment.ts'
import { readDesktopRuntime, verifyDesktopRuntime } from '../src/runtime-tree.ts'
import { verifyWindowsCode } from './windows-runtime-signature.mjs'
import { smokePreparedRuntime } from './smoke-prepared-runtime.ts'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'
import { resolveDesktopPackageTarget } from './package-target.ts'

const paths = resolveDesktopTargetBuildPaths()
const { values } = parseArgs({ options: {
  unsigned: { type: 'boolean', default: false },
  store: { type: 'boolean', default: false },
}, allowPositionals: false })
const target = resolveDesktopBuildTarget()
const windows = target === 'win-x64'
const linux = target === 'linux-x64'
const artifacts = values.store ? paths.storeArtifacts : values.unsigned ? paths.unsignedArtifacts : paths.artifacts
const application = linux ? join(artifacts, 'linux-unpacked') : windows ? join(artifacts, 'win-unpacked')
  : join(artifacts, target === 'mac-arm64' ? 'mac-arm64' : 'mac', 'fi.app', 'Contents')
const resources = join(application, windows || linux ? 'resources' : 'Resources')
const executable = windows ? join(application, 'fi.exe') : linux ? join(application, 'fi') : join(application, 'MacOS', 'fi')
const descriptor = await verifyDesktopRuntime(paths.dsh, readDesktopRuntime(paths.dsh).release.version,
  resolveDesktopPackageTarget(target))
if (windows && !values.unsigned && !values.store) await verifyWindowsCode(application)
await smokePreparedRuntime(join(resources, 'app.asar', 'dsh'), executable, join(resources, 'runtime'), descriptor)
if (windows) {
  const directory = await mkdtemp(join(tmpdir(), 'desktop-confined-smoke-'))
  try {
    const report = join(directory, 'report.json')
    await promisify(execFile)(executable, [resolve(import.meta.dirname, '../tests/fixtures/windows-confined-commands.mjs'), resources, report], {
      timeout: 300_000, windowsHide: true,
      env: desktopNodeEnvironment(executable, join(resources, 'runtime', 'bin'), scrubWindowsSigningEnvironment(process.env)),
    })
    const { failures } = JSON.parse(await readFile(report, 'utf8')) as { failures: string[] }
    if (failures.length > 0) throw new Error(`desktop smoke: confined commands failed: ${failures.join('; ')}`)
    process.stdout.write('Desktop confined commands: ok\n')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
