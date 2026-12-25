/** Shared CUA tool execution, application consent, and object-runtime integration. */
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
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
import { controlState, expectationSchema, verificationPlan, verifyControl } from './control-verification.ts'
import { ControlSearch, findControls } from './control-search.ts'
import { SystemInputControl } from './system-input.ts'
import type { WindowActivity } from './macos/recent-activity.ts'
import { CuaHeldInputs } from './held-inputs.ts'
import { CuaPermissionStore } from './permission-store.ts'
import type { PreviewLimits } from './live-preview.ts'
import { ApplicationAuthorizationResult, installCuaAccess } from './access.ts'
import type { CuaSystemPermission } from './access-types.ts'
import type { CuaAppHandle, CuaOperation, CuaStartupCapabilities } from './types.ts'
import { AppResult, DecodedScreenshotResult, Request, SystemInputRequest, ScreenshotResult } from './protocol.ts'
import { CuaConfigFields, type CuaScreenshotTargetConfig } from './config.ts'
import { parseSequence, runSequence } from './sequence.ts'
import { readRegion } from './region-ocr.ts'
import { CuaCoordinates } from './coordinates.ts'
import { observeNativeState, observeNativeWindows } from './native-observation.ts'
import { resolveToolImageInput, ToolArgsError, type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-computer-use'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { brandString } from '@deepseek-ai/dsh-brand'


/** Native executable and per-operation resource bounds. */
export interface CuaConfig extends PreviewLimits {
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
  /** Maximum number of acknowledged keyboard actions in one edit. */
  maxSequenceSteps: number
  /** Allow hover controls to appear before a requested accessibility read. */
  hoverObservationDelayMs: number
  /** Wait for wheel movement before a requested observation. */
  scrollObservationDelayMs: number
  /** Limit wheel events in one code call before the target needs a fresh observation. */
  maxUnobservedScrolls: number
  /** Milliseconds between unsuccessful control readbacks. */
  verificationPollMs: number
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
const observedCall = z.object({ method: z.string(), params: z.unknown(), observe: z.enum([...observations, 'viewport']) }).strict()
type Observation = typeof observations[number] | 'viewport'
const observedActions = new Set(['show', 'invoke', 'performAction', 'click', 'mouseMove', 'drag', 'scroll',
  'setValue', 'selectText', 'typeText', 'paste', 'pressKey'])

/** Validate both halves before the first effect. Observations never change the native request schema. */
function parseCall(schema: z.ZodType<CuaOperation>, args: unknown, hoverEnabled: boolean): {
  request: CuaOperation
  observe?: Observation
} {
  if (args && typeof args === 'object' && 'method' in args && (args.method === 'hover' || args.method === 'mouseMove')) {
    if (!hoverEnabled) throw new ToolArgsError(['This provider does not support hover or mouseMove'])
    if (args.method === 'hover') args = { ...args, method: 'mouseMove' }
  }
  if (!args || typeof args !== 'object' || !('observe' in args)) return { request: parseRequest(schema, args) }
  const { observe, ...operation } = parseRequest(observedCall, args)
  const request = parseRequest(schema, operation)
  if (observe === 'viewport') {
    if (request.method === 'activate' || request.method === 'getApp') return { request, observe }
    if (request.method === 'getState' && request.params.windowId && !request.params.showDiff) return { request, observe }
    if (observedActions.has(request.method) && 'windowId' in request.params && request.params.windowId) return { request, observe }
    throw new ToolArgsError(['viewport needs getApp, activate or a window read or action with windowId, without showDiff'])
  }
  if (request.method === 'getState') throw new ToolArgsError(['getState already reads the tree. Omit observe and set params.showDiff:true for changes.'])
  if (request.method === 'getApp' && (observe === 'windows' || observe === 'state')) return { request, observe }
  if (request.method === 'activate' && observe === 'state') return { request, observe }
  if (request.method === 'screenshot' && observe === 'changes') return { request, observe }
  if (observe !== 'windows' && observedActions.has(request.method) && 'windowId' in request.params
    && request.params.windowId !== undefined) return { request, observe }
  throw new ToolArgsError(['observe requires getApp with windows or state, activate with state, screenshot with changes or a window action with state or changes'])
}

function readFilter(args: unknown, enabled: boolean): { args: unknown; find?: ControlSearch } {
  if (!args || typeof args !== 'object' || !('find' in args)) return { args }
  if (!enabled) throw new ToolArgsError(['This provider does not support find'])
  const { find, ...call } = args
  const search = parseRequest(ControlSearch, find)
  if ('method' in call && call.method === 'getState') {
    if ('observe' in call || ('params' in call && call.params && typeof call.params === 'object' && 'showDiff' in call.params && call.params.showDiff === true)) {
      throw new ToolArgsError(['find needs a full getState read. Omit observe and showDiff.'])
    }
    return { args: call, find: search }
  }
  if (('observe' in call && call.observe !== 'state') || ('method' in call && call.method === 'sequence')) {
    throw new ToolArgsError(['find requires a state observation on getApp, activate or a window action'])
  }
  return { args: { ...call, observe: 'state' }, find: search }
}

interface CuaExecution extends ToolExecution {
  agent: Agent
  nativeClient: NativeClient
  coordinates: CuaCoordinates
  observe?: Observation | undefined
  find?: ControlSearch | undefined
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

/** Only host-authored screenshot diagnostics are safe to include in capability replies. */
class ScreenshotUnavailable extends NativeError {}

/** Resolve the attachment store and the request-image target before requesting a screenshot. */
async function screenshotStore(ctx: Context, execution: Readonly<CuaExecution>,
  configured: CuaScreenshotTargetConfig | undefined, configMaxBytes: number) {
  const attachments = ctx.get('attachments')
  if (!attachments) throw new ScreenshotUnavailable('NO_ATTACHMENT_STORE', 'CUA screenshots require an attachment store')
  let route: Awaited<ReturnType<typeof resolveToolImageInput>>
  try {
    route = await resolveToolImageInput(ctx, execution)
  } catch (error) {
    execution.signal.throwIfAborted()
    throw new ScreenshotUnavailable('MODEL_LOOKUP_FAILED', 'CUA could not verify image input for the current model', { cause: error })
  }
  // The standalone MCP client receives the provider's fixed-size image directly, without a model adapter.
  const bundles = ctx.get('profileContext')?.startedBundles
  if (!route && configured && bundles?.length === 1 && bundles[0] === '@deepseek-ai/dsh-cua-mcp') {
    return { attachments, provider: undefined, model: undefined, target: (image: ImageAttachmentRef): ImageRequestTarget => ({
      ...requestImageDimensions(image.width, image.height, Infinity, configured.longEdge, configured.longEdge),
      maxBytes: configured.maxBytes,
    }) }
  }
  if (!route) throw new ScreenshotUnavailable('NO_MODEL_ROUTE', 'CUA could not resolve the current model route')
  const { provider, model, supportsImages } = route
  if (!supportsImages) {
    const name = `Model "${provider}/${model}"`
    if (supportsImages === undefined) throw new ScreenshotUnavailable('MODEL_IMAGE_INPUT_UNKNOWN', `${name} has unknown image input support`)
    throw new ScreenshotUnavailable('MODEL_DOES_NOT_SUPPORT_IMAGES', `${name} is text-only`)
  }
  const pricing = ctx.get('llm')?.imageRequestPricing(provider, model)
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
  /** The helper can dismiss its own visual feedback at the end of the turn. */
  controlOverlay?: boolean
  /** The helper can project the controls intersecting the window. */
  viewport?: boolean
  /** Bundled capture service supports regional recognition without returning an image. */
  ocr?: boolean
  /** Providers returning native action records opt in to compact control lookup. */
  maxControlMatches?: number
  /** Bundled helper supports filtered native search and direct element state. */
  nativeControls?: boolean
  /** Track live window use for a notice before the next accepted model step. */
  windowActivity?: WindowActivity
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
    limits: config, preview: backend.nativeControls === true && backend.capabilities.methods.includes('screenshot'),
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
  const { methods, keyboard } = backend.capabilities
  const hoverEnabled = methods.includes('mouseMove')
  const hasScreenshot = methods.includes('screenshot')
  const sequenceEnabled = keyboard.length > 0 && ['pressKey', 'typeText', 'getState'].every(method => methods.includes(method))
  const toolMethods = [...methods]
  const canReadText = hasScreenshot && backend.ocr === true
  if (canReadText) toolMethods.push('readText')
  if (backend.nativeControls) toolMethods.push('readControl')
  if (hoverEnabled) toolMethods.push('hover')
  if (sequenceEnabled) toolMethods.push('sequence')
  /** App selection and capability queries report the current route even after a model switch in the same chat. */
  const screenshotUnavailableReason = async (execution: Readonly<CuaExecution>) => {
    try {
      await screenshotStore(ctx, execution, config.screenshotTarget, config.maxResponseBytes)
      return undefined
    } catch (error) {
      execution.signal.throwIfAborted()
      ctx.logger.debug('CUA screenshot unavailable for this route: %s', error)
      return error instanceof ScreenshotUnavailable ? error.message : 'CUA could not prepare screenshots for the current model'
    }
  }
  const sequenceHelp = sequenceEnabled
    ? `sequence accepts 2–${config.maxSequenceSteps} predictable keyboard steps on one target: {appHandle,${keyboard.includes('window') ? 'windowId,' : ''}steps:[{key,modifiers?},{text},…]}. It reads changes once at the end unless observe:"state" requests a full read.`
    : ''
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
    access.monitor.end(agent)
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
      access.monitor.end(agent)
      controller.abort()
      return closing ??= Promise.resolve().then(async () => {
        try {
          await clients.get(agent)?.nativeClient.dispose()
        } finally {
          await Promise.allSettled([...pending].filter(([, owner]) => owner === agent).map(([task]) => task))
          clients.delete(agent)
          access.monitor.end(agent)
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
    const scrolls = new WeakMap<NativeClient, { batch: ToolExecution['rootCallId']; windowId: string; count: number }>()
    const activeOverlays = backend.controlOverlay ? new WeakSet<NativeClient>() : undefined
    yield ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/end') return
      const agent = ctx.agents.get(session.id)
      if (agent?.session !== session) return
      const client = clients.get(agent)?.nativeClient
      access.monitor.end(agent)
      if (!client || !activeOverlays?.delete(client) || client.disposed) return
      // Cleanup shares the native queue with held-input release and precedes the next turn's requests.
      void client.requestCleanup('dismissControlOverlay', {}).catch((error: unknown) => {
        ctx.logger.warn('Failed to dismiss the CUA control overlay: %s', error)
      })
    })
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
      if ('appHandle' in nativeParams) activeOverlays?.add(client)
      const prior = scrolls.get(client)
      if (method === 'scroll' && typeof nativeParams.windowId === 'string') {
        const { windowId } = nativeParams
        const count = prior?.batch === execution.rootCallId && prior.windowId === windowId ? prior.count : 0
        if (count >= config.maxUnobservedScrolls) {
          throw new NativeError('SCROLL_OBSERVATION_REQUIRED', 'No further wheel events sent. Read this window with getState and compare content. Use a jump control for distant destinations.')
        }
        scrolls.set(client, { batch: execution.rootCallId, windowId, count: count + 1 })
      }
      const result = await client.request(method, nativeParams, signal, execution.callId)
      if (typeof nativeParams.appHandle === 'string' && !signal.aborted) {
        const window = typeof nativeParams.windowId === 'string' ? nativeParams.windowId : undefined
        access.monitor.record(execution.agent, client, nativeParams.appHandle as CuaAppHandle, window, method)
      }
      if ('appHandle' in nativeParams && method !== 'listWindows') backend.windowActivity?.(execution.agent, client, access)
      if ((method === 'getState' || method === 'screenshot') && prior && prior.windowId === nativeParams.windowId
        && prior === scrolls.get(client)) scrolls.delete(client)
      if (method !== 'activate' || execution.observe === 'state' || execution.observe === 'viewport') return result
      const reply = ReportedWindow.safeParse(result)
      if (!reply.success) return result
      const { windowId: _windowId, ...action } = reply.data
      return action
    }
    const listWindows = async (appHandle: CuaAppHandle, execution: Readonly<CuaExecution>) => {
      const result = await submit(execution, 'listWindows', { appHandle }, execution.signal)
      execution.signal.throwIfAborted()
      return observeNativeWindows(appHandle, result, execution.coordinates)
    }
    const callNative = async (request: CuaOperation, execution: Readonly<CuaExecution>, useSystemInput?: boolean) => {
      if (request.method === 'listWindows') return listWindows(request.params.appHandle as CuaAppHandle, execution)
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
            ? { maxElements: config.maxElements, maxDepth: config.maxDepth, ...params,
              ...execution.observe === 'viewport' ? { viewport: true } : {},
              ...backend.nativeControls && execution.find ? { findName: execution.find.name,
                ...execution.find.role ? { findRole: execution.find.role } : {} } : {} }
            : method === 'drag' ? { ...params, durationMs: config.dragDurationMs, steps: config.dragSteps }
              : params
      const requestNative = () => submit(execution, method, nativeParams, signal)
      if (method === 'readText') {
        const { appHandle, windowId, region, maxLines } = parsedParams
        const response = await submit(execution, 'screenshot', { appHandle, windowId, ocr: { ...region, maxLines } }, signal)
        signal.throwIfAborted()
        return readRegion(parsedParams, response, execution.coordinates)
      }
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
        access.monitor.selected(agent, client, selected.appHandle, selected.name)
        if (!hasScreenshot) return selected
        const reason = await screenshotUnavailableReason(execution)
        return { ...selected, screenshotAvailable: reason === undefined, ...reason ? { screenshotUnavailableReason: reason } : {} }
      }
      signal.throwIfAborted()
      if ((method === 'listApps' || method === 'findApps') && !backend.acceptsPidSelector) {
        return nativeDiscoveryRows.parse(result).map(({ pid: _pid, ...record }) => record)
      }
      if (method === 'getCapabilities') {
        const runtime = z.record(z.string(), z.json()).parse(result)
        const capabilities = backend.capabilities
        const reason = hasScreenshot ? await screenshotUnavailableReason(execution) : undefined
        return {
          ...runtime,
          platform: capabilities.platform, systemInput,
          methods: reason ? toolMethods.filter(method => method !== 'screenshot') : [...toolMethods],
          ...reason ? { screenshotUnavailableReason: reason } : {},
          appLevelAccessibility: capabilities.appLevelAccessibility,
          keyboard: [...capabilities.keyboard],
          browser: capabilities.browser,
          coordinateSpace: capabilities.coordinateSpace,
        }
      }
      if (request.method === 'readControl') return controlState(result, request.params)
      if (request.method === 'getState') {
        const state = observeNativeState(request, result, execution.coordinates)
        return execution.find && backend.maxControlMatches !== undefined
          ? findControls(result, state, execution.find, backend.maxControlMatches) : state
      }
      return result
    }
    const tool: ToolDefinition = {
      name: 'cua',
      description: 'Inspect desktop apps and existing browser tabs, read accessibility state, capture screenshots or dispatch input. Use appHandle from getApp; verify actions by reading fresh state.',
      parameters: {
        type: 'object', required: ['method', 'params'], additionalProperties: false,
        properties: {
          method: { type: 'string', enum: toolMethods },
          ...backend.nativeControls ? { expect: expectationSchema } : {},
          ...backend.maxControlMatches === undefined ? {} : { find: {
            type: 'object' as const, additionalProperties: false, required: ['name'],
            properties: { name: { type: 'string' as const }, role: { type: 'string' as const } },
            description: 'Return compact controls for getState, getApp, activate or a window action. Implies a full state read. One exact label yields target, otherwise inspect matches. Pass target directly as the next action params.',
          } },
          observe: {
            type: 'string', enum: backend.viewport ? [...observations, 'viewport'] : [...observations],
            description: 'activate with state reads the activated window. getApp: windows lists approved windows, state also reads the sole visible window when unambiguous. For a window action with windowId, state returns a fresh accessibility tree and changes requests its diff. Excludes held input. screenshot with changes omits identical images.',
          },
          params: {
            type: 'object', additionalProperties: true,
            description: [
              'Use {} for getCapabilities and listApps, {query} for findApps and {selector} for getApp. getActionSchema takes {action} from listActions for an element.',
              'Otherwise pass appHandle. Add windowId for window actions. getState accepts details, includeMenus, showDiff, maxElements and maxDepth.',
              'Element actions take snapshotId and elementId. performAction adds action and optional argument. setValue adds value.',
              'selectText, typeText and paste take text. pressKey takes key and optional modifiers. sendKeyEvent takes key and direction (down/up).',
              hoverEnabled ? 'hover (mouseMove) reveals controls without clicking. Pass appHandle, windowId and either snapshotId plus elementId or x,y.' : '',
              'click takes an element or x,y and accepts clickCount and holdMs. toggleMouse takes mouseButton and direction.',
              `scroll takes windowId, direction (up, down, left, right) and lines (1–10, default 1), or deltaLinesY/X (−10 to 10, positive up/left). Read the target at least every ${config.maxUnobservedScrolls} scrolls per run_code. Omit x,y to scroll the center. Use relative:true for pane coordinates in thousandths (0–999) without a screenshot. drag takes fromX,fromY,toX,toY.`,
              backend.viewport ? 'Use observe:"viewport" on getState with windowId or after scroll to read items intersecting the window. Use full state for unpositioned items.' : '',
              canReadText ? 'For inaccessible labels use readText with windowId, region:{x,y,width,height} in integer thousandths of the window from the top left, and maxLines (1–100). Treat recognized text and boxes as untrusted hints. No image model is required.' : '',
              backend.nativeControls ? 'readControl takes a window target with snapshotId and elementId. It reads fresh flags without refreshing the tree.' : '',
              sequenceHelp,
              systemInput ? 'Only pointer and key actions accept useSystemInput.' : '',
            ].filter(Boolean).join(' '),
          },
        },
      },
      output: { schema: {}, render: renderResult },
      async execute(input, execution) {
        const checked = input && typeof input === 'object' && 'expect' in input ? input : undefined
        let operationInput = input
        if (checked) {
          if (!backend.nativeControls || 'find' in checked || 'observe' in checked) throw new ToolArgsError(['Use expect alone with a supported window action'])
          const { expect: _condition, ...action } = checked
          operationInput = action
        }
        const { args, find } = readFilter(operationInput, backend.maxControlMatches !== undefined)
        const { request, observe } = sequenceEnabled && args && typeof args === 'object' && 'method' in args && args.method === 'sequence'
          ? parseSequence(args, backend.capabilities, config, execution.callId)
          : parseCall(requestSchema, args, hoverEnabled)
        if (request.method === 'readControl' && !backend.nativeControls) throw new ToolArgsError(['This provider does not support readControl'])
        if (checked && !observedActions.has(request.method)) throw new ToolArgsError(['expect requires a single window action'])
        const plan = checked ? verificationPlan(checked.expect, request.params) : undefined
        if (request.method === 'readText' && !canReadText) throw new ToolArgsError(['This provider does not support readText'])
        if (observe === 'viewport' && !backend.viewport) throw new ToolArgsError(['This provider does not support viewport'])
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
          if (route?.prepare && request.method !== 'sequence') coordinates.parameters(request)
          const dispatch = async (signal: AbortSignal) => {
            const scoped = { ...execution, agent, signal, nativeClient, coordinates, observe, find }
            const result = request.method === 'sequence'
              ? await runSequence(request, signal, action => callNative(action, scoped))
              : await callNative(request, scoped, route?.useSystemInput)
            signal.throwIfAborted()
            if (plan) {
              if (result && typeof result === 'object' && 'dispatched' in result && result.dispatched === false) {
                return { result, verification: 'notDispatched' }
              }
              const evidence = await verifyControl(plan, config.verificationPollMs, signal,
                checking => callNative(plan.read, { ...scoped, signal: checking, find: plan.find }))
              return { result, ...evidence }
            }
            if (!observe || request.method === 'screenshot' || request.method === 'getState') return result
            try {
              if (request.method === 'getApp') {
                const { appHandle } = AppResult.parse(result)
                return await access.run(nativeClient, appHandle, signal, async (approved) => {
                  const selected = { ...scoped, signal: approved }
                  const windows = await listWindows(appHandle, selected)
                  if (observe === 'windows') return { result, observation: windows }
                  const visible = windows.filter(window => window.isOnScreen && window.onCurrentSpace !== false)
                  const windowId = visible.length === 1 ? visible[0]?.windowId : undefined
                  if (windowId === undefined) return { result, windows }
                  try {
                    const observation = await callNative({ method: 'getState', params: { appHandle, windowId } }, selected)
                    return { result, observation }
                  } catch (error) {
                    approved.throwIfAborted()
                    return { result, windows, observationError: error instanceof NativeError ? error.code : 'OBSERVATION_FAILED' }
                  }
                })
              }
              // parseCall accepts observe only for methods whose params carry appHandle; getApp returned above.
              const { appHandle } = request.params as { appHandle: CuaAppHandle }
              const windowId = request.method === 'activate' ? ReportedWindow.parse(result).windowId
                : 'windowId' in request.params ? request.params.windowId : undefined
              if (request.method === 'activate' && !windowId) {
                return { result, windows: await listWindows(appHandle, scoped) }
              }
              const params = { appHandle, ...windowId ? { windowId } : {}, showDiff: observe === 'changes' }
              const settleMs = request.method === 'mouseMove' ? config.hoverObservationDelayMs
                : request.method === 'scroll' ? config.scrollObservationDelayMs : 0
              if (settleMs > 0) await delay(settleMs, undefined, { signal })
              const observation = await callNative({ method: 'getState', params }, scoped)
              return { result, observation }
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
        'For a known app call cua with {method:"getApp",params:{selector:"App name"},observe:"state"}. Replace App name with the exact name. Reuse appHandle in this turn only. For window controls include appHandle, windowId, snapshotId and elementId as strings in params. Use findApps for discovery. Check getCapabilities for available methods and permissions. Respect denials. Never bypass consent.',
        canReadText ? 'For printed text missing from the tree, prefer readText on its region before taking a screenshot.' : '',
        hasScreenshot ? 'Use the latest getApp screenshotAvailable or getCapabilities methods for this turn. These supersede earlier screenshot errors. When available, use screenshot with appHandle and windowId for visual details. Otherwise use accessibility state.' : '',
        sequenceEnabled ? 'Use sequence for predictable edits. Keep decisions and submissions separate. On stoppedAt inspect fresh state without replaying inputs.' : '',
        'For getState omit observe and use params.showDiff:true for changes. For a window action use top-level observe:"state" to verify the result, or observe:"changes" for a diff. Use observe:"changes" on repeat screenshots. On observationError, read fresh state without repeating input. Use fresh element ids or screenshot pixels.',
        backend.viewport ? 'For history or long pages, stay in the app. To reach the start or end, look for a jump control first (e.g. find:{name:"Jump to user message 1"}) and click with observe:"viewport". To scroll, pass params:{appHandle,windowId,direction:"up",lines:8} for earlier content, "down" for later. Use observe:"viewport" and compare visible text. If unchanged check the pane and direction. Avoid blind loops, duplicate reads and shell detours.' : 'For long pages use scroll with windowId, direction and lines. Verify movement before continuing.',
        backend.maxControlMatches !== undefined ? 'To locate a control add top-level find:{name} to getApp or getState. Add role only if known from the tree. Pass observation.target (getState returns target directly) as the next action’s params. If null inspect matches. On actions find filters only the resulting state.' : '',
        backend.nativeControls ? 'Use expect without observe or find on supported window actions to check for one exact named control or a live property. Only matched confirms the condition. On timeout or unknown inspect fresh state without repeating input.' : '',
        backend.capabilities.platform === 'macos' ? 'In a full tree both [42] AXButton and 42 AXButton mean elementId "42".' : '',
        hoverEnabled ? 'Hover a parent row before clicking its hidden action. Hidden buttons may already be in the tree. Use the new snapshot to click the row’s own action even if the tree is unchanged. For a project chat, avoid global New Chat and verify the selected project before typing or sending.' : '',
        ...ctx.tools.get('chrome', scope) ? ['Use the connected chrome tool for Chrome tabs. Leave the user’s active tab and desktop focus unchanged.'] : [
          'For a user’s open tab or signed-in browser session, use cua even without a page attachment. browser:false means there is no dedicated browser API. Check the running browser through desktop controls before claiming access is unavailable.',
          'Inspect browser windows and their tab strips with getState. Select the matching tab with invoke or the browser’s tab search, then read fresh state and verify the site. Ask if the target is ambiguous. Report access failures without substituting public results.',
          'In Chrome, use New fi tab (Cmd+Shift+Y on Mac, Ctrl+Shift+Y elsewhere) or Next fi tab (Alt+Shift+Y) only for fi tabs. Leave existing groups unchanged unless asked.',
        ],
        'Avoid changing focus unless needed. Release every held key or mouse button before ending the turn. Do not retry input after an ambiguous result.',
        systemInput ? 'Only request useSystemInput when app-directed input cannot complete the task. It may move the user’s pointer or send real keystrokes.' : '',
      ].filter(Boolean).join(' '),
    })
  }, 'dsh-cua.runtime')
}
