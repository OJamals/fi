/** Kinds of facts that questions request and the saved wording that can supply them. */
import { describe, expect, it } from 'vitest'
import { holdsFact, opposes } from '../src/answers.ts'

describe('requested facts', () => {
  it.each([
    ['What time does the pool open?', 'It opens at nine.', 'It opens on Monday mornings.'],
    ['What are the opening hours?', 'Doors open at 9:30.', 'The shop sells bread.'],
    ['What date is the inspection?', 'The inspection is on March 5.', 'The inspection covers wiring.'],
    ['On what date is the launch?', 'It launches in May.', 'It may launch without a banner.'],
    ['When does the pool open?', 'It opens after inspection.', 'It may need a second pump.'],
    ['How soon can we start?', 'We can start tomorrow.', 'We can start with the roof.'],
    ['What is the deadline for entries?', 'Entries close on Friday.', 'Entries need a photo.'],
    ['How long is the clip?', 'The clip runs ten seconds.', 'The clip has two scenes.'],
    ['How many nights can it run?', 'It lasts six nights.', 'It has six batteries.'],
    ['How often do we meet?', 'We meet every Tuesday.', 'We meet in the hall.'],
    ['How much does the pump cost?', 'The pump is $40.', 'The pump makes no noise and more heat.'],
    ['How much is the small cake?', 'The small cake is complimentary.', 'The small cake serves 8 people.'],
    ['What is the checkout fee?', 'There is no fee.', 'Checkout uses Stripe.'],
    ['What do guests pay?', 'Guests pay twelve euros.', 'Guests use the side door.'],
    ['How many pupils are going?', 'Forty pupils are going.', 'They leave from room 2 at quarter to eight.'],
    ['How wide is the gate?', 'The gate is six feet wide.', 'The gate closes after two hours.'],
    ['At what speed do cultures shake?', 'They shake at 180 rpm.', 'They shake for sixteen hours.'],
    ['What is the upload limit?', 'The limit is 8 MB.', 'The upload uses a queue.'],
    ['What color is the roof?', 'The roof is vermilion.', 'The roof needs shingles.'],
    ['What tax code applies?', 'Use "GT" here.', 'Gift cards never expire.'],
    ['Who drives the van?', 'On Fridays Bea drives.', 'It leaves by the end of May.'],
    ['Who covers the stall?', 'Priya will cover it.', 'Saturday is covered.'],
    ['Who approves posts?', 'The clinician reviews them.', 'Posts go out weekly.'],
    ['Where is the shredder?', 'It lives in the green shed.', 'It runs in the morning.'],
    ['Where do we store photos?', 'We picked Dublin.', 'Photos are compressed.'],
  ])('%s', (question, answer, related) => {
    expect(holdsFact(question, answer), answer).toBe(true)
    expect(holdsFact(question, related), related).toBe(false)
  })

  it('accepts any wording when a question requests no recognized kind of fact', () => {
    expect(holdsFact('Why did the run fail?', 'The column leaked.')).toBe(true)
    expect(holdsFact('Can staff bring dogs?', 'Yes.')).toBe(true)
  })

  it('does not accept a name or role that the question already mentions', () => {
    expect(holdsFact('Who was treasurer before Tom?', 'Tom is the new treasurer.')).toBe(false)
    expect(holdsFact('Who was treasurer before Tom?', 'Tom took over from Ada.')).toBe(true)
  })

  it('reads a reply in the context of the question it answered', () => {
    expect(holdsFact('Where are the batteries?', 'The orange one.', 'Which bag has the batteries?')).toBe(true)
    expect(holdsFact('Who writes the notes?', 'Around thirty-five minutes once it is edited.', 'What are we aiming for?')).toBe(false)
    expect(holdsFact('What colour is the scarf?', 'Whatever matches.', 'What color should the scarf be?')).toBe(true)
    expect(holdsFact('How much does the room cost?', 'Six at most.')).toBe(true)
    expect(holdsFact('How much does the room cost?', 'Six at most.', 'How many players fit?')).toBe(false)
    expect(holdsFact('By which year did they live there?', 'By 1911.', 'When did they move?')).toBe(true)
  })
})

describe('opposite attributes', () => {
  it.each([
    ['how wide can a shed be?', 'how high can a shed be? two metres.', true],
    ['how high can a shed be?', 'how wide can a shed be? two metres.', true],
    ['when does the room reopen?', 'the room closes in june.', true],
    ['when does the room open?', 'the room opens at nine and closes at five.', false],
    ['who shoots the august weddings?', 'mei shoots the july weddings.', true],
    ['who works on thursdays?', 'dana works thursday evenings.', false],
    ['who works on monday?', 'dana works late.', false],
    ['who works on monday?', 'dana works every june.', false],
    ['who works in june?', 'dana works on mondays.', false],
    ["when do we close on new year's eve?", 'we close at four on christmas eve.', true],
    ['when do we close on christmas eve?', 'we close at four on christmas eve.', false],
  ])('%s <- %s', (question, source, expected) => {
    expect(opposes(question, source)).toBe(expected)
  })
})
