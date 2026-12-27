/**
 * Retry hints and refusal reasons carried by Cloud Code failures.
 *
 * A 429 or 503 from Cloud Code names when the caller may try again: a
 * `Retry-After` header, a Google `RetryInfo` detail, or an `ErrorInfo` quota
 * reset. ErrorInfo can also identify exhausted quota, or, on a 403, an account
 * that Google wants verified. Google error messages may echo private request
 * content, and its verification link identifies the account; neither enters
 * diagnostics.
 *
 * @module @fi/llm-antigravity/failure-hints
 */

/** Statuses whose Google error bodies carry RetryInfo or quota reset details. */
const HINT_STATUSES: ReadonlySet<number> = new Set([429, 503])
const MAX_ERROR_BODY_BYTES = 64 * 1024
const ERROR_BODY_READ_MS = 2_000
const DURATION_UNIT = /(\d+(?:\.\d+)?)(ms|s|m|h)/gi
const UNIT_MS: Readonly<Record<string, number>> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }

function ignore(): void {}

/**
 * Parse a protobuf-style duration such as `53s`, `1.5s`, or `1h2m3s`.
 * @param value - duration text.
 * @returns whole milliseconds, or `undefined` when any part of the text is not a duration.
 */
function parseDuration(value: string): number | undefined {
  let total = 0
  let consumed = 0
  for (const match of value.matchAll(DURATION_UNIT)) {
    if (match.index !== consumed) return undefined
    total += Number(match[1]) * (UNIT_MS[(match[2] as string).toLowerCase()] as number)
    consumed += match[0].length
  }
  return consumed === value.length && consumed > 0 ? Math.ceil(total) : undefined
}

function headerDelayMs(headers: Headers, now: number): number | undefined {
  const value = headers.get('retry-after')?.trim()
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000)
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined
}

function stringField(value: unknown, key: string): string | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const field = (value as Record<string, unknown>)[key]
  return typeof field === 'string' ? field.trim() : undefined
}

function errorDetails(body: string): unknown[] {
  let error: unknown
  try {
    error = (JSON.parse(body) as { error?: unknown } | null)?.error
  } catch {
    return []
  }
  const details = (error as { details?: unknown } | null | undefined)?.details
  return Array.isArray(details) ? details : []
}

/** The transport sets this marker only for Google's explicit quota reason on HTTP 429. */
export const QUOTA_EXHAUSTED_HEADER = 'x-fi-antigravity-quota-exhausted'

/** The transport sets this marker only for Cloud Code's explicit account verification reason on HTTP 403. */
export const VERIFICATION_REQUIRED_HEADER = 'x-fi-antigravity-verification-required'

/** The ErrorInfo domain Cloud Code reports; a reason identifies a failure only within its domain. */
const CLOUD_CODE_ERROR_DOMAIN = 'cloudcode-pa.googleapis.com'

function requiresVerification(body: string): boolean {
  return errorDetails(body).some(detail =>
    (stringField(detail, '@type') ?? '').endsWith('google.rpc.ErrorInfo')
    && stringField(detail, 'reason') === 'VALIDATION_REQUIRED'
    && stringField(detail, 'domain') === CLOUD_CODE_ERROR_DOMAIN)
}

/**
 * Read retry timing and quota classification without retaining provider text.
 * @param headers - upstream failure headers.
 * @param body - bounded Google error envelope.
 * @param now - reference time for absolute dates in milliseconds.
 * @returns the longest valid retry delay and whether ErrorInfo identifies spent quota.
 */
