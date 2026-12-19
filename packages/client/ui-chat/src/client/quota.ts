/** Localized quota messages shared by live notices and historical turn failures. */
import type { LlmFailure } from '@deepseek-ai/dsh-llm/types'
import type { TurnErrorNode } from './contract/snapshot.ts'
import type { ChatViewSlotProps } from './contract/slots.ts'

function quotaTier(message: string): NonNullable<TurnErrorNode['quota']>['tier'] {
  // The native Console adapter supplies a sanitized message. API bridges retain the JSON error.
  if (message.startsWith('OpenCode free usage limit reached;')) return 'free'
  if (message.startsWith('OpenCode Go usage limit reached;')) return 'subscription'
  const body = message.replace(/^429:\s*/u, '')
  if (!body.startsWith('{')) return
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch (_invalidJson) { return }
  if (!parsed || typeof parsed !== 'object') return
  const error = 'error' in parsed ? parsed.error : parsed
  if (!error || typeof error !== 'object') return
  if ('type' in error && error.type === 'FreeUsageLimitError') return 'free'
  if ('message' in error && error.message === 'Go usage limit exceeded') return 'subscription'
}

/**
 * Only allow recognized tiers and a valid provider deadline into the notice.
 * @param failure - Terminal failure from the Session.
 * @param time - Original event time, including for historical entries.
 * @returns Optional facts shared by the notification and error row.
 */
export function quotaDetails(failure: LlmFailure, time: number): Pick<TurnErrorNode, 'quota'> {
  if (failure.code !== 'QUOTA') return {}
  const tier = quotaTier(failure.message)
  const delay = failure.providerRetryAfterMs
  const retryAt = delay !== undefined && delay > 0 ? new Date(time + delay).getTime() : NaN
  if (!tier && !Number.isFinite(retryAt)) return {}
  return { quota: { ...tier && { tier }, ...Number.isFinite(retryAt) && { retryAt } } }
}

/**
 * Format the original retry deadline in the viewer's time zone without exposing upstream text.
 * @param quota - Safe facts from the failure event.
 * @param t - Current Chat translations.
 * @returns Localized guidance for the affected limit.
 */
export function quotaMessage(quota: TurnErrorNode['quota'], t: ChatViewSlotProps['t']): string {
  const message = quota?.tier === 'free' ? t('message.failure.freeLimit')
    : quota?.tier === 'subscription' ? t('message.failure.subscriptionLimit') : t('message.failure.quota')
  if (quota?.retryAt === undefined) return message
  const time = new Date(quota.retryAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
  return t('message.failure.retryAt', { message, time })
}
