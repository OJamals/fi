import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import type { PiAiLiveModelsContext } from '@deepseek-ai/dsh-llm-pi-ai'
import {
  apply,
  allProviderSettings,
  authorizationHeaders,
  Config,
  createAsyncCache,
  HARNESS_ATTRIBUTION_HEADER,
  providerSettingsFor,
  subscriptionEndpoint,
  subscriptionFetch,
  subscriptionHeaders,
} from '../src/index.ts'

const HARNESS_USER_AGENT = 'deepseek-harness/test (+https://example.test)'

afterEach(() => { vi.unstubAllGlobals() })

/**
 * One mounted instance of the plugin's `llm-pi-ai/live-models` listener,
 * reusable across several calls in the same test — the shape a TTL or ETag
 * case needs, since each instance owns its own caches for as long as it
 * stays mounted.
 */
interface LiveModelsSession {
  ctx: Context
  request(request: PiAiLiveModelsContext): Promise<readonly { id: string; name?: string }[]>
  dispose(): Promise<void>
}

function mountLiveModels(config: Config = {}): LiveModelsSession {
  const ctx = new Context()
  apply(ctx, config)
  return {
    ctx,
    request: request => ctx.waterfall('llm-pi-ai/live-models', request, () => Promise.resolve([])),
    dispose: () => ctx.fiber.dispose(),
  }
}

/**
 * Fetch requests as `fetchLiveModels` would send them, in one fresh mount:
 * a live-model request through the `llm-pi-ai/live-models` waterfall over a
 * stubbed global `fetch`. Every case is offered the same OAuth apiKey a real
 * Claude Code, Codex, or Grok CLI carries, never a real production token.
 */
async function liveModelRequest(
  request: PiAiLiveModelsContext,
  config: Config = {},
): Promise<readonly { id: string; name?: string }[]> {
  const session = mountLiveModels(config)
  try {
    return await session.request(request)
  } finally {
    await session.dispose()
  }
}

interface CapturedRequest {
  url: string
  headers: Headers
}

/** Stub the global `fetch` to record every call and answer from a script, one reply per call. */
function stubFetch(script: readonly (() => Response)[]): CapturedRequest[] {
  const requests: CapturedRequest[] = []
  let index = 0
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    requests.push({ url, headers: new Headers(init?.headers) })
    const respond = script[index++] ?? (() => new Response('script exhausted', { status: 500 }))
    return respond()
  })
  return requests
}

const ANTHROPIC_OAUTH_TOKEN = 'sk-ant-oat-test-placeholder'
const CODEX_OAUTH_TOKEN = `header.${Buffer.from(JSON.stringify({
  'https://api.openai.com/auth': { chatgpt_account_id: 'account-test' },
})).toString('base64url')}.signature`
const GROK_OAUTH_TOKEN = `header.${Buffer.from(JSON.stringify({ sub: 'user-test' })).toString('base64url')}.signature`

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function jwt(payload: Record<string, unknown>): string {
  return `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`
}

