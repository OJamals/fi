/**
 * The row an agent preset carries to pick its tool presentation. What it owes
 * its caller: the choice reaches THIS agent and no other, it unwinds with the
 * agent, and a code mode composed against a deployment with no PTC runtime
 * stops at mount — where a preset's activation audit can name it — rather
 * than at the first prompt assembly.
 */

import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { PtcRuntime } from '@deepseek-ai/dsh-ptc-runtime'
import type { PtcRunRequest, PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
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

  it('rejects non-PTC adaptation, invalid windows and paths outside the project root', () => {
    expect(() => { apply(new Context(), { mode: 'both', adaptive: true }) }).toThrow('requires mode: ptc')
    expect(() => Config({ mode: 'ptc', adaptive: true, requestWindow: 0 })).toThrow()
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
