/** Shared CUA tool execution, application consent, and object-runtime integration. */
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { tmpdir } from 'node:os'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ComputerUseProviderName } from '@deepseek-ai/dsh-computer-use/brand'
import { requestImageDimensions } from '@deepseek-ai/dsh-attachment'
import type { ImageAttachmentRef, ImageRequestTarget } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { NativeClient, NativeError, type NativeClientConfig, type NativeChannelFactory } from './native-client.ts'
import { SystemInputControl } from './system-input.ts'
import { CuaHeldInputs } from './held-inputs.ts'
import { CuaPermissionStore } from './permission-store.ts'
import { ApplicationAuthorizationResult, installCuaAccess } from './access.ts'
import type { CuaSystemPermission } from './access-types.ts'
import type { CuaAppHandle, CuaOperation, CuaStartupCapabilities } from './types.ts'
import { AppResult, DecodedScreenshotResult, Request, SystemInputRequest, ScreenshotResult } from './protocol.ts'
import { CuaConfigFields, type CuaScreenshotTargetConfig } from './config.ts'
import { CuaCoordinates } from './coordinates.ts'
import { observeNativeWindows } from './native-observation.ts'
import { ToolArgsError, type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-computer-use'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { brandString } from '@deepseek-ai/dsh-brand'


/** Native executable and per-operation resource bounds. */
export interface CuaConfig {
  /** Override the profile preference. Without either setting, explicit system input is blocked. */
  blockSystemInput?: boolean | undefined
  /**
   * Fixed request-image target for screenshots. Omission resolves the target from the Agent's model
   * route and refuses capture when that route declares no image input.
   */
  screenshotTarget?: CuaScreenshotTargetConfig | undefined
  /** Absolute executable inside the signed macOS helper .app; omission prepares the package-owned application. */
  helperPath?: string
  /** Maximum time in milliseconds for native component preparation. */
  buildTimeoutMs: number
  /** Deadline for one native operation, including capture and AX traversal. */
  timeoutMs: number
  /** Maximum time to connect to or start the shared native helper. */
  connectTimeoutMs: number
  /** Screenshot deadline including time queued behind other native operations. */
  screenshotTimeoutMs: number
  /** Deadline for each individual Accessibility system call. */
  axTimeoutMs: number
  /** Maximum bytes retained for one helper response frame. */
  maxResponseBytes: number
  /** Maximum matches when a search query is provided. */
  maxAppMatches: number
  /** Provider-specific clipboard byte limit for paste. */
  maxClipboardBytes: number
  /** Provider-specific paste wait budget in milliseconds. */
  pasteReadTimeoutMs: number
  /** Maximum UTF-8 bytes admitted for one helper request frame. */
  maxRequestBytes: number
  /** Duration in milliseconds of one same-window drag. */
  dragDurationMs: number
  /** Maximum explicitly requested mouse-button hold in milliseconds; zero allows immediate release only. */
  maxClickHoldMs: number
  /** Number of movement segments dispatched during a drag. */
  dragSteps: number
  /** Delay in milliseconds after each Unicode key-down or key-up event. */
  textEventIntervalMs: number
  /** Native connection cleanup, socket-write and launcher termination budget in milliseconds. */
  graceMs: number
  /** Default node limit when an accessibility read omits maxElements. */
  maxElements: number
  /** Default depth limit when an accessibility read omits maxDepth. */
  maxDepth: number
}

/** Validate shared configuration for native providers. */
export const CuaConfig = Schema.object(CuaConfigFields) satisfies Schema<Record<string, unknown>, CuaConfig>


function executionAgent(execution: Readonly<ToolExecution>): Agent {
  if (!execution.agent) throw new Error('dsh-cua requires an agent-owned execution')
  return execution.agent
}

/**
 * Describe one request issue for the model. A union that no accepted form matches lists each form's own
 * issues, so the model learns which field to add or remove, such as a missing `params.y`.
 * @param issue - one issue from parsing the request.
 * @param base - path of the value the issue belongs to.
 * @returns a single-line violation naming the field and the reason.
 */
function requestViolation(issue: z.core.$ZodIssue, base: readonly PropertyKey[] = []): string {
  const path = [...base, ...issue.path]
  const field = path.length > 0 ? path.map(String).join('.') : 'arguments'
  if (issue.code !== 'invalid_union' || issue.errors.length === 0) return `${field}: ${issue.message}`
  const forms = issue.errors.map(form => `(${form.map(nested => requestViolation(nested, path)).join('; ')})`)
  return `${field}: matches none of the accepted forms: ${forms.join(' or ')}`
}

/** Parse the tool request; refinements the parameter schema cannot express fail as argument errors. */
function parseRequest<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args)
  if (!parsed.success) throw new ToolArgsError(parsed.error.issues.map(issue => requestViolation(issue)))
  return parsed.data
}