function headersOf(input: RequestInfo | URL, init?: RequestInit): Headers {
  const headers = new Headers(input instanceof Request ? input.headers : undefined)
  new Headers(init?.headers).forEach((value, name) => { headers.set(name, value) })
  return headers
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

describe('provider compatibility metadata', () => {
  it('retains all five canonical records, OAuth scopes, release evidence, and capture separation', () => {
    const settings = allProviderSettings()

    expect(Object.keys(settings)).toEqual(['opencodeConsole', 'grokCode', 'antigravityCli', 'claudeCode', 'codexCli'])
    expect(settings.grokCode.oauthScopes).toContain('grok-cli:access')
    expect(settings.antigravityCli.oauth.scopes).toEqual([
      'https://www.googleapis.com/auth/cloud-platform',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/cclog',
      'https://www.googleapis.com/auth/experimentsandconfigs',
    ])
    expect(settings.antigravityCli.oauth).not.toHaveProperty('clientSecret')
    expect(settings.claudeCode.oauth.scopes).toContain('user:inference')
    expect(settings.codexCli.oauth.scopes).toContain('api.connectors.invoke')
    // Release versions advance with the daily metadata refresh; captured fingerprints change only by review.
    expect(settings.claudeCode.latestReleaseVersion).toMatch(/^\d+\.\d+\.\d+$/)
    expect(settings.claudeCode.fingerprintCapturedVersion).toBe('2.1.347')
    expect(settings.antigravityCli.latestReleaseVersion).toMatch(/^\d+\.\d+\.\d+$/)
    expect(settings.antigravityCli.fingerprintCapturedVersion).toBe('1.5.31')
    expect(settings.claudeCode.fingerprintEvidence.artifact.binarySha256).toMatch(/^[a-f0-9]{64}$/)
    expect(settings.antigravityCli.releaseEvidence.verifiedArtifact.sha256).toMatch(/^[a-f0-9]{64}$/)
  })

  it('returns copies so callers cannot replace package-owned metadata', () => {
    const first = providerSettingsFor('grokCode')
    const version = first.version
    ;(first as { version: string }).version = 'changed-by-caller'

    expect(providerSettingsFor('grokCode').version).toBe(version)
  })
})

describe('pi-ai transport integration', () => {
  it('provides a WebSocket factory only for Codex subscription candidates', async () => {
    const ctx = new Context()
    apply(ctx)

    const codex = await ctx.waterfall('llm-pi-ai/request-transport', {
      provider: 'openai-codex',
      model: 'gpt-5.5',
      sessionId: 'session-test',
      timeoutMs: 60_000,
      harnessUserAgent: HARNESS_USER_AGENT,
    }, () => Promise.resolve(undefined))
    const grok = await ctx.waterfall('llm-pi-ai/request-transport', {
      provider: 'xai',
      model: 'grok-4.3',
      sessionId: 'session-test',
      timeoutMs: 60_000,
      harnessUserAgent: HARNESS_USER_AGENT,
    }, () => Promise.resolve(undefined))

    expect(codex?.websocketFactory).toBeTypeOf('function')
    expect(grok?.websocketFactory).toBeUndefined()
    await ctx.fiber.dispose()
  })
})

describe('subscription headers', () => {
  it('normalizes API-key authorization without replacing supplied authorization', () => {
    expect(authorizationHeaders({ apiKey: 'stored-key' })).toEqual({ Authorization: 'Bearer stored-key' })
    expect(authorizationHeaders({
      apiKey: 'ignored-key',
      headers: { authorization: 'Bearer supplied-token', 'x-client': 'test' },
    })).toEqual({ authorization: 'Bearer supplied-token', 'x-client': 'test' })
  })

  it('builds Codex wire identity while preserving Harness attribution separately', () => {
    const token = jwt({
      'https://api.openai.com/auth': { chatgpt_account_id: 'account-test' },
    })
    const headers = subscriptionHeaders('openai-codex', 'gpt-5.5', 'session-test', 45_000, {
      Authorization: `Bearer ${token}`,
      'User-Agent': HARNESS_USER_AGENT,
      'X-Caller': 'preserved',
    })

    expect(headers['User-Agent']).toMatch(new RegExp(`^codex_cli_rs/${escapeRegExp(providerSettingsFor('codexCli').version)} `))
    expect(headers[HARNESS_ATTRIBUTION_HEADER]).toBe(HARNESS_USER_AGENT)
    expect(headers['ChatGPT-Account-ID']).toBe('account-test')
    expect(headers['X-Caller']).toBe('preserved')
  })

  it.each([
    ['claude-sonnet-5-5', true, true],
    ['Claude-Opus-5-5', true, true],
    ['claude-fable-5-1', true, true],
    ['claude-opus-5', false, true],
    ['claude-sonnet-5', false, false],
    ['claude-future', false, false],
    ['constructor', false, false],
  ] as const)('uses the captured Claude features for %s', (model, perTurn, toolChanges) => {
    const headers = subscriptionHeaders('anthropic', model, 'session-test', 45_000, {
      Authorization: 'Bearer sk-ant-oat-test-placeholder',
      'anthropic-beta': 'oauth-2025-04-20,custom-flag',
    })
    const betas = headers['anthropic-beta']!.split(',')
    expect(betas.includes('per-turn-control-2026-07-01')).toBe(perTurn)
    expect(betas.includes('mid-conversation-tool-changes-2026-07-01')).toBe(toolChanges)
    expect(betas).toContain('custom-flag')
    expect(new Set(betas).size).toBe(betas.length)
  })

  it('uses the captured Haiku beta set and request metadata for Claude', () => {
    const headers = subscriptionHeaders('anthropic', 'claude-haiku-4-5', 'session-test', 45_001, {
      Authorization: 'Bearer sk-ant-oat-test-placeholder',
      'User-Agent': HARNESS_USER_AGENT,
    })

    expect(headers['User-Agent']).toBe('claude-cli/2.1.347 (external, sdk-cli)')
    expect(headers['X-Claude-Code-Session-Id']).toBe('session-test')
    expect(headers['X-Stainless-Timeout']).toBe('46')
    expect(headers['anthropic-beta']).toContain('claude-code-20250219')
    expect(headers['anthropic-beta']).not.toContain('effort-2025-11-24')
  })

  it('derives Grok CLI routing headers from the OAuth subject', () => {
    const token = jwt({ sub: 'user-test' })
    const headers = subscriptionHeaders('xai', 'grok-4.3', 'session-test', 60_000, {
      Authorization: `Bearer ${token}`,
      'User-Agent': HARNESS_USER_AGENT,
    })

    expect(headers['X-XAI-Token-Auth']).toBe('xai-grok-cli')
    expect(headers['x-grok-model-override']).toBe('grok-4.3')
    expect(headers['x-grok-user-id']).toBe('user-test')
    expect(headers[HARNESS_ATTRIBUTION_HEADER]).toBe(HARNESS_USER_AGENT)
  })

  it('fails closed without provider OAuth bearer evidence', () => {
    expect(() => subscriptionHeaders('xai', 'grok-4.3', 'session-test', 60_000, {
      Authorization: 'Bearer ordinary-public-api-key',
    })).toThrow('JWT payload')
    expect(() => subscriptionHeaders('anthropic', 'claude-sonnet-4-5', 'session-test', 60_000, {
      'x-api-key': 'ordinary-public-api-key',
    })).toThrow('bearer OAuth')
  })
})

describe('subscription fetch', () => {
  it('rewrites the exact xAI Responses request and asserts final wire headers', async () => {
    const token = jwt({ sub: 'wire-user-test' })
    const delegate = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      expect(urlOf(input)).toBe('https://cli-chat-proxy.grok.com/v1/responses')
      const headers = headersOf(input, init)
      expect(headers.get('authorization')).toBe(`Bearer ${token}`)
      expect(headers.get('user-agent')).toMatch(new RegExp(`^grok-shell/${escapeRegExp(providerSettingsFor('grokCode').version)} `))
      expect(headers.get('x-xai-token-auth')).toBe('xai-grok-cli')
      expect(headers.get('x-deepseek-harness-user-agent')).toBe(HARNESS_USER_AGENT)
      return Promise.resolve(new Response('{}'))
    })
    const fetch = subscriptionFetch({
      provider: 'xai',
      model: 'grok-4.3',
      sessionId: 'session-test',
      timeoutMs: 60_000,
      harnessUserAgent: HARNESS_USER_AGENT,
    }, delegate)

    await fetch('https://api.x.ai/v1/responses', {
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'pi/test' },
    })

    expect(delegate).toHaveBeenCalledOnce()
    expect(subscriptionEndpoint('xai')).toBe('https://cli-chat-proxy.grok.com/v1/responses')
  })

  it('matches Anthropic messages with beta=true while preserving the query', async () => {
    const delegate = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      expect(urlOf(input)).toBe('https://api.anthropic.com/v1/messages?beta=true')
      const headers = headersOf(input, init)
      expect(headers.get('authorization')).toBe('Bearer sk-ant-oat-wire-placeholder')
      expect(headers.get('user-agent')).toBe('claude-cli/2.1.347 (external, sdk-cli)')
      expect(headers.get('x-claude-code-session-id')).toBe('session-test')
      expect(headers.get('x-deepseek-harness-user-agent')).toBe(HARNESS_USER_AGENT)
      return Promise.resolve(new Response('{}'))
    })
    const fetch = subscriptionFetch({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      sessionId: 'session-test',
      timeoutMs: 60_000,
      harnessUserAgent: HARNESS_USER_AGENT,
    }, delegate)

    await fetch('https://api.anthropic.com/v1/messages?beta=true', {
      headers: { Authorization: 'Bearer sk-ant-oat-wire-placeholder', 'User-Agent': 'pi/test' },
    })

    expect(delegate).toHaveBeenCalledOnce()
  })

  it('preserves request-specific Anthropic betas using Claude Code wire names', async () => {
    const delegate = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const betas = headersOf(input, init).get('anthropic-beta')?.split(',') ?? []
      if (typeof init?.body !== 'string') throw new Error('Anthropic request body must be serialized JSON')
      const body = JSON.parse(init.body) as { messages?: Array<Record<string, unknown>> }
      if (body.messages?.some(message => message.output_config !== undefined)
        && !betas.includes('per-turn-control-2026-07-01')) {
        return Promise.resolve(new Response(JSON.stringify({
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message: 'messages.1.output_config: Extra inputs are not permitted',
          },
        }), { status: 400 }))
      }
      return Promise.resolve(new Response('{}'))
    })
    const fetch = subscriptionFetch({
      provider: 'anthropic',
      model: 'claude-fable-5-1',
      sessionId: 'session-test',
      timeoutMs: 60_000,
      harnessUserAgent: HARNESS_USER_AGENT,
    }, delegate)

    const response = await fetch('https://api.anthropic.com/v1/messages?beta=true', {
      headers: {
        Authorization: 'Bearer sk-ant-oat-wire-placeholder',
        'anthropic-beta': [
          'claude-code-20250219',
          'mid-conversation-output-config-2026-07-01',
          'thinking-binding-controls-2026-08-01',
        ].join(','),
      },
      method: 'POST',
      body: JSON.stringify({
        model: 'claude-fable-5-1',
        messages: [
          { role: 'user', content: 'ping' },
          { role: 'system', content: [], output_config: { effort: 'low' } },
        ],
        output_config: { effort: 'low' },
        thinking: {
          type: 'adaptive',
          block_binding: { prefix_mismatch_behavior: 'drop_block' },
        },
      }),
    })

    expect(response.status).toBe(200)
    const betas = headersOf(...delegate.mock.calls[0]!).get('anthropic-beta')?.split(',') ?? []
    expect(betas).toContain('claude-code-20250219')
    expect(betas).toContain('per-turn-control-2026-07-01')
    expect(betas).toContain('thinking-binding-controls-2026-08-01')
    expect(betas).not.toContain('mid-conversation-output-config-2026-07-01')
    expect(delegate).toHaveBeenCalledOnce()
  })

  it('does not decorate non-inference or unsupported-query requests', async () => {
    const delegate = vi.fn(() => Promise.resolve(new Response('{}')))
    const fetch = subscriptionFetch({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      timeoutMs: 60_000,
      harnessUserAgent: HARNESS_USER_AGENT,
    }, delegate)
    const init = { headers: { Authorization: 'Bearer ordinary-public-api-key' } }

    await fetch('https://api.anthropic.com/v1/messages?other=true', init)

    expect(delegate).toHaveBeenCalledWith('https://api.anthropic.com/v1/messages?other=true', init)
  })

  it('refuses redirects before credential-derived identity can reach another origin', async () => {
    let targetRequests = 0
    const target = createServer((_request, response) => {
      targetRequests += 1
      response.end('{}')
    })
    target.listen(0, '127.0.0.1')
    await once(target, 'listening')
    const targetAddress = target.address()
    if (targetAddress === null || typeof targetAddress === 'string') throw new Error('test target lacks TCP address')
    const source = createServer((_request, response) => {
      response.writeHead(307, { Location: `http://127.0.0.1:${targetAddress.port}/capture` })
      response.end()
    })
    source.listen(0, '127.0.0.1')
    await once(source, 'listening')
    const sourceAddress = source.address()
    if (sourceAddress === null || typeof sourceAddress === 'string') throw new Error('test source lacks TCP address')
    const delegate: typeof globalThis.fetch = (_input, init) => fetch(
      `http://127.0.0.1:${sourceAddress.port}/messages`,
      init,
    )
    const wrapped = subscriptionFetch({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      sessionId: 'session-test',
      timeoutMs: 60_000,
      harnessUserAgent: HARNESS_USER_AGENT,
    }, delegate)

    try {
      await expect(wrapped('https://api.anthropic.com/v1/messages?beta=true', {
        headers: { Authorization: 'Bearer sk-ant-oat-wire-placeholder' },
        method: 'POST',
        body: JSON.stringify({ prompt: 'private-test-placeholder' }),
        redirect: 'follow',
      })).rejects.toThrow()
      expect(targetRequests).toBe(0)
    } finally {
      source.close()
      target.close()
      await Promise.all([once(source, 'close'), once(target, 'close')])
    }
  })
})

