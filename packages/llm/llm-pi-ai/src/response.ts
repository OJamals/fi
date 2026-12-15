/** Request-local HTTP metadata for pi-ai terminal failures. */
import type { Api, FetchFunction, ProviderResponse, SimpleStreamOptions } from '@earendil-works/pi-ai'

/**
 * Keep the final HTTP response reported by pi-ai, including SDK errors.
 * @param api - the model's wire protocol.
 * @param delegate - optional authenticated transport owned by the route.
 * @returns transport options and a reader scoped to this stream.
 */
export function observeResponses(api: Api, delegate?: FetchFunction): {
  transport: Pick<SimpleStreamOptions, 'fetch' | 'onResponse'>
  lastResponse: () => ProviderResponse | undefined
} {
  let last: ProviderResponse | undefined
  const transport: Pick<SimpleStreamOptions, 'fetch' | 'onResponse'> = {
    onResponse: (response) => { last = response },
  }
  if (api === 'anthropic-messages') {
    // The SDK can resend after a thread or strict-tool rejection even with retries disabled.
    const send = delegate ?? globalThis.fetch
    transport.fetch = (input, init) => {
      last = undefined
      return send(input, init)
    }
  } else if (delegate !== undefined) {
    transport.fetch = delegate
  }
  return { transport, lastResponse: () => last }
}
