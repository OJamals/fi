/** Config loading, prompt selection and hook-point runs shared by both hook bridges. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ContentBlock, type MessageSource } from '@deepseek-ai/dsh-llm'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { ShellExecSpec, ShellExecution, ShellExecutor } from '@deepseek-ai/dsh-shell'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import {
  DEFAULT_HOOK_TIMEOUT_MS, DEFAULT_STDERR_SUMMARY_MAX_CHARS, loadHookConfig, runHookPoint, submittedPrompt,
  type HookOutput, type HookPointRun, type MatcherGroup,
} from '@deepseek-ai/dsh-hook-protocol'

function context() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const warnings: string[] = []
  vi.spyOn(ctx.logger, 'warn').mockImplementation((message: string) => { warnings.push(message) })
  return { ctx, warnings }
}

describe('loadHookConfig', () => {
  async function file(text: string) {
    const directory = await mkdtemp(join(tmpdir(), 'hook-config-'))
    onTestFinished(() => rm(directory, { recursive: true, force: true }))
    const configPath = join(directory, 'hooks.json')
    await writeFile(configPath, text)
    return configPath
  }
  const parse = (raw: unknown) => raw as Record<string, MatcherGroup[]>

  it('parses the file and uses shared defaults for absent limits', async () => {
    const { ctx } = context()
    const configPath = await file('{"Stop":[]}')
    expect(loadHookConfig(ctx, 'codex', { configPath }, parse, false)).toEqual({
      points: { Stop: [] },
      limits: { defaultTimeoutMs: DEFAULT_HOOK_TIMEOUT_MS, stderrSummaryMaxChars: DEFAULT_STDERR_SUMMARY_MAX_CHARS },
    })
    expect(loadHookConfig(ctx, 'codex', { configPath, defaultTimeoutMs: 5, stderrSummaryMaxChars: 1 }, parse, false)?.limits)
      .toEqual({ defaultTimeoutMs: 5, stderrSummaryMaxChars: 1 })
  })

  it.each([0, -1, 1.5, Number.NaN])('rejects a summary cap of %s before reading the file', (stderrSummaryMaxChars) => {
    const { ctx, warnings } = context()
    expect(() => loadHookConfig(ctx, 'codex', { configPath: 'missing.json', stderrSummaryMaxChars }, parse, false))
      .toThrow('hooks-codex: stderrSummaryMaxChars must be a positive integer')
    expect(warnings).toEqual([])
  })

  it('logs an unreadable config, and rejects when the config is required', async () => {
    const { ctx, warnings } = context()
    const configPath = await file('not json')
    expect(loadHookConfig(ctx, 'claude-code', { configPath }, parse, false)).toBeUndefined()
    expect(warnings).toEqual([expect.stringContaining('hooks-claude-code: could not load hook config')])
    expect(() => loadHookConfig(ctx, 'claude-code', { configPath }, parse, true)).toThrow(SyntaxError)
    expect(warnings).toHaveLength(1)
  })
})

describe('submittedPrompt', () => {
  const message = (source: MessageSource, ...content: ContentBlock[]) => createUserMessage({ source, content })
  const typed = message({ kind: 'user' }, { type: 'text', text: 'fix ' }, { type: 'reasoning', text: 'hidden' }, { type: 'text', text: 'it' })
  const injected = message({ kind: 'model', provider: 'test', model: 'test' }, { type: 'text', text: ' now' })

  it('joins text from every message for a profile bridge and only user messages for a plugin', () => {
    expect(submittedPrompt([typed, injected], false)).toBe('fix it now')
    expect(submittedPrompt([typed, injected], true)).toBe('fix it')
    expect(submittedPrompt([injected], true)).toBeUndefined()
  })

  it('distinguishes a prompt without text from no prompt', () => {
    expect(submittedPrompt([message({ kind: 'user' })], false)).toBe('')
    expect(submittedPrompt([], false)).toBeUndefined()
  })
})

describe('runHookPoint', () => {
  function setup(reply: { exitCode?: number; stdout?: string; stderr?: string } = {}) {
    const f = context()
    const specs: ShellExecSpec[] = []
    const shell: Pick<ShellExecutor, 'resolve' | 'execute'> = {
      resolve: request => request as ShellExecSpec,
      async execute(spec) {
        specs.push(spec)
        const execution: Partial<ShellExecution> = { result: async () => ({
          exitCode: reply.exitCode ?? 0, signal: null, timedOut: false, aborted: false, timeoutMs: 1,
          stdout: { text: reply.stdout ?? '', truncated: false }, stderr: { text: reply.stderr ?? '', truncated: false },
        }) }
        return execution as ShellExecution
      },
    }
    f.ctx.provide('shell', shell as ShellExecutor)
    const run = (over: Partial<HookPointRun>, groups: MatcherGroup[], inspect?: (output: HookOutput) => void) => {
      const point = over.point ?? 'PreToolUse'
      return runHookPoint(f.ctx, { points: { [point]: groups }, limits: { defaultTimeoutMs: 7, stderrSummaryMaxChars: 4 } }, {
        dialect: 'codex', point, query: 'bash', managed: false, payload: { tool_name: 'bash' }, session: undefined,
        turn: undefined, env: undefined, signal: new AbortController().signal, ...over,
      }, inspect)
    }
    return { ...f, specs, run }
  }
  const group = (matcher?: string): MatcherGroup => ({ hooks: [{ command: 'check' }], ...matcher !== undefined ? { matcher } : {} })

  it('gives a plugin hook its own tool name at tool points only', async () => {
    const f = setup()
    await f.run({ managed: true }, [group('Bash'), group('Read')])
    await f.run({ managed: true, point: 'SessionStart', query: 'startup', payload: { source: 'startup' } }, [group('startup')])
    await f.run({}, [group('Bash')])
    expect(f.specs.map(spec => spec.stdin)).toEqual(['{"tool_name":"Bash"}', '{"source":"startup"}'])
  })

  it.each([['claude-code', '{"tool_name":"bash"}\n'], ['codex', '{"tool_name":"bash"}']] as const)(
    'writes stdin with the framing of %s', async (dialect, stdin) => {
      const f = setup()
      await f.run({ dialect, env: { ROOT: '/plugin' } }, [group()])
      expect(f.specs).toEqual([expect.objectContaining({ stdin, timeoutMs: 7, env: { ROOT: '/plugin' } })])
    })

  it('records a correlated pair inside an open turn and nothing outside one', async () => {
    const f = setup({ exitCode: 2, stderr: 'blocked' })
    const session = Session.create(SessionId('s'))
    expect(await f.run({ session, turn: 3 }, [group('bash')])).toMatchObject({ decision: 'deny', reason: 'blocked' })
    const events = session.snapshotEvents().filter(event => event.type.startsWith('hook/'))
    expect(events).toMatchObject([
      { type: 'hook/invoked', data: { turn: 3, point: 'PreToolUse', dialect: 'codex', matcher: 'bash' } },
      { type: 'hook/result', data: { turn: 3, decision: 'block', exitCode: 2, stderrSummary: 'bloc…' } },
    ])
    const [invoked, result] = events.map(event => (event.data as { handlerId: string }).handlerId)
    expect(invoked).toMatch(/^codex:PreToolUse:\d+$/)
    expect(result).toBe(invoked)
    await f.run({ session }, [group()])
    expect(session.snapshotEvents().filter(event => event.type.startsWith('hook/'))).toHaveLength(2)
  })

  it.each([
    { point: 'SessionStart', stdout: 'plain', exitCode: 0, context: ['plain'] },
    { point: 'UserPromptSubmit', stdout: 'plain', exitCode: 0, context: ['plain'] },
    { point: 'PostToolUse', stdout: 'plain', exitCode: 0, context: [] },
    { point: 'SessionStart', stdout: 'plain', exitCode: 1, context: [] },
    { point: 'SessionStart', stdout: '{broken', exitCode: 0, context: [] },
    { point: 'SessionStart', stdout: '', exitCode: 0, context: [] },
    { point: 'SessionStart', stdout: '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"structured"}}', exitCode: 0, context: ['structured'] },
  ])('turns $stdout from $point (exit $exitCode) into context $context', async ({ point, stdout, exitCode, context: expected }) => {
    const f = setup({ stdout, exitCode })
    expect((await f.run({ point }, [group()])).additionalContext).toEqual(expected)
  })

  it('passes each outcome to the bridge and warns about system messages', async () => {
    const f = setup({ stdout: '{"systemMessage":"note"}' })
    const inspect = vi.fn()
    await f.run({ dialect: 'claude-code' }, [group()], inspect)
    expect(inspect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ systemMessage: 'note' }))
    expect(f.warnings).toEqual(['hooks-claude-code: PreToolUse hook emitted a systemMessage, which is not yet surfaced (ignored)'])
  })
})
