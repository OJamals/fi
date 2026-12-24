/** Project preferences and read-only tool evidence from completed direct requests. */
import type { StaticModel } from 'mini-semantic-search'
import type { ProjectExchange, conversationProjection } from './conversations.ts'
import type { Relations } from './relations.ts'
import { semanticRecall, type SemanticLimits } from './semantic.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-session-projection-cache'
import type {} from '@deepseek-ai/dsh-workspace'
import { learnable, projectPreferences, reset, type Fact } from './preferences.ts'
import { avoidsTools, question } from './selection.ts'

/** Limits supplied by the preset. */
export interface MemoryLimits {
  sessions: number
  events: number
  tools: number
  workspacePreferences: boolean
  semantic?: Omit<SemanticLimits, 'relations'> & {
    relations?: Relations
    model: StaticModel
    projection: ReturnType<typeof conversationProjection>
  }
}

interface Episode {
  time: number
  seq: number
  terms: Set<string>
  outcomes: Map<string, boolean>
}

interface History {
  local: boolean
  facts: Fact[]
  episodes: Episode[]
  conversations?: ProjectExchange[]
}

const stop = new Set('this that with about from please could would should what which when where have want help make show give your using into need review explain inspect check find'.split(' '))

function terms(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}_-]{4,}/gu) ?? []).filter(word => !stop.has(word)))
}

/** Extract discussion topics only from direct requests with learnable outcomes.
 * @param events - one immutable session observation.
 * @param local - whether the current chat already contains these preferences.
 * @param limits - event and tool budgets.
 * @param saved - completed choices from a live or checkpointed projection.
 * @param conversations - completed exchanges from the host index, when available.
 * @returns Preferences and recent outcomes without retaining any events.
 */
export function summarize(
  events: readonly SessionEvent[], local: boolean, limits: MemoryLimits, saved?: Fact[], conversations?: ProjectExchange[],
): History {
  const tail = events.length > limits.events ? events.slice(-limits.events) : events
  const facts = saved ?? tail.reduce(projectPreferences.apply, projectPreferences.init()).saved
  const index = limits.semantic?.projection
  const excerpts = index && !local ? conversations ?? index.fromHistory(events, limits.events) : undefined
  const episodes: Episode[] = []
  const result = { local, facts, episodes, ...excerpts && { conversations: excerpts } }
  if (!limits.tools || !facts.some(item => item.key === 'tools')) return result
  let request: Extract<SessionEvent, { type: 'user/message' }> | undefined
  let outcomes = new Map<string, boolean>()
  for (const event of tail) {
    if (event.type === 'turn/start') request = undefined
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      request = event
      outcomes = new Map()
    }
    if (!request) continue
    if (event.type === 'tool/ptc-dispatch' && learnable.has(event.data.name)) {
      outcomes.set(event.data.name, !event.data.isError)
    }
    if (event.type === 'turn/end') {
      if (event.data.reason.kind === 'completed' && outcomes.size) {
        const text = question(request.data.content.map(block => block.type === 'text' ? block.text : '').join(' '))
        episodes.push({ time: request.time, seq: request.seq, terms: terms(text), outcomes })
      }
      request = undefined
    }
  }
  episodes.reverse()
  return result
}

const explicit = {
  'package manager': /\b(?:npm|pnpm|yarn|bun)\b/iu,
  tests: /\b(?:vitest|jest|pytest)\b/iu,
  answers: /\b(?:concise|brief|short|brevity|minimalism|detailed|verbose|details?|long|length)\b/iu,
}

/** Fuse topic overlap and recency with one vote per binding per completed task.
 * @param history - completed choices and bounded outcomes from eligible chats.
 * @param request - current human question.
 * @param names - permitted SDK names.
 * @param selected - bindings already selected from the current task.
 * @param limits - limit on additional tools.
 * @param manager - package manager indicated by the current checkout, if unambiguous.
 * @returns Structured hints, useful binding names and an optional bounded conversation section.
 */
