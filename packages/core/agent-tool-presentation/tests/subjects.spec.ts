/** Saved exchanges that answer the same question about another subject. */
import { StaticModel } from 'mini-semantic-search'
import { describe, expect, it } from 'vitest'
import { loadRelations } from '../src/relations.ts'
import { differsInSubject } from '../src/subjects.ts'

const model = await StaticModel.load()
const table = await loadRelations()
const differs = (question: string, source: string) => differsInSubject(model, table, question, source)

describe('subjects of similar questions', () => {
  it.each([
    ['How long should a cat fast before surgery?', 'How long should a dog fast before surgery? From midnight.'],
    ['Who is the vice captain?', 'Jamal is club captain for the rest of the season.'],
    ['How long is the warranty on the panels themselves?', 'How long is the workmanship warranty? Ten years.'],
    ['How long is the roof warranty?', 'The warranty for the inverter is ten years.'],
    ['Where is the archive key?', 'The keys, as before, are upstairs. The garden key is in the blue tin.'],
  ])('separates %s from %s', (question, source) => {
    expect(differs(question, source)).toBe(true)
  })

  it.each([
    ['the identifying word has a close counterpart', 'Who runs the automobile workshop?', 'Bea runs the car workshop.'],
    ['another word in the exchange covers it', 'How much is the big cake?', 'The large celebration cake is 48 pounds.'],
    ['the rest of the question is worded differently', 'Where are the backup batteries packed?', 'Which camera bag has the spare batteries? The orange one.'],
    ['the exchange does not identify the noun', 'When does the budget meeting start?', 'The meeting starts at nine.'],
    ['the request does not identify the noun', 'When does the meeting start?', 'The budget meeting starts at nine.'],
    ['a general description differs', 'When does the new exhibit open?', 'The canal exhibit opens in May.'],
    ['only the verb differs', 'Where do we stock peonies?', 'We sell peonies at the market stall.'],
    ['the words are in separate clauses', 'Where is the archive key?', 'After the garden, key duties go to Bea.'],
    ['a preposition has no object', 'What is the warranty for?', 'The inverter warranty covers parts.'],
    ['the phrase holds only general words', 'What is the warranty on the new one?', 'The inverter warranty covers parts.'],
  ])('keeps an exchange when %s', (_reason, question, source) => {
    expect(differs(question, source)).toBe(false)
  })
})
