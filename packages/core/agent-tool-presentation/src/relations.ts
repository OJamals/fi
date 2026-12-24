/** Sparse word associations distilled offline. The shared table contains only public vocabulary. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { similarity, type StaticModel } from 'mini-semantic-search'
import { topics, type ProjectExchange } from './conversations.ts'

// Collisions only trigger a full edge lookup. The mask requires a power of two.
const filterWords = 128
const digest = '0547510cb8bd398f598ed4c5ccabe86059c1fdbfaff6ad9fa17561974813b77f'
let shared: Promise<Relations> | undefined

/** Read the bundled vocabulary once across Automatic chats.
 * @returns The validated relation table, with no project data.
 */
export function loadRelations(): Promise<Relations> {
  const root = import.meta.resolve('@deepseek-ai/dsh-agent-tool-presentation/package.json')
  return shared ??= readFile(new URL('models/relations.bin', root)).then(decodeRelations)
}

/** Decode a pinned dictionary, little-endian row offsets and 16-bit neighbor IDs.
 * @param data - contents of the bundled relation table.
 * @returns The term lookup, or throws for a corrupt or incompatible file.
 */
export function decodeRelations(data: Buffer): Relations {
  if (createHash('sha256').update(data).digest('hex') !== digest) throw new Error('Invalid semantic memory relation table')
  const end = 4 + data.readUInt32LE(0)
  const words = data.toString('ascii', 4, end).split('\n')
  const start = end + 4 * (words.length + 1)
  const flags = start + 2 * data.readUInt32LE(start - 4)
  // Offsets in the packed file need not be aligned to a typed array element.
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  // Only dictionary entries can populate this index. Unknown project names never become keys.
  const ids = new Map<string, number>()
  return {
    id(word) {
      const cached = ids.get(word)
      if (cached !== undefined) return cached
      let low = 0
      let high = words.length
      while (low < high) {
        const mid = (low + high) >>> 1
        const value = words[mid] as string
        if (value === word) {
          ids.set(value, mid)
          return mid
        }
        if (value < word) low = mid + 1
        else high = mid
      }
      return undefined
    },
    markNeighbors(word, bits) {
      const high = view.getUint32(end + 4 * (word + 1), true)
      for (let i = view.getUint32(end + 4 * word, true); i < high; i++) {
        const id = view.getUint16(start + 2 * i, true)
        const slot = (id >>> 5) & (filterWords - 1)
        bits[slot] = (bits[slot] as number) | (1 << (id & 31))
      }
    },
    link(left, right) {
      let low = view.getUint32(end + 4 * left, true)
      let high = view.getUint32(end + 4 * (left + 1), true)
      while (low < high) {
        const mid = (low + high) >>> 1
        const neighbor = view.getUint16(start + 2 * mid, true)
        if (neighbor === right) return data[flags + mid] as number
        if (neighbor < right) low = mid + 1
        else high = mid
      }
      return 0
    },
  }
}

/** Read-only lookup over the public word graph. */
export interface Relations {
  id(word: string): number | undefined
  link(left: number, right: number): number
  markNeighbors(word: number, bits: Uint32Array): void
}

// Each bit identifies a neighbor list in the bundled index.
const strong = 1
const base = 2
const mini = 4
const answer = 8

// Grammatical links between prepositions or quantifiers alone give no evidence of a shared topic.
const grammar = new Set((
  'above across against along among around at behind below beneath beside between beyond during except inside into near off ' +
  'outside over past since through throughout toward under until up upon via within without all any both each few more most ' +
  'much many neither no none other several some such either enough next last former latter same another must may might shall'
).split(' '))

/** Whether the table strongly associates two words, such as a common paraphrase.
 * @param table - public term associations.
 * @param left - lowercase word.
 * @param right - lowercase word.
 * @returns False when either word is outside the vocabulary.
 */
export function associated(table: Relations, left: string, right: string): boolean {
  const from = table.id(left)
  const to = table.id(right)
  return from !== undefined && to !== undefined && (table.link(from, to) & strong) !== 0
}

interface Term {
  word: string
  id: number
  vector?: Float32Array
}

