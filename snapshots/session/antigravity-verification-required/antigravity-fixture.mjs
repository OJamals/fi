/** Cloud Code lists its models but refuses chat until the Google account is verified. */
export const name = 'antigravity-verification-required-fixture'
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
      return Response.json({
        error: {
          code: 403,
          message: 'Verify your account to continue.',
          status: 'PERMISSION_DENIED',
          details: [{
            '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
            reason: 'VALIDATION_REQUIRED',
            domain: 'cloudcode-pa.googleapis.com',
            metadata: {
              validation_error_message: 'Verify your account to continue.',
              validation_url: 'https://accounts.google.com/signin/continue?plt=snapshot-private',
            },
          }],
        },
      }, { status: 403 })
    }
    globalThis.fetch = fixtureFetch
    return () => { if (globalThis.fetch === fixtureFetch) globalThis.fetch = original }
  })
}
