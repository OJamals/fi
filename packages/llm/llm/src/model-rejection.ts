/**
 * Recognition of provider answers that the requested model id is not served.
 *
 * @module @deepseek-ai/dsh-llm/model-rejection
 */

import type { LlmFailure } from './types.ts'

/** Statuses providers answer an unknown or inaccessible model with. 429 and 5xx describe conditions a retry can clear. */
const REJECTION_STATUSES: ReadonlySet<number> = new Set([400, 403, 404, 422])
/** Stands in for the requested id, so one fixed pattern applies to every id without escaping it. */
const REQUESTED = '<requested>'
/**
 * Complete provider sentences for an unknown id, matched from the start of the message. Each names the
 * requested id, so a message about another parameter, tool, or file cannot match.
 */
const UNKNOWN_MODEL_SENTENCES = new RegExp([
  `unknown model:? ["'\`]?${REQUESTED}["'\`]?\\.?$`,
  `${REQUESTED} is not a valid model id\\b`,
  `(?:the )?(?:requested )?model:? ["'\`]?${REQUESTED}["'\`]? (?:does not exist|(?:is |was )?not found)\\b`,
  `models/${REQUESTED} is not found\\b`,
].map(sentence => `^(?:${sentence})`).join('|'), 'i')

/** Read a string property of a decoded provider body. */
function text(body: object, key: string): string | undefined {
  const value: unknown = Reflect.get(body, key)
  return typeof value === 'string' ? value : undefined
}

/** Status prefixes SDKs put before the response body: `404 …`, `HTTP 404: …`, `<provider> API error (404): …`. */
const STATUS_PREFIX = /^(?:[^{"]{0,80}? API error \(\d{3}\)|(?:HTTP )?\d{3})[:\s]+/i

/** Separate the provider's error object from its sentence; an SDK quotes either as JSON or passes plain text. */
function providerAnswer(message: string): { error?: object; sentence: string } {
  const body = message.replace(STATUS_PREFIX, '')
  let decoded: unknown
  try { decoded = JSON.parse(body) } catch (_plainText) { return { sentence: body } }
  if (typeof decoded === 'string') return { sentence: decoded }
  if (typeof decoded !== 'object' || decoded === null) return { sentence: body }
  const inner: unknown = Reflect.get(decoded, 'error')
  const error = typeof inner === 'object' && inner !== null ? inner : decoded
  return { error, sentence: text(error, 'message') ?? text(error, 'error') ?? '' }
}

/**
 * Decide whether a provider answered that it does not serve the requested model.
 *
 * Accepts the `model_not_found` identifier in a structured error body, Anthropic's `not_found_error` naming
 * the model, or a known provider sentence naming the exact requested id. Other wording is not evidence:
 * a caller acts on this answer by withdrawing the model from selection.
 * @param failure - normalized terminal failure of one request.
 * @param model - model id the request selected.
 * @returns true only for an HTTP client error that identifies the model as unknown.
 */
export function rejectsModel(failure: LlmFailure, model: string): boolean {
  if (failure.status === undefined || !REJECTION_STATUSES.has(failure.status)) return false
  const { error, sentence } = providerAnswer(failure.message)
  if (error !== undefined && ['code', 'type', 'error_type'].some(key => text(error, key) === 'model_not_found')) return true
  const named = sentence.replaceAll(model, REQUESTED)
  return UNKNOWN_MODEL_SENTENCES.test(named)
    || (error !== undefined && text(error, 'type') === 'not_found_error' && named === `model: ${REQUESTED}`)
}
