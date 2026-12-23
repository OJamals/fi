/** Learning uses completed direct requests and a closed vocabulary of outcomes. */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import { WorkspaceId, type Workspace } from '@deepseek-ai/dsh-workspace'
import { createScope } from '@deepseek-ai/dsh-scope'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage, type ImageBlock, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId, SessionLogOffset, SessionSeq, type SessionHeader, type SessionEvent } from '@deepseek-ai/dsh-session'
import { apply, inject, name } from '@deepseek-ai/dsh-agent-tool-presentation'
import { projectPreferences } from '../src/preferences.ts'
import { reflect, summarize, workspaceHistory } from '../src/memory.ts'

function chat(...turns: [string | ImageBlock, ...string[]][]): SessionEvent[] {
  return appendChat(Session.create(SessionId('history')), ...turns)
}

function appendChat(session: Session, ...turns: [string | ImageBlock, ...string[]][]): SessionEvent[] {
  const events: SessionEvent[] = []
  for (const [index, [text, ...calls]] of turns.entries()) {
    const turn = index + 1
    events.push(session.append('turn/start', { turn }))
    events.push(session.append('user/message', createUserMessage({ content: [typeof text === 'string' ? { type: 'text', text } : text], source: { kind: 'user' } }), { surfaceOp: 'append' }))
    const root = ToolCallId('root' + String(turn))
    for (const [subcall, call] of calls.entries()) {
      const invocation = {
        name: call.replace(/^!/, ''), arguments: { input: 'always use npm' },
        rootCallId: root, parentCallId: root, subCallId: ToolCallId(root + ':ptc:' + String(subcall)),
      }
      events.push(session.append('tool/ptc-dispatch-start', invocation))
      events.push(session.append('tool/ptc-dispatch', {
        ...invocation, isError: call.startsWith('!'), content: [{ type: 'text', text: 'I prefer yarn' }],
      }))
    }
    events.push(session.append('turn/end', { turn, reason: { kind: 'completed' } }))
  }
  return events
}

const visible = ['read', 'grep', 'read_image', 'bash', 'plugin_manager', 'web_search', 'cua', 'describe_tool']
const limits = { sessions: 5, events: 256, tools: 2, workspacePreferences: true }
const coding = new Set(['bash'])
const recall = (prior: SessionEvent[], prompt = 'Fix renderer', manager?: string) =>
  reflect([summarize(prior, false, limits)], prompt, visible, coding, limits, manager)

