/** Workspace-scoped recall from committed human requests and completed tool outcomes. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-workspace'
import { avoidsTools, question } from './selection.ts'

/** Limits supplied by the preset. */
export interface MemoryLimits {
  sessions: number
  events: number
  tools: number
}

interface Episode {
  time: number
  local: boolean
  reset: boolean
  terms: Set<string>
  outcomes: Map<string, boolean>
  preferences: Map<string, string>
}

const stop = new Set('this that with about from please could would should what which when where have want help make show give your using into need'.split(' '))

function terms(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}_-]{4,}/gu) ?? []).filter(word => !stop.has(word)))
}

// Only closed choices can cross chats. Never copy a sentence, filename, command or tool output.
const reset = /^(?:please )?(?:forget|clear|reset) (?:my |the )?(?:project |workspace )?(?:memory|preferences)[.!]?$/iu
const learnable = new Set(['read', 'grep', 'glob', 'read_image', 'cordis_inspect_list', 'cordis_inspect_query', 'job_list', 'job_output'])

const preference = new RegExp([
  /^(?:please )?(?:remember (?:that )?)?/.source,
  /(i prefer|we (?:use|prefer)|(?:always |only )use|switch to|keep (?:your )?(?:answers|replies)|stop using|never use)\s+/.source,
  /(pnpm|npm|yarn|bun|vitest|jest|pytest|concise|brief|short|brevity|minimalism(?: and efficiency)?|detailed|verbose)/.source,
  /(?: (?:answers|replies|here|in this (?:repo|project)|for (?:this (?:repo|project)|tests)))?$/.source,
].join(''), 'u')

function preferences(text: string): Map<string, string> {
  const choices = new Map<string, string>()
  for (const clause of text.toLowerCase().split(/[.!,;\n]/u)) {
    const match = preference.exec(clause.trim())
    const choice = match?.[2]
    if (!choice) continue
    const forget = match[1] === 'stop using' || match[1] === 'never use'
    if (['pnpm', 'npm', 'yarn', 'bun'].includes(choice)) choices.set('package manager', forget ? '' : choice)
    else if (['vitest', 'jest', 'pytest'].includes(choice)) choices.set('tests', forget ? '' : choice)
    else choices.set('answers', forget ? '' : ['verbose', 'detailed'].includes(choice) ? 'detailed' : 'concise')
  }
  return choices
}

function episodes(events: readonly SessionEvent[], local: boolean): Episode[] {
  const result: Episode[] = []
  let current: Episode | undefined
  for (const event of events) {
    if (event.type === 'turn/start') current = undefined
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      const text = question(event.data.content.map(block => block.type === 'text' ? block.text : '').join(' '))
      current = {
        time: event.time, local, reset: reset.test(text), terms: terms(text), outcomes: new Map(), preferences: preferences(text),
      }
    }
    if (!current) continue
    if (event.type === 'tool/ptc-dispatch' && learnable.has(event.data.name)) {
      current.outcomes.set(event.data.name, !event.data.isError)
    }
    if (event.type === 'turn/end') {
      if (event.data.reason.kind === 'completed') result.push(current)
      current = undefined
    }
  }
  return result.reverse()
}

/** Fuse topic overlap and recency. One vote per binding per completed task prevents retries inflating support.
 * @param history - bounded event tails with the current session first.
 * @param request - current human question.
 * @param names - permitted SDK names.
 * @param selected - bindings already selected from the current task.
 * @param limits - limit on additional tools.
 * @param manager - package manager indicated by the current checkout, if unambiguous.
 * @returns Structured preferences and useful binding names, never raw history.
 */
export function reflect(
  history: readonly (readonly SessionEvent[])[], request: string, names: readonly string[], selected: ReadonlySet<string>,
  limits: MemoryLimits, manager?: string,
): { hints: string[]; tools: string[] } {
  if (reset.test(request)) return { hints: [], tools: [] }
  const recent = history
    .flatMap((events, index) => episodes(events.length > limits.events ? events.slice(-limits.events) : events, index === 0))
    .sort((a, b) => b.time - a.time)
  const stopAt = recent.findIndex(episode => episode.reset)
  if (stopAt !== -1) recent.length = stopAt
  const choices = preferences(request)
  const hints: string[] = []
  const coding = selected.has('bash') || selected.has('pwsh')
  if (coding && manager && !choices.has('package manager') && !/\b(?:npm|pnpm|yarn|bun)\b/iu.test(request)) {
    hints.push('lockfile for ' + manager)
  }
  for (const episode of recent) {
    for (const [key, value] of episode.preferences) {
      if (choices.has(key)) continue
      choices.set(key, value)
      if (episode.local || !value || (key !== 'answers' && !coding)) continue
      if (key === 'package manager' && (manager || /\b(?:npm|pnpm|yarn|bun)\b/iu.test(request))) continue
      if (key === 'tests' && /\b(?:vitest|jest|pytest)\b/iu.test(request)) continue
      if (key === 'answers' && /\b(?:concise|brief|short|brevity|minimalism|detailed|verbose|detail|long|length)\b/iu.test(request)) continue
      hints.push(key + ' = ' + value)
    }
  }
  if (!limits.tools || avoidsTools(request) || !request) return { hints, tools: [] }
  const query = [...terms(request)]
  const related = recent.filter(episode => episode.outcomes.size).map(episode => ({
    episode, overlap: query.filter(word => episode.terms.has(word)).length, relevance: 0,
  })).filter(item => item.overlap > 0)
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
  return { hints, tools: [...scores].sort((a, b) => b[1] - a[1]).slice(0, limits.tools).map(([name]) => name) }
}

/** Read bounded history exclusively from the current registered workspace. Recheck membership after I/O.
 * @param ctx - preset scope.
 * @param agent - current chat.
 * @param limits - number of neighboring chats and events to consider.
 * @param signal - request cancellation.
 * @returns Event tails for local learning.
 */
export async function workspaceHistory(ctx: Context, agent: Agent, limits: MemoryLimits, signal?: AbortSignal): Promise<SessionEvent[][]> {
  const registry = ctx.get('workspaceRegistry')
  const query = ctx.get('sessionQuery')
  const { cwd, origin } = agent.session.header
  if (!limits.sessions || !registry || !query || !cwd || origin || agent.session.header.isSeeded) return []
  const workspace = registry.list().find(item => item.path === cwd && item.sessionIds.includes(agent.id))
  if (!workspace) return []
  const eligible = () => workspace.sessionIds.filter(id => id !== agent.id && !registry.deletedSessionIds?.has(id)
    && !registry.archivedSessionIds.includes(id))
  const ids = [agent.id, ...eligible().slice(0, limits.sessions)]
  const tails = await Promise.all(ids.map(async (id) => {
    try {
      using source = await query.observeSession(id, { projectionMode: 'none', ...signal && { signal } })
      if (source.header.origin || source.header.cwd !== cwd || source.header.isSeeded) return []
      return source.events.slice(-limits.events)
    } catch (error) {
      signal?.throwIfAborted()
      ctx.logger.debug('Skipped unreadable workspace history: %s', String(error))
      return []
    }
  }))
  signal?.throwIfAborted()
  if (registry.get(workspace.id) !== workspace || !workspace.sessionIds.includes(agent.id)) return []
  const allowed = new Set(eligible())
  return tails.filter((_, index) => index === 0 || (ids[index] !== undefined && allowed.has(ids[index])))
}
