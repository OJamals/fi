/**
 * Generic pi-ai-backed implementation of the Harness LLM seam.
 *
 * Each resolution produces one **immutable** snapshot — the profiles plus a
 * `Models` collection holding the `Provider` each route built — and an
 * operation captures a whole snapshot before its first `await`. A
 * configuration change builds a *new* collection rather than mutating the one
 * in use, because `Models.streamSimple()` is lazy: it resolves the provider
 * when the stream is first consumed, which is after the credential await, so a
 * mutated collection would let a request that started under one configuration
 * finish under another — or fail with a provider that no longer exists. This is
 * what makes the seam's per-step call freeze (`llm.prepareCall()`) hold all the
 * way down: switching models mid-reply takes effect on the next step, never
 * inside the one in flight.
 *
 * A route naming a credential reference still resolves it through the harness
 * seam and passes it as the request's `apiKey` option, which pi-ai treats as
 * the highest-priority auth override — that is what keeps the fail-loud
 * reference semantics. Everything that override does not cover reaches pi-ai
 * through the collection's own auth: the credential store holds the records a
 * login wrote and a refresh rotates, and the auth context answers the ambient
 * questions a provider asks while resolving. Both are stable across snapshots,
 * so a configuration change rebuilds the collection without forgetting who is
 * signed in.
 *
 * @module dsh-llm-pi-ai/adapter
 */

import type {
  Api,
  AuthContext,
  CredentialStore,
  FetchFunction,
  Model,
  Models,
  ModelsError,
  ModelThinkingLevel,
  MutableModels,
  ProviderHeaders,
  SimpleStreamOptions,
  ThinkingLevel,
  WebSocketFactory,
} from '@earendil-works/pi-ai'
import { estimateTextAndImageContentTokens } from '@earendil-works/pi-ai/utils/estimate'
import {
  attributionHeaders,
  imageProbeScope,
  offloadedImageText,
  requestImageHandleText,
  textOnlyImageText,
  contentHasImage,
  LlmAdapter,
  LlmError,
  ReasoningEffortId,
  userAgent,
} from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions,
  ImageAttachmentAccess,
  LlmImageRequestPricing,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  ResolvedRetryPolicy,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { discoverModels, LISTABLE_PROTOCOLS } from './discovery.ts'
import { cloneLiveModel } from './catalog.ts'
import { DEFAULT_INPUT, DEFAULT_REQUEST_IMAGE_MAX_DIMENSION, type ResolvedPiAiProviderProfile } from './config.ts'
import { requestImageTarget, toPiContext, type PiImageRequestBudget } from './context.ts'
import { createModels, getSupportedThinkingLevels } from './models.ts'
import { toStreamChunks } from './stream.ts'
import { observeResponses } from './response.ts'
import { bindThinkingToPrefix } from './prefix-binding.ts'
import type { PrefixDigests } from './prefix-binding.ts'

/** One resolution's frozen view: the profiles and the collection built from them. */
interface PiAiSnapshot {
  /** The resolved profiles this collection was built from, used as its identity. */
  profiles: ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /** Providers for exactly those profiles; never mutated once published. */
  models: Models
  /** API model additions and input refinements, keyed by the same profile generation. */
  discovered: ReadonlyMap<string, ReadonlyMap<string, SelectedModel>>
}

/** Request facts safe to expose to provider-specific transport plugins. */
export interface PiAiRequestTransportContext {
  /** Configured pi-ai provider route. */
  provider: string
  /** Exact model selected for this request. */
  model: string
  /** Harness session identity when the caller supplied one. */
  sessionId?: string
  /** Effective provider request timeout in milliseconds. */
  timeoutMs: number
  /** Harness attribution preserved when a provider requires its own User-Agent. */
  harnessUserAgent: string
}

/** Transport-only additions accepted from a provider-specific plugin. */
export interface PiAiRequestTransport {
  /** Transform authentication and request headers before provider-native header assembly. */
  transformHeaders?: (headers: ProviderHeaders) => ProviderHeaders | Promise<ProviderHeaders>
  /** Request-scoped HTTP implementation; it does not affect WebSocket transports. */
  fetch?: FetchFunction
  /** Prepare authenticated WebSocket headers before SDK connection reuse; HTTP fallback still uses fetch. */
  websocketFactory?: WebSocketFactory
}

interface AuthenticatedPiAiRequestTransport extends PiAiRequestTransport {
  /** OAuth access token resolved once by pi-ai and frozen for this request. */
  apiKey: string
}

