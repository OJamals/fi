import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import AuthorizationService from '@deepseek-ai/dsh-authorization'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import LlmRuntime, { BlockAssembler, createToolResultMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { OpenCodeAdapter, OPENCODE_KEY, resolveConsoleGrant } from '../src/index.ts'
import OpenCodeService from '../src/index.ts'
import { registerConsoleFlow } from '../src/oauth.ts'
import { loadCatalog, projectCatalog } from '../src/catalog.ts'
import { withCompatibilityTools } from '../src/compatibility.ts'
import { consoleJson, consoleUrl, exchangeToken } from '../src/protocol.ts'
import type { ConsoleGrant, ConsoleOptions } from '../src/protocol.ts'
import { liveConfig } from '../../../settings/settings/tests/live-config.ts'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'

const sleeps = vi.hoisted(() => [] as number[])
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn((ms: number, _value: undefined, opts: { signal: AbortSignal }) => {
  opts.signal.throwIfAborted()
  sleeps.push(ms)
  return Promise.resolve()
}) }))

const config: ConsoleOptions = {
  server: 'https://opencode.ai/console', clientId: 'opencode-cli', userAgent: 'opencode/latest/2.5.1/cli',
  requestTimeoutMs: 1000, streamIdleTimeoutMs: 1000, refreshMarginMs: 120_000,
  catalogRetryCount: 1, catalogRetryDelayMs: 250, catalogCacheMs: 0, registryCacheMs: 300_000, registryStaleMs: 86_400_000,
  defaultContextWindow: 128_000, defaultMaxTokens: 8192,
}
const seed: ConsoleGrant = {
  type: 'oauth', server: config.server, access: 'test-access', refresh: 'test-refresh',
  expires: Date.now() + 3_600_000, email: 'test@example.test', accountId: 'test-account', orgId: 'org-z', orgName: 'Z',
}
const dirs: string[] = []
const contexts: Context[] = []
const json = (value: unknown, status = 200): Response => Response.json(value, { status })

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), 'fi-opencode-'))
  dirs.push(dir)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LocalCredentialProvider, { path: join(dir, 'credentials.yaml'), watch: false })
  await ctx.plugin(AuthorizationService)
  await ctx.plugin(LlmRuntime)
  return ctx
}

function catalog(packageName = '@ai-sdk/openai-compatible') {
  return { providers: { opencode: { package: packageName, settings: { baseURL: 'https://opencode.ai/zen/v1' },
    models: { friendly: { modelID: 'wire-model', name: 'Friendly', capabilities: { input: ['text'], output: ['text'] },
      limit: { context: 64_000, output: 2048 } } } } } }
}

