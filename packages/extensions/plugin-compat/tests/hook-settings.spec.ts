import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import { expect, it } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import PluginCompatService from '../src/index.ts'
import type { HookChange, ManualHook } from '../src/types.ts'

async function fixture(adapter: MockAdapter) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'fi hooks $space-')))
  const ctx = new Context()
  const close = async () => {
    try { await ctx.fiber.dispose() } finally { await rm(home, { recursive: true, force: true }) }
  }
  try {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] }).await()
    await ctx.plugin(LocalSubprocessRuntime).await()
    await ctx.plugin(LocalBashExecutor, { timeoutMs: 10_000 }).await()
    await ctx.plugin(PluginCompatService, { home }).await()
    ctx.llm.registerAdapter(['mock'], adapter)
    const create = (id: string) => ctx.agents.create({
      sessionId: SessionId(id), meta: { cwd: home }, agentOptions: { provider: 'mock', model: 'demo' },
    })
    return { home, ctx, create, close, service: ctx.pluginCompat }
  } catch (error) {
    await close()
    throw error
  }
}

it.each(['claude', 'codex'] as const)('runs approved %s commands exactly once in their scope, including startup and Bash denial', async (origin) => {
  const adapter = new MockAdapter([toolCallResponse('c1', 'bash', { command: 'echo sample' }), textResponse('done')])
  const { home, ctx, service, create, close } = await fixture(adapter)
  try {
    const path = join(home, 'test plugin')
    const manifest = join(path, '.' + origin + '-plugin')
    await mkdir(manifest, { recursive: true })
    await mkdir(join(path, 'hooks'))
    await writeFile(join(manifest, 'plugin.json'), JSON.stringify({ name: 'testing' }))
    const command = origin === 'claude' ? 'bash "${CLAUDE_PLUGIN_ROOT}/start.sh"' : 'bash "$PLUGIN_ROOT/start.sh"'
    await writeFile(join(path, 'start.sh'), [
      'set -eu', 'test "$PLUGIN_ROOT" = "$CLAUDE_PLUGIN_ROOT"', 'test -d "$PLUGIN_DATA"',
      'test "$PLUGIN_DATA" = "$CLAUDE_PLUGIN_DATA"', 'cat >> start.json', 'echo ready-from-hook',
    ].join('\n'))
    const hooks = {
      SessionStart: [{ matcher: 'startup', hooks: [{ command }] }],
      PreToolUse: [{ matcher: '^Bash$', hooks: [{ command: 'cat > tool.json; echo blocked-by-plugin >&2; exit 2', timeout: 4 }] }],
      UserPromptSubmit: [{ hooks: [{ command: 'touch disabled' }] }],
    }
    await writeFile(join(path, 'hooks/hooks.json'), JSON.stringify({ hooks }))
    let state = await service.integrations({ action: 'import', revision: 0, path })
    const plugin = state.plugins[0]!
    expect(plugin.items.map(item => item.enabled)).toEqual([false, false, false])
    expect(plugin.items[0]!.hook?.command).toBe(command)
    const previous = await create('before-approval')
    await expect(readFile(join(home, 'start.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    for (const item of plugin.items.slice(0, 2)) {
      state = await service.integrations({
        action: 'enable', revision: state.revision,
        target: { kind: 'hook', pluginId: plugin.id, itemId: item.id }, enabled: true,
      })
    }
    let executed = false
    ctx.tools.register(defineContentToolFixture({
      name: 'bash', description: 'fixture', parameters: { command: { type: 'string' } },
      async execute() { executed = true; return [{ type: 'text', text: 'unexpected' }] },
    }))
    const current = await create('after-approval')
    const start = await readFile(join(home, 'start.json'), 'utf8')
    expect(JSON.parse(start)).toMatchObject({ session_id: 'after-approval', cwd: home, source: 'startup', ...origin === 'codex' && { model: 'demo' } })
    current.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'try it' }], source: { kind: 'user' } }))
    await current.agent.whenIdle()
    expect(JSON.stringify(adapter.requests[0]?.messages)).toContain('ready-from-hook')
    expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('blocked-by-plugin')
    expect(executed).toBe(false)
    expect(JSON.parse(await readFile(join(home, 'tool.json'), 'utf8'))).toMatchObject({ tool_name: 'Bash', tool_input: { command: 'echo sample' } })
    expect(current.agent.session.snapshotEvents().filter(e => e.type === 'hook/invoked')).toHaveLength(1)
    const paused = await service.integrations({ action: 'hook', revision: state.revision, change: { action: 'pause', paused: true } })
    expect(paused.plugins[0]?.items[0]?.enabled).toBe(true)
    const other = await create('paused')
    expect(await readFile(join(home, 'start.json'), 'utf8')).toBe(start)
    await expect(readFile(join(home, 'disabled'))).rejects.toMatchObject({ code: 'ENOENT' })
    const change = { action: 'remove-imported', pluginId: plugin.id, itemId: plugin.items[0]!.id } as const
    await expect(service.integrations({ action: 'hook', revision: state.revision, change })).rejects.toThrow('revision conflict')
    const removed = await service.integrations({ action: 'hook', revision: paused.revision, change })
    expect(removed.plugins[0]?.items.map(item => item.id)).toEqual(plugin.items.slice(1).map(item => item.id))
    expect(removed.plugins[0]?.items[0]?.enabled).toBe(true)
    await expect(service.integrations({ action: 'hook', revision: removed.revision, change })).rejects.toThrow('Unknown plugin hook')
    await service.integrations({ action: 'hook', revision: removed.revision, change: { action: 'pause', paused: false } })
    await (await create('after-removal')).dispose()
    expect(await readFile(join(home, 'start.json'), 'utf8')).toBe(start)
    expect(JSON.parse(await readFile(join(path, 'hooks/hooks.json'), 'utf8'))).toEqual({ hooks })
    await Promise.all([current.dispose(), previous.dispose(), other.dispose()])
  } finally { await close() }
}, 30_000)