/**
 * Non-secret facts passed to a `llm-pi-ai/live-models` listener, plus the one
 * secret that extension point exists to hand over: unlike
 * {@link PiAiRequestTransportContext}, which lets a listener transform an
 * already-authenticated request without ever seeing the token, a live-model
 * listing is a side call the listener originates entirely on its own, so it
 * needs the resolved token to authenticate that call itself.
 */
export interface PiAiLiveModelsContext {
  /** Configured pi-ai provider route. */
  provider: string
  /** Resolved OAuth access token for this route's stored subscription grant. */
  apiKey: string
  /** Cancellation for the listener's own network call. */
  signal?: AbortSignal
}

/** One entry from a subscription model directory. */
export interface PiAiLiveModel {
  /** Model id accepted by the provider's own request endpoint. */
  id: string
  /** Upstream display name, when the live listing disclosed one. */
  name?: string
  /** Exact native effort ids in display order. An empty list disables reasoning. */
  reasoning?: { levels: readonly string[]; defaultLevel?: string }
}

/** The selected model keeps its account's offer through prepared calls. */
type SelectedModel = Model<Api> & { unknownInput?: boolean; nativeReasoning?: PiAiLiveModel['reasoning'] }

/** Constructor options for {@link PiAiAdapter}: the two resolution hooks the plugin owns. */
export interface PiAiAdapterOptions {
  /** Current validated profiles by provider route; called once per operation. */
  profiles: () => ReadonlyMap<string, ResolvedPiAiProviderProfile>
  /**
   * Resolve the credential for one already-resolved profile; called once per
   * stream call and frozen for that call. `undefined` defers to the route's own
   * pi-ai auth, which for an installed catalog route is its provider-native
   * ambient discovery; the plugin allows that only for a profile naming no
   * credential at all, because a named reference that misses throws `LlmError`
   * `MISSING_CREDENTIAL` rather than falling back.
   */
  resolveApiKey: (provider: string, profile: ResolvedPiAiProviderProfile) => Promise<string | undefined>
  /**
   * How every collection this adapter builds resolves auth the request-level
   * `apiKey` override does not cover. Required rather than optional: a
   * collection built without them gets pi-ai's in-memory default store, which
   * is empty at every boot and discarded on every configuration change, so a
   * route whose only method is a login would report itself unconfigured on
   * every request no matter how often the human signed in.
   */
  auth: PiAiAuthInjection
  /**
   * Resolve optional provider transport additions. The adapter applies a
   * returned patch only to a stored subscription OAuth grant when no explicit
   * profile API key won request authentication. Credentials, signals, retries,
   * model parameters, and payloads are not part of this extension point.
   */
  resolveRequestTransport?: (
    request: PiAiRequestTransportContext,
  ) => Promise<PiAiRequestTransport | undefined>
  /**
   * Additional models available to the active OAuth subscription. The picker
   * expands full catalogs only. Explicit discovery can also list models
   * outside a saved selection. Missing or failed listeners add no models.
   */
  resolveLiveModels?: (request: PiAiLiveModelsContext) => Promise<readonly PiAiLiveModel[]>
  /**
   * Observe a stored subscription sign-in that could not be read or renewed
   * while listing models. The route then lists its installed catalog only.
   * Called once per route until its sign-in resolves again. `code` is pi-ai's
   * error code: `oauth` for a failed renewal, `auth` for a failed credential
   * read. The error message is withheld because it can quote a token
   * endpoint's reply.
   */
  onSignInUnusable?: (detail: { provider: string; code: string }) => void
  /** Resolve the optional durable attachment service at request time. */
  resolveAttachments?: () => AttachmentStore | undefined
  /** Bridge one attachment reference into the current model-tool execution world. */
  resolveImageAccess?: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
  /**
   * Observe one assistant history message degrading to provider-neutral
   * conversion because its stored replay state is unusable by this build.
   */
  onReplayDegrade?: (detail: { provider: string; model: string; reason: string }) => void
  /** Observe stale Anthropic thinking omitted for this request. */
  onThinkingOmitted?: (detail: { provider: string; model: string; count: number }) => void
}

/** pi-ai's documented provider-request default. */
const DEFAULT_REQUEST_TIMEOUT_MS = 600_000

/** The two auth injectables a pi-ai collection is built with. */
export interface PiAiAuthInjection {
  /** Durable storage for credentials pi-ai itself writes: logins, and the refreshes it runs under its own lock. */
  credentials: CredentialStore
  /** Ambient lookups a provider performs while resolving its own auth. */
  authContext: AuthContext
}

