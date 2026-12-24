/**
 * English cues for the kind of fact a question requests and whether saved text can hold it.
 * Patterns read lowercase text except where noted. Unusual wording can fail a check.
 */

const either = (...parts: (string | RegExp)[]) => '(?:' + parts.map(part => typeof part === 'string' ? part : part.source).join('|') + ')'
const words = (...parts: (string | RegExp)[]) => '\\b' + either(...parts) + '\\b'
const any = (...parts: (string | RegExp)[]) => new RegExp(either(...parts), 'u')

const number = either(/\d[\d,.]*/, either(
  /zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|million|dozen/,
  /(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty(?:-\w+)?/,
) + '\\b')
const spelled = new RegExp('^' + number + '$', 'u')
const period = either(
  /(?:millisecond|second|minute|hour|night|day|week|fortnight|month|quarter|year|decade)s?/, /centur(?:y|ies)|min|hrs?|secs?|ms/,
)
const currency = either(/pounds?|dollars?|euros?|pence|cents?|quid|bucks|usd|gbp|eur|grand/)
const weekday = either(/(?:mon|tues|wednes|thurs|fri|satur|sun)days?/)
// "May" and "march" are also a verb and a noun, so they need a preposition or a day.
const month = either(
  /january|february|april|june|july|august|september|october|november|december/,
  '(?<=\\b' + either(
    /in|by|on|of|from|to|until|till|since|before|after|early|late|mid|this|next|last|every|\d|st|nd|rd|th/,
  ) + '[ -])(?:may|march)',
  /(?:may|march)(?= \d)/,
)
const partOfDay = either(/mornings?|afternoons?|evenings?|nights?|overnight|tonight/)
const event = either(/when|once|after|before|until|till|during|while|as soon as|upon|if|unless|since/)
const happening = new RegExp(words(event), 'u')
// "Six at most" states a value without its unit.
const bare = number + either(/(?=\W*$|[,;.!)])/, /(?= (?:for|per|a|an|each|plus|and|or|in|on|at|total|if|when|with|max|maximum)\b)/)

