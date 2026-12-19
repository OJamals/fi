/** API-key authentication and credential-gated discovery for the official DeepSeek route. */
import type { Context } from '@deepseek-ai/cordis'
import { assertUsableApiKey, LlmError } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import type { DeepSeekCatalogModel } from '@deepseek-ai/dsh-llm-deepseek'
import { registerDeepSeekProvider, catalogModelInfo } from '@deepseek-ai/dsh-llm-deepseek'
import { Config, plainOptions, resolveAdapterOptions } from './config.ts'
import type { ResolvedDeepSeekOptions } from './config.ts'
import { discoverDeepSeekModels } from './discovery.ts'

export { Config, plainOptions, resolveAdapterOptions } from './config.ts'
export type { Options, ResolvedDeepSeekOptions } from './config.ts'
export const name = 'llm-deepseek-api-key'
export const inject = ['llm']

const PROVIDER = 'deepseek-official'

export function apply(ctx: Context, config: Config): void {
  const configured = () => resolveAdapterOptions(plainOptions(config), launchEnvironmentOf(ctx))
  let extra: DeepSeekCatalogModel[] = []
  const options = (): ResolvedDeepSeekOptions => {
    const connection = configured()
    if (extra.length === 0) return connection
    const discovered = new Map(extra.map(model => [model.id, model]))
    const models = connection.models.map((model) => {
      const inputs = discovered.get(model.id)?.inputModalities
      discovered.delete(model.id)
      return inputs && !model.inputModalities ? { ...model, inputModalities: inputs } : model
    })
    return { ...connection, models: [...models, ...discovered.values()] }
  }
  options()
  const resolveApiKey = async (connection: ResolvedDeepSeekOptions): Promise<string> => {
    const ref = connection.apiKeyEnv
    const credentials = ctx.get('credentials')
    if (credentials !== undefined) {
      const hit = await credentials.resolve(ref)
      if (hit !== undefined) return assertUsableApiKey(hit.value, 'llm-deepseek', ref)
    } else {
      const ambient = launchEnvironmentOf(ctx).get(ref)
      if (ambient !== undefined && ambient.value.length > 0) return assertUsableApiKey(ambient.value, 'llm-deepseek', ref)
    }
    throw new LlmError(
      `llm-deepseek: no API key for provider route "${PROVIDER}"; store ${ref} through the credentials`
      + ` service (the web Models page writes it), or export ${ref} in the launching environment`,
      'MISSING_CREDENTIAL',
    )
  }
  ctx.on('credentials/reference-updated', (ref) => {
    if (ref === config.apiKeyEnv.get()) extra = []
  })
  ctx.on('loader/volatile-update', () => { extra = [] })
  ctx.on('llm/refresh-models', async (signal, changed) => {
    if (!config.enabled.get() || !config.autoDiscover.get()) return
    const connection = configured()
    const apiKey = await resolveApiKey(connection).catch(() => undefined)
    if (apiKey === undefined) return
    const models = await discoverDeepSeekModels(connection.baseURL, apiKey, {
      timeoutMs: config.modelDiscoveryTimeoutMs.get(), maxBytes: config.modelDiscoveryMaxBytes.get(),
    }, signal).catch(() => undefined)
    if (models === undefined || signal.aborted || connection.baseURL !== configured().baseURL) return
    const known = new Set<string>()
    const next = models.filter((model) => {
      if (known.has(model.id)) return false
      known.add(model.id)
      return true
    })
    if (JSON.stringify(next) === JSON.stringify(extra)) return
    extra = next.map(({ inputModalities, ...model }) => ({
      ...model, ...inputModalities === undefined ? {} : { inputModalities: [...inputModalities] },
    }))
    changed()
  })
  ctx.llm.registerConfigurableProviders([
    { provider: PROVIDER, displayName: 'DeepSeek', settingsNs: ctx.fiber.entry?.options.id ?? name, settingsPath: [] },
  ])
  ctx.llm.registerModelDiscovery(ctx.fiber.entry?.options.id ?? name, async (request, signal) => {
    const connection = options()
    const apiKey = request.apiKey === undefined
      ? await resolveApiKey(connection)
      : assertUsableApiKey(request.apiKey, 'llm-deepseek', connection.apiKeyEnv)
    return discoverDeepSeekModels(request.baseURL ?? connection.baseURL, apiKey, {
      timeoutMs: config.modelDiscoveryTimeoutMs.get(),
      maxBytes: config.modelDiscoveryMaxBytes.get(),
    }, signal)
  })
  registerDeepSeekProvider(ctx, PROVIDER, {
    enabled: () => config.enabled.get(),
    options, providerName: 'DeepSeek',
    resolveAuth: async connection => ({ headers: { 'x-api-key': await resolveApiKey(connection) } }),
    discoverModels: async (provider) => {
      const connection = options()
      try { await resolveApiKey(connection) }
      catch (error) {
        if (error instanceof LlmError && error.code === 'MISSING_CREDENTIAL') return []
        throw error
      }
      return connection.models.map(model => catalogModelInfo(provider, model))
    },
  })
}