/** Copy profile stream knobs into pi-ai's common option vocabulary. */
function profileOptions(
  profile: ResolvedPiAiProviderProfile,
  reasoning: ModelThinkingLevel | undefined,
  apiKey: string | undefined,
): SimpleStreamOptions {
  const enabledReasoning: ThinkingLevel | undefined = reasoning === 'off' ? undefined : reasoning
  return {
    ...apiKey === undefined ? {} : { apiKey },
    ...enabledReasoning === undefined ? {} : { reasoning: enabledReasoning },
    ...profile.thinkingBudgets === undefined ? {} : { thinkingBudgets: profile.thinkingBudgets },
    ...profile.cacheRetention === undefined ? {} : { cacheRetention: profile.cacheRetention },
    ...profile.transport === undefined ? {} : { transport: profile.transport },
    ...profile.timeoutMs === undefined ? {} : { timeoutMs: profile.timeoutMs },
    ...profile.websocketConnectTimeoutMs === undefined ? {} : { websocketConnectTimeoutMs: profile.websocketConnectTimeoutMs },
    // The agent recovery layer owns visible attempts; one adapter call is one SDK attempt.
    maxRetries: 0,
  }
}

/**
 * pi-ai accepts a fixed set of UI levels but a provider-defined wire value.
 * Bind an advertised Codex effort to one request-local slot so newer ids
 * survive both initial requests and mid-conversation configuration updates.
 */
function requestReasoning(
  model: SelectedModel,
  effort: string | undefined,
): { model: Model<Api>; reasoning: ModelThinkingLevel | undefined } {
  if (model.nativeReasoning !== undefined) {
    if (effort === undefined) {
      return { model: { ...model, thinkingLevelMap: { off: null } }, reasoning: undefined }
    }
    if (model.nativeReasoning.levels.includes(effort)) {
      return { model: { ...model, thinkingLevelMap: { high: effort } }, reasoning: 'high' }
    }
  } else {
    const reasoning = effort === undefined ? undefined : getSupportedThinkingLevels(model).find(level => level === effort)
    if (effort === undefined || reasoning !== undefined) return { model, reasoning }
  }
  throw new LlmError(
    `pi-ai provider "${model.provider}" model "${model.id}" does not support reasoning effort "${effort}"`,
    'UNSUPPORTED_REASONING_EFFORT',
  )
}

/** Only advertise supported defaults. An invalid configured level still fails at dispatch. */
function reasoningInfo(
  model: SelectedModel,
  defaultLevel: ModelThinkingLevel | undefined,
): Pick<LlmResolvedModelInfo, 'reasoning'> | Record<string, never> {
  if (!model.reasoning) return {}
  const levels = model.nativeReasoning?.levels ?? getSupportedThinkingLevels(model)
  const selected = levels.find(level => level === defaultLevel) ?? model.nativeReasoning?.defaultLevel
  return {
    reasoning: {
      efforts: levels.map(level => ({
        id: ReasoningEffortId(level),
        name: `${level.charAt(0).toUpperCase()}${level.slice(1)}`,
      })),
      ...selected === undefined ? {} : { defaultEffort: ReasoningEffortId(selected) },
    },
  }
}

/** Merge deployment headers while removing case-insensitive attribution collisions. */
function requestHeaders(headers: Readonly<Record<string, string>> | undefined): Record<string, string> {
  const attribution = attributionHeaders()
  const reserved = new Set(Object.keys(attribution).map(name => name.toLowerCase()))
  return {
    ...Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !reserved.has(name.toLowerCase()))),
    ...attribution,
  }
}

function requestAuthorization(input: Parameters<FetchFunction>[0], init: RequestInit | undefined): string | null {
  const headers = new Headers(input instanceof Request ? input.headers : undefined)
  new Headers(init?.headers).forEach((value, name) => { headers.set(name, value) })
  return headers.get('authorization')
}

/** Refuse a transport patch unless the SDK put the frozen OAuth token on the actual HTTP request. */
function authenticatedFetch(apiKey: string, delegate: FetchFunction): FetchFunction {
  return (input, init) => {
    if (requestAuthorization(input, init) !== `Bearer ${apiKey}`) {
      throw new LlmError('pi-ai subscription transport authorization changed before dispatch', 'AUTH')
    }
    return delegate(input, init)
  }
}