function callerCancelled(error: NativeError): Error {
  const cancelled = new Error(error.message, { cause: error })
  cancelled.name = 'AbortError'
  return cancelled
}

const observations = ['windows', 'state', 'changes'] as const
const observedCall = z.object({ method: z.string(), params: z.unknown(), observe: z.enum(observations) }).strict()
type Observation = typeof observations[number]
const observedActions = new Set(['show', 'invoke', 'performAction', 'click', 'mouseMove', 'drag', 'scroll',
  'setValue', 'selectText', 'typeText', 'paste', 'pressKey'])

/** Validate both halves before the first effect. Observations never change the native request schema. */
function parseCall(schema: z.ZodType<CuaOperation>, args: unknown): { request: CuaOperation; observe?: Observation } {
  if (!args || typeof args !== 'object' || !('observe' in args)) return { request: parseRequest(schema, args) }
  const { observe, ...operation } = parseRequest(observedCall, args)
  const request = parseRequest(schema, operation)
  if (request.method === 'getApp' && observe === 'windows') return { request, observe }
  if (request.method === 'screenshot' && observe === 'changes') return { request, observe }
  if (observe !== 'windows' && observedActions.has(request.method) && 'windowId' in request.params
    && request.params.windowId !== undefined) return { request, observe }
  throw new ToolArgsError(['observe requires getApp with windows, screenshot with changes or a window action with state or changes'])
}

interface CuaExecution extends ToolExecution {
  agent: Agent
  nativeClient: NativeClient
  coordinates: CuaCoordinates
  observe?: Observation | undefined
}

const nativeDiscoveryRows = z.array(z.record(z.string(), z.json()))
/** The reply of `activate` or `show`, with the window that the provider brought to the foreground or restored. */
const ReportedWindow = z.object({ windowId: z.string().min(1).nullish() }).catchall(z.json())
type ScreenshotValue = z.infer<typeof ScreenshotResult> & { attachment: { [K in keyof ImageAttachmentRef]: ImageAttachmentRef[K] } }

/** Native values stay available to programs; only metadata and the stored image enter model content. */
function renderResult(args: unknown, value: JsonValue): ContentBlock[] {
  if ((args as CuaOperation).method !== 'screenshot' || !value || typeof value !== 'object' || !('attachment' in value)) {
    return [{ type: 'text', text: JSON.stringify(value) }]
  }
  const { data: _data, mimeType: _mimeType, attachment, ...metadata } = value as ScreenshotValue
  return [{ type: 'text', text: JSON.stringify(metadata) }, { type: 'image', attachment }]
}

