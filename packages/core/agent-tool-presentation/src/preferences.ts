/** Host-only checkpoint for explicit choices and the time of the latest learnable tool use. */
import { z } from 'zod'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { question } from './selection.ts'

const stamp = { time: z.number().int().nonnegative(), seq: z.number().int().nonnegative() }
const manager = z.enum(['pnpm', 'npm', 'yarn', 'bun'])
const runner = z.enum(['vitest', 'jest', 'pytest'])
const fact = z.discriminatedUnion('key', [
  z.object({ ...stamp, key: z.literal('package manager'), value: manager.or(z.literal('')) }),
  z.object({ ...stamp, key: z.literal('tests'), value: runner.or(z.literal('')) }),
  z.object({ ...stamp, key: z.literal('answers'), value: z.enum(['concise', 'detailed', '']) }),
  z.object({ ...stamp, key: z.literal('reset') }),
  z.object({ ...stamp, key: z.literal('tools') }),
])

/** At most one entry per kind. Empty choices suppress older preferences. */
export type Fact = z.infer<typeof fact>
const facts = z.array(fact).max(fact.options.length)
const stateSchema = z.object({ saved: facts, pending: facts.optional() })
type State = z.infer<typeof stateSchema>

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    projectPreferences: State
  }
}

/** A reset is a standalone human request. */
export const reset = /^(?:please )?(?:forget|clear|reset) (?:my |the )?(?:project |workspace )?(?:memory|preferences)[.!]?$/iu

/** Only read-only dispatches can contribute topic evidence. */
export const learnable: ReadonlySet<string> = new Set([
  'read', 'grep', 'glob', 'read_image', 'cordis_inspect_list', 'cordis_inspect_query', 'job_list', 'job_output',
])

const preference = new RegExp([
  /^(?:please )?(?:remember (?:that )?)?/.source,
  /(i prefer|we (?:use|prefer)|(?:always |only )use|switch to|keep (?:your )?(?:answers|replies)|stop using|never use)\s+/.source,
  /(pnpm|npm|yarn|bun|vitest|jest|pytest|concise|brief|short|brevity|minimalism(?: and efficiency)?|detailed|verbose)/.source,
  /(?: (?:answers|replies|here|in this (?:repo|project)|for (?:this (?:repo|project)|tests)))?$/.source,
].join(''), 'u')

/** Whether a whole sentence belongs to the structured preference channel.
 * @param sentence - a single sentence from the candidate exchange.
 * @returns True for an explicit supported choice or withdrawal.
 */
export function structuredChoice(sentence: string): boolean {
  return preference.test(sentence.toLowerCase().replace(/[.!]$/u, '').trim())
}

function merge(previous: Fact[], changes: Fact[]): Fact[] {
  if (!changes.length) return previous
  if (changes.some(item => item.key === 'reset')) return changes
  return [...changes, ...previous.filter(old => !changes.some(item => item.key === old.key))]
}

/** Fold all explicit choices from one direct message, keeping the last mention per category.
 * @param text - human text without attached browser context.
 * @param position - timestamp and order of this message in its session.
 * @returns Closed choices with no excerpts.
 */
function preferences(text: string, position: Pick<SessionEvent, 'time' | 'seq'>): Fact[] {
  const { time, seq } = position
  if (reset.test(text)) return [{ key: 'reset', time, seq }]
  const choices = new Map<Fact['key'], Fact>()
  for (const clause of text.toLowerCase().split(/[.!,;\n]/u)) {
    const match = preference.exec(clause.trim())
    const choice = match?.[2]
    if (!choice) continue
    const forget = match[1] === 'stop using' || match[1] === 'never use'
    if (Object.hasOwn(manager.enum, choice)) {
      choices.set('package manager', { key: 'package manager', value: forget ? '' : manager.parse(choice), time, seq })
    } else if (Object.hasOwn(runner.enum, choice)) {
      choices.set('tests', { key: 'tests', value: forget ? '' : runner.parse(choice), time, seq })
    } else {
      const style = choice === 'verbose' || choice === 'detailed' ? 'detailed' : 'concise'
      choices.set('answers', { key: 'answers', value: forget ? '' : style, time, seq })
    }
  }
  return [...choices.values()]
}

/** Publish only completed turns. Pending choices survive checkpoint hydration but never enter recall. */
export const projectPreferences = {
  key: 'projectPreferences',
  stateSchema,
  stateVersion: 1,
  init: () => ({ saved: [] }),
  apply(this: void, state: State, event: SessionEvent): State {
    const { saved, pending } = state
    if (event.type === 'user/message' && event.data.source.kind === 'user') {
      const text = question(event.data.content.map(block => block.type === 'text' ? block.text : '').join(' '))
      return { saved, pending: merge(pending ?? [], preferences(text, event)) }
    }
    if (!pending) return state
    if (event.type === 'tool/ptc-dispatch' && learnable.has(event.data.name)) {
      return { saved, pending: merge(pending, [{ key: 'tools', time: event.time, seq: event.seq }]) }
    }
    if (event.type === 'turn/end') return { saved: event.data.reason.kind === 'completed' ? merge(saved, pending) : saved }
    if (event.type === 'turn/start' || event.type === 'session/end-seed') return { saved }
    return state
  },
} satisfies ProjectionDefinition<'projectPreferences', State>
