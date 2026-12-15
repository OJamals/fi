/** Exercise the shipped Chat Completions serializer against uRouter's request restrictions. */
export const name = 'urouter-fixture'

/** Replace the external gateway for the lifetime of this profile. */
export function apply(ctx) {
  ctx.effect(() => {
    const original = globalThis.fetch
    const fixture = async (input, init) => {
      const request = new Request(input, init)
      if (new URL(request.url).hostname !== 'urouter.net') return original(input, init)
      if (request.url !== 'https://urouter.net/gateway/v1/chat/completions') return new Response(null, { status: 404 })
      const body = await request.json()
      if (Object.hasOwn(body, 'store') || body.stream !== true || body.model !== 'deepseek-v4.1-flash-1214'
        || !body.tools?.length || body.tools.length > 128) {
        return Response.json({ error: { message: 'Check the request fields and try again.' } }, { status: 400 })
      }
      return new Response([
        'data: {"id":"snapshot-response","choices":[{"index":0,"delta":{"content":"PONG"},"finish_reason":null}]}',
        'data: {"id":"snapshot-response","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1}}',
        'data: [DONE]',
        '',
      ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } })
    }
    globalThis.fetch = fixture
    return () => { if (globalThis.fetch === fixture) globalThis.fetch = original }
  }, 'urouter-fixture.fetch')
}
