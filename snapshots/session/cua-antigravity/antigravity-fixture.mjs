/** Verify screenshot delivery through a real adapter and a local Cloud Code response. */
import { code, png } from '../cua-screenshot-fixture.mjs'

export const name = 'cua-antigravity-fixture'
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
      const model = 'gemini-4-hydrogen-low'
      if (request.url.includes(':fetchAvailableModels')) {
        return Response.json({ defaultAgentModelId: model, models: { [model]: { supportsImages: true, maxTokens: 1_048_576, maxOutputTokens: 262_144 } } })
      }
      const body = await request.json()
      if (!request.url.includes(':streamGenerateContent') || body.model !== model) throw new Error('Unexpected Antigravity request')
      const capture = { functionCall: { id: 'cua-route', name: 'run_code', args: { code, description: 'Check browser access and capture Chrome' } } }
      const images = body.request.contents.flatMap(content => content.parts).filter(part => part.inlineData)
      const parts = ++attempts === 1 ? [capture] : [{ text: 'Both browsers support screenshots. Chrome was captured.' }]
      if (attempts > 1 && (images.length !== 1 || images[0].inlineData.mimeType !== 'image/png' ||
        images[0].inlineData.data !== png)) {
        return new Response('Expected one inline Chrome PNG', { status: 400 })
      }
      const response = {
        candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 },
      }
      return new Response(`data: ${JSON.stringify({ response })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }
    globalThis.fetch = fixtureFetch
    return () => { if (globalThis.fetch === fixtureFetch) globalThis.fetch = original }
  })
}