/** Validate each handshake, including cache hits, against the frozen OAuth result. */
function authenticatedWebSocket(apiKey: string, delegate: WebSocketFactory): WebSocketFactory {
  return (url, headers, env) => {
    const expected = `Bearer ${apiKey}`
    if (new Headers(headers).get('authorization') !== expected) {
      throw new LlmError('pi-ai subscription WebSocket authorization changed before dispatch', 'AUTH')
    }
    const result = delegate(url, headers, env)
    const prepared = Object.freeze({
      url: result.url,
      headers: Object.freeze({ ...result.headers }),
      ...result.proxyUrl === undefined ? {} : { proxyUrl: result.proxyUrl },
      connect: result.connect,
    })
    if (new Headers(prepared.headers).get('authorization') !== expected) {
      throw new LlmError('pi-ai subscription WebSocket authorization changed during preparation', 'AUTH')
    }
    return prepared
  }
}

function imagePolicy(model: Model<Api>, profile: ResolvedPiAiProviderProfile): PiImageRequestBudget {
  const limits = model.inputLimits?.images
  return {
    maxPixels: profile.requestImagePixelBudget,
    maxWidth: profile.requestImageMaxDimension ?? limits?.resize?.maxWidth ?? DEFAULT_REQUEST_IMAGE_MAX_DIMENSION,
    maxHeight: profile.requestImageMaxDimension ?? limits?.resize?.maxHeight ?? DEFAULT_REQUEST_IMAGE_MAX_DIMENSION,
    maxBytes: Math.min(profile.requestImageMaxBytes, Math.floor((limits?.resize?.maxBytes ?? Infinity) / 4) * 3),
  }
}

/**
 * pi-ai-backed multi-provider adapter. Each operation reads the current
 * profiles, so a configuration change reaches the next request without a
 * restart; model descriptors come from the collection those profiles built.
 */
export class PiAiAdapter extends LlmAdapter {
  private snapshot: PiAiSnapshot | undefined
  /** Routes whose unusable sign-in is already reported. */
  private readonly unusableSignIns = new Set<string>()

  constructor(private readonly config: PiAiAdapterOptions) {
    super()
  }

  override imageRequestPricing(provider: string, model: string): LlmImageRequestPricing | undefined {
    const snapshot = this.current()
    const selected = this.selection(snapshot, provider, model)
    if (!selected) return undefined
    if (!selected.unknownInput && !selected.input.includes('image')) {
      return { priceImages: images => images.map(({ attachment }) => ({ visualTokens: 0, text: textOnlyImageText(attachment) })) }
    }
    // The SDK estimates visual tokens by occurrence, independently of encoded image bytes.
    const visualTokens = estimateTextAndImageContentTokens([{ type: 'image', mimeType: 'image/png', data: '' }])
    const budget = imagePolicy(selected, this.profileOf(snapshot, provider))
    return {
      target: image => requestImageTarget(image, budget),
      priceImages: (images) => {
        const store = this.config.resolveAttachments?.()
        return images.map(({ attachment, offloaded }) => {
          const access = store && this.config.resolveImageAccess?.(store, attachment)
          if (offloaded) return { visualTokens: 0, text: offloadedImageText(attachment, access) }
          return { visualTokens, text: requestImageHandleText(attachment, requestImageTarget(attachment, budget), access) }
        })
      },
    }
  }

  /**
   * The snapshot for the current profiles. Resolution memoizes its result, so
   * an unchanged configuration is recognized by identity; a changed one gets a
   * brand-new collection, leaving any snapshot an operation already captured
   * untouched for as long as that operation holds it.
   */
  private selection(snapshot: PiAiSnapshot, provider: string, id: string): SelectedModel | undefined {
    const discovered = snapshot.discovered.get(provider)?.get(id)
    if (discovered) return discovered
    const model = snapshot.models.getModel(provider, id)
    const profile = this.profileOf(snapshot, provider)
    return model && profile.fallbackInputs.has(id) && !profile.defaultInput ? { ...model, unknownInput: true } : model
  }

  private current(): PiAiSnapshot {
    const profiles = this.config.profiles()
    if (this.snapshot?.profiles === profiles) return this.snapshot
    const models: MutableModels = createModels(this.config.auth)
    for (const profile of profiles.values()) {
      if (profile.piProvider !== undefined) models.setProvider(profile.piProvider)
    }
    this.snapshot = { profiles, models, discovered: new Map() }
    return this.snapshot
  }

  /** The profile for one route within one snapshot, or the not-owned failure. */
  private profileOf(snapshot: PiAiSnapshot, provider: string): ResolvedPiAiProviderProfile {
    const profile = snapshot.profiles.get(provider)
    if (profile === undefined) {
      throw new LlmError(`pi-ai adapter does not own provider "${provider}"`, 'NO_ADAPTER')
    }
    return profile
  }

