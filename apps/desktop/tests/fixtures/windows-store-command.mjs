/** Record what bundled Node and confined commands can do inside an installed Microsoft Store package. */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const [resources, output] = process.argv.slice(2)
const report = { node: process.version, executable: process.execPath, windowsStore: process.windowsStore === true }
// Windows redirects both writes to the package; the caller checks where they landed.
const redirected = join(process.env.APPDATA, 'fi-store-check', 'probe.txt')
let scratch
let temporary
let sandbox
try {
  mkdirSync(join(process.env.APPDATA, 'fi-store-check'), { recursive: true })
  writeFileSync(redirected, 'readable')
  execFileSync('reg.exe', ['add', 'HKCU\\Software\\fi-store-check', '/v', 'probe', '/d', '1', '/f'], { stdio: 'ignore', windowsHide: true })
  const module = join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-sandbox-windows-acl', 'lib', 'index.js')
  const { AclSandbox, tempWriteSid, workspaceWriteSid } = await import(pathToFileURL(module).href)
  scratch = mkdtempSync(join(tmpdir(), 'fi-store-check-'))
  temporary = mkdtempSync(join(tmpdir(), 'fi-store-temp-'))
  const workspace = join(scratch, 'workspace')
  mkdirSync(workspace)
  // Agent commands read tool output and the installed runtime from the Store data directory.
  const data = join(homedir(), '.fi-store', 'store-check.txt')
  writeFileSync(data, 'readable')
  const escape = join(scratch, 'escape.txt')
  sandbox = new AclSandbox({ writableDirs: [workspace], tempDir: temporary, writeSid: workspaceWriteSid(workspace),
    tempWriteSid: tempWriteSid(temporary), mode: 'workspace-write' })
  await sandbox.init()
  const run = async (command, args) => {
    const { stdout, stderr, exitCode } = await sandbox.spawn({ command, args, cwd: workspace }).wait()
    return { exitCode, stdout: stdout.toString('utf8').trim(), stderr: stderr.toString('utf8').trim().slice(0, 2000) }
  }
  const quote = path => `'${path.replaceAll("'", "''")}'`
  report.shell = await run('powershell.exe', ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command', [
    `try{Set-Content -LiteralPath ${quote(join(workspace, 'inside.txt'))} -Value ok -ErrorAction Stop;'inside=written'}catch{'inside=denied'}`,
    `try{Set-Content -LiteralPath ${quote(escape)} -Value ok -ErrorAction Stop;'outside=written'}catch{'outside=denied'}`,
    `try{'data='+(Get-Content -LiteralPath ${quote(data)} -ErrorAction Stop)}catch{'data=denied'}`,
  ].join(';')])
  // Recorded without an expected value: package permissions are the reason fi keeps its data outside AppData.
  report.redirectedRead = await run('powershell.exe', ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command',
    `try{Get-Content -LiteralPath ${quote(redirected)} -ErrorAction Stop}catch{'denied'}`])
  report.bundledNode = await run(process.execPath, ['-p', 'process.version'])
  report.escaped = existsSync(escape)
  rmSync(data)
} catch (error) {
  report.error = error instanceof Error ? error.stack : String(error)
} finally {
  sandbox?.dispose()
  for (const directory of [scratch, temporary]) if (directory !== undefined) rmSync(directory, { recursive: true, force: true })
}
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