const clock = any(
  /\d[:.]\d\d\b|\d ?[ap]\.?m\b|o['’]?clock/,
  words(/noon|midday|midnight|dawn|dusk|sun(?:rise|set|down|up)|half past|quarter (?:to|past)/),
  words(/at|by|from|around|about|till|until|before|after|past/) + ' ' + number + '(?! ' + either(period, currency) + '\\b)',
  number + ' ' + either(/sharp|in the (?:morning|afternoon|evening)|at night/) + '\\b',
  '^\\W*' + number + '(?: ' + number + ')?\\W*(?:$|[,;.])',
)
const date = any(
  words(weekday, /weekdays?|weekends?/, month, partOfDay, /today|tomorrow|yesterday|spring|summer|autumn|winter|christmas|easter/),
  /\b\d{1,2}(?:st|nd|rd|th)\b|\b(?:19|20)\d\d\b|\d[/-]\d/,
  words(/(?:next|last|this|each|every|the|of|in|per|a|first) (?:week|month|year|quarter|term|season)/),
  words(either(number, /several|few/) + ' ' + period),
)
const moment = any(clock, date, words(
  event, /soon|(?<!from )now|immediately|already|always|never|daily|weekly|monthly|yearly|annually|every|early|late|later/,
))
const span = any(
  words(/(?:millisecond|minute|hour|night|day|week|fortnight|month|year|decade)s?|seconds|centur(?:y|ies)|mins?|hrs?|secs?|ms/),
  either(number, /-|per |one |split /) + 'second\\b',
  words(/until|till|overnight|forever|indefinitely|permanent(?:ly)?/),
  words(/(?:milli|centi|kilo)?met(?:er|re)s?|feet|foot|inch(?:es)?|miles?|[cmk]m|pages?|words/),
)
const frequency = any(
  number, words(/daily|weekly|monthly|yearly|annually|hourly|nightly|every|each|once|twice|times|per|never|always|when(?:ever)?|after/),
)
const money = any(
  /[$€£¥]|%/, words(currency, /percent|per cent|free|waived|complimentary|gratis|nothing|no (?:extra )?(?:charge|cost|fee)s?/), bare,
)
const count = any(
  number + '(?! ?' + either(period, currency, /sharp|[ap]m|o['’]clock/) + '\\b)',
  words(/none|no one|nobody|everyone|several|(?:a|the) (?:few|couple|pair|single)|both|unlimited|half|most|enough|full/),
  words(/(?:more|less|fewer) than/),
)
const reading = new RegExp(words(/half past|quarter (?:to|past)/) + ' ' + number, 'gu')
const size = any(
  number + '(?! ?' + period + '\\b)',
  words(/small|large|wide|narrow|high|low|short|long|tall|deep|thick|thin|heavy|light|fast|slow|old|young|big|medium/),
  words(/unlimited|half|double|full/),
)
const amount = any(number, words(
  /none|free|waived|complimentary|half|once|twice|single|doubled?|triple|several|dozen|pair|both|few|many|unlimited|enough|full|empty/,
  /(?:more|less|fewer) than|no (?:limit|maximum|minimum|cap|charge|cost|fee)|most|lots?|majority|minority|percent(?:age)?/,
))
const shade = any('#', words(
  /colou?rs?|hue|shades?|palette|paint|tint|dyed|pigment|mixed|rgb|hsl/,
  /grey|gray|black|white|red|green|blue|brown|yellow|purple|pink|indigo|teal|orange|violet|gold|silver|amber|navy/,
), /\b(?:use|is|are|chose|picked) [\w-]+(?:[.!]?\s*$| (?:for|on|as)\b)/)
const place = any(
  // "In the morning" and "on hold" use the same prepositions as a location.
  words(/in|at|on|into|inside|outside|under|behind|beside|near|above|below|between|by|across|opposite|through|via|to (?:the|an?|our|my)/)
  + '(?! (?:(?:the|an?|every|each|early|late|mid|first|last|next|end of|start of) )*' + either(
    weekday, /weekdays?|weekends?/, month, partOfDay, period, number,
    /advance|total|case|general|average|progress|charge|call|hold|time|end|\w+ing/,
  ) + '\\b)',
  words(/next to|upstairs|downstairs|online|here|home|abroad|remotely/),
)
const role = new RegExp(either(
  words(/he|she|they|you|myself|yourself|everyone|anyone|nobody|parents?|people|volunteers?|staff|team|crew|client|customer/),
  /\bi(?:['’](?:m|ll)| (?:will|am|do|can))\b/,
  words(/an?|the|our|my|their|your|each|every|any|senior|new/) + ' (?:[\\w-]+ ){0,2}[\\w-]*' + either(
    /[a-z]{2}er|[a-z]{2}or|ist|ian|ant|ee|man|woman|men|women|person|committee|board|department|agency|council|office|firm|company|group/,
  ) + 's?\\b',
), 'gu')

// Names need the original case. A name is capitalized inside a sentence, or it opens one before a verb or punctuation.
const inner = /(?<=[\p{L}\p{N},;:'’)"“-] ["“]?)\p{Lu}[\p{L}\p{N}-]*/gu
const opener = either(
  /The|An?|We|It|This|That|There|Yes|No|Not|Our|My|If|When|After|Before|By|In|On|At|All|Every|Each|Only|Still|\w+s/,
)
const leading = new RegExp('^(?!' + opener + '\\b)\\p{Lu}\\p{Ll}+(?=[,.;!]|$|'
  + either(/['’](?:s|ll)/, / (?:will|had|can|did|said|and|or|should|must|\p{Ll}+s)/u) + '\\b)', 'u')
const calendar = new RegExp('^' + either(
  weekday, /january|february|march|april|may|june|july|august|september|october|november|december|christmas|easter|i/,
) + '$', 'u')

/** Keep the words that the question does not mention. A name or role in the question cannot answer it. */
function added(asked: string, found: readonly string[]): string[] {
  const known = new Set(asked.split(/[^\p{L}\p{N}-]+/u))
  return found.map(word => word.toLowerCase()).filter(word => !known.has(word.replace(/^.* /u, '')))
}

function named(asked: string, text: string): boolean {
  const found = [...text.match(inner) ?? [], ...leading.exec(text) ?? []]
  return added(asked, found).some(word => !calendar.test(word) && !spelled.test(word))
}

const identifier = /\d|\b[A-Z]{2,}\b|["_\x60-]/u
// Numbers that name something are not amounts: "season three", "room 2".
const label = new RegExp(
  words(/(?:room|season|act|chapter|phase|step|version|plot|aisle|shelf|page|part|level|floor|gate|table|episode|section|building)s?/)
  + ' ' + number, 'gu',
)
const unlabeled = new RegExp(bare, 'gu')

type Holds = (lower: string, text: string, asked: string) => boolean
const matches = (pattern: RegExp): Holds => lower => pattern.test(lower)
/** The first matching question pattern names the requested kind of fact and selects its evidence check. */
const facts: readonly (readonly [question: RegExp, holds: Holds, family?: 'time'])[] = [
  [any(/^(?:what|which) time\b(?! (?:zone|period))/, /^what (?:are|is|were).{0,40}\b(?:hours|opening times?)\b/),
    lower => clock.test(lower) || happening.test(lower), 'time'],
  [/^(?:what|which) (?:date|day|month|year|week|weekend)\b/u, matches(date), 'time'],
  [any(
    /^when(?:['’]s)?\b(?!.*\b(?:often|usually|typically)\b)|^how (?:soon|late|early)\b/,
    /^what(?:['’]s| (?:is|was|are|were)) (?:[\w-]+ ){0,4}(?:deadline|(?:due|start|end|launch|release) date|schedule)\b/,
  ), matches(moment), 'time'],
  [new RegExp('^how (?:long|much (?:longer|time)|many ' + period + ')\\b', 'u'), matches(span)],
  [/^how (?:often|frequently)\b/u, matches(frequency)],
  [any(
    /^how much (?:money|cash)\b|^how much\b.*\b(?:costs?|charged?|pay|paid|price|rais(?:e|ed|ing)|sp(?:end|ent))\b/,
    /^how much\b.*\b(?:earn(?:ed)?|budget|fees?|rent|owed?|worth)\b/,
    /^how much (?:is|are|was|were) (?:an?|the|one|our) (?!.*\b(?:left|used|full|done|remaining)\b)/,
    either(/^(?:what|which)(?:['’]s)?\b.{0,60}\b(?:costs?|costing|prices?|fees?|budget|salary|rent|bill|deposit|fare)\b/)
    + either(/(?= (?:for|of|on|in|at|per|to|is|are|was|did|do|does|will|us|we)\b|\W*$)/),
    /^what (?:[\w-]+ )?charge\b|^what (?:do|does|did) .*\b(?:pay|charge)\b/,
  ), matches(money)],
  [/^how many\b/u, lower => count.test(lower.replace(reading, ''))],
  [any(
    /^how (?:large|big|deep|tall|thick|wide|far|heavy|high|fast|hot|cold)\b/,
    /^(?:what|which) (?:[\w-]+ ){0,2}(?:speed|temperature|weight|volume|humidity|width|height|depth|size)\b(?! (?:unit|scale))/,
  ), matches(size)],
  [any(
    /^how (?:much|old)\b|^(?:what|which) (?:[\w-]+ )?(?:percentage|length|distance|amount|age)\b/,
    either(/^what(?:['’]s| (?:is|was|are|were)) (?:[\w-]+ ){0,4}/)
    + either(/capacity|amount|rate|limit|length|range|temperature|duration|ratio|timeout|charge|percentage|number/)
    + either(/(?= (?:for|of|on|in|at|per|to)\b|\W*$)/),
  ), matches(amount)],
  [/^(?:what|which) colou?rs?\b/u, matches(shade)],
  [/^(?:what|which)(?:['’]s)? (?:[\w-]+ ){1,4}(?:code|id|identifier)\b/u,
    (lower, text) => /\b(?:code|id|identifier)\b/u.test(lower) || identifier.test(text)],
  [/^who(?:m|se|['’]s)?\b/u, (lower, text, asked) => added(asked, lower.match(role) ?? []).length > 0 || named(asked, text)],
  [/^where(?:['’]s)?\b/u, (lower, text, asked) => place.test(lower) || named(asked, text)],
]

function classify(question: string) {
  // "On what date" and "so when" request the same fact as "what date" and "when".
  const asked = question.trim().toLowerCase().replace(/\s+/gu, ' ').replace(/^[a-z]+,? (?=(?:who|what|which|when|where|how)\b)/u, '')
  return { asked, fact: facts.find(([pattern]) => pattern.test(asked)) }
}

const terse = /^\D\S*(?: \D\S*){0,3}$/u

/** Whether saved text shows the kind of fact an English question requests.
 * @param question - the current request.
 * @param text - saved text that can hold the answer, in its original case.
 * @param prior - the saved question that `text` answered, when there was one.
 * @returns True when the evidence fits or the question requests no recognized kind of fact.
 */
export function holdsFact(question: string, text: string, prior?: string): boolean {
  const { asked, fact } = classify(question)
  if (!fact) return true
  let lower = text.toLowerCase().replace(label, '')
  if (prior !== undefined) {
    const earlier = classify(prior)
    // A reply to the same kind of question needs no cue.
    if (earlier.fact === fact) return true
    if (!earlier.fact) {
      // "The orange one" can name a place or a person when the earlier question asked "which".
      if (terse.test(text) && /^wh(?:at|ich)\b/u.test(earlier.asked) && /^who|^where/u.test(asked)) return true
    } else if (!earlier.fact[2] || !fact[2]) {
      // A number without a unit is the value that the earlier question requested. Dates and times can share it.
      lower = lower.replace(unlabeled, '')
    }
  }
  return fact[1](lower, text, asked)
}

// Opposite attributes of one subject have different values.
const opposites: readonly (readonly [RegExp, RegExp])[] = [
  [/\b(?:(?:re)?open(?:s|ed|ing)?|start(?:s|ed|ing)?|begin(?:s|ning)?)\b/u,
    /\b(?:clos(?:e|es|ed|ing)|end(?:s|ed|ing)?|finish(?:es|ed|ing)?)\b/u],
  [/\b(?:small(?:er|est)?|mini)\b/u, /\b(?:large(?:r|st)?|big(?:ger|gest)?)\b/u],
  [/\b(?:high|tall|height)\b/u, /\b(?:wide|width)\b/u],
  [/\bhalf\b/u, /\b(?:full|whole)\b/u],
  [/\bmin(?:imum)?\b/u, /\bmax(?:imum)?\b/u],
  [/\bfirst\b/u, /\blast\b/u],
  [/\blast (?:night|week|month|year|time)\b/u, /\b(?:this|next) (?:week|month|year|time)\b/u],
  [/\boutside\b/u, /\b(?:inside|within)\b/u],
  [/\bupload(?:s|ed|ing)?\b/u, /\bdownload(?:s|ed|ing)?\b/u],
  [/\bimport(?:s|ed|ing)?\b/u, /\bexport(?:s|ed|ing)?\b/u],
]
// A month does not contradict a weekday, so compare each kind of date separately.
const dated = [weekday, month, either(/christmas|new year|easter/)].map(part => new RegExp(words(part), 'gu'))

/** Whether a question names one attribute or date and the saved exchange names only a different one.
 * @param question - the current request in lowercase.
 * @param source - both sides of the saved exchange in lowercase.
 * @returns True when the exchange describes the other value.
 */
export function opposes(question: string, source: string): boolean {
  if (dated.some((pattern) => {
    const dates = question.match(pattern)
    return dates && source.match(pattern) && !dates.some(word => source.includes(word.replace(/s$/u, '')))
  })) return true
  return opposites.some(([a, b]) =>
    (a.test(question) && !b.test(question) && b.test(source) && !a.test(source))
    || (b.test(question) && !a.test(question) && a.test(source) && !b.test(source)))
}