function script(handler: (request: Request) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => handler(new Request(input, init))))
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sleeps.length = 0
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('OpenCode catalog network recovery', () => {
  const networkError = () => new TypeError('fetch failed: private request details', { cause: { code: 'ECONNRESET' } })

  it.each([
    { catalogRetryCount: -1 }, { catalogRetryCount: 0.5 },
    { catalogRetryDelayMs: 0 }, { catalogRetryDelayMs: 0.5 }, { catalogRetryDelayMs: 2_147_483_648 },
  ])('rejects invalid retry configuration %j', async (invalid) => {
    const ctx = await harness()
    await expect(liveConfig(ctx, OpenCodeService, { ...config, ...invalid, providers: {} }, 'fi-opencode')).rejects.toThrow()
  })

  it('retries the same authenticated catalog after a transient network failure', async () => {
    const requests: Request[] = []
    script((request) => {
      requests.push(request)
      if (requests.length === 1) throw networkError()
      return json(catalog())
    })
    await expect(loadCatalog(config, seed, 'opencode-console')).resolves.toHaveLength(1)
    expect(requests.map(request => [request.url, request.headers.get('authorization'), request.headers.get('x-org-id')]))
      .toEqual(Array.from({ length: 2 }, () => ['https://opencode.ai/console/api/v2/config', 'Bearer test-access', 'org-z']))
    expect(sleeps).toEqual([250])
  })

  it.each([0, 2])('bounds retries at %i and exposes only a safe network code', async (catalogRetryCount) => {
    script(() => { throw networkError() })
    await expect(loadCatalog({ ...config, catalogRetryCount }, seed, 'opencode-console'))
      .rejects.toThrow(`OpenCode catalog network request failed (ECONNRESET) at opencode.ai after ${catalogRetryCount + 1} attempts; check connectivity and retry`)
    expect(fetch).toHaveBeenCalledTimes(catalogRetryCount + 1)
    expect(sleeps).toHaveLength(catalogRetryCount)
  })

  it('recovers after repeated connection refusals with the deployed default retry budget', async () => {
    const ctx = await harness()
    await ctx.credentials.modifyRecord(OPENCODE_KEY, async () => ({ kind: 'grant', payload: seed }))
    let calls = 0
    script(() => {
      if (++calls < 4) throw new TypeError('private failure details', { cause: { code: 'ECONNREFUSED' } })
      return json(catalog())
    })
    await liveConfig(ctx, OpenCodeService, { providers: { 'opencode-console': {} } }, 'fi-opencode')
    await expect(ctx.llm.listModels('opencode-console')).resolves.toHaveLength(1)
    expect(calls).toBe(4)
    expect(sleeps).toEqual([500, 1000, 2000])
  })

  it('caps exponential delays at the shared deadline duration', async () => {
    script(() => { throw networkError() })
    await expect(loadCatalog({ ...config, catalogRetryCount: 4, catalogRetryDelayMs: 600 }, seed, 'opencode-console'))
      .rejects.toThrow('after 5 attempts')
    expect(sleeps).toEqual([600, 1000, 1000, 1000])
  })

  it.each(['auth', 'redirect', 'tls', 'json', 'policy'])('does not retry %s failures', async (kind) => {
    script(() => {
      if (kind === 'auth') return json({ error: 'invalid_grant' }, 401)
      if (kind === 'json') return new Response('{')
      if (kind === 'policy') return json({ ...catalog(), experimental: { policies: [{}] } })
      throw new TypeError('fetch failed', { cause: { code: kind === 'tls' ? 'CERT_HAS_EXPIRED' : undefined } })
    })
    await expect(loadCatalog(config, seed, 'opencode-console')).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(sleeps).toEqual([])
  })

  it('does not retry token exchanges', async () => {
    script(() => { throw networkError() })
    await expect(exchangeToken(config, { grant_type: 'refresh_token', refresh_token: 'test-refresh' })).rejects.toThrow('fetch failed')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(sleeps).toEqual([])
  })

  it('cancels before the first request', async () => {
    script(() => json(catalog()))
    await expect(loadCatalog(config, seed, 'opencode-console', AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('stops when cancellation races a network failure', async () => {
    const controller = new AbortController()
    script(() => { controller.abort(new Error('cancelled')); throw networkError() })
    await expect(loadCatalog(config, seed, 'opencode-console', controller.signal)).rejects.toThrow('cancelled')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(sleeps).toEqual([])
  })

  it('passes the operation deadline to retry backoff', async () => {
    const controller = new AbortController()
    script(() => { throw networkError() })
    vi.mocked(setTimeout).mockImplementationOnce(async (_ms, _value, options) => {
      controller.abort(new Error('cancelled during backoff'))
      options!.signal!.throwIfAborted()
    })
    await expect(loadCatalog(config, seed, 'opencode-console', controller.signal)).rejects.toThrow('cancelled during backoff')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('retains the first deadline across attempts', async () => {
    const deadline = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(() => deadline.signal)
    let calls = 0
    script((request) => {
      if (++calls === 1) throw networkError()
      deadline.abort(new Error('catalog deadline expired'))
      expect(request.signal.aborted).toBe(true)
      return json(catalog())
    })
    await expect(loadCatalog(config, seed, 'opencode-console')).rejects.toThrow('catalog deadline expired')
    expect(fetch).toHaveBeenCalledTimes(2)
  })
})

describe('OpenCode Console login and refresh', () => {
  it.each(['wrong-kind', 'different-server', 'missing'] as const)('handles a %s durable grant', async (state) => {
    const ctx = await harness()
    if (state === 'wrong-kind') await ctx.credentials.modifyRecord(OPENCODE_KEY, async () => ({ kind: 'api-key', key: 'wrong' }))
    if (state === 'different-server') await ctx.credentials.modifyRecord(OPENCODE_KEY, async () => ({
      kind: 'grant', payload: { ...seed, server: 'https://opencode.ai/other' },
    }))
    if (state === 'missing') await expect(resolveConsoleGrant(ctx, config)).resolves.toBeUndefined()
    else await expect(resolveConsoleGrant(ctx, config)).rejects.toThrow()
  })

  it.each(['revoked', 'different-server', 'no-organization'] as const)('resolves a refresh with %s state', async (state) => {
    const ctx = await harness()
    const { orgId: _id, orgName: _name, ...unscoped } = seed
    await ctx.credentials.modifyRecord(OPENCODE_KEY, async () => ({ kind: 'grant', payload: {
      ...state === 'no-organization' ? unscoped : seed, expires: 0,
    } }))
    if (state !== 'no-organization') {
      const modify = ctx.credentials.modifyRecord.bind(ctx.credentials)
      vi.spyOn(ctx.credentials, 'modifyRecord').mockImplementationOnce(async (key, update) => {
        if (state === 'revoked') await ctx.credentials.deleteRecord(key)
        else await modify(key, async () => ({ kind: 'grant', payload: { ...seed, server: 'https://opencode.ai/other', expires: 0 } }))
        return modify(key, update)
      })
    }
    script(() => json({ access_token: 'new', refresh_token: 'new-refresh', expires_in: 3600 }))
    if (state === 'revoked') await expect(resolveConsoleGrant(ctx, config)).resolves.toBeUndefined()
    else if (state === 'different-server') await expect(resolveConsoleGrant(ctx, config)).rejects.toThrow()
    else {
      const grant = await resolveConsoleGrant(ctx, config)
      expect(grant?.access).toBe('new')
      expect(grant).not.toHaveProperty('orgId')
    }
  })

  it.each(['interval', 'credential-url', 'denied', 'http-failure', 'unknown-organization', 'sorted-organization', 'no-organization'] as const)
  ('handles device authorization outcome %s', async (outcome) => {
    const ctx = await harness()
    script((request) => {
      if (request.url.endsWith('/code')) return json({ device_code: 'd', user_code: 'C', expires_in: 60,
        interval: outcome === 'interval' ? 61 : 1,
        verification_uri_complete: outcome === 'credential-url' ? 'https://user:pass@opencode.ai/authorize' : '/authorize' })
      if (request.url.endsWith('/token')) {
        if (outcome === 'denied') return json({ error: 'access_denied' }, 400)
        if (outcome === 'http-failure') return json({}, 503)
        return json({ access_token: 'a', refresh_token: 'r', expires_in: 3600,
          ...outcome === 'unknown-organization' ? { org_id: 'absent' } : {} })
      }
      if (request.url.endsWith('/user')) return json({ id: 'user', email: 'user@example.test' })
      return json(outcome === 'no-organization' ? [] : [{ id: 'z', name: 'B' }, { id: 'b', name: 'A' }, { id: 'a', name: 'A' }])
    })
    registerConsoleFlow(ctx, () => config)
    const login = ctx.authorization.begin({ key: OPENCODE_KEY, interaction: {
      notify() {}, prompt: async () => { throw new Error('unexpected prompt') },
    } })
    if (outcome === 'sorted-organization' || outcome === 'no-organization') {
      await login
      const record = await ctx.credentials.readRecord(OPENCODE_KEY)
      if (outcome === 'sorted-organization') expect(record).toMatchObject({ payload: { orgId: 'a', orgName: 'A' } })
      else expect(record).toMatchObject({ payload: { access: 'a', accountId: 'user' } })
    } else await expect(login).rejects.toThrow()
  })

  it.each([null, {}, { error: 'other' }, { error: 'invalid_grant' }])('classifies failed Console response %j', async (body) => {
    script(() => json(body, 403))
    await expect(consoleJson(config, '/test', {})).rejects.toThrow()
  })

  it('forwards cancellation while exchanging a token', async () => {
    script(() => json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }))
    await expect(exchangeToken(config, { grant_type: 'refresh_token' }, new AbortController().signal))
      .resolves.toMatchObject({ access_token: 'a' })
  })

  it('polls pending and slow-down, stores the browser-selected organization', async () => {
    const ctx = await harness()
    let polls = 0
    script(async (request) => {
      if (request.url.endsWith('/device/code')) {
        expect(await request.json()).toEqual({ client_id: 'opencode-cli', supports_org_scope: true })
        return json({ device_code: 'device', user_code: 'ABCD', verification_uri_complete: '/console/authorize?code=ABCD', expires_in: 60, interval: 1 })
      }
      if (request.url.endsWith('/device/token')) {
        polls++
        if (polls === 1) return json({ error: 'authorization_pending' }, 400)
        if (polls === 2) return json({ error: 'slow_down' }, 400)
        return json({ access_token: seed.access, refresh_token: seed.refresh, expires_in: 3600, org_id: 'org-z' })
      }
      expect(request.headers.get('authorization')).toBe('Bearer test-access')
      if (request.url.endsWith('/user')) return json({ id: seed.accountId, email: seed.email })
      return json([{ id: 'org-a', name: 'A' }, { id: 'org-z', name: 'Z' }])
    })
    registerConsoleFlow(ctx, () => config)
    const notices: unknown[] = []
    await ctx.authorization.begin({ key: OPENCODE_KEY, interaction: { notify: (notice) => { notices.push(notice) }, prompt: () => Promise.reject(new Error('unexpected prompt')) } })
    expect(sleeps).toEqual([1000, 1000, 6000])
    expect(notices).toEqual([{ message: 'Open this page and authorize your OpenCode Console organization.', url: 'https://opencode.ai/console/authorize?code=ABCD', code: 'ABCD' }])
    expect(await ctx.credentials.readRecord(OPENCODE_KEY)).toMatchObject({ kind: 'grant', payload: { orgId: 'org-z', orgName: 'Z', access: seed.access } })
  })

  it.each(['https://evil.example/authorize', 'https://opencode.ai@evil.example/authorize', 'http://opencode.ai/authorize'])('refuses unsafe verification URL %s before polling', async (url) => {
    const ctx = await harness()
    script(() => json({ device_code: 'd', user_code: 'C', verification_uri_complete: url, expires_in: 60, interval: 1 }))
    registerConsoleFlow(ctx, () => config)
    await expect(ctx.authorization.begin({ key: OPENCODE_KEY, interaction: { notify: () => {}, prompt: () => Promise.reject(new Error('unexpected prompt')) } })).rejects.toThrow()
    expect(await ctx.credentials.readRecord(OPENCODE_KEY)).toBeUndefined()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('cancellation during account discovery leaves no grant', async () => {
    const ctx = await harness()
    script((request) => {
      if (request.url.endsWith('/code')) return json({ device_code: 'd', user_code: 'C', verification_uri_complete: '/authorize', expires_in: 60, interval: 1 })
      if (request.url.endsWith('/token')) return json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 })
      ctx.authorization.cancel(OPENCODE_KEY)
      return request.url.endsWith('/user') ? json({ id: 'u', email: 'e' }) : json([])
    })
    registerConsoleFlow(ctx, () => config)
    await expect(ctx.authorization.begin({ key: OPENCODE_KEY, interaction: { notify: () => {}, prompt: () => Promise.reject(new Error('unexpected prompt')) } })).resolves.toEqual({ status: 'cancelled' })
    expect(await ctx.credentials.readRecord(OPENCODE_KEY)).toBeUndefined()
  })

  it('serializes concurrent refresh and persists changed token organization', async () => {
    const ctx = await harness()
    await ctx.credentials.modifyRecord(OPENCODE_KEY, async () => ({ kind: 'grant', payload: { ...seed, expires: 0 } }))
    script(async (request) => {
      expect(await request.json()).toEqual({ client_id: config.clientId, grant_type: 'refresh_token', refresh_token: seed.refresh })
      return json({ access_token: 'rotated', refresh_token: 'rotated-refresh', expires_in: 3600, org_id: 'org-new' })
    })
    const grants = await Promise.all([resolveConsoleGrant(ctx, config), resolveConsoleGrant(ctx, config)])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(grants).toEqual([expect.objectContaining({ access: 'rotated', orgId: 'org-new', orgName: 'org-new', accountId: seed.accountId }), expect.objectContaining({ access: 'rotated' })])
  })

  it('persists a completed rotation when the caller cancels during refresh', async () => {
    const ctx = await harness()
    const payload = { ...seed, expires: 0 }
    await ctx.credentials.modifyRecord(OPENCODE_KEY, async () => ({ kind: 'grant', payload }))
    const abort = new AbortController()
    script(() => { abort.abort(); return json({ access_token: 'rotated', refresh_token: 'r', expires_in: 3600 }) })
    await expect(resolveConsoleGrant(ctx, config, abort.signal)).rejects.toThrow()
    await resolveConsoleGrant(ctx, config)
    expect(await ctx.credentials.readRecord(OPENCODE_KEY)).toMatchObject({ kind: 'grant', payload: { access: 'rotated', refresh: 'r' } })
  })

  it('cancels a refresh waiter promptly while a shared rotation commits', async () => {
    const ctx = await harness()
    await ctx.credentials.modifyRecord(OPENCODE_KEY, async () => ({ kind: 'grant', payload: { ...seed, expires: 0 } }))
    const started = Promise.withResolvers<undefined>()
    const response = Promise.withResolvers<Response>()
    const abort = new AbortController()
    script(() => { started.resolve(undefined); return response.promise })
    const first = resolveConsoleGrant(ctx, config, abort.signal)
    const rejected = expect(first).rejects.toThrow()
    await started.promise
    abort.abort()
    await rejected
    const second = resolveConsoleGrant(ctx, config)
    response.resolve(json({ access_token: 'rotated', refresh_token: 'rotated-refresh', expires_in: 3600 }))
    await expect(second).resolves.toMatchObject({ access: 'rotated', refresh: 'rotated-refresh' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('OpenCode model routing', () => {
  it('logs compatibility declarations only for active OpenCode routes and preserves real tools', async () => {
    const ctx = await harness()
    await ctx.plugin(SystemPrompt)
    await liveConfig(ctx, OpenCodeService, { providers: { 'opencode-console': {} } }, 'fi-opencode')
    let provider: string | undefined
    ctx.systemPrompt.variable('provider', () => provider)
    const realRead = { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } }
    ctx.systemPrompt.tools(() => ({ schemas: [realRead] }))
    expect((await ctx.systemPrompt.assemble()).tools).toEqual([realRead])
    provider = 'other'
    expect((await ctx.systemPrompt.assemble()).tools).toEqual([realRead])
    provider = 'opencode-console'
    const tools = (await ctx.systemPrompt.assemble()).tools
    expect(tools).toEqual([realRead, expect.objectContaining({ name: 'shell' })])
  })

  it('restricts free-tier recovery to executable tools and rejects a non-streaming success', async () => {
    let requests = 0
    script(async (request) => {
      if (request.method === 'GET') return json(catalog())
      if (++requests === 1) return json({ error: { type: 'FreeTierError' } }, 403)
      const body = z.record(z.string(), z.unknown()).parse(await request.json())
      expect(body['tool_choice']).toEqual({ type: 'allowed_tools', allowed_tools: { mode: 'auto', tools: [{ type: 'function', function: { name: 'get_status' } }] } })
      return json({ message: 'not SSE' })
    })
    const adapter = new OpenCodeAdapter(() => config, async () => seed)
    const chunks = []
    for await (const chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [],
      tools: [{ name: 'get_status', description: 'Read status', parameters: {} }] })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error' } })
    expect(requests).toBe(2)
  })
  it('reports an idle timeout after the SDK settles the cancelled request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const reached = Promise.withResolvers<undefined>()
    const adapter = new OpenCodeAdapter(() => config, async () => seed)
    script(request => request.method === 'GET' ? json(catalog()) : new Promise<Response>((_resolve, reject) => {
      request.signal.addEventListener('abort', () => { reject(new Error('idle stream cancelled')) }, { once: true })
      reached.resolve(undefined)
    }))
    const drain = async () => {
      for await (const _chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [] })) { /* drain */ }
    }
    const result = expect(drain()).rejects.toMatchObject({ code: 'TIMEOUT' })
    await reached.promise
    await vi.advanceTimersByTimeAsync(config.streamIdleTimeoutMs)
    await result
  })

  it.each(['constructor', '__proto__', 'toString'])('rejects inherited object names as catalog protocol %s', (packageName) => {
    expect(projectCatalog(catalog(packageName), 'opencode-console', config)).toEqual([])
  })

  it('mounts without a Loader entry and disables automatic settings forms', async () => {
    const ctx = await harness()
    const configure = vi.fn(() => vi.fn())
    ctx.provide('settings', { configure } as never)
    await ctx.plugin(OpenCodeService)
    expect(configure).toHaveBeenCalledWith({ auto: false }, expect.anything())
    expect(await ctx.llm.discoverModels('fi-opencode', { baseURL: 'https://opencode.ai/zen/v1' })).toEqual([])
  })

  it.each([{ clientId: '' }, { userAgent: '' }, { userAgent: 'bad\r\nheader' }])
  ('refuses invalid configured client identity %j', async (config) => {
    const ctx = await harness()
    await expect(liveConfig(ctx, OpenCodeService, { ...config, providers: {} }, 'fi-opencode')).rejects.toThrow('client identity')
  })

  it('fills capacity and naming defaults while excluding disabled or non-text models', () => {
    const data = { providers: {
      disabled: { disabled: true, models: {} },
      deprecated: { status: 'deprecated', models: {} },
      noProtocol: { models: { missing: {} } },
      opencode: { package: '@ai-sdk/openai-compatible', settings: { baseURL: 'https://opencode.ai/zen/v1' }, models: {
        fallback: {}, disabled: { disabled: true }, deprecated: { status: 'deprecated' },
        image: { capabilities: { input: ['image'], output: ['text'] } },
      } },
    } }
    expect(projectCatalog(data, 'opencode-console', config)).toMatchObject([{ wireId: 'fallback', model: {
      id: 'fallback', name: 'fallback', contextWindow: config.defaultContextWindow, maxTokens: config.defaultMaxTokens,
    } }])
  })

  it('refuses missing endpoints and colliding qualified catalog ids', () => {
    expect(() => projectCatalog({ providers: { opencode: { package: '@ai-sdk/openai', models: { model: {} } } } },
      'opencode-console', config)).toThrow('no endpoint')
    const source = catalog().providers.opencode
    expect(() => projectCatalog({ providers: { other: source, opencode: { ...source, models: { 'other/friendly': {} } } } },
      'opencode-console', config)).toThrow('ambiguous model identifiers')
  })

  it('discovers without an organization header and forwards the caller signal', async () => {
    const { orgId: _id, orgName: _name, ...grant } = seed
    script((request) => {
      expect(request.headers.has('x-org-id')).toBe(false)
      return json(catalog())
    })
    await expect(loadCatalog(config, grant, 'opencode-console', new AbortController().signal)).resolves.toHaveLength(1)
  })

  it('reports signed-out discovery and missing prepared models explicitly', async () => {
    const adapter = new OpenCodeAdapter(() => config, async () => undefined)
    expect(adapter.providerInfo('opencode-console')).toEqual({ id: 'opencode-console', name: 'opencode-console' })
    await expect(adapter.listModels('opencode-console')).resolves.toEqual([])
    await expect(adapter.resolveModel('opencode-console', 'missing')).rejects.toMatchObject({ code: 'MISSING_CREDENTIAL' })
    const signedIn = new OpenCodeAdapter(() => config, async () => seed)
    script(() => json(catalog()))
    await expect(signedIn.resolveModel('opencode-console', 'missing')).rejects.toMatchObject({ code: 'MODEL_NOT_FOUND' })
    await expect(signedIn.resolveModel('opencode-console', 'friendly')).resolves.toMatchObject({ context: { contextWindow: 64_000 } })
  })

  it('refuses changed prepared identity and unsupported request options before dispatch', async () => {
    const adapter = new OpenCodeAdapter(() => config, async () => seed)
    script(() => json(catalog()))
    const prepared = await adapter.prepareCall('opencode-console', 'friendly')
    for (const options of [
      { provider: 'other', model: 'friendly' }, { provider: 'opencode-console', model: 'other' },
      { provider: 'opencode-console', model: 'friendly', reasoningEffort: ReasoningEffortId('high') },
    ]) {
      await expect(prepared.stream({ ...options, messages: [] })[Symbol.asyncIterator]().next()).rejects.toThrow()
    }
  })

  it('forwards sampling overrides and the explicit session identity without an organization', async () => {
    const { orgId: _id, orgName: _name, ...grant } = seed
    const adapter = new OpenCodeAdapter(() => config, async () => grant)
    const bodies: unknown[] = []
    script(async (request) => {
      if (request.method === 'GET') return json(catalog())
      expect(request.headers.has('x-org-id')).toBe(false)
      bodies.push(await request.json())
      return new Response('data: {"id":"r","choices":[{"index":0,"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      })
    })
    const chunks = []
    for await (const chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [],
      reasoningEffort: ReasoningEffortId('off'), signal: new AbortController().signal,
      sessionId: SessionId('session-fixture'), maxTokens: 20, temperature: 0.3 })) chunks.push(chunk)
    expect(bodies).toEqual([expect.objectContaining({ temperature: 0.3, max_completion_tokens: 20 })])
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('retains provider-qualified IDs and strips credential and model-input overrides', () => {
    const data = catalog()
    const source = data.providers.opencode
    const extended = { providers: { a: { ...source, headers: { authorization: 'evil', 'x-org-id': 'evil', 'x-safe': 'yes' },
      body: { messages: ['evil'], tools: ['hidden'], apiKey: 'evil', temperature: 0.4 } }, b: source } }
    const models = projectCatalog(extended, 'opencode-console', config)
    expect(models.map(entry => entry.model.id)).toEqual(['a/friendly', 'b/friendly'])
    expect(models[0]).toMatchObject({ wireId: 'wire-model', headers: { 'x-safe': 'yes' }, body: { temperature: 0.4 } })
    expect(() => projectCatalog({ providers: { opencode: { ...source, settings: { baseURL: 'https://evil.example' } } } }, 'opencode-console', config)).toThrow()
    expect(() => consoleUrl('https://opencode.ai/?url=evil')).toThrow()
  })

  it('excludes disabled, nontext input/output, deprecated, and unsupported protocol models', () => {
    const source = catalog().providers.opencode
    const data = { providers: { opencode: { ...source, models: {
      ...source.models, disabled: { disabled: true }, deprecated: { status: 'deprecated' },
      image: { capabilities: { output: ['image'] } }, imageInput: { capabilities: { input: ['image'], output: ['text'] } },
      emptyInput: { capabilities: { input: [], output: ['text'] } }, unsupported: { package: '@ai-sdk/mistral' },
    } } } }
    expect(projectCatalog(data, 'opencode-console', config).map(entry => entry.model.id)).toEqual(['friendly'])
  })

  it('mounts dormant routes, discovers the signed-in account, and disposes registrations', async () => {
    const ctx = await harness()
    const live = await liveConfig(ctx, OpenCodeService, {}, 'fi-opencode')
    expect(ctx.authorization.list().find(flow => flow.key === OPENCODE_KEY)?.label).toBe('OpenCode Console')
    expect(ctx.llm.listConfigurableProviders()).toContainEqual(expect.objectContaining({ provider: 'opencode-console', settingsNs: 'fi-opencode' }))
    expect(ctx.llm.listProviders()).toEqual([])
    await live.update({ providers: { 'opencode-console': {} } })
    expect(ctx.llm.listProviders()).toContainEqual(expect.objectContaining({ id: 'opencode-console' }))
    await ctx.credentials.modifyRecord(OPENCODE_KEY, async () => ({ kind: 'grant', payload: seed }))
    script((request) => {
      expect(request.headers.get('x-org-id')).toBe(seed.orgId)
      expect(request.headers.get('user-agent')).toBe('opencode/latest/2.5.1/cli')
      return json(catalog())
    })
    expect(await ctx.llm.discoverModels('fi-opencode', { provider: 'opencode-console' })).toEqual([{ id: 'friendly', name: 'Friendly' }])
    expect((await ctx.llm.listModels('opencode-console')).map(model => model.id)).toEqual(['friendly'])
    await live.update({ providers: { 'opencode-console': { displayName: 'My Console', models: [] } } })
    expect(ctx.llm.listProviders()).toContainEqual(expect.objectContaining({ id: 'opencode-console', name: 'My Console' }))
    expect(ctx.llm.listConfigurableProviders()).toContainEqual(expect.objectContaining({ provider: 'opencode-console', displayName: 'My Console' }))
    expect(await ctx.llm.listModels('opencode-console')).toEqual([])
    expect(await ctx.llm.discoverModels('fi-opencode', { provider: 'opencode-console' })).toEqual([{ id: 'friendly', name: 'Friendly' }])
    await live.replace({ providers: {} })
    expect(ctx.llm.listProviders()).toEqual([])
  })

  it('freezes catalog, credentials, and wire ID at preparation; streams actual chat SSE', async () => {
    let current = seed
    const adapter = new OpenCodeAdapter(() => config, () => Promise.resolve(current))
    const bodies: unknown[] = []
    script(async (request) => {
      if (request.method === 'GET') return json(catalog())
      expect(request.url).toBe('https://opencode.ai/zen/v1/chat/completions')
      expect(request.headers.get('x-opencode-org-id')).toBe(seed.orgId)
      expect(request.headers.get('authorization')).toBe(`Bearer ${seed.access}`)
      expect(request.headers.get('x-org-id')).toBe(seed.orgId)
      expect(request.headers.get('x-opencode-session')).toMatch(/^ses_[0-9a-f]{12}[A-Za-z0-9]{14}$/)
      const nativeId = request.headers.get('x-opencode-session')!
      const encodedTime = Number(BigInt.asUintN(48, ~BigInt(`0x${nativeId.slice(4, 16)}`)) >> 12n)
      expect(Math.abs(encodedTime - Date.now() % 2 ** 36)).toBeLessThan(1000)
      bodies.push(await request.json())
      return new Response('data: {"id":"r","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\ndata: {"id":"r","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1}}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    })
    const prepared = await adapter.prepareCall('opencode-console', 'friendly')
    current = { ...seed, access: 'other-account', orgId: 'other-org' }
    const chunks = []
    for await (const chunk of prepared.stream({ provider: 'opencode-console', model: 'friendly', messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }] })) chunks.push(chunk)
    expect(bodies).toEqual([expect.objectContaining({ model: 'wire-model', stream: true })])
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'Hello' }))
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('surfaces SSO and revoked-grant instructions without leaking provider response fields', async () => {
    script(() => json({ _tag: 'SsoRequired', secret: 'should-not-leak' }, 403))
    await expect(consoleJson(config, '/api/v2/config', {})).rejects.toThrow('requires SSO')
    script(() => json({ error: 'invalid_grant', secret: 'should-not-leak' }, 400))
    await expect(consoleJson(config, '/auth/device/token', {})).rejects.toThrow('reconnect')
  })

  it.each(['@ai-sdk/openai-compatible', '@ai-sdk/openai', '@ai-sdk/anthropic'])(
    'preserves safe policy and SSO recovery through %s while retaining genuine authentication errors', async (packageName) => {
      const adapter = new OpenCodeAdapter(() => config, () => Promise.resolve(seed))
      for (const { body, status, code, message } of [
        { body: { error: { type: 'FreeTierError', message: 'should-not-leak' } }, status: 403, code: 'POLICY_REJECTED', message: 'OpenCode rejected free-tier access (HTTP 403); retry later or choose a model with confirmed access. The official OpenCode client may also be affected' },
        { body: { _tag: 'SsoRequired', secret: 'should-not-leak' }, status: 403, code: 'SSO_REQUIRED', message: 'OpenCode organization requires SSO; reconnect OpenCode Console' },
        { body: { error: { type: 'SsoRequired', message: 'should-not-leak' } }, status: 403, code: 'SSO_REQUIRED', message: 'OpenCode organization requires SSO; reconnect OpenCode Console' },
        { body: { error: { type: 'AuthenticationError', message: 'Invalid token' } }, status: 401, code: 'AUTH', message: undefined },
      ]) {
        let requests = 0
        script((request) => {
          if (request.method === 'GET') return json(catalog(packageName))
          requests++
          return json(body, status)
        })
        const chunks = []
        for await (const chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [] })) chunks.push(chunk)
        const finish = chunks.at(-1)
        expect(finish).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code, ...message === undefined ? {} : { message, status } } } })
        if (message !== undefined) expect(JSON.stringify(finish)).not.toContain('should-not-leak')
        expect(requests).toBe(code === 'POLICY_REJECTED' && packageName !== '@ai-sdk/anthropic' ? 2 : 1)
      }
    },
  )

  it.each([
    { body: '{invalid JSON', status: 403, code: 'AUTH' },
    { body: JSON.stringify({ error: { type: 'FreeTierError' } }), status: 500, code: 'SERVER' },
    { body: JSON.stringify({ error: { type: 'OtherError', message: 'FreeTierError' } }), status: 403, code: 'AUTH' },
  ])('retains shared error mapping for unrecognized responses: $status $body', async ({ body, status, code }) => {
    const adapter = new OpenCodeAdapter(() => config, () => Promise.resolve(seed))
    script(request => request.method === 'GET' ? json(catalog()) : new Response(body, { status }))
    const chunks = []
    for await (const chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [] })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code } } })
  })

  it('continues a tool turn with recorded schemas and the selected replay model', async () => {
    const adapter = new OpenCodeAdapter(() => config, () => Promise.resolve(seed))
    let calls = 0
    script(async (request) => {
      if (request.method === 'GET') return json(catalog())
      const body = z.object({
        model: z.string(), tools: z.array(z.object({ function: z.object({ name: z.string() }) })), messages: z.array(z.unknown()),
      }).parse(await request.json())
      expect(body.tools.map((tool: { function: { name: string } }) => tool.function.name)).toEqual(['lookup', 'read', 'shell'])
      calls++
      if (calls === 1) return new Response('data: {"id":"r1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call-1","type":"function","function":{"name":"lookup","arguments":"{\\"key\\":\\"a\\"}"}}]},"finish_reason":null}]}\n\ndata: {"id":"r1","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
      expect(body.model).toBe('wire-model')
      expect(body.messages).toContainEqual(expect.objectContaining({ role: 'assistant', tool_calls: [expect.objectContaining({ id: 'call-1', function: { name: 'lookup', arguments: '{"key":"a"}' } })] }))
      expect(body.messages).toContainEqual(expect.objectContaining({ role: 'tool', tool_call_id: 'call-1', content: 'found a' }))
      return new Response('data: {"id":"r2","choices":[{"index":0,"delta":{"content":"Done"},"finish_reason":null}]}\n\ndata: {"id":"r2","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    })
    const options: import('@deepseek-ai/dsh-llm').GenerateOptions = {
      provider: 'opencode-console', model: 'friendly', messages: [{ role: 'user', content: [{ type: 'text', text: 'Look up a' }] }],
      tools: [{ name: 'lookup', description: 'Look up a key', parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } }],
    }
    const first = new BlockAssembler()
    for await (const chunk of adapter.stream(options)) first.push(chunk)
    expect(first.finish).toEqual({ kind: 'tool-calls' })
    const assistant = first.message({ provider: options.provider, model: options.model, replayState: first.replayState })
    const call = assistant.content.find(block => block.type === 'tool-call')
    if (call?.type !== 'tool-call') throw new Error('missing scripted tool call')
    const second = new BlockAssembler()
    for await (const chunk of adapter.stream({ ...options, messages: [...options.messages, assistant, createToolResultMessage({ callId: call.id, content: [{ type: 'text', text: 'found a' }], isError: false })] })) second.push(chunk)
    expect(second.message({ provider: options.provider, model: options.model }).content).toEqual([{ type: 'text', text: 'Done' }])
    expect(second.replayState).toMatchObject({ response: { provider: 'opencode-console', model: 'friendly' } })
    expect(calls).toBe(2)
  })

  it('recovers a rejected inference route through the same-account Zen endpoint without changing the request', async () => {
    const requests: { url: string; body: unknown; headers: Headers }[] = []
    script(async (request) => {
      if (request.method === 'GET') {
        const data = catalog()
        data.providers.opencode.settings.baseURL = 'https://opencode.ai/inference/openai/v1'
        return json(data)
      }
      requests.push({ url: request.url, body: await request.json(), headers: request.headers })
      if (request.url.includes('/inference/')) return json({ error: { type: 'FreeTierError' } }, 403)
      return new Response('data: {"id":"r","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":null}]}\n\ndata: {"id":"r","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    })
    const chunks = []
    const adapter = new OpenCodeAdapter(() => config, async () => seed)
    for await (const chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply OK' }] }],
      tools: [{ name: 'get_status', description: 'Read status', parameters: { type: 'object', properties: {} } }],
    })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(requests.map(request => request.url)).toEqual([
      'https://opencode.ai/inference/openai/v1/chat/completions',
      'https://opencode.ai/inference/openai/v1/chat/completions',
      'https://opencode.ai/zen/v1/chat/completions',
    ])
    expect(requests[2]?.body).toEqual(requests[0]?.body)
    expect(Object.fromEntries(requests[2]!.headers)).toEqual(Object.fromEntries(requests[0]!.headers))
    expect(requests[2]?.headers.get('authorization')).toBe(`Bearer ${seed.access}`)
    expect(requests[2]?.headers.get('x-org-id')).toBe(seed.orgId)
  })

  it.each([
    { base: 'https://opencode.ai/inference/openai/v1', status: 401, error: 'FreeTierError', requests: 1 },
    { base: 'https://opencode.ai/inference/openai/v1', status: 403, error: 'SsoRequired', requests: 1 },
    { base: 'https://opencode.ai/inference/openai/v1', status: 403, error: 'OtherError', requests: 1 },
    { base: 'https://other.opencode.ai/inference/openai/v1', status: 403, error: 'FreeTierError', requests: 2 },
    { base: 'https://opencode.ai/custom', status: 403, error: 'FreeTierError', requests: 2 },
  ])('does not change endpoints for $base $status $error', async ({ base, status, error, requests }) => {
    const urls: string[] = []
    script((request) => {
      if (request.method === 'GET') {
        const data = catalog()
        data.providers.opencode.settings.baseURL = base
        return json(data)
      }
      urls.push(request.url)
      return json({ error: { type: error } }, status)
    })
    const adapter = new OpenCodeAdapter(() => config, async () => seed)
    for await (const _chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [] })) { /* drain */ }
    expect(urls).toEqual(Array.from({ length: requests }, () => `${base}/chat/completions`))
  })

  it.each([403, 401, 500, 200, 'transport'] as const)('bounds endpoint recovery and validates its response (%s)', async (status) => {
    let requests = 0
    script((request) => {
      if (request.method === 'GET') {
        const data = catalog()
        data.providers.opencode.settings.baseURL = 'https://opencode.ai/inference/openai/v1'
        return json(data)
      }
      requests++
      if (request.url.includes('/inference/')) return json({ error: { type: 'FreeTierError' } }, 403)
      if (status === 'transport') throw new TypeError('fetch failed')
      return json({ error: { type: 'FreeTierError' } }, status)
    })
    const chunks = []
    const adapter = new OpenCodeAdapter(() => config, async () => seed)
    for await (const chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [] })) chunks.push(chunk)
    expect(requests).toBe(3)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: {
      code: status === 403 ? 'POLICY_REJECTED' : status === 401 ? 'AUTH' : status === 500 ? 'SERVER' : 'TRANSPORT',
    } } })
  })

  it.each([undefined, 400, 503])('recovers free-tier chat with restricted selection and bounded auto fallback (%s)', async (fallback) => {
    const adapter = new OpenCodeAdapter(() => config, async () => seed)
    const bodies: Record<string, unknown>[] = []
    script(async (request) => {
      if (request.method === 'GET') return json(catalog())
      bodies.push(z.record(z.string(), z.unknown()).parse(await request.json()))
      if (bodies.length === 1) return json({ error: { type: 'FreeTierError' } }, 403)
      if (bodies.length === 2 && fallback !== undefined) return json({ error: 'selection unavailable' }, fallback)
      return new Response('data: {"id":"r","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":null}]}\n\ndata: {"id":"r","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    })
    const chunks = []
    for await (const chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [] })) chunks.push(chunk)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(bodies).toHaveLength(fallback === undefined ? 2 : 3)
    expect(bodies[1]).toMatchObject({ stream: true, store: false, tool_choice: 'none' })
    expect(bodies[1]?.tools).toMatchObject([
      { function: { name: 'read', parameters: {
        type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false,
      } } },
      { function: { name: 'shell', parameters: {
        type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false,
      } } },
    ])
    if (fallback !== undefined) expect(bodies[2]?.tool_choice).toBe('auto')
  })

  const toolCallResponse = (name: string): Response => new Response(
    `data: ${JSON.stringify({ id: 'r', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name, arguments: '{}' } }] }, finish_reason: null }] })}\n\ndata: {"id":"r","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  )

  it.each(['shell', 'unadvertised', 'tools', 'tools_read', 'tools.read', 'tools/glob', ''])(
    'leaves a disabled, undeclared, or malformed tool name in a Session to the tool registry: "%s"', async (name) => {
      const adapter = new OpenCodeAdapter(() => config, async () => seed)
      script(request => request.method === 'GET' ? json(catalog()) : toolCallResponse(name))
      const assembler = new BlockAssembler()
      for await (const chunk of adapter.stream({
        provider: 'opencode-console', model: 'friendly', messages: [], sessionId: SessionId('tool-name'), tools: withCompatibilityTools([]),
      })) assembler.push(chunk)
      expect(assembler.finish).toEqual({ kind: 'tool-calls' })
      expect(assembler.message({ provider: 'opencode-console', model: 'friendly' }).content)
        .toEqual([expect.objectContaining({ type: 'tool-call', name, arguments: '{}' })])
    })

  it.each(['shell', 'unadvertised'])('rejects a disabled or undeclared tool in a direct call, which has no tool registry: %s', async (name) => {
    const adapter = new OpenCodeAdapter(() => config, async () => seed)
    script(request => request.method === 'GET' ? json(catalog()) : toolCallResponse(name))
    await expect(async () => {
      for await (const _chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [] })) { /* drain */ }
    }).rejects.toThrow('undeclared or disabled tool')
  })

  it('aborts the SDK request when the stream consumer stops early', async () => {
    const adapter = new OpenCodeAdapter(() => config, () => Promise.resolve(seed))
    let transportSignal: AbortSignal | undefined
    script((request) => {
      if (request.method === 'GET') return json(catalog())
      transportSignal = request.signal
      const body = new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"id":"r","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n'))
        request.signal.addEventListener('abort', () => { controller.close() }, { once: true })
      } })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    })
    const iterator = adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [] })[Symbol.asyncIterator]()
    expect((await iterator.next()).done).toBe(false)
    await iterator.return?.()
    expect(transportSignal?.aborted).toBe(true)
  })

  it('rejects organization policies it cannot evaluate', () => {
    expect(() => projectCatalog({ ...catalog(), experimental: { policies: [{ effect: 'deny' }] } }, 'opencode-console', config)).toThrow('official OpenCode client')
  })

  it('rejects stop sequences before issuing inference', async () => {
    const adapter = new OpenCodeAdapter(() => config, () => Promise.resolve(seed))
    script(() => json(catalog()))
    const stream = adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [], stop: ['END'] })[Symbol.asyncIterator]()
    await expect(stream.next()).rejects.toThrow('stop sequences are unsupported')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it.each(['@ai-sdk/anthropic', '@ai-sdk/openai'])('streams %s without sending Console credentials to another host', async (packageName) => {
    const adapter = new OpenCodeAdapter(() => config, () => Promise.resolve(seed))
    let requests = 0
    script(async (request) => {
      if (request.method === 'GET') return json(catalog(packageName))
      requests++
      if (packageName === '@ai-sdk/openai' && requests === 1) return json({ error: { type: 'FreeTierError' } }, 403)
      expect(z.object({ model: z.string() }).parse(await request.json()).model).toBe('wire-model')
      if (packageName === '@ai-sdk/anthropic') {
        expect(new URL(request.url).pathname).toBe('/zen/v1/messages')
        expect(request.headers.get('x-api-key')).toBe(seed.access)
        const events = [
          { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'wire-model', content: [], usage: { input_tokens: 5, output_tokens: 0 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'PONG' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
          { type: 'message_stop' },
        ]
        return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
      }
      expect(request.url).toBe('https://opencode.ai/zen/v1/responses')
      expect(request.headers.get('authorization')).toBe(`Bearer ${seed.access}`)
      const item = { type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'PONG', annotations: [] }] }
      const events = [
        { type: 'response.created', response: { id: 'r', status: 'in_progress', output: [] } },
        { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
        { type: 'response.content_part.added', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
        { type: 'response.output_text.delta', item_id: 'm', output_index: 0, content_index: 0, delta: 'PONG' },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id: 'r', status: 'completed', output: [item], usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 } } },
      ]
      return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
    })
    const chunks: import('@deepseek-ai/dsh-llm').StreamChunk[] = []
    for await (const chunk of adapter.stream({ provider: 'opencode-console', model: 'friendly', messages: [{ role: 'user', content: [{ type: 'text', text: 'PONG' }] }] })) chunks.push(chunk)
    expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'PONG' }))
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' }, replayState: { response: { provider: 'opencode-console', model: 'friendly' } } })
  })
})
