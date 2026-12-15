/**
 * pi-ai assistant event translation into the Harness streaming protocol.
 *
 * pi-ai tool-call arguments are parsed objects while the Harness keeps their
 * raw JSON representation. pi-ai also reports failures as terminal stream
 * events, which this module maps into Harness finish chunks.
 *
 * @module dsh-llm-pi-ai/stream
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { CONTEXT_WINDOW_EXCEEDED_CODE, EMPTY_RESPONSE_CODE, INVALID_TOOL_ARGUMENTS_CODE, isContextWindowExceededError, isQuotaExceededError, LlmError, QUOTA_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import type { FinishReason, LlmFailure, ProviderRequestId, StreamChunk, TokenUsage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow'
import type { AssistantMessage, AssistantMessageEvent, ProviderResponse, Usage as PiUsage } from '@earendil-works/pi-ai'
import { toPiReplayState } from './replay.ts'

/**
 * Map pi-ai usage (reasoning folded into output by pi-ai).
 * @param usage - cumulative usage from the terminal pi-ai event.
 * @returns harness counts with pi-ai's exact total; cache fields appear only
 *   when non-zero (pi-ai reports zeros, not absence).
 */
export function mapUsage(usage: PiUsage): TokenUsage {
  return {
    inputTokens: usage.input,
    outputTokens: usage.output,
    totalTokens: usage.totalTokens,
    ...usage.cacheRead > 0 ? { cacheReadTokens: usage.cacheRead } : {},
    ...usage.cacheWrite > 0 ? { cacheWriteTokens: usage.cacheWrite } : {},
  }
}