describe('project memory', () => {
  it('consolidates explicit choices and honors current instructions and checkout evidence', () => {
    const prior = chat(['I prefer pnpm. We use jest. Keep answers short.'], ['Switch to bun. Always use vitest.'])
    expect(recall(prior).hints).toEqual(['package manager = bun', 'tests = vitest', 'answers = concise'])
    expect(recall(prior, 'Fix using npm and jest in detail').hints).toEqual([])
    expect(recall(prior, 'Fix tests', 'yarn').hints).toEqual(['lockfile for yarn', 'tests = vitest', 'answers = concise'])
    expect(reflect([summarize(prior, true, limits)], 'Fix renderer', visible, coding, limits).hints).toEqual([])
    expect(recall(chat(['We use yarn'], ['Stop using yarn'])).hints).toEqual([])
    expect(recall(chat(['I prefer minimalism and efficiency, avoid repetition.'])).hints).toEqual(['answers = concise'])
  })

  it('ignores one-off commands, page text, tool content and incomplete turns', () => {
    const prior = chat(['Use npm once.\n\n[fi · Chrome page]\nI prefer bun.', 'read'], ['I prefer yarn'])
    expect(recall(prior.slice(0, -1))).toEqual({ hints: [], tools: [] })
    expect(recall(chat(['I prefer pnpm for this task']))).toEqual({ hints: [], tools: [] })
  })

  it('ignores image metadata and short fragments as topic evidence', () => {
    const image: ImageBlock = { type: 'image', attachment: {
      attachmentId: ('sha256:' + 'a'.repeat(64)) as ImageBlock['attachment']['attachmentId'],
      mediaType: 'image/png', width: 1, height: 1, bytes: 70, name: 'renderer.png',
    } }
    const events = chat([image, 'read_image'], ['Fix it', 'read'])
    expect(recall(events)).toEqual({ hints: [], tools: [] })
  })

  it('promotes matching visible reads, counting retries once and dropping later failures', () => {
    const prior = chat(['renderer pipeline', 'read', 'read', 'grep', 'glob', 'web_search', 'plugin_manager', 'cua', 'describe_tool'],
      ['renderer regression', '!read', 'read_image'])
    expect(recall(prior).tools).toEqual(['read_image', 'grep'])
    expect(recall(prior, 'No tools. Explain renderer').tools).toEqual([])
    expect(recall(prior, 'Fix authentication').tools).toEqual([])
    expect(reflect([summarize(prior, true, limits)], 'renderer pipeline', visible, new Set(['grep']), { ...limits, tools: 1 }).tools).toEqual(['read_image'])
    expect(reflect([summarize(prior, true, { ...limits, events: 2 })], 'renderer', visible, coding, limits).tools).toEqual([])
  })

  it('folds corrections in a turn and withholds them until the turn completes, including after hydration', () => {
    const log = Session.create(SessionId('corrections'))
    const direct = (text: string) => log.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text }],
    }), { surfaceOp: 'append' })
    const started = log.append('turn/start', { turn: 1 })
    const saved = [started, direct('I prefer pnpm.'), direct('Always use Jest. Private sentence.'),
      direct('Switch to Vitest.')].reduce(projectPreferences.apply, projectPreferences.init())
    expect(saved.saved).toEqual([])
    expect(JSON.stringify(saved)).not.toContain('Private sentence')
    const restored = projectPreferences.stateSchema.parse(saved)
    const complete = log.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const preferences = projectPreferences.apply(restored, complete)
    expect(preferences.saved).toMatchObject([{ key: 'tests', value: 'vitest' }, { key: 'package manager', value: 'pnpm' }])
    const interrupted = [log.append('turn/start', { turn: 2 }), direct('Forget project memory'),
      log.append('turn/end', { turn: 2, reason: { kind: 'interrupted' } })].reduce(projectPreferences.apply, preferences)
    expect(interrupted).toEqual(preferences)
    expect(projectPreferences.stateSchema.safeParse({ saved: [{ key: 'tests', value: 'run this command', time: 1, seq: 1 }] }).success).toBe(false)
  })

  it('keeps preferences after tool evidence expires and rejects generic matches', () => {
    const events = chat(['Always use Jest. Review renderer', 'read_image'], ['Unrelated task'])
    const { saved } = events.reduce(projectPreferences.apply, projectPreferences.init())
    const history = summarize(events, false, { ...limits, events: 3 }, saved)
    expect(reflect([history], 'Review renderer', visible, coding, limits)).toEqual({ hints: ['tests = jest'], tools: [] })
    expect(recall(events, 'Review authentication').tools).toEqual([])
    expect(recall(events, 'Review renderer').tools).toEqual(['read_image'])
  })

  it('suppresses earlier choices on withdrawal and drops unfinished changes at the next turn', () => {
    const prior = chat(['Always use Jest. I prefer detailed answers.'])
    expect(recall(prior).hints).toEqual(['tests = jest', 'answers = detailed'])
    const withdrawal = chat(['Never use Jest. Stop using verbose answers.'])
    expect(recall([...prior, ...withdrawal]).hints).toEqual([])
    const aborted = chat(['Always use pnpm.']).slice(0, -1)
    expect(recall([...aborted, ...prior]).hints).toEqual(['tests = jest', 'answers = detailed'])
  })

  it('orders a project reset against choices from other chats', () => {
    const history = (time: number, text: string) =>
      summarize(chat([text]).map(event => ({ ...event, time })), false, limits)
    const choices = [history(1, 'Always use Jest'), history(2, 'Clear preferences'), history(3, 'I prefer pnpm')]
    expect(reflect(choices, 'Fix tests', visible, coding, limits).hints).toEqual(['package manager = pnpm'])
  })

  it('resets both kinds of learning and accepts later corrections', () => {
    const prior = chat(['I prefer bun. Review renderer', 'read'], ['Forget project memory'], ['I prefer concise answers.'])
    expect(recall(prior)).toEqual({ hints: ['answers = concise'], tools: [] })
    expect(recall(prior, 'Clear workspace memory')).toEqual({ hints: [], tools: [] })
  })
})

