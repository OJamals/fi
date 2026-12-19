/** Subscription Cloud text, image, and tool streaming through maintained OpenAI conversion. */
import type { Model, ModelThinkingLevel } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { contentHasImage, imageProbeScope, IMAGE_OFFLOAD_REQUIRED_CODE, LlmAdapter, LlmError, ReasoningEffortId, requiredImageOffload } from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions,
  ImageAttachmentAccessResolver,
  LlmModelInfo,
  LlmModelReasoningInfo,
  LlmResolvedModelInfo,
  ModelModality,
  PreparedAdapterCall,
  resolveImageAttachmentAccess,
  StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { createModels, createProvider, observeResponses, toPiContext, toStreamChunks } from '@deepseek-ai/dsh-llm-pi-ai'
import { idleWatchdog, timeoutOf } from '@deepseek-ai/dsh-timeout'
import { z } from 'zod'
import { catalogModels } from './catalog.ts'
import { callCopilot } from './copilot.ts'
import { checkRequestImages, omitUnsupportedImages, requestImageBudget, requestImageCount } from './images.ts'
import { labels } from './authorization.ts'
import { CursorTurns } from './native/cursor-turns.ts'
import { callKiro, kiroThinks } from './native/kiro-api.ts'
import { clineHeaders, providerIds } from './protocol.ts'
import type { SubscriptionGrant, SubscriptionId, SubscriptionOptions } from './protocol.ts'

interface PreparedSubscription {
  config: SubscriptionOptions
  grant: SubscriptionGrant
  info: LlmResolvedModelInfo
  model: Model<'openai-completions'>
}

// Each native adapter owns its persisted profile, despite the shared picker fields.
/* jscpd:ignore-start */
/** FI profile presentation and picker selection. */
export interface SubscriptionProfile {
  /** Display name used for this route in model settings. */
  displayName?: string
  /** Selected catalog model ids; omission exposes the complete catalog. */
  models?: readonly string[]
}
/* jscpd:ignore-end */

/** Durable attachment store that resolves request-image bytes. */
export type SubscriptionAttachments = Parameters<typeof resolveImageAttachmentAccess>[0]

/** Attachment access for image input; a composition without it sends text only. */
export interface SubscriptionImageAccess {
  /**
   * Read the current attachment service.
   * @returns the store, or undefined when the composition has none.
   */
  attachments: () => SubscriptionAttachments | undefined
  /**
   * Bind the read-only execution-world path lookup named in each image's handle text.
   * @param attachments - store that owns the images.
   * @returns the per-image path resolver.
   */
  access: (attachments: SubscriptionAttachments) => ImageAttachmentAccessResolver
}

/** Efforts Kiro maps to a thinking budget, least to greatest; other routes expose none. */
const KIRO_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly ModelThinkingLevel[]

function reasoningFor(provider: string, id: string): LlmModelReasoningInfo | undefined {
  if (provider !== 'kiro' || !kiroThinks(id)) return undefined
  return {
    efforts: KIRO_EFFORTS.map(level => ({ id: ReasoningEffortId(level), name: `${level.charAt(0).toUpperCase()}${level.slice(1)}` })),
  }
}

/** Preserve the distinction between text-only and missing input metadata. */
function modalities(vision: boolean | undefined): ModelModality[] | undefined {
  if (vision === undefined) return undefined
  return vision ? ['text', 'image'] : ['text']
}

function resolved(provider: string, id: string, contextWindow: number, input: readonly ModelModality[] | undefined): LlmResolvedModelInfo {
  const reasoning = reasoningFor(provider, id)
  return {
    provider,
    id,
    name: id,
    ...(input === undefined ? {} : { inputModalities: input }),
    context: { contextWindow },
    ...(reasoning === undefined ? {} : { reasoning }),
  }
}

/** Native account-signed adapter; every prepared request captures its own device identity. */
export class SubscriptionAdapter extends LlmAdapter {
  private readonly cursor = new CursorTurns()

