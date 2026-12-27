/**
 * Run commands through the packaged sandbox as the installed application does: from its own executable, which has no
 * console. Arguments: resources directory, report path, and `--store` inside an installed Microsoft Store package.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [resources, output, installation] = process.argv.slice(2)
const store = installation === '--store'
const report = { executable: process.execPath, runs: {}, failures: [] }
const check = (name, actual, expected) => {
  if (actual !== expected) report.failures.push(`${name} is ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
}
const quote = path => `'${path.replaceAll("'", "''")}'`
let scratch
let data
let context
try {
  const load = name => import(pathToFileURL(join(resources, 'app.asar', 'dsh', 'node_modules', name, 'lib', 'index.js')).href)
  const [{ Context }, { LocalSandboxProvider }, { LocalSubprocessRuntime }] = await Promise.all(
    ['@deepseek-ai/cordis', '@deepseek-ai/dsh-sandbox-local', '@deepseek-ai/dsh-subprocess-local'].map(load))
  scratch = mkdtempSync(join(tmpdir(), 'fi-confined-'))
  const workspace = join(scratch, 'workspace')
  mkdirSync(workspace)
  // Agent commands read tool output from the application's data directory.
  const dataDirectory = store ? join(homedir(), '.fi-store') : scratch
  mkdirSync(dataDirectory, { recursive: true })
  data = join(dataDirectory, 'confined-command-data.txt')
  writeFileSync(data, 'readable')

  context = new Context()
  await context.plugin(LocalSubprocessRuntime)
  await context.plugin(LocalSandboxProvider, {})
  const run = async (mode, argv) => {
    const confined = await context.sandbox.confine(argv, { mode, workspaceRoot: workspace })
    const child = context.subprocess.spawn({ argv: confined.argv, cwd: workspace, graceMs: 1000,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 65_536 }, stderr: { maxBytes: 65_536 } } })
    const timeout = setTimeout(() => { child.terminate() }, 60_000)
    const { exitCode } = await child.done
    clearTimeout(timeout)
    return { exitCode, stdout: child.collected.stdout.readFrom(0).text.trim(), stderr: child.collected.stderr.readFrom(0).text.trim() }
  }

  // fi also resolves PowerShell to an absolute path; the packaging environment does not list its directory.
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const node = join(resources, 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe')
  for (const mode of ['workspace-write', 'read-only']) {
    const outside = join(scratch, `${mode}.txt`)
    const shell = await run(mode, [powershell, '-NoLogo', '-NonInteractive', '-NoProfile', '-Command', [
      `try{Set-Content -LiteralPath ${quote(join(workspace, `${mode}.txt`))} -Value ok -ErrorAction Stop;'inside=written'}catch{'inside=denied'}`,
      `try{Set-Content -LiteralPath ${quote(outside)} -Value ok -ErrorAction Stop;'outside=written'}catch{'outside=denied'}`,
      `try{'data='+(Get-Content -LiteralPath ${quote(data)} -ErrorAction Stop)}catch{'data=denied'}`,
      `'node='+(& ${quote(node)} -p process.platform)`,
    ].join(';')])
    report.runs[mode] = shell
    check(`${mode} exit code`, shell.exitCode, 0)
    check(`${mode} error output`, shell.stderr, '')
    check(`${mode} access`, shell.stdout.split(/\r?\n/u).join(),
      `inside=${mode === 'read-only' ? 'denied' : 'written'},outside=denied,data=readable,node=win32`)
    check(`${mode} write outside the workspace`, existsSync(outside), false)
  }

  if (store) {
    // The installation check verifies where Windows stored both writes.
    const redirected = join(process.env.APPDATA, 'fi-store-check', 'probe.txt')
    mkdirSync(join(process.env.APPDATA, 'fi-store-check'), { recursive: true })
    writeFileSync(redirected, 'readable')
    execFileSync('reg.exe', ['add', 'HKCU\\Software\\fi-store-check', '/v', 'probe', '/d', '1', '/f'], { stdio: 'ignore', windowsHide: true })
    // Recorded without an expected value: the application avoids AppData because package permissions can deny this read.
    report.runs.redirectedRead = await run('read-only', [powershell, '-NoLogo', '-NonInteractive', '-NoProfile', '-Command',
      `try{Get-Content -LiteralPath ${quote(redirected)} -ErrorAction Stop}catch{'denied'}`])
  }
} catch (error) {
  report.failures.push(error instanceof Error ? error.stack : String(error))
} finally {
  await context?.fiber.dispose()
  if (data !== undefined) rmSync(data, { force: true })
  if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
}
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
