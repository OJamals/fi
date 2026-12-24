/**
 * Detects a saved exchange that answers the same English question about a different subject.
 * A reworded question usually changes several words. When only the word that identifies a shared
 * noun changes, as in "vice captain" and "club captain", that word names another subject.
 */
import { similarity, type StaticModel } from 'mini-semantic-search'
import { topics } from './conversations.ts'
import { associated, type Relations } from './relations.ts'

// These words describe any subject, or name the kind of fact requested, so they cannot identify one.
const general = new RegExp('^(?:' + [
  /\d.*|zero|one|two|three|four|five|six|seven|eight|nine|ten|first|second|third|last|next|half/,
  /same|other|own|new|old|current|usual|main|whole|full|big|large|small|little|good|best|right/,
  /more|most|less|many|much|any|all|each|every|some|several|few|both|only|just|per|minus|plus/,
  /now|still|again|already|yet|soon|often|long|early|late|ever|always|actually|really|so|too|not|no/,
  /between|during|until|since|around|without|into|than|because|while|under|through/,
  /up|down|out|off|back|over|away|themselves|itself|ourselves|someone|everyone|people|person/,
  /times?|days?|dates?|weeks?|months?|years?|hours?|minutes?|colou?rs?|sizes?|numbers?|amounts?/,
  /(?:mon|tues|wednes|thurs|fri|satur|sun)days?|january|february|march|april|june|july|august/,
  /september|october|november|december|get|gets|getting|go|goes|going|make|makes|take|takes|need|needs/,
].map(part => part.source).join('|') + ')$', 'u')
const determiner = /^(?:the|an?|our|my|your|his|her|their|its|this|that|these|those|which|what|whose)$/u
const preposition = /^(?:of|on|for|in|at|to|from|with|by|about|per)$/u
const being = /^(?:is|are|was|were|be)$/u
const linking = /^(?:of|on|for)$/u
// The saved text needs a word at least this close to count as a paraphrase of a request word.
const paraphrase = 0.35

/** Keep punctuation as separate entries, so words from two clauses are never adjacent. */
function sequence(text: string): string[] {
  return Array.from(text.toLowerCase().replace(/['’]s\b/gu, '').matchAll(/[\p{L}\p{N}][\p{L}\p{N}_-]*|[^\s\p{L}\p{N}]/gu), String)
}

function identifies(word: string): boolean {
  return !general.test(word) && topics(word).length > 0
}

function sameWord(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  return long === short.replace(/y$/u, 'ies') || (long.startsWith(short) && /^(?:|s|es|d|ed|ing)$/u.test(long.slice(short.length)))
}

/**
 * Find the word that identifies the noun at `index`: "sound desk" or "warranty on the panels".
 * A verb before its object is not an identifier, so the phrase must follow a determiner,
 * a preposition, a form of "be" or the start of a clause.
 */
function identifier(words: readonly string[], index: number): { word: string; phrase: readonly string[] } | undefined {
  const at = (position: number) => words[position] ?? ''
  const topical = (position: number) => topics(at(position)).length > 0
  let start = index
  while (topical(start - 1)) start--
  const word = at(index - 1)
  const before = at(start - 1)
  if (start < index && identifies(word) && (determiner.test(before) || preposition.test(before) || !/[\p{L}\p{N}]/u.test(before)
    || (being.test(before) && !/(?:ing|ed)$/u.test(word)))) {
    return { word, phrase: words.slice(start, index) }
  }
  if (!linking.test(at(index + 1))) return undefined
  const first = determiner.test(at(index + 2)) ? index + 3 : index + 2
  let end = first
  while (topical(end)) end++
  const phrase = words.slice(first, end)
  const last = phrase.findLast(identifies)
  return last === undefined ? undefined : { word: last, phrase }
}

/** Whether a saved exchange matches a request except for the word that identifies their shared noun.
 * @param model - local encoder for comparing single words.
 * @param table - public word associations.
 * @param question - the current request.
 * @param source - both sides of the saved exchange.
 * @returns True when the exchange identifies the noun differently and every other topic of the request has a counterpart.
 */
export function differsInSubject(model: StaticModel, table: Relations, question: string, source: string): boolean {
  const asked = sequence(question)
  const saved = sequence(source)
  // Words repeat across the comparisons below. The vectors are discarded when the call returns.
  const vectors = new Map<string, Float32Array>()
  const vector = (word: string) => {
    const value = vectors.get(word) ?? model.embed(word)
    vectors.set(word, value)
    return value
  }
  const covered = (word: string, others: readonly string[], except?: string) => others.some(other => other !== except
    && identifies(other) && (sameWord(word, other) || associated(table, word, other)
      || similarity(vector(word), vector(other)) >= paraphrase))
  return asked.some((noun, i) => {
    if (!identifies(noun)) return false
    const places = saved.flatMap((word, j) => sameWord(noun, word) ? [j] : [])
    const wanted = places.length ? identifier(asked, i) : undefined
    if (!wanted || covered(wanted.word, saved)) return false
    const rival = places.map(j => identifier(saved, j)).find(found => found && !covered(found.word, asked))
    return rival !== undefined && asked.every((word, k) =>
      k === i || !identifies(word) || wanted.phrase.includes(word) || covered(word, saved))
  })
}
