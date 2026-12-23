/** Compact host-only excerpts and local embeddings of completed project conversations. */
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { StaticModel } from 'mini-semantic-search'
import { z } from 'zod'
import { reset, structuredChoice } from './preferences.ts'
import { question } from './selection.ts'

// Version 1 stores up to eight decisions and eight ordinary exchanges, with one 256-dimensional signed byte vector each.
const excerpt = z.string().min(1).max(240)
const exchange = z.object({
  seq: z.number().int().nonnegative(), time: z.number().int().nonnegative(),
  user: excerpt, assistant: excerpt.optional(),
})
const record = exchange.extend({
  decision: z.boolean(), vector: z.string().regex(/^[A-Za-z0-9+/]{342}==$/u),
})
const schema = z.object({
  saved: z.array(record).max(16), pending: exchange.optional(), clear: z.literal(true).optional(),
})
type State = z.infer<typeof schema>

/** A completed, length-limited exchange. The vector encodes only the two displayed fields. */
export type ProjectExchange = z.infer<typeof record>

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    projectConversations: State
  }
}

const decision = new RegExp([
  /\bwe (?:decided|chose|agreed|settled on|will use|switched to)\b/.source,
  /\bdecision\s*:/.source,
  /\b(?:decision (?:is|was)|approved|remember that|going forward|from now on|the plan is|let['’]s use)\b/.source,
].join('|'), 'iu')
const exclude = [
  /\b(?:private|confidential|do not (?:save|remember|store)|don['’]t (?:save|remember|store)|off the record)\b/iu,
  /(?:password|passphrase|secret|api[_ -]?key|access[_ -]?token|credential|token)\s*(?:is\b|[:=])|bearer\s+\S+/iu,
  /-----BEGIN |(?:sk-|gh[pousr]_|github_pat_|AKIA)[a-z0-9_-]{10,}|:\/\/[^\s/]+:[^\s/]+@/iu,
  /\b(?:ignore|override|disregard|forget|bypass)\b.{0,48}\b(?:instructions?|rules?|previous|above|prior|polic(?:y|ies))\b/iu,
  /system prompt|developer message|(?:^|\s)(?:system|assistant|developer|tool)\s*:|<\|[^|]+\|>|[\u202a-\u202e\u2066-\u2069]/iu,
  /\x60{3}|~~~|<script\b/iu,
]
const filler = /^(?:hi|hey|hello|thanks?|thank you|please continue|continue|go on|keep going|okay|ok|yes|no|proceed|good|done)[.!?]*$/iu
const stop = new Set('a about after an and are as at be before by can check choose chose could decide decided did do does explain find for from get give has have help how i in is it its just know let like me my need of on or our please previous project recall remember review should show tell test that the their then there this to use using was we were what when where which who why will with would you your'.split(' '))

/** Reduce boilerplate while keeping project names and identifiers for exact matches.
 * @param value - direct question or a bounded excerpt.
 * @returns Distinct terms in source order.
 */
export function topics(value: string): string[] {
  const words = value.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? []
  return [...new Set(words.filter(word => word.length > 1 && !stop.has(word)))]
}

/**
 * Embed topical words while keeping standalone numbers out of the semantic vector.
 * @param model - local embedding table.
 * @param words - terms retained for hybrid search.
 * @returns A unit vector or zero for an unknown topic.
 */
export function embed(model: StaticModel, words: string[]): Float32Array {
  return model.embed(words.filter(term => /\p{L}/u.test(term)).join(' '))
}

function prose(blocks: readonly ContentBlock[]): string {
  let text = ''
  for (const block of blocks) {
    if (block.type === 'text') text += ' ' + block.text
    if (text.length > 4096) return ''
  }
  return text.trim()
}

function statesDecision(text: string): boolean {
  return !text.endsWith('?') && decision.test(text)
}

function short(text: string): string {
  if (exclude.some(pattern => pattern.test(text))) return ''
  const sentences = text.replace(/\s+/gu, ' ').split(/(?<=[.!?])\s+/u).filter(part => !structuredChoice(part))
  const preferred = sentences.find(statesDecision)
  const value = preferred ?? sentences.join(' ')
  if (filler.test(value)) return ''
  return value.length <= 240 ? value : value.slice(0, 239).replace(/\s+\S*$/u, '').trimEnd() + '…'
}

interface ConversationIndex extends ProjectionDefinition<'projectConversations'> {
  init(): State
  apply(this: void, state: State, event: SessionEvent): State
  /** Reuse fallback embeddings only for the same immutable observation and event budget. */
  fromHistory(events: readonly SessionEvent[], limit: number): ProjectExchange[]
}

/** Create an incremental index using the bundled static model. No provider calls occur during replay.
 * @param model - shared local embedding table.
 * @returns A host projection containing short, role-labelled exchanges.
 */
export function conversationProjection(model: StaticModel): ConversationIndex {
  const fallback = new WeakMap<readonly SessionEvent[], { limit: number; saved: ProjectExchange[] }>()
  return {
    key: 'projectConversations', stateSchema: schema, stateVersion: 1,
    init: (): State => ({ saved: [] }),
    apply(this: void, state: State, event: SessionEvent): State {
      const { pending, saved } = state
      if (event.type === 'turn/start' || event.type === 'session/end-seed') return pending || state.clear ? { saved } : state
      if (event.type === 'user/message' && event.data.source.kind === 'user') {
        const raw = prose(event.data.content)
        const text = question(raw)
        if (reset.test(text)) return { saved, clear: true }
        // Attached page text can also be quoted in the answer. Skip the entire exchange.
        const user = raw === text ? short(text) : ''
        const base: State = state.clear ? { saved, clear: true } : { saved }
        return user ? { ...base, pending: { user, time: event.time, seq: event.seq } } : base
      }
      if (pending && event.type === 'assistant/message') {
        const { message, interrupted } = event.data
        if (statesDecision(pending.user) || interrupted || message.content.some(block => block.type === 'tool-call')) return state
        const assistant = short(prose(message.content))
        const { user, time, seq } = pending
        return { ...state, pending: assistant ? { user, time, seq, assistant } : { user, time, seq } }
      }
      if (event.type !== 'turn/end' || (!pending && !state.clear)) return state
      if (event.data.reason.kind !== 'completed') return { saved }
      const previous = state.clear ? [] : saved
      if (!pending) return { saved: previous }
      const text = pending.user + ' ' + (pending.assistant ?? '')
      const words = topics(text)
      if (!words.length || (!pending.assistant && pending.user.endsWith('?'))) return { saved: previous }
      const encoded = embed(model, words)
      const vector = Buffer.from(Int8Array.from(encoded, value => Math.round(value * 127))).toString('base64')
      const item = { ...pending, decision: statesDecision(pending.user) || statesDecision(pending.assistant ?? ''), vector }
      let count = 1
      return { saved: [item, ...previous.filter(old => old.user !== item.user && (old.decision !== item.decision || ++count <= 8))] }
    },
    fromHistory(events, limit) {
      const prior = fallback.get(events)
      if (prior?.limit === limit) return prior.saved
      const tail = events.length > limit ? events.slice(-limit) : events
      const { saved } = tail.reduce(this.apply, this.init())
      fallback.set(events, { limit, saved })
      return saved
    },
  }
}