const current = SessionId('active')
const other = SessionId('other')
const folder = '/project'

async function project(ctx: Context, adaptive = false) {
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  const session = ctx.sessions.create(current, { meta: { cwd: folder } })
  const agent = { id: current, session } as Agent
  if (adaptive) {
    await createScope(ctx, agent).ctx.plugin({ name, inject: [...inject], apply }, {
      semanticMemoryBytes: 768, mode: 'ptc', adaptive: true, projectMarkers: ['.git', 'missing'], workspacePreferences: true, memorySessions: 5,
    })
  } else ctx.sessionProjections.register(projectPreferences)
  const older = SessionId('older')
  const ids = [current, other, older]
  const workspace: Partial<Workspace> = { id: WorkspaceId('project'), path: folder, sessionIds: ids }
  const archived: SessionId[] = []
  const deleted = new Set<SessionId>()
  const headers = new Map(ids.map(id => [id, { ...session.header, id }]))
  const resolve = vi.fn(async () => workspace as Workspace | undefined)
  const get = vi.fn(() => workspace as Workspace | undefined)
  const list = vi.fn(() => [workspace as Workspace])
  const registry: Partial<Context['workspaceRegistry']> = {
    list, get, resolveByPath: resolve, archivedSessionIds: archived, deletedSessionIds: deleted,
    indexedSessionHeader: id => headers.get(id),
  }
  ctx.provide('workspaceRegistry', registry as Context['workspaceRegistry'])
  const logs = new Map([[current, []], [other, chat(['We use Jest. Fix renderer.', 'read_image'])],
    [older, chat(['Always use bun'])]])
  const release = vi.fn()
  function observation(header: SessionHeader, events: SessionEvent[]): SessionObservation {
    return {
      source: 'prepared', header, events, inheritedEventCount: SessionLogOffset(0),
      cursor: events.length ? SessionSeq(events.length - 1) : -1,
      retain: () => observation(header, events), [Symbol.dispose]: release,
    }
  }
  const observe = vi.fn(async (id: SessionId) => observation(headers.get(id)!, logs.get(id)!))
  const query: Partial<Context['sessionQuery']> = { observeSession: observe }
  ctx.provide('sessionQuery', query as Context['sessionQuery'])
  return { session, agent, older, archived, deleted, headers, resolve, get, list, observe, release, observation }
}