  /** Release pending native Cursor tool continuations during plugin teardown. */
  async dispose(): Promise<void> {
    await this.cursor.dispose()
  }
  /**
   * Bind configuration and credential ownership.
   * @param options - current validated deployment configuration.
   * @param grant - canonical device credential resolver.
   * @param profile - route presentation and picker selection.
   * @param images - attachment access for image input; omission refuses requests that carry images.
   */
  constructor(
    private readonly options: () => SubscriptionOptions,
    private readonly grant: (id: SubscriptionId, signal?: AbortSignal) => Promise<SubscriptionGrant | undefined>,
    private readonly profile: (provider: string) => SubscriptionProfile | undefined,
    private readonly images?: SubscriptionImageAccess,
  ) {
    super()
  }

  override providerInfo(provider: string) {
    return { id: provider, name: this.profile(provider)?.displayName ?? labels[this.id(provider)] }
  }

  // Standard native picker filtering; authenticated catalog discovery stays provider-owned.
  /* jscpd:ignore-start */
  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const catalog = await this.discoverModels(provider)
    const selected = this.profile(provider)?.models
    return selected === undefined ? catalog : catalog.filter(model => selected.includes(model.id))
  }
  /* jscpd:ignore-end */

  /**
   * Discover advertised completion models regardless of picker selection.
   * @param provider - FI route identity.
   * @returns models with their accepted input; signed-out accounts expose no models.
   */
  async discoverModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const config = this.options()
    const grant = await this.grant(this.id(provider))
    if (grant === undefined) return []
    return (await catalogModels(grant, config)).map((model) => {
      const inputModalities = modalities(model.vision)
      return { provider, id: model.id, name: model.id, ...inputModalities && { inputModalities } }
    })
  }

  private id(provider: string): SubscriptionId {
    const id = providerIds.find(value => value === provider)
    if (!id) throw new LlmError('Unknown subscription provider', 'MODEL_NOT_FOUND')
    return id
  }

  private async prepare(provider: string, id: string, signal?: AbortSignal): Promise<PreparedSubscription> {
    const config = this.options()
    const grant = await this.grant(this.id(provider), signal)
    if (grant === undefined)
      throw new LlmError('Subscription Cloud is not signed in; sign in from Settings → Models', 'MISSING_CREDENTIAL')
    const entry = (await catalogModels(grant, config, signal)).find(model => model.id === id)
    if (entry === undefined)
      throw new LlmError('Model is not advertised by this subscription', 'MODEL_NOT_FOUND')
    const input = modalities(entry.vision)
    const reasoning = reasoningFor(provider, id) !== undefined
    return {
      config,
      grant,
      info: resolved(provider, id, config.defaultContextWindow, input),
      model: {
        provider,
        id,
        name: id,
        api: 'openai-completions',
        baseUrl: 'https://subscription.invalid/v1',
        input: input ?? ['text'],
        reasoning,
        // pi-ai offers xhigh and max only to models that map them.
        ...(reasoning ? { thinkingLevelMap: { xhigh: 'xhigh', max: 'max' } } : {}),
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: config.defaultContextWindow,
        // pi-ai requires a model capacity even when the subscription only advertises an id.
        maxTokens: config.defaultMaxTokens ?? config.defaultContextWindow,
        compat: {
          supportsStore: false,
          supportsDeveloperRole: false,
          supportsUsageInStreaming: true,
          supportsReasoningEffort: reasoning,
          maxTokensField: 'max_tokens',
        },
      },
    }
  }

  override resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    signal?.throwIfAborted()
    this.id(provider)
    // Account-specific input formats are available when preparing the request.
    return Promise.resolve(resolved(provider, model, this.options().defaultContextWindow, undefined))
  }

  // The standard adapter entry points share one account-frozen preparation path.
  /* jscpd:ignore-start */
  override async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    const prepared = await this.prepare(provider, model, signal)
    return {
      model: prepared.info,
      stream: options => this.streamPrepared(prepared, options),
      ...prepared.info.inputModalities === undefined ? {
        imageProbeScope: imageProbeScope(provider, prepared.grant.accessToken),
        streamWithImages: (options: GenerateOptions) => this.streamPrepared({
          ...prepared, model: { ...prepared.model, input: ['text', 'image'] },
        }, options),
      } : {},
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield* this.streamPrepared(await this.prepare(options.provider, options.model, options.signal), options)
  }
  /* jscpd:ignore-end */

  private async *streamPrepared(prepared: PreparedSubscription, options: GenerateOptions): AsyncIterable<StreamChunk> {
    const { config, grant, model } = prepared
    if (options.provider !== model.provider || options.model !== model.id)
      throw new LlmError('Subscription prepared model identity changed', 'MODEL_NOT_FOUND')
    // Only Kiro's thinking models accept an effort; it becomes the thinking tag in the native request.
    const effort = KIRO_EFFORTS.find(level => level === options.reasoningEffort)
    if (options.stop !== undefined || (options.reasoningEffort !== undefined && (!model.reasoning || effort === undefined)))
      throw new LlmError('Subscription reasoning effort and stop overrides are not supported', 'UNSUPPORTED_OPTION')
    const containsImage = options.messages.some(message => contentHasImage(message.content))
    if (containsImage && !model.input.includes('image') && prepared.info.inputModalities === undefined)
      throw new LlmError('Subscription model image input could not be verified', 'UNSUPPORTED_CONTENT')
    if (containsImage && !model.input.includes('image'))
      throw new LlmError(`Subscription model "${model.id}" does not accept image input`, 'UNSUPPORTED_CONTENT')
    let imageRequest: { attachments: SubscriptionAttachments; resolveImageAccess: ImageAttachmentAccessResolver } | undefined
    if (containsImage) {
      const attachments = this.images?.attachments()
      if (this.images === undefined || attachments === undefined)
        throw new LlmError('Subscription image input requires the durable attachment service', 'UNSUPPORTED_CONTENT')
      const maxImages = requestImageCount(grant.provider)
      const offloadImages = maxImages === undefined ? 0 : requiredImageOffload(options.messages, { representation: 'raw', maxImages }, () => 0)
      if (offloadImages > 0)
        throw new LlmError(
          `Subscription route accepts at most ${maxImages} request images; ${offloadImages} more oldest occurrence(s) must be offloaded.`,
          IMAGE_OFFLOAD_REQUIRED_CODE,
          { offloadImages },
        )
      imageRequest = { attachments, resolveImageAccess: this.images.access(attachments) }
    }
    const consumer = new AbortController()
    const signal = AbortSignal.any([consumer.signal, ...(options.signal === undefined ? [] : [options.signal])])
    using watchdog = idleWatchdog(signal, config.streamIdleTimeoutMs, 'LLM_STREAM_IDLE_TIMEOUT')
    try {
      const maxRequestImageBytes = requestImageBudget(grant.provider)
      const context = imageRequest === undefined
        ? toPiContext(options)
        : omitUnsupportedImages(grant.provider, await toPiContext(
          { ...options, signal: watchdog.signal },
          { ...imageRequest, ...(maxRequestImageBytes === undefined ? {} : { maxRequestImageBytes }) },
        ))
      const models = createModels()
      models.setProvider(
        createProvider({
          id: model.provider,
          name: 'Subscription Cloud',
          models: [model],
          api: openAICompletionsApi(),
          auth: {
            apiKey: {
              name: 'Subscription device',
              resolve: () => Promise.resolve({ auth: { apiKey: 'device' }, source: 'Subscription device' }),
            },
          },
        }),
      )
      const { transport, lastResponse } = observeResponses(model.api, async (input, init) => {
        const request = new Request(input, init)
        const body = z.record(z.string(), z.unknown()).parse(await request.json())
        // pi-ai can estimate just one token of room. Native encoders use the smaller of both fields.
        const maxTokens = options.maxTokens ?? config.defaultMaxTokens
        delete body.max_completion_tokens
        if (maxTokens === undefined) delete body.max_tokens
        else body.max_tokens = maxTokens
        if (grant.provider === 'cursor' || grant.provider === 'kiro') {
          // The OpenAI tool role has no error flag; the native requests carry it per result.
          const failed = new Set(options.messages.flatMap(message =>
            message.role === 'tool' && message.isError === true ? [String(message.toolCallId)] : []))
          body.messages = z.array(z.object({ role: z.string(), tool_call_id: z.string().optional() }).loose())
            .parse(body.messages).map(message => message.role === 'tool'
              ? { ...message, is_error: failed.has(String(message.tool_call_id)) } : message)
        }
        // Refuse images the upstream would reject with a readable 400; a thrown error would surface as a connection failure.
        try {
          checkRequestImages(grant.provider, body)
        } catch (error) {
          return Response.json({ error: {
            type: 'invalid_request_error',
            code: 'unsupported_media_for_provider',
            /* v8 ignore next -- the image checks throw only Error instances. */
            message: error instanceof Error ? error.message : String(error),
          } }, { status: 400 })
        }
        // The watchdog resets on progress. A fixed deadline here also aborts healthy long replies.
        const callSignal = AbortSignal.any([request.signal, watchdog.signal])
        const context = {
          body,
          request: { body },
          account: { token: grant },
          signal: callSignal,
          config: {
            timeouts: { 'messages-ms': config.requestTimeoutMs, 'stream-messages-ms': config.streamIdleTimeoutMs },
          },
        }
        return grant.provider === 'cursor'
          ? this.cursor.call(context)
          : grant.provider === 'kiro'
            ? callKiro(context)
            : grant.provider === 'copilot'
              ? callCopilot(grant, body, {
                initiator: options.messages.at(-1)?.role === 'user' ? 'user' : 'agent',
                session: options.sessionId === undefined ? undefined : String(options.sessionId),
                signal: callSignal,
              })
              : fetch('https://api.cline.bot/api/v1/chat/completions', {
                method: 'POST',
                redirect: 'error',
                signal: callSignal,
                headers: {
                  ...clineHeaders(grant.accessToken),
                  ...options.sessionId === undefined ? {} : { 'x-task-id': options.sessionId },
                },
                body: JSON.stringify(body),
              })
      })
      const events = models.streamSimple(model, context, {
        apiKey: 'device',
        signal: watchdog.signal,
        maxRetries: 0,
        timeoutMs: config.requestTimeoutMs,
        ...(effort === undefined ? {} : { reasoning: effort }),
        ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
        ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
        ...transport,
      })
      // Native adapters share the SDK iterator/deadline sequence; errors retain this adapter's identity.
      /* jscpd:ignore-start */
      const iterator = toStreamChunks(events, model.contextWindow, options.signal, model.id, undefined, lastResponse)
      try {
        while (true) {
          const next = await watchdog.next(iterator)
          if (timeoutOf(watchdog.signal, 'LLM_STREAM_IDLE_TIMEOUT') !== undefined)
            throw new LlmError('Subscription stream idle deadline exceeded', 'TIMEOUT')
          /* jscpd:ignore-end */
          if (next.done) return
          const chunk = next.value
          if (chunk.type !== 'finish' || chunk.reason.kind !== 'error') yield chunk
          else if (chunk.reason.failure.status === 401)
            yield {
              ...chunk,
              reason: {
                kind: 'error',
                failure: {
                  code: 'CREDENTIAL_REVOKED',
                  status: 401,
                  message: 'Subscription Cloud authorization expired or was revoked; sign in again',
                },
              },
            }
          else yield chunk
        }
      } finally {
        consumer.abort('Subscription stream consumer stopped')
        try {
          await iterator.return(undefined)
        } catch (_sdkTeardownError) {
          /* The aborted request owns SDK teardown. */
        }
      }
    } finally {
      consumer.abort('Subscription stream consumer stopped')
    }
  }
}