/** Resolve the attachment store and the request-image target before requesting a screenshot. */
async function screenshotStore(ctx: Context, execution: Readonly<CuaExecution>,
  configured: CuaScreenshotTargetConfig | undefined, configMaxBytes: number) {
  const attachments = ctx.get('attachments')
  if (!attachments) throw new Error('CUA screenshots require an attachment store')
  const agent = execution.agent
  const routed = agent.session.requestHeader()?.config
  const provider = routed?.provider ?? agent.options.provider
  const model = routed?.model ?? agent.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) {
    throw new Error('CUA screenshot model route could not be resolved')
  }
  const info = await llm.resolveModelInfo(provider, model, execution.signal)
  execution.signal.throwIfAborted()
  if (!info.inputModalities?.includes('image')) {
    throw new NativeError('MODEL_DOES_NOT_SUPPORT_IMAGES', `CUA screenshots require model "${model}" to declare image input`)
  }
  const pricing = llm.imageRequestPricing(provider, model)
  return { attachments, provider, model, target: (image: ImageAttachmentRef): ImageRequestTarget => {
    const route = pricing?.target?.(image)
    if (!configured && route) return route
    if (!configured) return { width: image.width, height: image.height, maxBytes: configMaxBytes }
    const edge = configured.longEdge
    return {
      ...requestImageDimensions(image.width, image.height, Infinity,
        Math.min(route?.width ?? edge, edge), Math.min(route?.height ?? edge, edge)),
      maxBytes: Math.min(route?.maxBytes ?? configured.maxBytes, configured.maxBytes),
    }
  } }
}

/** Prepared platform executable, transport, platform-specific instructions and startup capabilities. */
export interface CuaBackend {
  helperPath: string
  createChannel: NativeChannelFactory
  /**
   * Stop the provider's shared transport after every Agent and permission connection has closed.
   * @returns Transport shutdown completion.
   */
  disposeNative?(): Promise<void>
  capabilities: CuaStartupCapabilities
  /** Preserve discovery PIDs when getApp accepts a decimal PID as an exact process selector. */
  acceptsPidSelector?: boolean
  /** Opt in to connection-scoped getHeldInputs and releaseHeldInputs; omission preserves the provider's existing protocol. */
  heldInputState?: boolean
  /**
   * Build native permission parameters for the selected action and Client language.
   * @param method Native permission action.
   * @param permission System privilege selected by the user.
   * @param locale Current Client language.
   * @returns Parameters accepted by the provider's native implementation.
   */
  permissionParameters: (method: 'requestPermission' | 'openPermissionSettings', permission: CuaSystemPermission, locale: string) => Record<string, JsonValue>
}

/**
 * Install authorized CUA calls and Agent-owned native connections, and native permission management.
 * @param ctx - Provider context with computer-use, subprocess, tools, prompt, and Agent services.
 * @param config - Validated resource limits and input policy.
 * @param backend - Platform-owned executable, connection factory, and instructions.
 * @returns The native connection configuration, for provider-owned connections beyond the Agent's.
 */
export function installCua(ctx: Context, config: CuaConfig, backend: CuaBackend): NativeClientConfig {
  const { helperPath } = backend
  const native: NativeClientConfig = {
    helperPath, cwd: process.cwd(), timeoutMs: config.timeoutMs, axTimeoutMs: config.axTimeoutMs,
    connectTimeoutMs: config.connectTimeoutMs, screenshotTimeoutMs: config.screenshotTimeoutMs,
    maxRequestBytes: config.maxRequestBytes, maxResponseBytes: config.maxResponseBytes, graceMs: config.graceMs,
    textEventIntervalMs: config.textEventIntervalMs, maxClickHoldMs: config.maxClickHoldMs,
  }
  const access = installCuaAccess(ctx, {
    native, createChannel: backend.createChannel,
    permissionParameters: backend.permissionParameters,
    store: new CuaPermissionStore(ctx, config.timeoutMs),
  })
  ctx.effect(function* () {
    yield ctx.computerUse.register(brandString<ComputerUseProviderName>('dsh-cua'))
    yield async () => {
      try { await access.dispose() } finally {
        try { await backend.disposeNative?.() }
        catch (error) { ctx.logger.error(new AggregateError([error], 'dsh-cua helper cleanup failed')) }
      }
    }
    const systemInput = backend.capabilities.systemInput === true && config.blockSystemInput === false
    yield installCuaRuntime(ctx, config, backend, native, access, systemInput)
  }, 'dsh-cua.provider')
  return native
}