export function cloudCodeFailureHints(headers: Headers, body: string, now = Date.now()): {
  quotaExhausted: boolean
  delayMs: number | undefined
} {
  const delays: Array<number | undefined> = [headerDelayMs(headers, now)]
  let quotaExhausted = false
  for (const detail of errorDetails(body)) {
    const type = stringField(detail, '@type') ?? ''
    if (type.endsWith('google.rpc.RetryInfo')) {
      delays.push(parseDuration(stringField(detail, 'retryDelay') ?? ''))
    } else if (type.endsWith('google.rpc.ErrorInfo')) {
      if (stringField(detail, 'reason') === 'QUOTA_EXHAUSTED') quotaExhausted = true
      const metadata = (detail as { metadata?: unknown }).metadata
      delays.push(parseDuration(stringField(metadata, 'quotaResetDelay') ?? ''))
      const resetAt = Date.parse(stringField(metadata, 'quotaResetTimeStamp') ?? '')
      delays.push(resetAt > now ? resetAt - now : undefined)
    }
  }
  const valid = delays.filter((delay): delay is number => delay !== undefined && Number.isFinite(delay))
  return { quotaExhausted, delayMs: valid.length > 0 ? Math.max(...valid) : undefined }
}

/**
 * Describe an HTTP failure using only the transport's sanitized headers.
 * @param status - HTTP response status.
 * @param headers - sanitized Cloud Code response headers.
 * @returns the diagnostic for chat callers and recorded attempts.
 */
export function chatFailureMessage(status: number, headers: Headers): string {
  if (headers.has(VERIFICATION_REQUIRED_HEADER)) {
    return 'Google asks you to verify your account before it accepts Antigravity requests (403). '
      + 'Open the Google Antigravity app with the same account, complete the verification, then sign in to Antigravity again in fi.'
  }
  if (status !== 429) return `Antigravity upstream answered ${status}`
  const reason = headers.has(QUOTA_EXHAUSTED_HEADER) ? 'quota exhausted' : 'rate limit reached'
  const seconds = Number(headers.get('retry-after'))
  if (!headers.has(QUOTA_EXHAUSTED_HEADER) && !(seconds > 0)) {
    return 'Antigravity rejected the request (429). Google supplied no quota reset or retry time.'
  }
  const when = seconds > 0 ? `in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}` : 'later'
  return `Antigravity ${reason} (429). Try again ${when}.`
}

async function readErrorBody(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) return ''
  const decoder = new TextDecoder()
  let body = ''
  // Cancelling the reader settles a pending read, which bounds a slow body.
  const deadline = setTimeout(() => { void reader.cancel().catch(ignore) }, ERROR_BODY_READ_MS)
  try {
    for (let total = 0; total < MAX_ERROR_BODY_BYTES;) {
      const chunk = await reader.read()
      if (chunk.done) break
      total += chunk.value.byteLength
      if (total > MAX_ERROR_BODY_BYTES) return ''
      body += decoder.decode(chunk.value, { stream: true })
    }
  } catch {
    body = ''
  } finally {
    clearTimeout(deadline)
    await reader.cancel().catch(ignore)
  }
  return body
}

/**
 * Only 429 and 503 bodies contribute retry details. An explicit quota refusal
 * on a 429 also marks the response as ineligible for transient retries. A 403
 * body contributes only the marker for a required account verification.
 * @param upstream - the failed upstream response; its body is consumed.
 * @param headers - headers to extend, for callers that already carry some.
 * @returns `headers`, with `Retry-After` set when the failure hinted a delay
 * and a marker set when Google named exhausted quota or account verification.
 */
export async function cloudCodeFailureHeaders(
  upstream: Response,
  headers: Headers = new Headers(),
): Promise<Headers> {
  const hinted = HINT_STATUSES.has(upstream.status)
  const refused = upstream.status === 403
  const body = hinted || refused ? await readErrorBody(upstream) : ''
  if (!hinted && !refused) await upstream.body?.cancel().catch(ignore)
  if (refused && requiresVerification(body)) headers.set(VERIFICATION_REQUIRED_HEADER, '1')
  const { delayMs, quotaExhausted } = cloudCodeFailureHints(upstream.headers, hinted ? body : '')
  if (upstream.status === 429 && quotaExhausted) headers.set(QUOTA_EXHAUSTED_HEADER, '1')
  if (delayMs !== undefined && delayMs > 0) headers.set('Retry-After', String(Math.ceil(delayMs / 1_000)))
  return headers
}