  /**
   * The configured descriptor for one exact route/model pair within one
   * snapshot. A model absent from the route's installed catalog falls back to
   * a live-discovered clone before failing, so a model id the picker just
   * surfaced from {@link listModels} keeps resolving here.
   */
  private async modelOf(
    snapshot: PiAiSnapshot,
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<SelectedModel> {
    const profile = this.profileOf(snapshot, provider)
    const failure = profile.modelErrors.get(model)
      ?? (profile.piProvider === undefined ? profile.catalogError : undefined)
    if (failure !== undefined) throw new LlmError(failure, 'INVALID_CONFIG')
    const resolved = this.selection(snapshot, provider, model)
    if (resolved !== undefined && resolved.api !== 'openai-codex-responses') return resolved
    const live = await this.liveCandidates(snapshot, provider, signal)
    const entry = live.find(candidate => candidate.id === model)
    if (entry !== undefined) {
      const descriptor = resolved ?? {
        ...cloneLiveModel(entry.id, entry.name, snapshot.models.getModels(provider)), unknownInput: true,
      }
      if (entry.reasoning === undefined || descriptor.api !== 'openai-codex-responses') return descriptor
      return { ...descriptor, reasoning: entry.reasoning.levels.length > 0, nativeReasoning: entry.reasoning }
    }
    if (resolved !== undefined) return resolved
    throw new LlmError(`pi-ai provider "${provider}" has no configured model "${model}"`, 'UNKNOWN_MODEL')
  }

  /**
   * The account's cached manifest may refine installed Codex models as well
   * as add new models. A missing grant or failed listing leaves catalog data intact.
   */
  private async liveCandidates(
    snapshot: PiAiSnapshot,
    provider: string,
    signal?: AbortSignal,
    includeUnselected = false,
  ): Promise<readonly PiAiLiveModel[]> {
    if (this.config.resolveLiveModels === undefined) return []
    const profile = snapshot.profiles.get(provider)
    if (profile?.piProvider === undefined || profile.apiKeyEnv !== undefined) return []
    if (!includeUnselected && !profile.usesInstalledCatalog) return []
    const templates = snapshot.models.getModels(provider)
    if (templates.length === 0) return []
    if (snapshot.models.getProvider(provider)?.auth.oauth?.isSubscription !== true) return []
    let resolution: Awaited<ReturnType<typeof snapshot.models.getAuth>>
    try {
      resolution = await snapshot.models.getAuth(provider, signal === undefined ? {} : { signal })
    } catch (error) {
      if (!signal?.aborted && !this.unusableSignIns.has(provider)) {
        this.unusableSignIns.add(provider)
        // Except for caller cancellation, `getAuth` rejects only with `ModelsError`.
        this.config.onSignInUnusable?.({ provider, code: (error as ModelsError).code })
      }
      return []
    }
    this.unusableSignIns.delete(provider)
    if (resolution?.source !== 'OAuth' || typeof resolution.auth.apiKey !== 'string') return []
    return this.config.resolveLiveModels({
      provider,
      apiKey: resolution.auth.apiKey,
      ...signal === undefined ? {} : { signal },
    }).catch(() => [] as readonly PiAiLiveModel[])
  }

  /** Only additional ids belong in picker and discovery results. */
  private async liveModelsFor(
    snapshot: PiAiSnapshot,
    provider: string,
    signal?: AbortSignal,
    includeUnselected = false,
  ): Promise<readonly Model<Api>[]> {
    const live = await this.liveCandidates(snapshot, provider, signal, includeUnselected)
    if (!live.length) return []
    const templates = snapshot.models.getModels(provider)
    const existing = new Set(templates.map(template => template.id))
    for (const id of snapshot.discovered.get(provider)?.keys() ?? []) existing.add(id)
    const clones: Model<Api>[] = []
    for (const candidate of live) {
      if (existing.has(candidate.id)) continue
      existing.add(candidate.id)
      clones.push(cloneLiveModel(candidate.id, candidate.name, templates))
    }
    return clones
  }

  /**
   * Live model ids/names this route currently advertises beyond its installed
   * catalog, for the discovery module's "fetch available models" action.
   * Discovery includes unselected models; picker and request resolution retain
   * the configured model selection.
   * @param provider - the configured route to check.
   * @param signal - cancellation for the underlying live-listing call.
   * @returns live-only model ids and names; empty when none apply.
   */
  async liveModelIds(provider: string, signal?: AbortSignal): Promise<readonly PiAiLiveModel[]> {
    const live = await this.liveModelsFor(this.current(), provider, signal, true)
    return live.map(model => ({ id: model.id, name: model.name }))
  }

  /**
   * Refresh configured API routes outside the request path. Keep explicit
   * model metadata authoritative and isolate failures to their own route.
   * @param signal - lifetime of this Host refresh pass.
   * @param changed - notify after publishing additional selectable models.
   */
  async refreshModels(signal: AbortSignal, changed: () => void): Promise<void> {
    const snapshot = this.current()
    let additions: Map<string, ReadonlyMap<string, SelectedModel>> | undefined
    await Promise.all([...snapshot.profiles].map(async ([provider, profile]) => {
      if (profile.autoDiscover === false) return
      const expand = profile.autoDiscover ?? (profile.usesInstalledCatalog && profile.apiKeyEnv !== undefined)
      const missingMetadata = profile.fallbackInputs.size > 0 || profile.fallbackContextWindows.size > 0
      if (!expand && (profile.apiKeyEnv === undefined || !missingMetadata)) return
      const templates = snapshot.models.getModels(provider)
      const first = templates[0]
      if (first === undefined) return
      const baseURL = profile.baseURL ?? first.baseUrl
      const api = profile.api ?? first.api
      if (!LISTABLE_PROTOCOLS.has(api)) return
      const listed = await discoverModels({ baseURL, api, signal }, () => ({
        headers: profile.headers, resolveApiKey: () => this.config.resolveApiKey(provider, profile),
      })).catch(() => undefined)
      if (signal.aborted || listed === undefined || snapshot !== this.current()) return
      const extra = new Map<string, SelectedModel>()
      const seen = new Set<string>()
      for (const row of listed) {
        if (!row.id.trim() || seen.has(row.id) || profile.modelErrors.has(row.id)) continue
        seen.add(row.id)
        const configured = snapshot.models.getModel(provider, row.id)
        if (configured) {
          const input = profile.fallbackInputs.has(row.id) && row.inputModalities?.length
            ? [...row.inputModalities] : configured.input
          const contextWindow = profile.fallbackContextWindows.has(row.id) && row.contextWindow !== undefined
            ? row.contextWindow : configured.contextWindow
          const fallback = profile.fallbackInputs.has(row.id) && !profile.defaultInput
          if (contextWindow !== configured.contextWindow || String(input) !== String(configured.input) || fallback) {
            extra.set(row.id, { ...configured, input, contextWindow, unknownInput: fallback && !row.inputModalities?.length })
          }
          continue
        }
        if (!expand) continue
        if (/(?:^|[-/])(?:embeddings?|whisper|tts|dall-e|moderation|realtime|transcribe|image|audio)(?:-|$)/i.test(row.id)) continue
        const model = cloneLiveModel(row.id, row.name, templates)
        extra.set(row.id, {
          ...model, input: [...row.inputModalities ?? profile.defaultInput ?? DEFAULT_INPUT],
          unknownInput: !row.inputModalities?.length && !profile.defaultInput,
          contextWindow: row.contextWindow ?? model.contextWindow, maxTokens: row.maxTokens ?? model.maxTokens,
        })
      }
      const previous = snapshot.discovered.get(provider)
      if (extra.size === (previous?.size ?? 0) && [...extra].every(([key, model]) => {
        const prior = previous?.get(key)
        return prior?.name === model.name && prior.contextWindow === model.contextWindow && prior.maxTokens === model.maxTokens
          && prior.unknownInput === model.unknownInput && String(prior.input) === String(model.input)
      })) return
      additions ??= new Map(snapshot.discovered)
      additions.set(provider, extra)
    }))
    if (additions === undefined || signal.aborted || snapshot !== this.current()) return
    this.snapshot = { ...snapshot, discovered: additions }
    changed()
  }

  /** Drop listings that belonged to a replaced credential.
   * @param reference - the changed credential reference.
   */
  forgetModels(reference: string): void {
    const snapshot = this.snapshot
    if (snapshot === undefined) return
    const discovered = new Map(snapshot.discovered)
    for (const [provider, profile] of snapshot.profiles) {
      if (profile.apiKeyEnv === reference) discovered.delete(provider)
    }
    if (snapshot.discovered.size !== discovered.size) this.snapshot = { ...snapshot, discovered }
  }

  override providerInfo(provider: string): LlmProviderInfo {
    // The configured name, not the route key: `displayName` exists so a
    // deployment can label a route, and a label only the configuration surface
    // reads would leave every selector showing the raw key.
    return { id: provider, name: this.current().profiles.get(provider)?.displayName ?? provider }
  }

  override providerRetryPolicy(provider: string): ResolvedRetryPolicy | undefined {
    return this.current().profiles.get(provider)?.retryPolicy
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const snapshot = this.current()
    this.profileOf(snapshot, provider)
    const live = await this.liveModelsFor(snapshot, provider)
    const models = new Map(snapshot.models.getModels(provider).map(model => [model.id, model]))
    for (const [id, model] of snapshot.discovered.get(provider) ?? []) models.set(id, model)
    return [...models.values(), ...live].map(model => ({
      provider,
      id: model.id,
      name: model.name,
      ...models.has(model.id) && !this.selection(snapshot, provider, model.id)?.unknownInput
        ? { inputModalities: [...model.input] } : {},
    }))
  }

  override async resolveModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    const snapshot = this.current()
    return this.modelInfo(snapshot, await this.modelOf(snapshot, provider, model, signal))
  }