function installCuaRuntime(ctx: Context, config: CuaConfig, backend: CuaBackend, native: NativeClientConfig,
  access: ReturnType<typeof installCuaAccess>, systemInput: boolean): () => void | Promise<void> {
  const heldInputs = backend.heldInputState ? new CuaHeldInputs(ctx) : undefined
  const systemInputControl = systemInput ? new SystemInputControl(ctx) : undefined
  const requestSchema = systemInput ? SystemInputRequest : Request
  const clients = new Map<Agent, Pick<CuaExecution, 'nativeClient' | 'coordinates'>>()
  const lifetime = new AbortController()
  const pending = new Map<Promise<unknown>, Agent>()
  const ownerCleanups = new Map<Agent, {
    close: () => Promise<void>
    release: () => Promise<void>
    signal: AbortSignal
  }>()
  const closedOwners = new WeakSet<Agent>()
  function retire(agent: Agent, client: NativeClient): void {
    if (clients.get(agent)?.nativeClient !== client) return
    clients.delete(agent)
    access.forget(agent)
  }
  function ownerFor(agent: Agent) {
    if (closedOwners.has(agent) || ctx.agents.get(agent.id) !== agent) throw new Error('dsh-cua agent has been disposed')
    const existing = ownerCleanups.get(agent)
    if (existing) return existing
    const controller = new AbortController()
    let closing: Promise<void> | undefined
    const close = (): Promise<void> => {
      closedOwners.add(agent)
      controller.abort()
      return closing ??= Promise.resolve().then(async () => {
        try {
          await clients.get(agent)?.nativeClient.dispose()
        } finally {
          await Promise.allSettled([...pending].filter(([, owner]) => owner === agent).map(([task]) => task))
          clients.delete(agent)
          access.forget(agent)
          ownerCleanups.delete(agent)
        }
      })
    }
    const release = agent.ctx.effect(() => close, 'dsh-cua.agent')
    const owner = { close, release, signal: controller.signal }
    ownerCleanups.set(agent, owner)
    return owner
  }
  return ctx.effect(function* () {
    if (heldInputs) yield* heldInputs.install()
    yield async () => {
      lifetime.abort()
      await Promise.allSettled(pending.keys())
      const owners = [...ownerCleanups.values()]
      const results = await Promise.allSettled(owners.map(owner => owner.close()))
      const releases = await Promise.allSettled(owners.map(owner => owner.release()))
      const errors: unknown[] = []
      for (const result of [...results, ...releases]) if (result.status === 'rejected') errors.push(result.reason)
      if (errors.length > 0) ctx.logger.error(new AggregateError(errors, 'dsh-cua helper cleanup failed'))
    }
    /** Announce one operation and submit it to the native client; listener failures are only logged. */
    const submit = async (execution: Readonly<CuaExecution>, method: CuaOperation['method'],
      nativeParams: Record<string, JsonValue>, signal: AbortSignal): Promise<JsonValue> => {
      signal.throwIfAborted()
      const client = execution.nativeClient
      const result = await client.request(method, nativeParams, signal, execution.callId)
      if (method !== 'activate') return result
      const reply = ReportedWindow.safeParse(result)
      if (!reply.success) return result
      const { windowId: _windowId, ...action } = reply.data
      return action
    }
    const callNative = async (request: CuaOperation, execution: Readonly<CuaExecution>, useSystemInput?: boolean) => {
      const { method, params: parsedParams } = request
      const params = execution.coordinates.parameters(request)
      const agent = execution.agent
      const signal = execution.signal
      signal.throwIfAborted()
      const client = execution.nativeClient
      // Earlier helpers accept an explicit false only for mouseMove.
      if (method !== 'mouseMove' && !useSystemInput) delete params.useSystemInput
      else if (useSystemInput !== undefined) params.useSystemInput = useSystemInput
      if (heldInputs && (method === 'sendKeyEvent' || method === 'toggleMouse') && params.direction === 'down') {
        const owner = await heldInputs.ready(agent)
        owner.track(client)
      }
      const nativeParams = method === 'findApps'
        ? { ...params, maxAppMatches: config.maxAppMatches }
        : method === 'paste'
          ? { ...params, maxClipboardBytes: config.maxClipboardBytes, pasteReadTimeoutMs: config.pasteReadTimeoutMs,
            maxElements: config.maxElements, maxDepth: config.maxDepth }
          : method === 'getState'
            ? { maxElements: config.maxElements, maxDepth: config.maxDepth, ...params }
            : method === 'drag' ? { ...params, durationMs: config.dragDurationMs, steps: config.dragSteps }
              : params
      const requestNative = () => submit(execution, method, nativeParams, signal)
      if (method === 'screenshot') {
        const { attachments, target, provider, model } = await screenshotStore(
          ctx, execution, config.screenshotTarget, config.maxResponseBytes)
        const reply = await requestNative()
        const screenshot = DecodedScreenshotResult.parse(reply)
        if (screenshot.windowId !== parsedParams.windowId) throw new NativeError('NATIVE_PROTOCOL', 'Native screenshot belongs to another window')
        signal.throwIfAborted()
        const appHandle = parsedParams.appHandle as CuaAppHandle
        const { windowId, bounds, pixelWidth, pixelHeight, coordinateSpace } = screenshot
        const digest = createHash('sha256').update(JSON.stringify([provider, model, bounds, pixelWidth, pixelHeight, coordinateSpace]))
          .update(screenshot.data).digest('hex')
        if (execution.observe === 'changes') {
          const previous = execution.coordinates.unchanged(appHandle, windowId, digest)
          if (previous) return { unchanged: true, windowId, bounds, pixelWidth: previous.width, pixelHeight: previous.height,
            coordinateSpace: 'screenshot-pixels' }
        }
        const stage = async <T>(name: string, operation: () => Promise<T>): Promise<T> => {
          try { return await operation() } catch (error) {
            signal.throwIfAborted()
            const code = attachments.isAttachmentError(error) ? error.code : 'SCREENSHOT_IMAGE_FAILED'
            const summary = error instanceof Error ? error.message.slice(0, 300) : 'Image processing failed'
            const cause = error instanceof Error && error.cause instanceof Error ? ` Cause: ${error.cause.message.slice(0, 300)}` : ''
            throw new NativeError(code, `Screenshot ${name} failed for window ${screenshot.windowId} `
              + `(${screenshot.pixelWidth}x${screenshot.pixelHeight}, ${screenshot.data.length} encoded bytes): `
              + `${summary}${cause} No screenshot was delivered; capture fresh state before using image coordinates.`, { cause: error })
          }
        }
        const refs = await stage('image admission', () => attachments.saveImages([{ data: screenshot.data, mediaType: screenshot.mimeType }]))
        signal.throwIfAborted()
        let attachment = refs[0] as ImageAttachmentRef
        const original = attachment.originalDimensions ?? attachment
        if (original.width !== screenshot.pixelWidth || original.height !== screenshot.pixelHeight) {
          throw new NativeError('NATIVE_PROTOCOL', 'Native screenshot dimensions disagree with its decoded image')
        }
        const image = await stage('model image preparation', () => attachments.readImageRequest(attachment, target(attachment), signal))
        signal.throwIfAborted()
        if (image.width !== attachment.width || image.height !== attachment.height) {
          attachment = await stage('image storage', () => attachments.saveImage({ data: image.data, mediaType: image.mediaType }))
          signal.throwIfAborted()
        }
        execution.coordinates.screenshot(appHandle, windowId, bounds, image, digest)
        return { ...screenshot, mimeType: image.mediaType, data: Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength).toString('base64'),
          pixelWidth: image.width, pixelHeight: image.height, coordinateSpace: 'screenshot-pixels', attachment }
      }
      const result = method === 'paste'
        ? await withFileLock(join(tmpdir(), 'dsh-cua-system-clipboard'), requestNative, { waitMs: config.timeoutMs, signal })
        : await requestNative()
      if (method === 'getApp') {
        const prepared = AppResult.parse(result)
        // Protocol 1 helpers can return an explicit session-only restriction.
        const { authorization: { persistable: legacyPersistable, ...identity } } = z.object({
          authorization: ApplicationAuthorizationResult.extend({ persistable: z.boolean().optional() }),
        }).parse(result)
        await access.select(agent, client, prepared.appHandle, identity, signal, legacyPersistable)
        signal.throwIfAborted()
        const selected = prepared.running
          ? prepared
          : AppResult.parse(await access.run(client, prepared.appHandle, signal,
            signal => submit(execution, 'launchApp', { appHandle: prepared.appHandle }, signal)))
        if (selected.appHandle !== prepared.appHandle) throw new NativeError('NATIVE_PROTOCOL', 'Launched application has another handle')
        return selected
      }
      signal.throwIfAborted()
      if ((method === 'listApps' || method === 'findApps') && !backend.acceptsPidSelector) {
        return nativeDiscoveryRows.parse(result).map(({ pid: _pid, ...record }) => record)
      }
      if (method === 'getCapabilities') {
        const runtime = z.record(z.string(), z.json()).parse(result)
        const capabilities = backend.capabilities
        return {
          ...runtime,
          platform: capabilities.platform, systemInput,
          methods: [...capabilities.methods],
          appLevelAccessibility: capabilities.appLevelAccessibility,
          keyboard: [...capabilities.keyboard],
          browser: capabilities.browser,
          coordinateSpace: capabilities.coordinateSpace,
        }
      }
      if (request.method === 'getState' || request.method === 'listWindows') {
        const observation = observeNativeWindows(request, result, execution.coordinates)
        return observation
      }
      return result
    }
    const tool: ToolDefinition = {
      name: 'cua',
      description: 'Inspect desktop access, select an application and window, read accessibility state, capture screenshots or dispatch input. Use appHandle from getApp; verify actions by reading fresh state.',
      parameters: {
        type: 'object', required: ['method', 'params'], additionalProperties: false,
        properties: {
          method: { type: 'string', enum: [...backend.capabilities.methods] },
          observe: {
            type: 'string', enum: [...observations],
            description: 'getApp: windows lists approved windows. For a single window action with windowId, state returns a fresh accessibility tree and changes requests its diff. Excludes held input. screenshot with changes omits identical images.',
          },
          params: {
            type: 'object', additionalProperties: true,
            description: [
              'Use {} for getCapabilities and listApps, {query} for findApps, {selector} for getApp and {action} for getActionSchema.',
              'Otherwise pass appHandle. Add windowId for window actions. getState accepts details, includeMenus, showDiff, maxElements and maxDepth.',
              'Element actions take snapshotId and elementId. performAction adds action and optional argument. setValue adds value.',
              'selectText, typeText and paste take text. pressKey takes key and optional modifiers. sendKeyEvent takes key and direction (down/up).',
              'click and mouseMove take an element or x,y. click accepts clickCount and holdMs. toggleMouse takes mouseButton and direction.',
              'scroll takes x,y,deltaLinesX,deltaLinesY. drag takes fromX,fromY,toX,toY. Use relative:true for coordinates in thousandths (0–999).',
              systemInput ? 'Only pointer and key actions accept useSystemInput.' : '',
            ].filter(Boolean).join(' '),
          },
        },
      },
      output: { schema: {}, render: renderResult },
      async execute(args, execution) {
        const { request, observe } = parseCall(requestSchema, args)
        const agent = executionAgent(execution)
        execution.signal.throwIfAborted()
        lifetime.signal.throwIfAborted()
        const owner = ownerFor(agent)
        const inputOwner = await heldInputs?.ready(agent)
        const signal = AbortSignal.any([
          execution.signal, lifetime.signal, owner.signal, ...inputOwner ? [inputOwner.controller.signal] : [],
        ])
        signal.throwIfAborted()
        const operation = (async () => {
          const previous = clients.get(agent)?.nativeClient
          if (previous?.disposed) {
            try { await previous.dispose() } catch (error) {
              retire(agent, previous)
              throw error
            }
            if (!('appHandle' in request.params)) retire(agent, previous)
          }
          signal.throwIfAborted()
          let connection = clients.get(agent)
          if ('appHandle' in request.params && !connection) {
            throw new NativeError('APP_ACCESS_REQUIRED', 'Select the application with getApp before reading or controlling it')
          }
          if (!connection) {
            connection = {
              nativeClient: new NativeClient(ctx, native, backend.createChannel, (message) => { ctx.logger.debug(message) }),
              coordinates: new CuaCoordinates(),
            }
            clients.set(agent, connection)
          }
          const { nativeClient, coordinates } = connection
          const followsPress = !!heldInputs && request.method === 'toggleMouse' && request.params.direction === 'up'
          const route = followsPress
            ? undefined : systemInputControl?.resolve(agent, 'useSystemInput' in request.params && request.params.useSystemInput === true)
          if (route?.prepare) coordinates.parameters(request)
          const dispatch = async (signal: AbortSignal) => {
            const scoped = { ...execution, agent, signal, nativeClient, coordinates, observe }
            const result = await callNative(request, scoped, route?.useSystemInput)
            signal.throwIfAborted()
            if (!observe || request.method === 'screenshot') return result
            try {
              if (request.method === 'getApp') {
                const { appHandle } = AppResult.parse(result)
                const observation = await access.run(nativeClient, appHandle, signal,
                  approved => callNative({ method: 'listWindows', params: { appHandle } }, { ...scoped, signal: approved }))
                return { result, observation }
              }
              if ('windowId' in request.params && request.params.windowId !== undefined) {
                const { appHandle, windowId } = request.params
                const observation = await callNative({ method: 'getState', params: { appHandle, windowId, showDiff: observe === 'changes' } }, scoped)
                return { result, observation }
              }
              return result
            } catch (error) {
              signal.throwIfAborted()
              // Reporting the entire operation as failed here could cause duplicate user input.
              return { result, observationError: error instanceof NativeError ? error.code : 'OBSERVATION_FAILED' }
            }
          }
          const result = 'appHandle' in request.params
            ? access.run(nativeClient, request.params.appHandle as CuaAppHandle, signal, dispatch, route?.prepare)
            : dispatch(signal)
          return result.finally(() => {
            if (nativeClient.cleanupSettled) retire(agent, nativeClient)
          })
        })()
        pending.set(operation, agent)
        try {
          return await operation
        } catch (error) {
          if (execution.signal.aborted && error instanceof NativeError && error.code === 'NATIVE_CANCELLED') throw callerCancelled(error)
          throw error
        } finally {
          pending.delete(operation)
        }
      },
    }
    yield ctx.tools.register(tool)
    yield ctx.systemPrompt.section({
      name: 'computer-use:cua', order: ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
      text: ({ scope }) => ctx.tools.get('cua', scope) === undefined ? '' : [
        'Use cua with {method, params, observe?}. Check getCapabilities once. Use findApps then getApp with observe:"windows". Respect denials. Never bypass consent.',
        'Prefer getState with showDiff:true and fresh element ids. Use observe:"changes" on window actions and repeat screenshots. On observationError, read fresh state without repeating input. Use only fresh coordinates.',
        'In Chrome with fi Tabs, use New fi tab (default Cmd+Shift+Y on Mac, Ctrl+Shift+Y elsewhere) or Next fi tab (Alt+Shift+Y) in this window. You may use existing tabs. Leave their groups unchanged unless asked.',
        'Avoid changing focus unless needed. Release every held key or mouse button before ending the turn. Do not retry input after an ambiguous result.',
        systemInput ? 'Only request useSystemInput when app-directed input cannot complete the task. It may move the user’s pointer or send real keystrokes.' : '',
      ].filter(Boolean).join(' '),
    })
  }, 'dsh-cua.runtime')
}
