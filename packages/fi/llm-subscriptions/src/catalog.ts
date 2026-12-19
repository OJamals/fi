/** Authenticated model catalogs for native subscription providers. */
import { z } from 'zod'
import { copilotBase, copilotHeaders } from './copilot.ts'
import { cursorModels } from './native/cursor-api.ts'
import { kiroHeaders } from './native/kiro-api.ts'
import { clineHeaders, json, kiroRegion, withTimeoutSignal } from './protocol.ts'
import type { SubscriptionGrant, SubscriptionOptions } from './protocol.ts'

/** One advertised model and whether its route forwards image input. */
export interface CatalogModel {
  /** Model id the provider accepts. */
  id: string
  /** Image input reported by the account or matched public catalog. Missing data requires a visual check. */
  vision?: boolean
}

/**
 * Discover advertised model ids using the account captured for this request.
 * @param grant - current provider credential.
 * @param config - request deadline.
 * @param signal - caller cancellation.
 * @returns distinct advertised model ids.
 */
export async function catalog(
  grant: SubscriptionGrant,
  config: SubscriptionOptions,
  signal?: AbortSignal,
): Promise<string[]> {
  return (await catalogModels(grant, config, signal)).map(model => model.id)
}

const clineCapability = z.object({
  id: z.string().min(1),
  architecture: z.object({ input_modalities: z.array(z.string()) }).nullish().catch(undefined),
})

/** Only the unauthenticated public catalog is reusable across accounts. */
let clineInputs: { expires: number; vision: ReadonlyMap<string, boolean | undefined> } | undefined

/** Cline recommends subscription aliases but publishes input formats under provider-qualified ids. */
async function clineImageInputs(config: SubscriptionOptions, signal?: AbortSignal): Promise<ReadonlyMap<string, boolean | undefined>> {
  if (clineInputs && clineInputs.expires > Date.now()) return clineInputs.vision
  const response = await fetch('https://api.cline.bot/api/v1/ai/cline/models', {
    headers: { accept: 'application/json' }, redirect: 'error', signal: withTimeoutSignal(config.requestTimeoutMs, signal),
  })
  if (!response.ok) {
    await response.body?.cancel()
    return new Map()
  }
  const { data } = z.object({ data: z.array(z.unknown()) }).parse(await response.json())
  const vision = new Map<string, boolean | undefined>()
  for (const item of data) {
    const row = clineCapability.safeParse(item).data
    if (!row) continue
    const supported = row.architecture?.input_modalities.includes('image')
    const slug = row.id.slice(row.id.indexOf('/') + 1)
    // A duplicate slug cannot identify which provider serves the subscription alias.
    for (const key of new Set([row.id, slug])) vision.set(key, vision.has(key) ? undefined : supported)
  }
  const cache = response.headers.get('cache-control') ?? ''
  const seconds = Number(/(?:^|,)\s*max-age=(\d+)(?:,|$)/i.exec(cache)?.[1])
  if (/\bpublic\b/i.test(cache) && !/\b(?:no-store|no-cache|private)\b/i.test(cache) && Number.isSafeInteger(seconds)) {
    clineInputs = { expires: Date.now() + seconds * 1000, vision }
  }
  return vision
}

/**
 * Discover advertised models and their image support using the account captured for this request.
 * @param grant - current provider credential.
 * @param config - request deadline.
 * @param signal - caller cancellation.
 * @returns distinct advertised models in catalog order.
 */
export async function catalogModels(
  grant: SubscriptionGrant,
  config: SubscriptionOptions,
  signal?: AbortSignal,
): Promise<CatalogModel[]> {
  if (grant.provider === 'copilot') {
    const data = z.object({ data: z.array(z.object({
      id: z.string().min(1),
      supported_endpoints: z.array(z.string()).optional(),
      capabilities: z.object({
        type: z.string().optional(),
        // Read leniently: an odd supports value on one row must not hide the whole catalog.
        supports: z.unknown().optional(),
      }).optional(),
      policy: z.object({ state: z.string().optional() }).optional(),
    })) }).parse(await json(`${copilotBase(grant)}/models`, config, {
      headers: copilotHeaders(grant), signal: signal ?? null,
    }))
    // A disabled policy is refused upstream (model_not_supported). model_picker_enabled is not a
    // filter: it is false for every model on a Free account, and picker-hidden dated aliases still answer.
    const models = new Map<string, CatalogModel>()
    for (const model of data.data) {
      if (model.capabilities?.type === 'chat' &&
        model.policy?.state !== 'disabled' &&
        (model.supported_endpoints === undefined || model.supported_endpoints.includes('/chat/completions')) &&
        !models.has(model.id)) {
        const supports = z.record(z.string(), z.unknown()).safeParse(model.capabilities.supports).data
        const vision = supports?.['vision']
        models.set(model.id, { id: model.id, ...typeof vision === 'boolean' ? { vision } : {} })
      }
    }
    return [...models.values()]
  }
  if (grant.provider === 'cursor') return (await cursorModels(grant, config.requestTimeoutMs, signal)).map(id => ({ id }))
  if (grant.provider === 'kiro') {
    const query = new URLSearchParams({ origin: 'AI_EDITOR' })
    if (grant.subscriptionAuth?.profileArn) query.set('profileArn', grant.subscriptionAuth.profileArn)
    const deadline = AbortSignal.any([AbortSignal.timeout(config.requestTimeoutMs), ...signal ? [signal] : []])
    const models = new Map<string, CatalogModel>()
    const cursors = new Set<string>()
    for (;;) {
      deadline.throwIfAborted()
      const data = z.object({
        models: z.array(z.object({ modelId: z.string().min(1).regex(/^\S+$/), supportedInputTypes: z.unknown().optional() })),
        nextToken: z.string().nullish(),
      }).parse(
        await json(
          `https://q.${kiroRegion(grant.subscriptionAuth)}.amazonaws.com/ListAvailableModels?${query}`,
          config,
          { headers: kiroHeaders(grant, 'runtime'), signal: deadline },
        ),
      )
      for (const model of data.models) {
        if (!models.has(model.modelId)) {
          const inputTypes = z.array(z.string()).min(1).safeParse(model.supportedInputTypes).data
          models.set(model.modelId, { id: model.modelId, ...inputTypes === undefined ? {} : { vision: inputTypes.includes('IMAGE') } })
        }
      }
      if (!data.nextToken) return [...models.values()]
      if (cursors.has(data.nextToken)) throw new Error('Kiro model catalog repeated a pagination token')
      cursors.add(data.nextToken)
      query.set('nextToken', data.nextToken)
    }
  }
  const row = z.object({ id: z.string(), supportsImages: z.boolean().optional().catch(undefined) })
  const [recommended, inputs] = await Promise.all([
    json('https://api.cline.bot/api/v1/ai/cline/recommended-models', config, {
      headers: clineHeaders(grant.accessToken), signal: signal ?? null,
    }),
    clineImageInputs(config, signal).catch(() => {
      signal?.throwIfAborted()
      return new Map<string, boolean | undefined>()
    }),
  ])
  const data = z.object({ free: z.array(row), clinePass: z.array(row) }).parse(recommended)
  const models = new Map<string, CatalogModel>()
  for (const { id, supportsImages } of [...data.free, ...data.clinePass]) {
    const slug = /^cline-(?:pass|free)\/([A-Za-z0-9._:-]+)$/.exec(id)?.[1]
    if (slug && !models.has(id)) {
      const vision = supportsImages ?? (inputs.has(id) ? inputs.get(id) : inputs.get(slug))
      models.set(id, vision === undefined ? { id } : { id, vision })
    }
  }
  return [...models.values()]
}