it('keeps manual changes inactive until approved, validates settings and fences stale edits', async () => {
  const { home, create, close, service } = await fixture(new MockAdapter([]))
  try {
    const update = (revision: number, change: HookChange) => service.integrations({ action: 'hook', revision, change })
    const hook: ManualHook = { dialect: 'codex', event: 'SessionStart', command: 'echo started >> marker', matcher: 'startup', timeoutSec: 5 }
    for (const invalid of [{ matcher: '[' }, { command: ' ' }, { timeoutSec: -1 }, { event: 'SubagentStart' as const }, { event: 'Stop' as const }]) {
      await expect(update(0, { action: 'save', hook: { ...hook, ...invalid } })).rejects.toThrow('Check the hook')
    }
    const saved = await update(0, { action: 'save', hook })
    const { id, enabled } = saved.hooks!.commands[0]!
    expect(enabled).toBe(false)
    await expect(update(0, { action: 'toggle', id, enabled: true })).rejects.toThrow('revision conflict')
    await (await create('disabled')).dispose()
    await update(1, { action: 'toggle', id, enabled: true })
    await (await create('enabled')).dispose()
    await update(2, { action: 'pause', paused: true })
    await (await create('paused')).dispose()
    await update(3, { action: 'pause', paused: false })
    const changed = await update(4, { action: 'save', id, hook: { ...hook, command: 'echo edited >> marker' } })
    expect(changed.hooks?.commands).toMatchObject([{ id, enabled: false }])
    await (await create('edited')).dispose()
    expect(await readFile(join(home, 'marker'), 'utf8')).toBe('started\n')
    expect((await update(5, { action: 'delete', id })).hooks?.commands).toEqual([])
    await expect(update(6, { action: 'toggle', id, enabled: true })).rejects.toThrow('Unknown hook')
  } finally { await close() }
}, 30_000)

it.each(['claude', 'codex'] as const)('supplies the current answer and continuation flag to %s Stop hooks', async (dialect) => {
  const adapter = new MockAdapter([textResponse('draft'), textResponse('revised'), textResponse('next')])
  const { home, create, close, service } = await fixture(adapter)
  try {
    const command = 'cat > stop.json; cat stop.json >> stops; echo >> stops; if grep -q draft stop.json; then echo revise >&2; exit 2; fi'
    const saved = await service.integrations({ action: 'hook', revision: 0, change: {
      action: 'save', hook: { dialect, event: 'Stop', command },
    } })
    await service.integrations({ action: 'hook', revision: saved.revision, change: {
      action: 'toggle', id: saved.hooks!.commands[0]!.id, enabled: true,
    } })
    const prompts = await service.integrations({ action: 'hook', revision: 2, change: {
      action: 'save', hook: { dialect, event: 'UserPromptSubmit', command: 'cat >> prompts; echo >> prompts' },
    } })
    await service.integrations({ action: 'hook', revision: prompts.revision, change: {
      action: 'toggle', id: prompts.hooks!.commands[1]!.id, enabled: true,
    } })
    const handle = await create('stop')
    for (const text of ['first', 'second']) {
      handle.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      await handle.agent.whenIdle()
    }
    const submitted = (await readFile(join(home, 'prompts'), 'utf8')).trim().split(/\n+/).map((line): unknown => JSON.parse(line))
    expect(submitted).toMatchObject([{ prompt: 'first' }, { prompt: 'second' }])
    const calls = (await readFile(join(home, 'stops'), 'utf8')).trim().split(/\n+/).map((line): unknown => JSON.parse(line))
    expect(calls).toMatchObject([
      { stop_hook_active: false, last_assistant_message: 'draft' },
      { stop_hook_active: true, last_assistant_message: 'revised' },
      { stop_hook_active: false, last_assistant_message: 'next' },
    ])
    await handle.dispose()
  } finally { await close() }
}, 30_000)

it('restores a missing legacy preview only from the approved configuration and resets approval on rescan', async () => {
  const { home, service, close } = await fixture(new MockAdapter([]))
  try {
    const path = join(home, 'plugin')
    await mkdir(join(path, '.claude-plugin'), { recursive: true })
    const manifest = join(path, '.claude-plugin', 'plugin.json')
    const update = (command: string) => writeFile(manifest, JSON.stringify({
      name: 'legacy', hooks: { SessionStart: [{ hooks: [{ command }] }] },
    }))
    await update('echo initial')
    const imported = await service.integrations({ action: 'import', path, revision: 0 })
    const plugin = imported.plugins[0]!
    const approved = await service.integrations({
      action: 'enable', revision: imported.revision,
      target: { kind: 'hook', pluginId: plugin.id, itemId: plugin.items[0]!.id }, enabled: true,
    })
    const registry = join(home, 'plugin-compat.json')
    const raw: unknown = JSON.parse(await readFile(registry, 'utf8'), (key, value: unknown) => key === 'hook' ? undefined : value)
    await writeFile(registry, JSON.stringify(raw))
    const list = async () => (await service.integrations({ action: 'list' })).plugins[0]!.items[0]!
    expect(await list()).toMatchObject({ enabled: true, hook: { command: 'echo initial' } })
    await update('echo updated')
    expect((await list()).hook).toBeUndefined()
    await expect(service.resolveForWorkspace(home)).rejects.toThrow('changed or is invalid')
    await service.integrations({ action: 'rescan', id: plugin.id, revision: approved.revision })
    expect(await list()).toMatchObject({ enabled: false, hook: { command: 'echo updated' } })
  } finally { await close() }
})
