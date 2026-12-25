import { describe, expect, it, vi } from 'vitest'
import type { Credential } from '@earendil-works/pi-ai'
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import { ReasoningEffortId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '../src/adapter.ts'
import type { PiAiLiveModelsContext } from '../src/adapter.ts'
import { resolveProfiles } from '../src/config.ts'
import { memoryAuth } from './auth-double.ts'
import { closeMockServers, mockServer } from './mock-server.ts'

const OAUTH_GRANT: Credential = {
  type: 'oauth',
  access: 'header.eyJzdWIiOiJ0ZXN0LXVzZXIifQ.signature',
  refresh: 'test-refresh-placeholder',
  expires: Date.now() + 60 * 60_000,
}

async function drainRequest(
  adapter: Pick<PiAiAdapter, 'stream'>, provider: string, model: string, effort?: string,
): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of adapter.stream({
    provider,
    model,
    messages: [],
    ...effort === undefined ? {} : { reasoningEffort: ReasoningEffortId(effort) },
    sessionId: 'test-session' as never,
  })) chunks.push(chunk)
  return chunks
}

describe('live model discovery', () => {
  it('augments an explicit empty models list just like an omitted list', async () => {
    const resolveLiveModels = vi.fn(() => Promise.resolve([{ id: 'grok-live' }]))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: { models: [] } }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }), resolveLiveModels,
    })
    expect((await adapter.listModels('xai')).map(model => model.id)).toContain('grok-live')
    expect(resolveLiveModels).toHaveBeenCalledOnce()
  })

  it('does not discover live models when stored overrides invalidate every catalog template', async () => {
    const profiles = resolveProfiles({ xai: {
      modelOverrides: Object.fromEntries(getBuiltinModels('xai').map(model => [model.id, { contextWindow: 0 }])),
    } }, 'deferred')
    const resolveLiveModels = vi.fn(() => Promise.resolve([]))
    const adapter = new PiAiAdapter({ profiles: () => profiles, resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }), resolveLiveModels })
    await expect(adapter.liveModelIds('xai')).resolves.toEqual([])
    expect(resolveLiveModels).not.toHaveBeenCalled()
  })

  it('keeps the installed catalog when credential lookup fails', async () => {
    const auth = memoryAuth()
    auth.credentials.read = () => Promise.reject(new Error('credential store unavailable'))
    const resolveLiveModels = vi.fn(() => Promise.resolve([]))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth,
      resolveLiveModels,
    })
    expect((await adapter.listModels('xai')).map(model => model.id)).toEqual(getBuiltinModels('xai').map(model => model.id))
    expect(resolveLiveModels).not.toHaveBeenCalled()
  })

  it('reports a sign-in that cannot be renewed once, and again only after it has worked in between', async () => {
    const auth = memoryAuth({ xai: { ...OAUTH_GRANT, expires: 0 } })
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"error":"invalid_grant"}', { status: 400 })))
    const onSignInUnusable = vi.fn()
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }), resolveApiKey: () => Promise.resolve(undefined),
      auth, resolveLiveModels: () => Promise.resolve([{ id: 'grok-live' }]), onSignInUnusable,
    })
    const ids = async () => (await adapter.listModels('xai')).map(model => model.id)
    try {
      expect(await ids()).toEqual(getBuiltinModels('xai').map(model => model.id))
      await ids()
      expect(onSignInUnusable.mock.calls).toEqual([[{ provider: 'xai', code: 'oauth' }]])

      auth.stored.set('xai', OAUTH_GRANT)
      expect(await ids()).toContain('grok-live')
      auth.stored.set('xai', { ...OAUTH_GRANT, expires: 0 })
      await ids()
      expect(onSignInUnusable).toHaveBeenCalledTimes(2)
    } finally { vi.unstubAllGlobals() }
  })

  it('does not report a sign-in when nobody is signed in or the caller cancelled the lookup', async () => {
    const onSignInUnusable = vi.fn()
    const adapterFor = (auth: ReturnType<typeof memoryAuth>) => new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }), resolveApiKey: () => Promise.resolve(undefined),
      auth, resolveLiveModels: () => Promise.resolve([]), onSignInUnusable,
    })
    await adapterFor(memoryAuth()).listModels('xai')
    await adapterFor(memoryAuth({ xai: OAUTH_GRANT })).liveModelIds('xai', AbortSignal.abort())
    expect(onSignInUnusable).not.toHaveBeenCalled()
  })

  it('leaves the installed catalog untouched and never calls the hook for a curated models list', async () => {
    const resolveLiveModels = vi.fn(() => Promise.resolve([{ id: 'grok-9-preview' }]))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: { models: [{ id: 'grok-4.3' }] } }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
      resolveLiveModels,
    })

    const models = await adapter.listModels('xai')

    expect(models.map(model => model.id)).toEqual(['grok-4.3'])
    expect(resolveLiveModels).not.toHaveBeenCalled()
  })

  it('never calls the hook for stored API-key auth', async () => {
    const resolveLiveModels = vi.fn(() => Promise.resolve([{ id: 'grok-9-preview' }]))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: { type: 'api_key', key: 'ordinary-api-key' } }),
      resolveLiveModels,
    })

    await adapter.listModels('xai')

    expect(resolveLiveModels).not.toHaveBeenCalled()
  })

  it('keeps a stored subscription separate from an explicit API-key route', async () => {
    const resolveLiveModels = vi.fn(() => Promise.resolve([{ id: 'subscription-only' }]))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: { apiKeyEnv: 'GATEWAY_KEY' } }),
      resolveApiKey: () => Promise.resolve('gateway-key'),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
      resolveLiveModels,
    })
    expect((await adapter.listModels('xai')).map(model => model.id)).not.toContain('subscription-only')
    expect(await adapter.liveModelIds('xai')).toEqual([])
    expect(resolveLiveModels).not.toHaveBeenCalled()
  })

  it('discovers new subscription models outside a saved selection without changing the picker', async () => {
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: { models: [{ id: 'grok-4.3' }] } }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
      resolveLiveModels: () => Promise.resolve([{ id: 'grok-live-new', name: 'New model' }]),
    })
    expect(await adapter.liveModelIds('xai')).toEqual([{ id: 'grok-live-new', name: 'New model' }])
    expect((await adapter.listModels('xai')).map(model => model.id)).toEqual(['grok-4.3'])
    await expect(adapter.resolveModel('xai', 'grok-live-new')).rejects.toThrow('no configured model')
  })

  it('never calls the hook for a route pi-ai does not mark as a subscription', async () => {
    const resolveLiveModels = vi.fn(() => Promise.resolve([{ id: 'gpt-9-preview' }]))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ deepseek: { apiKeyEnv: 'PI_TEST_KEY_OPENAI' } }),
      resolveApiKey: () => Promise.resolve('test-key'),
      // A raw OAuth-shaped record is harmless here: this route's installed
      // provider declares no `auth.oauth` at all, so the adapter never asks.
      auth: memoryAuth({ deepseek: OAUTH_GRANT }),
      resolveLiveModels,
    })

    await adapter.listModels('deepseek')

    expect(resolveLiveModels).not.toHaveBeenCalled()
  })

  it('merges a live-only id into listModels beyond the installed catalog', async () => {
    const installed = getBuiltinModels('xai').map(model => model.id)
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
      resolveLiveModels: () => Promise.resolve([
        { id: 'grok-9-preview', name: 'Grok 9 Preview' },
        { id: 'grok-9-preview', name: 'Duplicate' },
      ]),
    })

    const models = await adapter.listModels('xai')

    expect(models.map(model => model.id)).toEqual([...installed, 'grok-9-preview'])
    expect(models.find(model => model.id === 'grok-9-preview')?.name).toBe('Grok 9 Preview')
    expect(await adapter.liveModelIds('xai', new AbortController().signal)).toEqual([
      { id: 'grok-9-preview', name: 'Grok 9 Preview' },
    ])
  })

  it('lists the same endpoint and subscription ID once without sending the grant to the endpoint', async () => {
    const server = await mockServer([{ body: JSON.stringify({ data: [{ id: 'grok-new', name: 'Directory' }] }) }])
    try {
      const profiles = resolveProfiles({ xai: { baseURL: server.url, autoDiscover: true } })
      const adapter = new PiAiAdapter({
        profiles: () => profiles,
        resolveApiKey: () => Promise.resolve(undefined),
        auth: memoryAuth({ xai: OAUTH_GRANT }),
        resolveLiveModels: () => Promise.resolve([{ id: 'grok-new', name: 'Subscription' }]),
      })
      await adapter.refreshModels(new AbortController().signal, vi.fn())
      const listed = (await adapter.listModels('xai')).filter(model => model.id === 'grok-new')
      expect(listed.map(model => model.name)).toEqual(['Directory'])
      expect(server.headers[0]?.authorization).toBeUndefined()
    } finally { await closeMockServers() }
  })

  it('does not duplicate a live id the installed catalog already lists', async () => {
    const [firstInstalled] = getBuiltinModels('xai')
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
      resolveLiveModels: () => Promise.resolve([{ id: firstInstalled?.id ?? '' }]),
    })

    const models = await adapter.listModels('xai')

    expect(models.filter(model => model.id === firstInstalled?.id)).toHaveLength(1)
  })

  it('shows a newly live-discovered id the moment a later call reports it', async () => {
    let live: readonly { id: string }[] = []
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
      resolveLiveModels: () => Promise.resolve(live),
    })

    expect((await adapter.listModels('xai')).map(model => model.id)).not.toContain('grok-9-preview')

    live = [{ id: 'grok-9-preview' }]
    expect((await adapter.listModels('xai')).map(model => model.id)).toContain('grok-9-preview')
  })

  it('swallows a hook failure and keeps serving the installed catalog', async () => {
    const installed = getBuiltinModels('xai').map(model => model.id)
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
      resolveLiveModels: () => Promise.reject(new Error('network down')),
    })

    const models = await adapter.listModels('xai')

    expect(models.map(model => model.id)).toEqual(installed)
  })

  it('passes the resolved OAuth token and provider to the hook, never a raw credential read', async () => {
    const resolveLiveModels = vi.fn((_request: PiAiLiveModelsContext) => Promise.resolve([]))
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
      resolveLiveModels,
    })

    await adapter.listModels('xai')

    expect(resolveLiveModels).toHaveBeenCalledWith(expect.objectContaining({ provider: 'xai', apiKey: OAUTH_GRANT.access }))
  })

  it('resolves a live-only model id by cloning its closest catalog template', async () => {
    const resolved = await new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
      resolveLiveModels: () => Promise.resolve([{ id: 'grok-9-preview' }]),
    }).resolveModel('xai', 'grok-9-preview')

    expect(resolved.id).toBe('grok-9-preview')
    // A cloned model keeps the template's capacities rather than reporting nothing.
    expect(resolved.context?.contextWindow).toBeGreaterThan(0)
  })

  it('rejects a model id neither the catalog nor a live listing names', async () => {
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
      resolveLiveModels: () => Promise.resolve([]),
    })

    await expect(adapter.resolveModel('xai', 'not-a-real-model')).rejects.toThrow(/no configured model/)
  })

  it.each(['direct', 'prepared'])('streams a live-only id with one listing per %s call', async (mode) => {
    // xai's installed catalog speaks the Responses protocol, so the clone
    // (which inherits its template's api/baseUrl) is exercised through the
    // same event shape a real grok-4.3 request would receive.
    const responsesEvents = [
      '{"type":"response.created","response":{"id":"resp_1"}}',
      '{"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"msg_1","role":"assistant"}}',
      '{"type":"response.output_text.delta","output_index":0,"delta":"hello"}',
      '{"type":"response.completed","response":{"id":"resp_1","status":"completed","output":[],'
      + '"usage":{"input_tokens":3,"output_tokens":1,"total_tokens":4}}}',
    ]
    const server = await mockServer([{ events: responsesEvents }])
    try {
      const resolveLiveModels = vi.fn(() => Promise.resolve<{ id: string }[]>([]))
        .mockResolvedValueOnce([{ id: 'grok-9-preview' }])
      const adapter = new PiAiAdapter({
        profiles: () => resolveProfiles({ xai: { baseURL: server.url } }),
        resolveApiKey: () => Promise.resolve(undefined),
        auth: memoryAuth({ xai: OAUTH_GRANT }),
        resolveLiveModels,
      })

      const call = mode === 'direct' ? adapter : await adapter.prepareCall('xai', 'grok-9-preview')
      const chunks = await drainRequest(call, 'xai', 'grok-9-preview')

      expect(resolveLiveModels).toHaveBeenCalledOnce()
      expect(server.paths).toHaveLength(1)
      const finish = chunks.find(chunk => chunk.type === 'finish')
      expect(finish?.type === 'finish' && finish.reason.kind).toBe('stop')
    } finally {
      await closeMockServers()
    }
  })

  it('uses the account’s advertised levels for installed and new Codex models and sends the frozen choice', async () => {
    const provider = 'openai-codex'
    const installed = getBuiltinModels(provider)[0]!.id
    const model = 'gpt-live'
    const response = { events: [
      '{"type":"response.completed","response":{"id":"resp_1","status":"completed","output":[],"usage":{"input_tokens":3,"output_tokens":1,"total_tokens":4}}}',
    ] }
    const server = await mockServer([response, response, response])
    try {
      const claims = btoa(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'test-account' } }))
      const reasoning = { levels: ['low', 'ultra', 'persistent'], defaultLevel: 'low' }
      const adapter = new PiAiAdapter({
        profiles: () => resolveProfiles({ [provider]: { baseURL: server.url, transport: 'sse' } }),
        resolveApiKey: () => Promise.resolve(undefined),
        auth: memoryAuth({ [provider]: { ...OAUTH_GRANT, access: 'header.' + claims + '.signature' } }),
        resolveLiveModels: async () => [
          { id: installed, reasoning }, { id: model, reasoning }, { id: 'plain', reasoning: { levels: [] } },
          { id: 'auto', reasoning: { levels: ['high'] } },
        ],
      })
      const expected = {
        defaultEffort: 'low',
        efforts: [{ id: 'low', name: 'Low' }, { id: 'ultra', name: 'Ultra' }, { id: 'persistent', name: 'Persistent' }],
      }
      expect((await adapter.listModels(provider)).filter(item => item.id === installed)).toHaveLength(1)
      expect((await adapter.resolveModel(provider, installed)).reasoning).toEqual(expected)
      expect((await adapter.resolveModel(provider, 'plain')).reasoning).toBeUndefined()
      const call = await adapter.prepareCall(provider, model)
      expect(call.model.reasoning).toEqual(expected)
      await expect(drainRequest(call, provider, model, 'high')).rejects.toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT' })
      expect(server.requests).toHaveLength(0)
      await drainRequest(call, provider, model, 'ultra')
      await drainRequest(call, provider, model)
      await drainRequest(adapter, provider, 'auto')
      expect(server.requests).toMatchObject([
        { model, reasoning: { effort: 'ultra' } }, { model, reasoning: { effort: 'low' } }, { model: 'auto' },
      ])
      expect(server.requests[2]).not.toHaveProperty('reasoning')
    } finally {
      await closeMockServers()
    }
  })

  it('offers no live models at all when no hook is configured', async () => {
    const installed = getBuiltinModels('xai').map(model => model.id)
    const adapter = new PiAiAdapter({
      profiles: () => resolveProfiles({ xai: {} }),
      resolveApiKey: () => Promise.resolve(undefined),
      auth: memoryAuth({ xai: OAUTH_GRANT }),
    })

    const models = await adapter.listModels('xai')

    expect(models.map(model => model.id)).toEqual(installed)
    expect(await adapter.liveModelIds('xai')).toEqual([])
  })
})