// pi-ai's SDK-backed providers render an HTTP failure as `<status> <body>`
// (Anthropic and OpenAI SDK `APIError`, pi-messages `<status> <statusText>: …`).
// The body can quote another hop's status, such as a gateway 500 that embeds its
// upstream's 401, so when a message leads with a status the status rules read
// only that status; other wordings scan the whole message.
const LEADING_HTTP_STATUS = /^(?:HTTP\s+|[\w.-]+ API error \()?([45]\d\d)\b/i

/**
 * Read a failure that never produced an HTTP status from its wording.
 * pi-ai flattens the caught error to text, including dropped connections and expired deadlines.
 * @param message - pi-ai's rendered error text.
 * @returns the transport-level code the wording names, when it names one.
 */
function transportCode(message: string): 'TIMEOUT' | 'TRANSPORT' | undefined {
  if (/\btime(?:d)?\s*out\b|timeout/i.test(message)) return 'TIMEOUT'
  // A stream truncated before the provider's terminal event: each pi-ai provider
  // throws its own wording when the wire closes mid-response without a terminal
  // event (`… stream ended before message_stop`, `… before a terminal response
  // event`, `… ended without a terminal event`, `Stream ended without
  // finish_reason`). The connection dropped mid-response, so this is a transport
  // truncation, not a model-level error.
  if (/stream ended (?:before|without)\b/i.test(message)) return 'TRANSPORT'
  if (/\b(?:network|connection|socket|fetch)\b|\bECONN[A-Z]+\b/i.test(message)
    || /\b(?:other side closed|HTTP2 request did not get a response|WebSocket closed unexpectedly)\b/i.test(message)
    // undici renders a mid-stream socket drop as `terminated`; Node's stream
    // layer says `Premature close`.
    || /\bterminated\b|premature close/i.test(message)) {
    return 'TRANSPORT'
  }
  return undefined
}

/**
 * Classify one pi-ai failure.
 * @param message - pi-ai's rendered error text.
 * @param status - the HTTP status of the response that failed the call, when
 *   pi-ai reported one; without it the status rules read the text.
 * @returns the harness failure code.
 */
function classifyPiAiError(message: string, status?: number): string {
  // Not every protocol leads its text with the status: `openai-responses`
  // renders `<provider> API error (<status>): <body>` and Gemini renders the
  // JSON body alone, so a reported status replaces the scan of quoted bodies.
  const observed = status === undefined ? LEADING_HTTP_STATUS.exec(message)?.[1] : String(status)
  const statusSource = observed ?? message
  if (/\b(?:401|403)\b/.test(statusSource)) return 'AUTH'
  if (observed?.startsWith('5')) return 'SERVER'
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE
  if (observed === '400' || observed === '413') return 'INVALID_REQUEST'
  if (/\b429\b/.test(statusSource) || /rate.?limit/i.test(message)) return 'RATE_LIMIT'
  // A rejected request body (gateway or provider size cap): resending the
  // same request cannot succeed, so it is invalid, not transient.
  if (/\b413\b/.test(statusSource) || /failed to buffer the request body:\s*length limit exceeded|payload too large|request body too large/i.test(message)) return 'INVALID_REQUEST'
  if (/\b400\b/.test(statusSource) || /invalid.?request/i.test(message)) return 'INVALID_REQUEST'
  if (/\b5\d\d\b/.test(statusSource)) return 'SERVER'
  return transportCode(message) ?? 'PI_AI_ERROR'
}

/**
 * The error response that failed the call, when the last reported response is one.
 *
 * pi-ai reports a response before it may send the request again inside the same
 * call (the Anthropic thread and strict-tool fallbacks). A resend that then
 * fails without any response leaves the earlier status as the last one
 * reported, so a transport or timeout wording that does not name that status
 * is read as the later failure.
 * @param message - pi-ai's rendered error text.
 * @param response - the last response pi-ai reported for the call.
 * @returns the response to classify by, or `undefined` to classify by text.
 */
function failedResponse(message: string, response: ProviderResponse | undefined): ProviderResponse | undefined {
  if (response === undefined || !(response.status >= 400)) return undefined
  if (transportCode(message) !== undefined && !new RegExp(`\\b${String(response.status)}\\b`).test(message)) return undefined
  return response
}

/**
 * Read the provider-requested retry delay the way pi-ai's own retry does:
 * `retry-after-ms` in milliseconds, then `retry-after` in seconds or as an HTTP date.
 * @param headers - response headers with lowercase names.
 * @returns a positive finite delay in milliseconds, when the response names one.
 */
function retryAfterMs(headers: Readonly<Record<string, string>>): number | undefined {
  const milliseconds = Number(headers['retry-after-ms'])
  if (Number.isFinite(milliseconds)) return milliseconds > 0 ? milliseconds : undefined
  const retryAfter = headers['retry-after']
  if (retryAfter === undefined) return undefined
  const seconds = Number(retryAfter)
  const delay = Number.isNaN(seconds) ? Date.parse(retryAfter) - Date.now() : seconds * 1000
  return Number.isFinite(delay) && delay > 0 ? delay : undefined
}

/**
 * The HTTP facts of a failure, taken from the last response pi-ai reported.
 * A successful response whose stream then failed contributes its request
 * identifier only; an error response contributes its status and retry delay too.
 * @param message - pi-ai's rendered error text.
 * @param response - the last response pi-ai reported for the call.
 * @returns the `LlmFailure` fields the response supports.
 */
function responseFacts(
  message: string,
  response: ProviderResponse | undefined,
): Pick<LlmFailure, 'status' | 'providerRetryAfterMs' | 'requestId'> {
  if (response === undefined) return {}
  const failed = failedResponse(message, response)
  // An error response the text contradicts belongs to an earlier request of this call.
  if (failed === undefined && response.status >= 400) return {}
  const headers = Object.fromEntries(Object.entries(response.headers).map(([name, value]) => [name.toLowerCase(), value]))
  // Anthropic names the request `request-id`, OpenAI-compatible endpoints `x-request-id`, Bedrock `x-amzn-requestid`.
  const requestId = headers['request-id'] ?? headers['x-request-id'] ?? headers['x-amzn-requestid']
  const delay = failed === undefined ? undefined : retryAfterMs(headers)
  return {
    ...failed === undefined ? {} : { status: failed.status },
    ...delay === undefined ? {} : { providerRetryAfterMs: delay },
    ...requestId === undefined || requestId.length === 0 ? {} : { requestId: brandString<ProviderRequestId>(requestId) },
  }
}

/**
 * Map a terminal pi-ai event to the harness finish reason.
 * @param message - the assistant message carried by the `done` or `error` event.
 * @param contextWindow - resolved catalog capacity for usage-based overflow detection.
 * @param response - the last HTTP response pi-ai reported for the call. An error
 *   response supplies the status the failure is classified by, with its retry
 *   delay and request identifier; without one the error text is classified.
 * @returns the mapped harness reason. Recognized error text, `stop` usage above
 *   `contextWindow`, and zero-output `length` usage that fills the window map
 *   to `CONTEXT_WINDOW_EXCEEDED`; a `stop` with no content blocks maps to an
 *   `EMPTY_RESPONSE` error, while terminal `pending` and `deferred` states map
 *   to non-retryable `PI_AI_ERROR` failures.
 */
export function mapStopReason(message: AssistantMessage, contextWindow?: number, response?: ProviderResponse): FinishReason {
  const piAiOverflow = isContextOverflow(message, contextWindow)
  const harnessOverflow = message.stopReason === 'error'
    && message.errorMessage !== undefined
    && isContextWindowExceededError(message.errorMessage)
  if (piAiOverflow || harnessOverflow) {
    return {
      kind: 'error',
      failure: {
        message: message.errorMessage ?? `pi-ai detected context overflow for model "${message.model}"`,
        code: CONTEXT_WINDOW_EXCEEDED_CODE,
        ...message.errorMessage === undefined ? {} : responseFacts(message.errorMessage, response),
      },
    }
  }

  switch (message.stopReason) {
    case 'stop':
      // A terminal stop that produced no content blocks is a degenerate
      // provider completion, not a successful (empty) assistant message.
      if (message.content.length === 0) {
        return {
          kind: 'error',
          failure: {
            message: `model "${message.model}" returned a completed response with no content`,
            code: EMPTY_RESPONSE_CODE,
          },
        }
      }
      return { kind: 'stop' }
    case 'length': return { kind: 'max-tokens' }
    case 'toolUse': return { kind: 'tool-calls' }
    case 'pending': return {
      kind: 'error',
      failure: { message: `pi-ai stream for model "${message.model}" ended pending`, code: 'PI_AI_ERROR' satisfies string },
    }
    case 'deferred': return {
      kind: 'error',
      failure: { message: `pi-ai deferred response for model "${message.model}" is not supported`, code: 'PI_AI_ERROR' satisfies string },
    }
    case 'aborted': return {
      kind: 'aborted',
      failure: { message: message.errorMessage ?? 'pi-ai stream aborted', code: 'ABORTED' satisfies string },
    }
    case 'error': {
      const text = message.errorMessage ?? 'pi-ai stream error'
      const facts = responseFacts(text, response)
      return {
        kind: 'error',
        failure: {
          message: text,
          code: classifyPiAiError(text, facts.status),
          ...facts,
        },
      }
    }
  }
}

/**
 * Translate the pi-ai event stream into StreamChunks. pi-ai never throws
 * mid-stream — failures arrive as `error` events, which become error/aborted
 * `finish` chunks (the harness protocol's other error-delivery style).
 * @param events - one assistant turn's pi-ai event stream.
 * @param contextWindow - resolved catalog capacity for usage-based overflow detection.
 * @param callerSignal - caller cancellation state; an aborted caller makes any
 *   in-band terminal error an aborted finish.
 * @param requestedModel - request model identity recorded for durable replay.
 * @param prefixDigest - request context digest for signed Anthropic thinking.
 * @param lastResponse - reads the final HTTP response on failure.
 * @returns the harness chunks, ending with `usage` then `finish`; throws
 *   `STREAM_CLOSED` for an unterminated stream and `INVALID_TOOL_ARGUMENTS` when a completed
 *   call has invalid arguments. Length-limited output keeps its truncation reason.
 */
export async function* toStreamChunks(
  events: AsyncIterable<AssistantMessageEvent>,
  contextWindow?: number,
  callerSignal?: AbortSignal,
  requestedModel?: string,
  prefixDigest?: string,
  lastResponse?: () => ProviderResponse | undefined,
): AsyncGenerator<StreamChunk> {
  let invalidCall: string | undefined

  for await (const event of events) {
    switch (event.type) {
      case 'start':
        break
      case 'text_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'text' }
        break
      case 'text_delta':
        yield { type: 'text-delta', index: event.contentIndex, text: event.delta }
        break
      case 'text_end':
        yield { type: 'block-end', index: event.contentIndex, block: { type: 'text', text: event.content } }
        break
      case 'thinking_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'reasoning' }
        break
      case 'thinking_delta':
        yield { type: 'reasoning-delta', index: event.contentIndex, text: event.delta }
        break
      case 'thinking_end':
        yield { type: 'block-end', index: event.contentIndex, block: { type: 'reasoning', text: event.content } }
        break
      case 'toolcall_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'tool-call' }
        break
      case 'toolcall_delta': {
        // A provider may attach the id and name after the first fragment.
        const block = event.partial.content[event.contentIndex]
        const known = block?.type === 'toolCall' ? block : undefined
        yield {
          type: 'tool-call-delta',
          index: event.contentIndex,
          id: brandString<ToolCallId>(known?.id ?? ''),
          ...known?.name ? { name: known.name } : {},
          argumentsDelta: event.delta,
        }
        break
      }
      case 'toolcall_end':
        // The SDK supplies {} on parse failure and includes raw arguments in its diagnostic.
        if (event.toolCall.argumentsError !== undefined) {
          invalidCall ??= event.toolCall.name
          break
        }
        yield {
          type: 'block-end',
          index: event.contentIndex,
          block: {
            type: 'tool-call',
            id: brandString<ToolCallId>(event.toolCall.id),
            name: event.toolCall.name,
            // pi-ai hands back the PARSED arguments; the harness vocabulary
            // keeps the raw string.
            arguments: JSON.stringify(event.toolCall.arguments),
          },
        }
        break
      case 'done':
        yield { type: 'usage', usage: mapUsage(event.message.usage) }
        if (invalidCall !== undefined && event.message.stopReason !== 'length') {
          throw new LlmError(`Tool call "${invalidCall}" returned invalid JSON arguments.`, INVALID_TOOL_ARGUMENTS_CODE)
        }
        yield {
          type: 'finish',
          reason: mapStopReason(event.message, contextWindow),
          replayState: toPiReplayState(event.message, requestedModel, prefixDigest),
        }
        return
      case 'error':
        // In-stream error delivery (pi-ai's style) → error finish chunk
        // (the harness's other sanctioned error path besides throwing).
        yield { type: 'usage', usage: mapUsage(event.error.usage) }
        yield {
          type: 'finish',
          reason: mapStopReason(
            callerSignal?.aborted ? { ...event.error, stopReason: 'aborted' } : event.error,
            contextWindow,
            lastResponse?.(),
          ),
        }
        return
      // no default: AssistantMessageEvent is pi-ai's closed union; a new
      // event type should fail compilation here via tsc's exhaustiveness
      // when one is added (switch covers all current variants).
    }
  }
  throw new LlmError('pi-ai event stream ended without done/error', 'STREAM_CLOSED')
}