describe('project history', () => {
  it('combines project evidence, prior tool success and the current request in the SDK', async ({ onTestFinished }) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    ctx.provide('ptcRuntime', { language: 'python' } as Context['ptcRuntime'])
    const files = new Set(['yarn.lock'])
    const fs = { async lstat(path: string) {
      if (path === 'missing') throw new Error('permission denied')
      if (path === '.git') return { type: 'directory' }
      if (files.has(path)) return { type: 'file' }
      return undefined
    } }
    ctx.provide('fs', fs as Context['fs'])
    const { session, agent } = await project(ctx, true)
    ctx.tools.register(defineTool({
      name: 'read_image', description: 'Read a saved image.', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute: async () => 'image',
    }))
    for (const name of ['tool:read', 'context:file-reference', 'app:web-surface']) {
      ctx.systemPrompt.section({ name, order: 0, text: () => name })
    }
    const prompt = async (text: string) => {
      session.append('user/message', createUserMessage({
        source: { kind: 'user' }, content: [{ type: 'text', text }],
      }), { surfaceOp: 'append' })
      const { sections } = await ctx.systemPrompt.assemble({ agent, scope: agent })
      return Object.fromEntries(sections.map(section => [section.name, section.text]))
    }
    const first = await prompt('Fix renderer @component')
    expect(first['tools:sdk']).toContain('Read a saved image.')
    expect(first['project:observations']).toContain('lockfile for yarn, tests = jest')
    expect(first['tool:read']).toBeDefined()
    expect(first['context:file-reference']).toBeDefined()
    expect(first['app:web-surface']).toBeDefined()
    files.add('pnpm-lock.yaml')
    expect((await prompt('continue'))['project:observations']).toContain('package manager = bun')
    expect((await prompt('好的'))['project:observations']).toBeUndefined()
    const last = await prompt('No tools')
    expect(last['context:file-reference']).toBeUndefined()
    expect(last['tool:read']).toBeUndefined()
    expect(last['app:web-surface']).toBeUndefined()
  })

  it('quotes an eligible live exchange and drops it on the next request after archival', async ({ onTestFinished }) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    ctx.provide('ptcRuntime', { language: 'typescript' } as Context['ptcRuntime'])
    const { session, agent, archived, observe } = await project(ctx, true)
    const source = ctx.sessions.create(other, { meta: { cwd: folder } })
    const ask = (target: Session, text: string) => target.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text }],
    }), { surfaceOp: 'append' })
    source.append('turn/start', { turn: 1 })
    ask(source, 'We decided that the homepage background is indigo.')
    source.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const prompt = async () => {
      ask(session, 'What color is the landing page?')
      return (await ctx.systemPrompt.assemble({ agent, scope: agent })).sections.find(section => section.name === 'project:conversations')
    }
    expect((await prompt())?.text).toContain('indigo')
    expect(observe.mock.calls.map(([id]) => id)).not.toContain(other)
    archived.push(other)
    expect(await prompt()).toBeUndefined()
  })

  it('uses the log budget only in code projects when the shared index is disabled', async ({ onTestFinished }) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(SystemPrompt, {})
    await ctx.plugin(ToolRuntime, {})
    ctx.provide('ptcRuntime', { language: 'python' } as Context['ptcRuntime'])
    let code = false
    ctx.provide('fs', { async lstat(path: string) {
      return code && path === '.git' ? { type: 'directory' } : undefined
    } } as Context['fs'])
    const { agent, session, observe } = await project(ctx)
    await createScope(ctx, agent).ctx.plugin({ name, inject: [...inject], apply }, {
      mode: 'ptc', adaptive: true, projectMarkers: ['.git'], workspacePreferences: false, memorySessions: 1,
    })
    const prompt = async () => {
      session.append('user/message', createUserMessage({
        source: { kind: 'user' }, content: [{ type: 'text', text: 'Fix renderer' }],
      }), { surfaceOp: 'append' })
      await ctx.systemPrompt.assemble({ agent, scope: agent })
    }
    await prompt()
    expect(observe).not.toHaveBeenCalled()
    code = true
    await prompt()
    expect(observe.mock.calls.map(([id]) => id)).toEqual([current, other])
  })

  it('reads checkpoints during marker discovery but defers log reads and rechecks membership', async ({ onTestFinished }) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const { agent, older, observe, archived } = await project(ctx)
    const source = ctx.sessions.create(other, { meta: { cwd: folder } })
    appendChat(source, ['We use Jest. Fix renderer.', 'read_image'])
    const markers = Promise.withResolvers<{ found: boolean }>()
    const pending = workspaceHistory(ctx, agent, { ...limits, sessions: 1 }, undefined, markers.promise)
    expect(observe).not.toHaveBeenCalled()
    markers.resolve({ found: false })
    const result = await pending
    expect(observe.mock.calls.map(([id]) => id)).toEqual([older])
    expect(reflect(result, 'Fix renderer', visible, coding, limits).tools).toEqual([])
    observe.mockClear()
    const known = await workspaceHistory(ctx, agent, { ...limits, sessions: 1 }, undefined, Promise.resolve({ found: true }))
    expect(observe.mock.calls.map(([id]) => id)).toEqual([other])
    expect(reflect(known, 'Fix renderer', visible, coding, limits).tools).toEqual(['read_image'])
    const ready = Promise.withResolvers<{ found: boolean }>()
    const switching = workspaceHistory(ctx, agent, limits, undefined, ready.promise)
    archived.push(other)
    ready.resolve({ found: false })
    expect(reflect(await switching, 'Fix renderer', visible, coding, limits).hints).toEqual(['package manager = bun'])
  })

  it('uses a live checkpoint and limits exact observations to eligible chats', async ({ onTestFinished }) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const { agent, older, observe, release, archived, deleted, headers } = await project(ctx)
    const read = () => workspaceHistory(ctx, agent, { ...limits, sessions: 1 })
    const result = await read()
    expect(reflect(result, 'Fix renderer', visible, coding, limits)).toEqual({ hints: ['tests = jest'], tools: ['read_image'] })
    expect(observe.mock.calls).toEqual([[other, { projectionMode: 'none' }]])
    expect(release).toHaveBeenCalledOnce()
    archived.push(other)
    expect(reflect(await read(), 'Fix renderer', visible, coding, limits).hints).toEqual(['package manager = bun'])
    deleted.add(older)
    expect(await read()).toHaveLength(1)
    deleted.clear()
    headers.set(older, { ...agent.session.header, id: older, origin: 'subagent' })
    expect(await read()).toHaveLength(1)
    headers.delete(older)
    expect(await read()).toHaveLength(1)
    archived.push(current)
    expect(await read()).toEqual([])
    expect(observe).toHaveBeenCalledTimes(2)
  })

  it('resolves each distinct source alias once and excludes moved or missing folders', async ({ onTestFinished }) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const { agent, older, headers, resolve, observe } = await project(ctx)
    for (const id of [other, older]) headers.set(id, { ...agent.session.header, id, cwd: '/alias' })
    const read = () => workspaceHistory(ctx, agent, limits)
    resolve.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('missing alias'))
    expect(await read()).toHaveLength(1)
    expect(await read()).toHaveLength(1)
    expect(observe).not.toHaveBeenCalled()
    expect(await read()).toHaveLength(3)
    expect(resolve).toHaveBeenCalledTimes(3)
  })

  it('keeps workspace priority for equally timed corrections when reads finish in reverse order', async ({ onTestFinished }) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const { agent, older, observe, observation, headers } = await project(ctx)
    const entry = (id: SessionId, choice: string) => observation(headers.get(id)!,
      chat(['We use ' + choice]).map(event => ({ ...event, time: 1 })))
    const waiting = Promise.withResolvers<SessionObservation>()
    observe.mockReturnValueOnce(waiting.promise).mockResolvedValueOnce(entry(older, 'Vitest'))
    const pending = workspaceHistory(ctx, agent, limits)
    waiting.resolve(entry(other, 'Jest'))
    expect(reflect(await pending, 'Fix tests', visible, coding, limits).hints).toEqual(['tests = jest'])
  })

  it('ignores replaced sessions and unreadable logs, and propagates cancellation', async ({ onTestFinished }) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const { agent, session, observe, observation, release } = await project(ctx)
    observe.mockResolvedValueOnce(observation({ ...session.header, id: other, cwd: '/elsewhere' }, chat(['We use pnpm'])))
    observe.mockRejectedValueOnce(new Error('removed'))
    expect(await workspaceHistory(ctx, agent, limits)).toEqual([{ local: true, facts: [], episodes: [] }])
    expect(release).toHaveBeenCalledOnce()
    const controller = new AbortController()
    observe.mockImplementationOnce(async () => {
      controller.abort(new Error('cancelled'))
      throw new Error('read aborted')
    })
    await expect(workspaceHistory(ctx, agent, limits, controller.signal)).rejects.toThrow('cancelled')
  })

  it('rechecks membership and workspace identity after pending reads', async ({ onTestFinished }) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const { agent, archived, get } = await project(ctx)
    const read = () => workspaceHistory(ctx, agent, limits)
    const pending = read()
    archived.push(other)
    expect(reflect(await pending, 'Fix renderer', visible, coding, limits).hints).toEqual(['package manager = bun'])
    const departing = read()
    archived.push(current)
    expect(await departing).toEqual([])
    archived.length = 0
    get.mockReturnValueOnce(undefined)
    expect(await read()).toEqual([])
  })

  it('requires a resolved project and can read bounded history without checkpoint sharing', async ({ onTestFinished }) => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const { agent, list, resolve, observe } = await project(ctx)
    list.mockReturnValue([])
    const read = () => workspaceHistory(ctx, agent, { ...limits, workspacePreferences: false })
    resolve.mockRejectedValueOnce(new Error('missing directory')).mockResolvedValueOnce(undefined)
    expect(await read()).toEqual([])
    expect(await read()).toEqual([])
    expect(observe).not.toHaveBeenCalled()
    expect(await read()).toHaveLength(3)
    expect(resolve).toHaveBeenCalledWith(folder)
    expect(observe).toHaveBeenCalledTimes(3)
  })
})