  private modelInfo(snapshot: PiAiSnapshot, resolvedModel: SelectedModel): LlmResolvedModelInfo {
    const { provider, id } = resolvedModel
    const profile = this.profileOf(snapshot, provider)
    // Only a cap the deployment configured is a request default; the
    // catalog's `maxTokens` sizes the model and stops there.
    const configuredMaxTokens = profile.configuredMaxTokens.get(id)
    return {
      provider,
      id,
      name: resolvedModel.name,
      ...resolvedModel.unknownInput ? {} : { inputModalities: [...resolvedModel.input] },
      context: { contextWindow: resolvedModel.contextWindow },
      ...configuredMaxTokens === undefined ? {} : { defaultMaxTokens: configuredMaxTokens },
      ...reasoningInfo(resolvedModel, profile.reasoning),
    }
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const snapshot = this.current()
    const resolved = await this.modelOf(snapshot, provider, model, signal)
    return {
      model: this.modelInfo(snapshot, resolved),
      stream: options => this.streamWithSnapshot(options, snapshot, resolved),
      ...resolved.unknownInput ? {
        imageProbeScope: async () => {
          const profile = this.profileOf(snapshot, provider)
          const credential = await this.config.resolveApiKey(provider, profile)
            ?? (await snapshot.models.getAuth(resolved, {}))?.auth.apiKey
          return imageProbeScope(resolved.api, resolved.baseUrl, JSON.stringify(profile.headers ?? {}), credential ?? '')
        },
        streamWithImages: (options: GenerateOptions) => this.streamWithSnapshot(options, snapshot, { ...resolved, input: ['text', 'image'] }),
      } : {},
    }
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.streamWithSnapshot(options, this.current())
  }

