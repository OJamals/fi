/** Cloud Code refuses the first chat request and accepts the retried request. */
export const name = 'antigravity-rate-limit-fixture'
export const inject = ['credentials']

/** Keep catalog discovery and chat generation local to the snapshot. */
export async function apply(ctx) {
  await ctx.credentials.modifyRecord('fi-antigravity/antigravity', async () => ({
    kind: 'grant', payload: {
      type: 'oauth', access: 'snapshot-access', antigravityProjectId: 'snapshot-project',
      expires: Date.now() + 3_600_000,
    },
  }))
  ctx.effect(() => {
    const original = globalThis.fetch
    let attempts = 0
    const fixtureFetch = async (input, init) => {
      const request = new Request(input, init)
      if (request.headers.get('authorization') !== 'Bearer snapshot-access') return original(input, init)
      const model = 'gemini-pro-orchestrator'
      if (request.url.includes(':fetchAvailableModels')) {
        return Response.json({ defaultAgentModelId: model, models: { [model]: { maxTokens: 1_048_576, maxOutputTokens: 262_144 } } })
      }
      if (!request.url.includes(':streamGenerateContent') || (await request.json()).model !== model) {
        throw new Error('Unexpected Antigravity request')
      }
      if (++attempts === 1) return new Response(null, { status: 429, headers: { 'retry-after': '1' } })
      const response = {
        candidates: [{ content: { role: 'model', parts: [{ text: 'PONG' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 },
      }
      return new Response(`data: ${JSON.stringify({ response })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }
    globalThis.fetch = fixtureFetch
    return () => { if (globalThis.fetch === fixtureFetch) globalThis.fetch = original }
  })
}