export function reflect(
  history: readonly History[], request: string, names: readonly string[], selected: ReadonlySet<string>,
  limits: MemoryLimits, manager?: string,
): { hints: string[]; tools: string[]; context?: string } {
  if (reset.test(request)) return { hints: [], tools: [] }
  const facts = history.flatMap(chat => chat.facts.map(item => ({ item, chat })))
    .sort((a, b) => b.item.time - a.item.time)
  const cleared = facts.find(entry => entry.item.key === 'reset')
  const retained = (chat: History, item: { time: number; seq: number }) => !cleared || (chat === cleared.chat
    ? item.seq > cleared.item.seq : item.time > cleared.item.time)
  const choices = new Set<string>()
  const hints: string[] = []
  const coding = selected.has('bash') || selected.has('pwsh')
  if (coding && manager && !explicit['package manager'].test(request)) hints.push('lockfile for ' + manager)
  for (const { item, chat } of facts) {
    const { key } = item
    if (key === 'reset' || key === 'tools' || choices.has(key) || !retained(chat, item)) continue
    choices.add(key)
    if (chat.local || !item.value || (key !== 'answers' && !coding) || explicit[key].test(request)) continue
    if (key === 'package manager' && manager) continue
    hints.push(key + ' = ' + item.value)
  }
  const { semantic } = limits
  const context = semantic?.relations && semanticRecall(semantic.model, request,
    history.flatMap(chat => chat.conversations?.filter(item => retained(chat, item)) ?? []),
    { ...semantic, relations: semantic.relations })
  const common = { hints, ...context && { context } }
  if (!limits.tools || !request || avoidsTools(request) || !history.some(chat => chat.episodes.length)) return { ...common, tools: [] }
  const query = [...terms(request)]
  const related = history.flatMap(chat => chat.episodes.filter(item => retained(chat, item)))
    .sort((a, b) => b.time - a.time)
    .map(episode => ({ episode, overlap: query.filter(word => episode.terms.has(word)).length, relevance: 0 }))
    .filter(item => item.overlap > 0)
  for (const [rank, item] of [...related].sort((a, b) => b.overlap - a.overlap).entries()) item.relevance = 1 / (1 + rank)
  const scores = new Map<string, number>()
  const failed = new Set<string>()
  for (const [index, item] of related.entries()) {
    const weight = 1 / (1 + index) + item.relevance
    for (const [name, success] of item.episode.outcomes) {
      if (!names.includes(name) || selected.has(name) || failed.has(name)) continue
      if (!success) {
        failed.add(name)
        continue
      }
      scores.set(name, (scores.get(name) ?? 0) + weight)
    }
  }
  return { ...common, tools: [...scores].sort((a, b) => b[1] - a[1]).slice(0, limits.tools).map(([name]) => name) }
}

function ordinary(header: SessionHeader): boolean {
  return !header.origin && !header.isSeeded && !header.parentSession && !header.delegationDepth
}

/** Read project preferences from the host cache and limit log reads to recent evidence.
 * @param ctx - preset scope.
 * @param agent - current chat.
 * @param limits - history and outcome budgets.
 * @param signal - request cancellation.
 * @param markers - concurrent code project check that gates tool evidence before any log reads.
 * @returns Eligible history, rechecked against current membership after I/O.
 */
