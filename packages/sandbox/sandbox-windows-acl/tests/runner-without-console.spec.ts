/**
 * The real runner started without a console on Windows, as Desktop starts it. Under an elevated administrator these
 * programs run only because the restricted token's default DACL names the user.
 */

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

describe.skipIf(process.platform !== 'win32')('windows-acl runner without a console', () => {
  let scratch: string | undefined
  afterEach(async () => {
    if (scratch !== undefined) await rm(scratch, { recursive: true, force: true })
    scratch = undefined
  })

  it.each(['read-only', 'workspace-write'])('runs console programs and the programs they start in %s mode', async (mode) => {
    scratch = await mkdtemp(join(tmpdir(), 'dsh-acl-no-console-'))
    const workspace = join(scratch, 'workspace')
    const temp = join(scratch, 'temp')
    await Promise.all([mkdir(workspace), mkdir(temp)])
    const runner = fileURLToPath(new URL('../src/runner.ts', import.meta.url))
    const fixture = fileURLToPath(new URL('../../../subprocess/win32-process/tests/fixtures/console-state.ts', import.meta.url))
    const run = async (argv: string[]) => {
      // DETACHED_PROCESS starts the runner without a console, as a windowed executable starts.
      const child = spawn(process.execPath, ['--import', 'tsx/esm', runner,
        '--workspace', workspace, '--temp', temp, '--mode', mode, '--', ...argv],
      { detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const exit = once(child, 'close')
      const [stdout, stderr] = await Promise.all([text(child.stdout), text(child.stderr)])
      const [exitCode] = await exit as [number | null]
      return { exitCode, stdout: stdout.trim(), stderr }
    }
    const state = await run([process.execPath, fixture])
    expect(state).toMatchObject({ exitCode: 0, stderr: '' })
    expect(JSON.parse(state.stdout)).toEqual({ attached: true, visible: false })

    const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const capture = `$value = & '${process.execPath}' -p 6*7; "captured=$value"`
    expect(await run([powershell, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', capture]))
      .toEqual({ exitCode: 0, stdout: 'captured=42', stderr: '' })

    const hidden = "console.log(require('node:child_process').spawnSync(process.execPath, ['-e', '1'], { windowsHide: true, stdio: 'ignore' }).status)"
    expect(await run([process.execPath, '-e', hidden])).toEqual({ exitCode: 0, stdout: '0', stderr: '' })

    for (const directory of [workspace, scratch]) {
      const target = join(directory, 'written.txt')
      await run([process.execPath, '-e', "require('node:fs').writeFileSync(process.argv[1], 'x')", target])
      expect(existsSync(target), target).toBe(mode === 'workspace-write' && directory === workspace)
    }
  }, 60_000)
})