  private async * streamWithSnapshot(
    options: GenerateOptions,
    snapshot: PiAiSnapshot,
    prepared?: SelectedModel,
  ): AsyncIterable<StreamChunk> {
    if (options.stop !== undefined) {
      throw new LlmError('llm-pi-ai does not support GenerateOptions.stop', 'UNSUPPORTED_OPTION')
    }
    // Prepared calls retain their descriptor even if the subscription listing changes before dispatch.
    const profile = this.profileOf(snapshot, options.provider)
    const selected = prepared ?? await this.modelOf(snapshot, options.provider, options.model, options.signal)
    const effort = options.reasoningEffort ?? profile.reasoning ?? selected.nativeReasoning?.defaultLevel
    const { model, reasoning } = requestReasoning(selected, effort)
    const apiKey = await this.config.resolveApiKey(options.provider, profile)

    const consumer = new AbortController()
    const upstream = options.signal === undefined
      ? consumer.signal
      : AbortSignal.any([options.signal, consumer.signal])
    const streamIdleTimeoutMs = profile.streamIdleTimeoutMs
    using watchdog = idleWatchdog(upstream, streamIdleTimeoutMs, 'LLM_STREAM_IDLE_TIMEOUT')

    try {
      const containsImage = options.messages.some(message => contentHasImage(message.content))
      if (containsImage && !model.input.includes('image')) {
        throw new LlmError(`pi-ai model "${model.id}" does not support image input`, 'UNSUPPORTED_CONTENT')
      }
      const attachments = containsImage ? this.config.resolveAttachments?.() : undefined
      if (containsImage && attachments === undefined) {
        throw new LlmError('pi-ai image input requires the durable attachment service', 'UNSUPPORTED_CONTENT')
      }
      const onReplayDegrade = (reason: string): void => {
        this.config.onReplayDegrade?.({ provider: options.provider, model: options.model, reason })
      }
      const prefixDigests: PrefixDigests | undefined = model.api === 'anthropic-messages' ? new Map() : undefined
      const limits = model.inputLimits?.images
      const maxRequestImages = Math.min(profile.maxRequestImages, limits?.maxPerRequest ?? Infinity)
      const converted = attachments === undefined
        ? toPiContext(options, undefined, onReplayDegrade, prefixDigests)
        : await toPiContext({ ...options, signal: watchdog.signal }, {
          attachments,
          resolveImageAccess: ref => this.config.resolveImageAccess?.(attachments, ref),
          maxRequestImageBytes: profile.maxRequestImageBytes,
          maxRequestImages,
          imageOffloadCountQuantum: Math.min(profile.imageOffloadCountQuantum, maxRequestImages),
          requestImagePolicy: imagePolicy(model, profile),
        }, onReplayDegrade, prefixDigests)
      const requestTransport = apiKey === undefined
        ? await this.subscriptionRequestTransport(snapshot, model, profile, options, watchdog.signal)
        : undefined
      const manualThinking = model.reasoning && reasoning !== undefined && reasoning !== 'off'
        && (model as Model<'anthropic-messages'>).compat?.forceAdaptiveThinking !== true
      const { context, digest } = bindThinkingToPrefix(converted, model.api, prefixDigests, manualThinking, (count) => {
        this.config.onThinkingOmitted?.({ provider: options.provider, model: options.model, count })
      })
      const { transport, lastResponse } = observeResponses(model.api, requestTransport?.fetch)
      const events = snapshot.models.streamSimple(model, context, {
        ...profileOptions(profile, reasoning, requestTransport?.apiKey ?? apiKey),
        ...options.temperature === undefined ? {} : { temperature: options.temperature },
        ...options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens },
        ...options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) },
        signal: watchdog.signal,
        // Profile headers are deployment-owned; Harness attribution wins its
        // reserved name. A subscription transport may preserve that value in
        // a separate header when its provider owns the wire User-Agent.
        headers: requestHeaders(profile.headers),
        ...requestTransport?.transformHeaders === undefined
          ? {}
          : { transformHeaders: requestTransport.transformHeaders },
        ...transport,
        ...requestTransport?.websocketFactory === undefined ? {} : { websocketFactory: requestTransport.websocketFactory },
      })
      const iterator = toStreamChunks(events, model.contextWindow, options.signal, model.id, digest, lastResponse)
      let exhausted = false
      try {
        while (true) {
          const result = await watchdog.next(iterator)
          const timeout = timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT')
          if (timeout !== undefined) throw timeout
          if (result.done) {
            exhausted = true
            return
          }
          yield result.value
        }
      } finally {
        if (!exhausted) {
          consumer.abort('pi-ai stream consumer stopped')
          try {
            await iterator.return(undefined)
          } catch (_abortedSdkTeardown) {
            // The stable signal already owns SDK termination; return-time abort cannot add an outcome.
          }
        }
      }
    } catch (error: unknown) {
      if (timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT') !== undefined) {
        throw new LlmError(`pi-ai stream idle timeout after ${streamIdleTimeoutMs}ms`, 'TIMEOUT', { cause: error })
      }
      if (options.signal?.aborted) {
        throw new LlmError('pi-ai request aborted by caller', 'ABORTED', { cause: error })
      }
      throw error
    } finally {
      consumer.abort('pi-ai stream consumer stopped')
    }
  }

  /** Resolve and authorize one optional transport patch without exposing its grant. */
  private async subscriptionRequestTransport(
    snapshot: PiAiSnapshot,
    model: Model<Api>,
    profile: ResolvedPiAiProviderProfile,
    options: GenerateOptions,
    signal: AbortSignal,
  ): Promise<AuthenticatedPiAiRequestTransport | undefined> {
    if (this.config.resolveRequestTransport === undefined) return undefined
    const harnessUserAgent = userAgent()
    const candidate = await this.config.resolveRequestTransport({
      provider: options.provider,
      model: options.model,
      ...options.sessionId === undefined ? {} : { sessionId: String(options.sessionId) },
      timeoutMs: profile.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      harnessUserAgent,
    })
    if (candidate === undefined) return undefined
    const provider = snapshot.models.getProvider(model.provider)
    if (provider?.auth.oauth?.isSubscription !== true) return undefined
    const resolution = await snapshot.models.getAuth(model, { signal })
    if (resolution?.source !== 'OAuth' || typeof resolution.auth.apiKey !== 'string') return undefined
    const apiKey = resolution.auth.apiKey
    return {
      ...candidate,
      apiKey,
      fetch: authenticatedFetch(apiKey, candidate.fetch ?? globalThis.fetch),
      ...candidate.websocketFactory === undefined ? {} : {
        websocketFactory: authenticatedWebSocket(apiKey, candidate.websocketFactory),
      },
    }
  }
}
