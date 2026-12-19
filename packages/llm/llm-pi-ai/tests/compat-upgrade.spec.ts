import { describe, expect, it } from 'vitest'
import { Config, resolveProfiles } from '../src/config.ts'
import { THINKING_TOKEN_BUDGET_FIELDS } from '../src/catalog.ts'

function configured(compat: Record<string, unknown>, api = 'openai-completions'): Config {
  return Config({ providers: { gateway: {
    api, baseURL: 'https://gateway.test/v1', models: [{ id: 'model' }], compat,
  } } })
}

function resolved(compat: Record<string, unknown>, api = 'openai-completions') {
  return resolveProfiles(structuredClone(configured(compat, api).providers.get()) as import('../src/config.ts').Options['providers']).get('gateway')?.piProvider?.getModels()[0]?.compat
}

describe('pi-ai gateway compatibility declarations', () => {
  it.each([
    'https://api.urouter.net/v1',
    'https://urouter.net/gateway/v1',
  ])('defaults only uRouter Chat Completions at %s to omitting store', (baseURL) => {
    const gateway = { baseURL, api: 'openai-completions', models: [{ id: 'deepseek-v4.1-flash' }] }
    const routes = resolveProfiles({
      relay: { ...gateway, baseURL: baseURL + '/', compat: { supportsDeveloperRole: false } },
      urouter: { ...gateway, baseURL: 'https://urouter.net.example/gateway/v1' },
      responses: { ...gateway, api: 'openai-responses' },
      explicit: { ...gateway, compat: { supportsStore: true } },
      override: { ...gateway, models: [{ id: 'another', compat: { supportsStore: true } }] },
    })
    const compat = (id: string) => routes.get(id)?.piProvider?.getModels()[0]?.compat
    expect(compat('relay')).toEqual({ supportsStore: false, supportsDeveloperRole: false })
    expect(compat('urouter')).toBeUndefined()
    expect(compat('responses')).toBeUndefined()
    expect(compat('explicit')).toEqual({ supportsStore: true })
    expect(compat('override')).toEqual({ supportsStore: true })
  })

  it.each(THINKING_TOKEN_BUDGET_FIELDS)('preserves reasoning-budget field %s', (field) => {
    expect(resolved({ thinkingTokenBudgetField: field })).toMatchObject({ thinkingTokenBudgetField: field })
  })

  it.each([-2, 0, 2])('preserves scheduler priority %s', (priority) => {
    expect(resolved({ vllmPriority: priority })).toMatchObject({ vllmPriority: priority })
  })

  it.each(['openai-completions', 'openai-responses'])('sets cache keys explicitly on %s', (api) => {
    for (const promptCacheKeyMode of ['auto', 'enabled', 'disabled']) {
      expect(resolved({ promptCacheKeyMode }, api)).toMatchObject({ promptCacheKeyMode })
    }
  })

  it('preserves the gateway requirements for tool history', () => {
    const required = { requiresNonNullAssistantContent: true, requiresToolsWithToolHistory: true }
    expect(resolved(required)).toMatchObject(required)
  })

  it('preserves a disabled Responses output-cap parameter', () => {
    expect(resolved({ supportsMaxOutputTokens: false }, 'openai-responses'))
      .toMatchObject({ supportsMaxOutputTokens: false })
  })

  it.each(['chatTemplateKwargs', 'chatTemplateArgs'])('accepts thinking.budget in %s', (field) => {
    const value = { budget: { $var: 'thinking.budget' } }
    expect(resolved({ [field]: value })).toMatchObject({ [field]: value })
  })

  it.each([
    { promptCacheKeyMode: 'unknown' },
    { requiresToolsWithToolHistory: 1 },
    { thinkingTokenBudgetField: 'unknown' },
    { vllmPriority: 'high' },
    { vllmPriority: 0.5 },
    { supportsMaxOutputTokens: 'false' },
    { chatTemplateKwargs: { budget: { $var: 'thinking.unknown' } } },
    { chatTemplateArgs: { budget: { $var: 'thinking.unknown' } } },
  ])('rejects invalid schema values: %j', (compat) => {
    expect(() => configured(compat)).toThrow()
  })

  it.each([
    { thinkingTokenBudgetField: 'thinking_budget' },
    { vllmPriority: 0 },
    { supportsMaxOutputTokens: false },
  ])('rejects fields on a protocol that cannot consume them: %j', (compat) => {
    expect(() => resolved(compat, 'anthropic-messages')).toThrow(/compat/)
  })

  it.each([
    'supportsMessageThreads', 'supportsMidConvoEffort', 'allowedFallbackModels', 'supportsMidConvoSystemMessages',
    'supportsMidConvoToolAdditions', 'supportsMidConvoToolChanges', 'sessionAffinityFormat',
  ])('withholds catalog-owned %s', (field) => {
    expect(() => resolved({ [field]: true }, 'anthropic-messages'))
      .toThrow(/which is not configurable here/)
  })

  it('withholds Mistral conversation capabilities', () => {
    expect(() => resolveProfiles({
      mistral: { compat: { supportsMidConvoSystemMessages: true } as never },
    }))
      .toThrow(/which is not configurable here/)
  })

  it('keeps generic additions absent unless configured', () => {
    expect(resolved({})).toBeUndefined()
  })
})
