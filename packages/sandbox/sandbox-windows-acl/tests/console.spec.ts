/**
 * Console attachment with stub bindings on every platform, and the real runner started without a console on Windows.
 */

import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureConsole } from '../src/console.ts'
import type { NativePtr, Win32Bindings } from '../src/ffi.ts'

/** Binding table with a caller's three redirected streams. */
function bindings(overrides: Partial<Win32Bindings>) {
  const setStdHandle = vi.fn(() => 1)
  const table: Partial<Win32Bindings> = {
    getStdHandle: vi.fn((selector: number) => BigInt(100 - selector) as NativePtr),
    allocConsole: vi.fn(() => 1),
    setStdHandle,
    getLastError: vi.fn(() => 6),
    formatMessageW: vi.fn(() => 0),
    ...overrides,
  }
  return { api: table as Win32Bindings, setStdHandle }
}

describe('ensureConsole', () => {
  it('attaches a console and restores the caller\'s standard handles', () => {
    const { api, setStdHandle } = bindings({})
    ensureConsole(api)
    expect(setStdHandle.mock.calls).toEqual([[-10, 110n], [-11, 111n], [-12, 112n]])
  })

  it('keeps a console the process already has', () => {
    const { api, setStdHandle } = bindings({ allocConsole: () => 0, getLastError: () => 5 })
    ensureConsole(api)
    expect(setStdHandle).not.toHaveBeenCalled()
  })

  it('fails before any child starts when Windows refuses the console or its handles', () => {
    expect(() => { ensureConsole(bindings({ allocConsole: () => 0 }).api) }).toThrow(/AllocConsole/u)
    expect(() => { ensureConsole(bindings({ setStdHandle: () => 0 }).api) }).toThrow(/SetStdHandle/u)
  })
})

describe.skipIf(process.platform !== 'win32')('windows-acl runner without a console', () => {
  let scratch: string | undefined
  afterEach(async () => {
    if (scratch !== undefined) await rm(scratch, { recursive: true, force: true })
    scratch = undefined
  })

  it.each(['read-only', 'workspace-write'])('runs console programs through hidden windows in %s mode', async (mode) => {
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
    expect(await run(['cmd.exe', '/d', '/c', 'echo ready'])).toEqual({ exitCode: 0, stdout: 'ready', stderr: '' })
    for (const directory of [workspace, scratch]) {
      const target = join(directory, 'written.txt')
      await run([process.execPath, '-e', "require('node:fs').writeFileSync(process.argv[1], 'x')", target])
      expect(existsSync(target), target).toBe(mode === 'workspace-write' && directory === workspace)
    }
  })
})