function known(table: Relations, words: Iterable<string>): Term[] {
  const result: Term[] = []
  for (const word of words) {
    const id = table.id(word)
    if (id !== undefined && !grammar.has(word)) result.push({ word, id })
  }
  return result
}

// Only immutable exchanges retain their word IDs. No queries or rankings survive a request.
const indexed = new WeakMap<ProjectExchange, Term[]>()
// The vocabulary's topic edges are symmetric. A 512-byte filter per reused
// exchange rules out absent neighbors. A set bit still requires the exact lookup.
const neighbors = new WeakMap<ProjectExchange, Uint32Array>()

function terms(table: Relations, item: ProjectExchange, words?: ReadonlySet<string>): Term[] {
  let value = indexed.get(item)
  if (!value) {
    value = known(table, words ?? topics(item.user + ' ' + (item.assistant ?? '')))
    indexed.set(item, value)
  }
  return value
}

/**
 * Score the best association per unmatched query topic without reusing a literal match.
 * @param table - public term associations.
 * @param query - one vocabulary ID per original topic, including missing IDs.
 * @param item - a partially matching exchange.
 * @param exact - number of shared topics, including names outside the vocabulary.
 * @param words - exchange topics already extracted for literal matching, when available.
 * @returns Bounded topic evidence and whether two different source words support the match.
 */
export function exchangeSupport(
  table: Relations, query: (number | undefined)[], item: ProjectExchange, exact: number, words?: ReadonlySet<string>,
): { weight: number; independent: boolean } {
  const reused = indexed.has(item)
  const document = terms(table, item, words)
  let bits = neighbors.get(item)
  if (reused && !bits) {
    bits = new Uint32Array(filterWords)
    for (const term of document) table.markNeighbors(term.id, bits)
    neighbors.set(item, bits)
  }
  let units = 0
  let firstPartner: number | undefined
  let independent = exact > 0
  for (const id of query) {
    if (id === undefined || (bits && !((bits[(id >>> 5) & (filterWords - 1)] as number) & (1 << (id & 31))))) continue
    if (document.some(other => other.id === id)) continue
    let flags = 0
    for (const other of document) {
      const edge = table.link(id, other.id)
      if (!(edge & (base | mini | strong)) || query.includes(other.id)) continue
      firstPartner ??= other.id
      if (other.id !== firstPartner) independent = true
      flags |= edge
    }
    // A strong association contributes once, even when both models found it.
    if (flags) units += flags & strong ? 3 : 1
  }
  return { weight: Math.min(0.4, units * 0.05), independent }
}

function compare(model: StaticModel, left: Term, right: Term): number {
  return similarity(left.vector ??= model.embed(left.word), right.vector ??= model.embed(right.word))
}

function support(model: StaticModel, table: Relations, query: Term[], document: Term[], source: number, anchor: Term): number {
  let first = 0
  let second = 0
  // Exclude both sides of the anchor. Another topic cannot rely solely on that same word.
  let covered = 0
  let corroboration = 0
  for (const other of document) {
    if (other === anchor) continue
    let maximum = 0
    for (const [i, term] of query.entries()) {
      if (term.id === source || term.id === other.id) continue
      const value = compare(model, term, other)
      if (query.length > 3 && value > corroboration && value >= 0.2 && (table.link(term.id, other.id) & (base | mini))) {
        corroboration = value
      }
      if (value >= 0.05) covered |= 1 << i
      maximum = Math.max(maximum, value)
    }
    second = Math.max(second, Math.min(first, maximum))
    first = Math.max(first, maximum)
  }
  // A very close term pair plus a second, disjoint graph edge can support a longer
  // paraphrase even when an incidental word has no counterpart in the excerpt.
  if (query.length > 3 && query.some((term, i) => term.id !== source && !(covered & (1 << i)))) {
    const term = query.find(t => t.id === source)
    return term && corroboration && compare(model, term, anchor) >= 0.65 ? corroboration : 0
  }
  return Math.min(1, Math.hypot(first, second) / Math.sqrt(Math.max(1, query.length / 3)))
}

interface Question {
  query: Term[]
  cue: number | undefined
  links: Map<number, number[]>
  quantity: boolean
  threshold: number
}

