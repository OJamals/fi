/**
 * The row an agent preset carries to pick its tool presentation. What it owes
 * its caller: the choice reaches THIS agent and no other, it unwinds with the
 * agent, and a code mode composed against a deployment with no PTC runtime
 * stops at mount — where a preset's activation audit can name it — rather
 * than at the first prompt assembly.
 */

import { describe, expect, it, vi } from 'vitest'
import { StaticModel } from 'mini-semantic-search'
import { Context } from '@deepseek-ai/cordis'
import { createScope, scopeTarget } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { PtcRuntime } from '@deepseek-ai/dsh-ptc-runtime'
import type { PtcRunRequest, PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import { createUserMessage, type ImageBlock, ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime, { RUN_CODE_NAME, defineTool, type ToolExecutionToken } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { Session, SessionId } from '@deepseek-ai/dsh-session'
import { apply, Config, inject, name } from '@deepseek-ai/dsh-agent-tool-presentation'

/** A runtime that never runs anything: presentation never dispatches. */
class StubRuntime extends PtcRuntime {
  resolve(request: import('@deepseek-ai/dsh-ptc-runtime').PtcRunRequest): import('@deepseek-ai/dsh-ptc-runtime').PtcRunSpec { return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 120_000 } }

  readonly language = 'typescript'
  readonly isolation = 'stub'

  run(_request: PtcRunRequest): Promise<PtcRunResult> {
    return Promise.resolve({ logs: [] })
  }
}

/** A host plane with one tool, optionally carrying a PTC runtime. */
async function host(options: { runtime?: boolean } = {}) {
  const ctx = new Context()
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime, {})
  if (options.runtime !== false) await ctx.plugin(StubRuntime)
  ctx.tools.register(defineTool({
    name: 'echo',
    description: 'Echo tool.',
    parameters: { value: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: args => Promise.resolve(args.value),
  }))
  return ctx
}

/** Mount the row under one agent's scope, as a preset subtree does. */
async function mount(ctx: Context, config: Config, id = 'agent') {
  const agent = { id: SessionId(id), session: Session.create(SessionId(id)) } as Agent
  let inner!: Context
  const fiber = ctx.plugin(Object.assign((host: Context) => {
    inner = createScope(host, agent).ctx
  }, { inject: ['tools', 'systemPrompt'] }))
  await fiber.await()
  const row = inner.plugin({ name, inject: [...inject], Config, apply }, config)
  await row.await()
  return { agent, fiber, row, inner }
}

describe('the tool-presentation row', () => {
  it('declares the services it uses without holding a PTC runtime hostage', () => {
    // A `native` row must mount where no runtime is composed, so the wait is
    // conditional inside apply rather than static metadata.
    expect(inject).toEqual(['tools'])
  })

  it('gives its own agent PTC mode and leaves the rest native', async () => {
    const ctx = await host()
    const coded = await mount(ctx, { mode: 'ptc' }, 'coded')
    const plain = await mount(ctx, { mode: 'native' }, 'plain')

    const codedAssembly = await ctx.systemPrompt.assemble({ scope: coded.agent })
    const plainAssembly = await ctx.systemPrompt.assemble({ scope: plain.agent })

    expect(codedAssembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
    expect(codedAssembly.sections.find(section => section.name === 'tools:sdk')?.text).toContain('echo')
    expect(plainAssembly.tools.map(tool => tool.name)).toEqual(['echo'])
  })

  it('keeps automatic documentation local, filters restricted bindings and unwinds on disposal', async () => {
    const ctx = await host()
    await ctx.plugin(SessionProjections)
    const { agent, row, inner } = await mount(ctx, { mode: 'ptc', adaptive: true })
    const assemble = async () => {
      const assembly = await ctx.systemPrompt.assemble({ agent, scope: agent })
      expect(assembly.tools.map(tool => tool.name)).toEqual(['run_code'])
      return assembly.sections.find(section => section.name === 'tools:sdk')?.text
    }
    expect(await assemble()).toContain('  describe_tool: {')
    expect(await assemble()).toContain('["echo"]')
    expect(await assemble()).not.toContain('Echo tool.')
    expect(ctx.tools.get('describe_tool')).toBeUndefined()
    const lift = inner.tools.restrict({ deny: ['echo'] })
    expect(await assemble()).not.toContain('echo')
    lift()
    expect(await assemble()).toContain('["echo"]')
    await row.dispose()
    expect(ctx.tools.get('describe_tool', agent)).toBeUndefined()
    expect((await ctx.systemPrompt.assemble({ agent, scope: agent })).tools.map(tool => tool.name)).toEqual(['echo'])
    await ctx.fiber.dispose()
  })

  it('looks up visible SDK documentation and excludes the transport and hidden tools', async ({ onTestFinished }) => {
    const ctx = await host()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjections)
    const { agent, inner } = await mount(ctx, { mode: 'ptc', adaptive: true })
    const lookup = (name: string) => ctx.tools.execute({
      name: 'describe_tool', arguments: { name }, agent, signal: new AbortController().signal,
      parent: Symbol('ptc') as ToolExecutionToken, callId: ToolCallId('lookup'),
    })
    const tool = ctx.tools.get('describe_tool', agent)
    expect(tool?.presentCall?.({ name: 'echo' })).toMatchObject({ kind: 'read', rawInput: 'echo' })
    const result = await lookup('echo')
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected echo documentation')
    expect(tool?.output.render({ name: 'echo' }, result.value)).toEqual([{ type: 'text', text: result.value }])
    expect(result.value).toContain('Echo tool.')
    expect((await lookup(RUN_CODE_NAME)).isError).toBe(true)
    inner.tools.restrict({ deny: ['echo'] })
    expect((await lookup('echo')).isError).toBe(true)
  })

  it('supports programmatic defaults and leaves unscoped presentation intact', async ({ onTestFinished }) => {
    const ctx = await host()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjections)
    const id = SessionId('image')
    const agent = { id, session: Session.create(id) } as Agent
    const inner = createScope(ctx, agent).ctx
    await inner.plugin({ name, inject: [...inject], apply }, { mode: 'ptc', adaptive: true })
    const unscoped = await ctx.systemPrompt.assemble({ scope: agent })
    expect(unscoped.sections.find(section => section.name === 'tools:sdk')?.text).toContain('Echo tool.')
    ctx.emit(scopeTarget(ctx.tools, agent), 'tools/result', {
      name: 'echo', arguments: { value: 'ok' }, signal: new AbortController().signal, callId: ToolCallId('direct'),
      rootCallId: ToolCallId('direct'), token: Symbol('direct') as ToolExecutionToken,
    }, { isError: false, value: 'ok', content: [] })
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'image', attachment: {
        attachmentId: ('sha256:' + 'b'.repeat(64)) as ImageBlock['attachment']['attachmentId'],
        mediaType: 'image/png', bytes: 70, width: 1, height: 1, name: 'echo.png',
      } }], source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'echo' }], source: { kind: 'ptc-mode' },
    }), { surfaceOp: 'append' })
    const scoped = await ctx.systemPrompt.assemble({ agent, scope: agent })
    expect(scoped.sections.find(section => section.name === 'tools:sdk')?.text).not.toContain('Echo tool.')
  })

  it('updates deferred tool instructions when a named binding becomes available during the same request', async () => {
    const ctx = await host()
    await ctx.plugin(SessionProjections)
    const { agent, row } = await mount(ctx, { mode: 'ptc', adaptive: true, workspacePreferences: true, memorySessions: 1 })
    try {
      agent.session.append('user/message', createUserMessage({
        content: [{ type: 'text', text: 'Use custom_lookup' }], source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      const sdk = async () => (await ctx.systemPrompt.assemble({ agent, scope: agent }))
        .sections.find(section => section.name === 'tools:sdk')?.text
      expect(await sdk()).not.toContain('custom_lookup')
      const remove = ctx.tools.register(defineTool({
        name: 'custom_lookup', description: 'Lookup after registration.', parameters: {},
        output: { schema: { type: 'string' }, render: () => [] },
        execute: async () => 'result',
      }))
      expect(await sdk()).toContain('Lookup after registration.')
      remove()
      expect(await sdk()).not.toContain('custom_lookup')
      expect(ctx.sessionProjections.stateOf(agent.session, 'projectPreferences')).toBeDefined()
      await row.dispose()
      expect(ctx.sessionProjections.stateOf(agent.session, 'projectPreferences')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('keeps history disabled with a zero session budget', async () => {
    const ctx = await host()
    await ctx.plugin(SessionProjections)
    try {
      const { agent } = await mount(ctx, { mode: 'ptc', adaptive: true, workspacePreferences: true, memorySessions: 0 })
      expect(ctx.sessionProjections.stateOf(agent.session, 'projectPreferences')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('does not register a projection after its owner unloads during model loading', async ({ onTestFinished }) => {
    const ctx = await host()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjections)
    const scope = createScope(ctx, {})
    const model = await StaticModel.load()
    const pending = Promise.withResolvers<StaticModel>()
    const load = vi.spyOn(StaticModel, 'load').mockReturnValueOnce(pending.promise)
    onTestFinished(() => { load.mockRestore() })
    const activation = apply(scope.ctx, {
      mode: 'ptc', adaptive: true, workspacePreferences: true, memorySessions: 2, semanticMemoryBytes: 768,
    })
    await scope.dispose()
    pending.resolve(model)
    await activation
    expect(ctx.sessionProjections.stateOf(Session.create(SessionId('inactive')), 'projectConversations')).toBeUndefined()
  })

  it('loads semantic recall only for the enabled preset and removes its index at disposal', async ({ onTestFinished }) => {
    const ctx = await host()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjections)
    const id = SessionId('semantic')
    const agent = { id, session: Session.create(id) } as Agent
    const inner = createScope(ctx, agent).ctx
    const row = inner.plugin({ name, inject: [...inject], apply }, {
      mode: 'ptc', adaptive: true, workspacePreferences: true, memorySessions: 1, semanticMemoryBytes: 768,
    })
    await row.await()
    expect(ctx.sessionProjections.stateOf(agent.session, 'projectConversations')).toEqual({ saved: [] })
    await row.dispose()
    expect(ctx.sessionProjections.stateOf(agent.session, 'projectConversations')).toBeUndefined()
  })

  it('shows direct calls only for the available interaction instructions', async () => {
    const ctx = await host()
    await ctx.plugin(SessionProjections)
    const { agent, inner } = await mount(ctx, { mode: 'ptc', adaptive: true })
    for (const [name, section] of [['chrome', 'browser-use:chrome'], ['cua', 'computer-use:cua']] as const) {
      ctx.tools.register(defineTool({
        name, description: name, parameters: {},
        output: { schema: { type: 'string' }, render: () => [] },
        execute: async () => name,
      }))
      ctx.systemPrompt.section({
        name: section, order: 0, text: ({ scope }) => ctx.tools.get(name, scope) ? name : '',
      })
    }
    const example = async (text: string) => {
      agent.session.append('user/message', createUserMessage({
        content: [{ type: 'text', text }], source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      const result = await ctx.systemPrompt.assemble({ agent, scope: agent })
      return result.sections.find(section => section.name === 'tools:interaction-example')?.text
    }
    try {
      expect(await example('Use Chrome to read a tab')).toContain('return await tools.chrome(')
      expect(await example('Click a desktop button')).toContain('return await tools.cua(')
      expect(await example('No tools')).toBeUndefined()
      inner.tools.restrict({ deny: ['chrome', 'cua'] })
      expect(await example('Use Chrome to read a tab')).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('scopes follow-up guidance to the agent and the live Chrome registration', async () => {
    const ctx = await host()
    await ctx.plugin(SessionProjections)
    const { agent, inner } = await mount(ctx, { mode: 'ptc', adaptive: true })
    const other = await mount(ctx, { mode: 'ptc', adaptive: true }, 'other')
    const connect = (name = 'chrome') => ctx.tools.register(defineTool({
      name,
      description: name === 'chrome' ? 'Control assigned tabs.' : 'Operate the desktop.',
      parameters: { op: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: async ({ op }) => {
        if (op === 'denied') throw new Error('access denied')
        return op
      },
    }))
    const disconnect = connect()
    connect('cua')
    const command = (op: string, name = 'chrome') => ctx.tools.execute({
      name, arguments: { op }, agent, signal: new AbortController().signal,
      parent: Symbol('ptc') as ToolExecutionToken, callId: ToolCallId('one'),
    })
    const prompt = async (text: string, target = agent) => {
      target.session.append('user/message', createUserMessage({
        content: [{ type: 'text', text }], source: { kind: 'user' },
      }), { surfaceOp: 'append' })
      const result = await ctx.systemPrompt.assemble({ agent: target, scope: target })
      return result.sections.find(section => section.name === 'tools:sdk')?.text
    }
    try {
      await command('list')
      expect(await prompt('Click Show')).not.toContain('Control assigned tabs.')
      expect((await command('read')).isError).toBe(false)
      expect(await prompt('Click Save')).toContain('Control assigned tabs.')
      expect(await prompt('Click Save', other.agent)).not.toContain('Control assigned tabs.')
      await command('click', 'cua')
      expect(await prompt('Click Save')).not.toContain('Control assigned tabs.')
      await command('read')
      expect(await prompt('Click Save')).toContain('Control assigned tabs.')
      await command('release')
      expect(await prompt('Click Next')).not.toContain('Control assigned tabs.')
      await command('assign')
      const lift = inner.tools.restrict({ deny: ['chrome'] })
      expect(await prompt('Click Hide')).not.toContain('chrome')
      lift()
      await command('read')
      await command('denied')
      expect(await prompt('Click Start')).not.toContain('Control assigned tabs.')
      await command('open')
      expect(await prompt('Click Finish')).toContain('Control assigned tabs.')
      disconnect()
      connect()
      expect(await prompt('Click Finish')).not.toContain('Control assigned tabs.')
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('adds guidance when a chat needs it and keeps it until compaction', async ({ onTestFinished }) => {
    const ctx = await host()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SessionProjections)
    for (const tool of ['read', 'web_search']) {
      ctx.tools.register(defineTool({
        name: tool, description: 'Documented ' + tool + '.', parameters: {},
        output: { schema: { type: 'string' }, render: () => [] }, execute: async () => tool,
      }))
    }
    ctx.systemPrompt.section({ name: 'app:web-surface', order: 0, text: 'Web surface.' })
    const config: Config = { mode: 'ptc', adaptive: true }
    const { agent, inner } = await mount(ctx, config)
    const ask = (target: Agent, text: string, compact = false) => {
      const nodes = [...target.session.surface.nodes]
      target.session.append('user/message', createUserMessage({
        content: [{ type: 'text', text }], source: { kind: 'user' },
      }), compact
        ? { surfaceOp: { op: 'replace', startSeq: nodes[0]!, endSeq: nodes.at(-1)! }, sourceEventSeqs: nodes }
        : { surfaceOp: 'append' })
    }
    const sections = async (target: Agent) => {
      const { sections } = await ctx.systemPrompt.assemble({ agent: target, scope: target })
      return Object.fromEntries(sections.map(section => [section.name, section.text]))
    }
    const prompt = async (text: string, compact = false) => {
      ask(agent, text, compact)
      return sections(agent)
    }
    const documented = (shown: Record<string, string>) => ['read', 'web_search'].filter(tool => shown['tools:sdk']!.includes('Documented ' + tool))
    const page = await prompt('Summarize this page')
    expect(page['app:web-surface']).toBe('Web surface.')
    expect(documented(page)).toEqual([])
    expect(documented(await prompt('Read src/index.ts'))).toEqual(['read'])
    const both = await prompt('Search the web for the latest Vite release')
    expect(documented(both)).toEqual(['read', 'web_search'])
    for (const text of ['thanks', 'yes', 'Write a haiku', 'Read src/app.ts']) expect(await prompt(text)).toEqual(both)
    expect(documented(await prompt('No tools. Explain promises.'))).toEqual([])
    expect(await prompt('Read src/app.ts')).toEqual(both)

    // A process restart loses the in-memory record, so the visible requests select the same guidance again.
    const resumed = await mount(ctx, config, 'resumed')
    for (const text of ['Summarize this page', 'Read src/index.ts', 'Search the web for the latest Vite release', 'thanks']) {
      ask(resumed.agent, text)
    }
    expect(await sections(resumed.agent)).toEqual(both)

    const lift = inner.tools.restrict({ deny: ['web_search'] })
    expect((await prompt('Read src/main.ts'))['tools:sdk']).not.toContain('web_search')
    lift()
    expect(documented(await prompt('Read src/index.ts', true))).toEqual(['read'])
  })

  it('rejects non-PTC adaptation, invalid windows and paths outside the project root', async () => {
    await expect(apply(new Context(), { mode: 'both', adaptive: true })).rejects.toThrow('requires mode: ptc')
    expect(() => Config({ mode: 'ptc', adaptive: true, requestWindow: 0 })).toThrow()
    await expect(apply(new Context(), { mode: 'ptc', adaptive: true, semanticMemoryBytes: 400 }))
      .rejects.toThrow('workspacePreferences')
    expect(() => Config({ mode: 'ptc', semanticMemoryBytes: 4097 })).toThrow()
    expect(() => Config({ mode: 'ptc', semanticMemoryItems: 0 })).toThrow()
    expect(() => Config({ mode: 'ptc', semanticMemoryCandidates: 0 })).toThrow()
    expect(() => Config({ mode: 'ptc', semanticMemoryCandidates: 129 })).toThrow()
    expect(() => Config({ mode: 'ptc', semanticMemoryThreshold: 2 })).toThrow()
    for (const marker of ['../other', '..', '.', 'a/b', 'a\\b']) {
      expect(() => Config({ mode: 'ptc', adaptive: true, projectMarkers: [marker] })).toThrow()
    }
  })

  it('presents both forms when asked for both', async () => {
    const ctx = await host()
    const { agent } = await mount(ctx, { mode: 'both' })

    const assembly = await ctx.systemPrompt.assemble({ scope: agent })

    expect(assembly.tools.map(tool => tool.name)).toEqual(['echo', RUN_CODE_NAME])
  })

  it('restores the deployment default when the agent unloads', async () => {
    const ctx = await host()
    const { agent, row } = await mount(ctx, { mode: 'ptc' })

    await row.dispose()

    // HMR safety: the preset subtree is torn down with its agent, and the
    // presentation must go with it rather than outliving the composition.
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(assembly.tools.map(tool => tool.name)).toEqual(['echo'])
    expect(assembly.sections.some(section => section.name === 'tools:sdk')).toBe(false)
  })

  it('waits for a PTC runtime the deployment does not compose', async () => {
    const ctx = await host({ runtime: false })

    const { agent, row } = await mount(ctx, { mode: 'ptc' })

    // Pending, not applied: `dsh-agent-preset-registry` rejects a mount holding a row
    // that never reached a usable state, naming this id — so the preset fails
    // where the operator can act, instead of at the first request.
    expect(row.ctx.get('ptcRuntime')).toBeUndefined()
    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(assembly.tools.map(tool => tool.name)).toEqual(['echo'])
  })

  it('applies once the runtime arrives', async () => {
    const ctx = await host({ runtime: false })
    const { agent } = await mount(ctx, { mode: 'ptc' })

    await ctx.plugin(StubRuntime)

    const assembly = await ctx.systemPrompt.assemble({ scope: agent })
    expect(assembly.tools.map(tool => tool.name)).toEqual([RUN_CODE_NAME])
  })

  it('requires a mode rather than defaulting one', () => {
    // An omitted value would mean the row was composed for nothing: a preset
    // without this row already gets the deployment default.
    expect(() => Config({} as never)).toThrow()
  })
})