describe('live subscription model discovery', () => {
  it('reads every Claude page and deduplicates models across pages', async () => {
    const requests = stubFetch([
      () => Response.json({ data: [{ id: 'claude-new' }], has_more: true, last_id: 'claude-new' }),
      () => Response.json({ data: [{ id: 'claude-new' }, { id: 'claude-other' }], has_more: false }),
    ])
    expect(await liveModelRequest({ provider: 'anthropic', apiKey: ANTHROPIC_OAUTH_TOKEN }))
      .toMatchInlineSnapshot(`
        [
          {
            "id": "claude-new",
          },
          {
            "id": "claude-other",
          },
        ]
      `)
    expect(new URL(requests[1]!.url).searchParams.get('after_id')).toBe('claude-new')
  })

  it.each([undefined, '', 'claude-new'])('rejects incomplete or looping Claude pagination: %s', async (last_id) => {
    stubFetch([
      () => Response.json({ data: [{ id: 'claude-new' }], has_more: true, last_id: 'claude-new' }),
      () => Response.json({ data: [{ id: 'claude-other' }], has_more: true, last_id }),
    ])
    expect(await liveModelRequest({ provider: 'anthropic', apiKey: ANTHROPIC_OAUTH_TOKEN })).toEqual([])
  })

  it.each(['anthropic', 'openai-codex', 'xai'] as const)('isolates %s catalogs and ETags after account changes', async (provider) => {
    const token = provider === 'anthropic' ? ANTHROPIC_OAUTH_TOKEN
      : provider === 'openai-codex' ? CODEX_OAUTH_TOKEN : GROK_OAUTH_TOKEN
    const reply = (suffix: string) => Response.json(provider === 'openai-codex'
      ? { models: [{ slug: `model-${suffix}` }] }
      : { data: [{ id: `claude-${suffix}` }] }, { headers: { etag: `"${suffix}"` } })
    const requests = stubFetch([() => reply('first'), () => reply('second'), () => new Response(null, { status: 503 })])
    const session = mountLiveModels()
    try {
      const first = await session.request({ provider, apiKey: token })
      const second = await session.request({ provider, apiKey: `${token}-second` })
      expect(second).not.toEqual(first)
      expect(requests[1]?.headers.has('if-none-match')).toBe(false)
      expect(await session.request({ provider, apiKey: `${token}-third` })).toEqual([])
      expect(await session.request({ provider, apiKey: token })).toEqual(first)
      expect(requests).toHaveLength(3)
    } finally {
      await session.dispose()
    }
  })

  it('reads Anthropic\'s model directory with Claude Code OAuth identity, keeping only claude- ids', async () => {
    const requests = stubFetch([() => new Response(JSON.stringify({
      data: [{ id: 'claude-sonnet-4-7' }, { id: 'claude-sonnet-4-7' }, { id: 'gpt-4' }, { id: 42 }],
    }), { status: 200 })])

    const models = await liveModelRequest({ provider: 'anthropic', apiKey: ANTHROPIC_OAUTH_TOKEN })

    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe('https://api.anthropic.com/v1/models?limit=1000')
    const headers = requests[0]?.headers
    expect(headers?.get('authorization')).toBe(`Bearer ${ANTHROPIC_OAUTH_TOKEN}`)
    expect(headers?.get('anthropic-version')).toBe('2023-06-01')
    expect(headers?.get('anthropic-beta')).toContain('oauth-2025-04-20')
    expect(headers?.get('user-agent')).toMatch(/^claude-cli\//)
    // No wire token, other secret, or their headers ever reach a log call this
    // test can observe; the assertions above are made against the captured
    // request alone, never a console/logger spy.
    expect(models).toEqual([{ id: 'claude-sonnet-4-7' }])
  })

  it('keeps the display name Anthropic lists and leaves an unnamed or blank entry to its id', async () => {
    stubFetch([() => Response.json({ data: [
      { id: 'claude-opus-9', display_name: 'Claude Opus 9' },
      { id: 'claude-blank', display_name: '' },
      { id: 'claude-unnamed' },
    ] })])

    expect(await liveModelRequest({ provider: 'anthropic', apiKey: ANTHROPIC_OAUTH_TOKEN })).toEqual([
      { id: 'claude-opus-9', name: 'Claude Opus 9' }, { id: 'claude-blank' }, { id: 'claude-unnamed' },
    ])
  })

  it('reads Codex\'s model manifest with account headers, dropping hidden entries', async () => {
    const settings = providerSettingsFor('codexCli')
    const requests = stubFetch([() => new Response(JSON.stringify({
      models: [
        {
          slug: 'gpt-5.6-sol', display_name: 'GPT-5.6 Sol', default_reasoning_level: 'high',
          supported_reasoning_levels: [
            { effort: 'high' }, null, { effort: 'ultra' }, { effort: 'high' }, { effort: 3 }, { effort: ' ' },
          ],
        },
        { slug: 'plain', supported_reasoning_levels: [] },
        { slug: 'malformed', supported_reasoning_levels: [{ effort: 'bad id' }] },
        { slug: 'limited', default_reasoning_level: 'max', supported_reasoning_levels: [{ effort: 'low' }] },
        { slug: 'gpt-5.6-hidden', display_name: 'Hidden', visibility: 'hide' },
        { display_name: 'no slug' },
      ],
    }), { status: 200, headers: { etag: '"v1"' } })])

    const models = await liveModelRequest({ provider: 'openai-codex', apiKey: CODEX_OAUTH_TOKEN })

    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe(
      `${settings.baseUrl}${settings.modelsPath}?client_version=${encodeURIComponent(settings.version)}`,
    )
    const headers = requests[0]?.headers
    expect(headers?.get('authorization')).toBe(`Bearer ${CODEX_OAUTH_TOKEN}`)
    expect(headers?.get('chatgpt-account-id')).toBe('account-test')
    expect(headers?.get('originator')).toBe(settings.originator)
    expect(headers?.get('accept')).toBe('application/json')
    expect(headers?.has('if-none-match')).toBe(false)
    expect(models).toEqual([
      { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', reasoning: { levels: ['high', 'ultra'], defaultLevel: 'high' } },
      { id: 'plain', reasoning: { levels: [] } },
      { id: 'malformed' },
      { id: 'limited', reasoning: { levels: ['low'] } },
    ])
  })

  it('revalidates Codex\'s manifest with the prior ETag and reuses its model list on a 304', async () => {
    const session = mountLiveModels({ liveModelDiscoveryCacheTtlMs: 1_000 })
    try {
      const requests = stubFetch([
        () => new Response(JSON.stringify({ models: [{ slug: 'gpt-5.6-sol' }] }), {
          status: 200,
          headers: { etag: '"v1"' },
        }),
        () => new Response(null, { status: 304 }),
      ])
      vi.useFakeTimers()

      const first = await session.request({ provider: 'openai-codex', apiKey: CODEX_OAUTH_TOKEN })
      vi.advanceTimersByTime(1_001)
      const second = await session.request({ provider: 'openai-codex', apiKey: CODEX_OAUTH_TOKEN })

      expect(requests).toHaveLength(2)
      expect(requests[1]?.headers.get('if-none-match')).toBe('"v1"')
      expect(second).toEqual(first)
      expect(second).toEqual([{ id: 'gpt-5.6-sol' }])
    } finally {
      vi.useRealTimers()
      await session.dispose()
    }
  })

  it('reads Grok\'s CLI model listing with Grok CLI identity', async () => {
    const settings = providerSettingsFor('grokCode')
    const requests = stubFetch([() => new Response(JSON.stringify({
      data: [{ id: 'grok-4.5' }, { id: 'grok-9-preview' }, { notAnId: true }],
    }), { status: 200 })])

    const models = await liveModelRequest({ provider: 'xai', apiKey: GROK_OAUTH_TOKEN })

    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe(`${settings.cliBaseUrl}/models`)
    const headers = requests[0]?.headers
    expect(headers?.get('authorization')).toBe(`Bearer ${GROK_OAUTH_TOKEN}`)
    expect(headers?.get('x-xai-token-auth')).toBe(settings.tokenAuth)
    expect(headers?.get('x-grok-user-id')).toBe('user-test')
    expect(models).toEqual([{ id: 'grok-4.5' }, { id: 'grok-9-preview' }])
  })

  it('keeps the catalog-only list — an empty result — on a non-2xx reply, for every provider', async () => {
    stubFetch([() => new Response('server error', { status: 500 })])
    await expect(liveModelRequest({ provider: 'anthropic', apiKey: ANTHROPIC_OAUTH_TOKEN })).resolves.toEqual([])

    stubFetch([() => new Response('server error', { status: 500 })])
    await expect(liveModelRequest({ provider: 'openai-codex', apiKey: CODEX_OAUTH_TOKEN })).resolves.toEqual([])

    stubFetch([() => new Response('server error', { status: 500 })])
    await expect(liveModelRequest({ provider: 'xai', apiKey: GROK_OAUTH_TOKEN })).resolves.toEqual([])
  })

  it('keeps the catalog-only list when the network itself fails', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new Error('network down')))

    await expect(liveModelRequest({ provider: 'anthropic', apiKey: ANTHROPIC_OAUTH_TOKEN })).resolves.toEqual([])
  })

  it('keeps the catalog-only list when the reply is not the expected JSON shape', async () => {
    stubFetch([() => new Response(JSON.stringify({ unexpected: true }), { status: 200 })])

    await expect(liveModelRequest({ provider: 'anthropic', apiKey: ANTHROPIC_OAUTH_TOKEN })).resolves.toEqual([])
  })

  it.each([
    ['anthropic', ANTHROPIC_OAUTH_TOKEN, { data: [{ id: 'claude-new' }] }],
    ['openai-codex', CODEX_OAUTH_TOKEN, { models: [{ slug: 'gpt-new' }] }],
    ['xai', GROK_OAUTH_TOKEN, { data: [{ id: 'grok-new' }] }],
  ] as const)('warns once per distinct %s listing failure, again after a recovery, and never logs the token', async (provider, apiKey, listing) => {
    stubFetch([
      () => new Response('denied', { status: 403 }),
      () => new Response('denied', { status: 403 }),
      () => Response.json({ unexpected: true }),
      () => { throw new TypeError(`"Bearer ${apiKey}" is an invalid header value`) },
      () => Response.json(listing),
      () => new Response('denied', { status: 403 }),
    ])
    const session = mountLiveModels({ liveModelDiscoveryCacheTtlMs: 1_000 })
    const warn = vi.spyOn(session.ctx.logger, 'warn').mockImplementation(() => undefined)
    vi.useFakeTimers()
    try {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await session.request({ provider, apiKey })
        vi.advanceTimersByTime(1_001)
      }
      const messages = warn.mock.calls.map(call => String(call[0]))
      expect(messages.map(message => /\(([^)]+)\)$/.exec(message)?.[1]))
        .toEqual(['HTTP 403', 'unrecognized reply', 'TypeError', 'HTTP 403'])
      expect(messages.every(message => message.includes(`"${provider}"`))).toBe(true)
      expect(messages.join('\n')).not.toContain(apiKey)
    } finally {
      vi.useRealTimers()
      await session.dispose()
    }
  })

  it.each([
    ['anthropic', ANTHROPIC_OAUTH_TOKEN], ['openai-codex', CODEX_OAUTH_TOKEN], ['xai', GROK_OAUTH_TOKEN],
  ] as const)('does not report a %s listing its caller cancelled', async (provider, apiKey) => {
    vi.stubGlobal('fetch', () => Promise.reject(new Error('cancelled')))
    const session = mountLiveModels()
    const warn = vi.spyOn(session.ctx.logger, 'warn').mockImplementation(() => undefined)
    try {
      expect(await session.request({ provider, apiKey, signal: AbortSignal.abort() })).toEqual([])
      expect(warn).not.toHaveBeenCalled()
    } finally { await session.dispose() }
  })

  it('caches a successful listing for the configured TTL, then refreshes once it elapses', async () => {
    const session = mountLiveModels({ liveModelDiscoveryCacheTtlMs: 1_000 })
    try {
      const requests = stubFetch([
        () => new Response(JSON.stringify({ data: [{ id: 'grok-4.5' }] }), { status: 200 }),
        () => new Response(JSON.stringify({ data: [{ id: 'grok-9-preview' }] }), { status: 200 }),
      ])
      vi.useFakeTimers()

      const first = await session.request({ provider: 'xai', apiKey: GROK_OAUTH_TOKEN })
      const stillCached = await session.request({ provider: 'xai', apiKey: GROK_OAUTH_TOKEN })
      expect(requests).toHaveLength(1)
      expect(stillCached).toEqual(first)

      vi.advanceTimersByTime(1_001)
      const refreshed = await session.request({ provider: 'xai', apiKey: GROK_OAUTH_TOKEN })

      expect(requests).toHaveLength(2)
      expect(refreshed).toEqual([{ id: 'grok-9-preview' }])
    } finally {
      vi.useRealTimers()
      await session.dispose()
    }
  })

  it('never fetches for a route this package carries no subscription identity for', async () => {
    const requests = stubFetch([() => new Response('unexpected', { status: 500 })])

    const passthrough = await mountLiveModels().request(
      { provider: 'deepseek', apiKey: 'irrelevant' },
    )

    expect(passthrough).toEqual([])
    expect(requests).toHaveLength(0)
  })

  it('fetches nothing at all when live model discovery is disabled', async () => {
    const requests = stubFetch([() => new Response(JSON.stringify({ data: [{ id: 'grok-4.5' }] }), { status: 200 })])

    const models = await liveModelRequest(
      { provider: 'xai', apiKey: GROK_OAUTH_TOKEN },
      { liveModelDiscoveryEnabled: false },
    )

    expect(models).toEqual([])
    expect(requests).toHaveLength(0)
  })

  it('rejects an unreasonable cache TTL at plugin load', () => {
    expect(() => Config({ liveModelDiscoveryCacheTtlMs: 0 })).toThrow()
    expect(() => Config({ liveModelDiscoveryCacheTtlMs: -1 })).toThrow()
  })
})

describe('createAsyncCache', () => {
  it('serves the cached value until the TTL elapses, then refreshes', async () => {
    vi.useFakeTimers()
    try {
      const cache = createAsyncCache<number>(1_000)
      const fetcher = vi.fn(async () => 1)

      expect(await cache.get('k', fetcher)).toBe(1)
      expect(await cache.get('k', fetcher)).toBe(1)
      expect(fetcher).toHaveBeenCalledOnce()

      vi.advanceTimersByTime(1_001)
      fetcher.mockResolvedValueOnce(2)
      expect(await cache.get('k', fetcher)).toBe(2)
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the stale value when a refresh reports null', async () => {
    const cache = createAsyncCache<number>(0)

    expect(await cache.get('k', () => Promise.resolve(1))).toBe(1)
    expect(await cache.get('k', () => Promise.resolve(null))).toBe(1)
  })

  it('has no stale value to fall back to before any fetch has succeeded', async () => {
    const cache = createAsyncCache<number>(1_000)

    expect(await cache.get('k', () => Promise.resolve(null))).toBeUndefined()
  })
})