export async function workspaceHistory(
  ctx: Context, agent: Agent, limits: MemoryLimits, signal?: AbortSignal, markers?: Promise<{ found: boolean }>,
): Promise<History[]> {
  const registry = ctx.get('workspaceRegistry')
  const query = ctx.get('sessionQuery')
  const { header } = agent.session
  if (!limits.sessions || !registry || !query || !header.cwd || !ordinary(header)) return []
  const resolve = async (path: string) => {
    try {
      return await registry.resolveByPath(path)
    } catch (error) {
      signal?.throwIfAborted()
      ctx.logger.debug('Workspace directory unavailable: %s', String(error))
      return undefined
    }
  }
  const workspace = registry.list().find(item => item.path === header.cwd) ?? await resolve(header.cwd)
  if (!workspace) return []
  const members = (ids: readonly SessionId[]) => {
    const archived = new Set(registry.archivedSessionIds)
    return new Set(ids.filter(id => !archived.has(id) && !registry.deletedSessionIds?.has(id)))
  }
  const ids = members(workspace.sessionIds)
  if (!ids.delete(agent.id)) return []
  const candidates = new Map<SessionId, SessionHeader>()
  const unresolved = new Set<string>()
  for (const id of [agent.id, ...ids]) {
    const meta = registry.indexedSessionHeader(id)
    if (!meta?.cwd || !ordinary(meta)) continue
    candidates.set(id, meta)
    if (meta.cwd !== workspace.path && meta.cwd !== header.cwd) unresolved.add(meta.cwd)
  }
  // The workspace list preserves missing directories. A moved alias must still identify this project.
  if (unresolved.size) {
    await Promise.all([...unresolved].map(async (path) => {
      if (await resolve(path) === workspace) unresolved.delete(path)
    }))
  }
  const history = new Map<SessionId, History>()
  const cache = limits.workspacePreferences ? ctx.get('sessionProjectionCache') : undefined
  const sessions = limits.workspacePreferences ? ctx.get('sessions') : undefined
  const read = async (
    id: SessionId, meta: SessionHeader, local: boolean, effective: MemoryLimits, saved?: Fact[], conversations?: ProjectExchange[],
  ): Promise<void> => {
    try {
      using source = await query.observeSession(id, { projectionMode: 'none', ...signal && { signal } })
      if (!ordinary(source.header) || source.header.cwd !== meta.cwd || source.header.createdAt !== meta.createdAt) {
        history.delete(id)
        return
      }
      history.set(id, summarize(source.events, local, effective, saved, conversations))
    } catch (error) {
      signal?.throwIfAborted()
      ctx.logger.debug('Skipped unreadable workspace history: %s', String(error))
    }
  }
  const pending: { local: boolean; toolsOnly: boolean; load: (effective: MemoryLimits) => Promise<void> }[] = []
  for (const [id, meta] of candidates) {
    if (meta.cwd && unresolved.has(meta.cwd)) continue
    const local = id === agent.id
    const live = sessions?.get(id)
    const saved = (live ? ctx.sessionProjections.stateOf(live, 'projectPreferences') : cache?.cachedState(meta, projectPreferences))?.saved
    const projection = !local && limits.semantic?.projection
    const conversations = projection
      ? (live ? ctx.sessionProjections.stateOf(live, projection.key) : cache?.cachedState(meta, projection))?.saved
      : undefined
    if (saved) history.set(id, { local, facts: saved, episodes: [], ...conversations && { conversations } })
    const toolsOnly = saved !== undefined && (!projection || conversations !== undefined)
    if (toolsOnly && (!limits.tools || !saved.some(item => item.key === 'tools'))) continue
    pending.push({ local, toolsOnly, load: effective => read(id, meta, local, effective, saved, conversations) })
  }
  const effective = markers && !(await markers).found ? { ...limits, tools: 0 } : limits
  signal?.throwIfAborted()
  const reads: Promise<void>[] = []
  let budget = limits.sessions
  for (const { local, toolsOnly, load } of pending) {
    if (toolsOnly && !effective.tools) continue
    if (!local && !budget) break
    if (!local) budget--
    reads.push(load(effective))
  }
  await Promise.all(reads)
  signal?.throwIfAborted()
  if (registry.get(workspace.id) !== workspace) return []
  const allowed = members(workspace.sessionIds)
  if (!allowed.has(agent.id)) return []
  return [...candidates.keys()].flatMap((id) => {
    const entry = history.get(id)
    return entry && allowed.has(id) ? [entry] : []
  })
}