function alignment(
  model: StaticModel, table: Relations, question: Question, document: Term[], relevance: number,
): number {
  const { query, cue, threshold } = question
  // Long passages offer many accidental alignments. Require a direct match beyond 32 term pairs.
  if (query.length * document.length > 32) return 0
  let evidence = 0
  let matched = 0
  let models = 0
  let typed = false
  let direct = false
  for (const other of document) {
    // Repeated words across the shortlist need one graph lookup per query term.
    let row = question.links.get(other.id)
    if (!row) {
      row = query.map(term => table.link(term.id, other.id))
      if (cue !== undefined) row.push(table.link(cue, other.id))
      question.links.set(other.id, row)
    }
    if (cue !== undefined) {
      const flags = row[query.length] as number
      if (flags & answer) typed = true
      if ((flags & strong) && !question.quantity) evidence = Math.max(evidence, support(model, table, query, document, cue, other))
    }
    for (let i = 0; i < query.length; i++) {
      const flags = row[i] as number
      if (flags & strong) {
        direct = true
        evidence = Math.max(evidence, support(model, table, query, document, (query[i] as Term).id, other))
      }
      if (flags & (base | mini)) {
        matched |= 1 << i
        models |= flags
      }
    }
  }
  // First check each score against the configured cutoff. Independent evidence or complete
  // coverage takes priority over a partial match, even if the latter has higher cosine similarity.
  const confidence = 0.2 + 0.8 * evidence
  const score = evidence > 0 && confidence >= threshold ? 1 + confidence : 0
  const extra = 0.25 + relevance
  if (!matched || extra < threshold || query.length < 2) return score
  const count = query.filter((_, i) => matched & (1 << i)).length
  // The type of the answer cannot confirm a lone weak link in a multi-topic question.
  if (query.length > 3 && count < 2) return score
  // A failed strong association cannot qualify again solely through its component models.
  const agreement = !direct && (models & mini) && count >= Math.max(2, query.length / 2)
  if (!typed && !agreement && (!(models & base) || query.length < 3 || relevance < 0.25)) return score
  // Check the weakest topic as well as the strongest. A match on the question type alone is insufficient.
  const distinct = new Set<number>()
  let weakest = 1
  for (const term of query) {
    let best = 0
    let index = -1
    for (const other of document) {
      const value = compare(model, term, other)
      if (value > best) {
        best = value
        index = other.id
      }
    }
    distinct.add(index)
    weakest = Math.min(weakest, best)
  }
  const complete = (models & base) && distinct.size === query.length && query.length >= 3 && weakest >= 0.17
  if (!complete && !(agreement && weakest >= 0.08) && !(typed && (query.length === 2 || weakest >= 0.1))) return score
  return Math.max(score, complete ? 1 + extra : extra)
}

/** Recover one exchange when a question has no direct match.
 * @param model - local encoder for independent term comparisons.
 * @param table - public vocabulary and word relations.
 * @param interrogative - leading question word.
 * @param words - topical terms from the question.
 * @param candidates - bounded shortlist from the first search.
 * @param threshold - configured minimum score.
 * @returns The strongest eligible answer, preferring newer ties.
 */
export function relatedAnswer(
  model: StaticModel, table: Relations, interrogative: string | undefined, words: string[],
  candidates: { item: ProjectExchange; score: number }[], threshold: number,
): ProjectExchange | undefined {
  const query = known(table, words)
  const cue = interrogative === 'how' && (words[0] === 'many' || words[0] === 'much') ? words[0] : interrogative
  const id = cue ? table.id(cue) : undefined
  const question: Question = { query, cue: id, quantity: cue !== interrogative, threshold, links: new Map() }
  let best: ProjectExchange | undefined
  let cutoff = 0
  for (const { item, score: relevance } of candidates) {
    if (best && best.user === item.user && best.assistant === item.assistant && best.vector === item.vector) {
      if (item.time > best.time) best = item
      continue
    }
    const score = alignment(model, table, question, terms(table, item), relevance)
    if (score > cutoff || (score === cutoff && best && item.time > best.time)) {
      best = item
      cutoff = score
    }
  }
  return best
}
