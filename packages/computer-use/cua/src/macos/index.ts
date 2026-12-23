/** macOS native CUA provider using the shared application and window API. */
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { installCua, type CuaConfig } from '../runtime.ts'
import type { CuaStartupCapabilities } from '../types.ts'
import { CuaConfigFields } from '../config.ts'
import { createPermissionParameters } from './permission-guide.ts'
import { nativeHostArchitecture, prepareNativeExecutable, type SourceSigning } from './native-build.ts'
import { watchWindowActivity } from './recent-activity.ts'
import { createSharedNativeChannel } from './shared-native.ts'
import type { NativeChannelFactory } from '../native-client.ts'
import { AX_TRAVERSAL_MAX } from './ax-limits.ts'
import { InputGapConfig } from './input-gap.ts'

const CAPABILITIES: CuaStartupCapabilities = {
  platform: 'macos', systemInput: true,
  methods: [
    'activate', 'click', 'drag', 'findApps', 'getActionSchema', 'getApp', 'getCapabilities', 'getState', 'invoke', 'launchApp',
    'listActions', 'listApps', 'listWindows', 'mouseMove', 'paste', 'performAction', 'pressKey', 'screenshot', 'scroll',
    'selectText', 'sendKeyEvent', 'setValue', 'show', 'toggleMouse', 'typeText',
  ],
  appLevelAccessibility: true,
  keyboard: ['app'],
  browser: false,
  coordinateSpace: 'screenshot-pixels',
}

/** Loader plugin identity. */
export const name = 'cua-macos'
/** Services required by the shared CUA executor and the native launcher. */
export const inject = ['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents']
interface InputGap {
  /** Required idle time and recheck interval, in milliseconds. */
  quietForMs: number
  /** Maximum time to wait before dispatch, in milliseconds. */
  maxWaitMs: number
  /** Input events that restart the idle interval. */
  events: 'keyboard' | 'all'
}

/** Native preparation, source-build signing, operation bounds, and profile-local application grants. */
export interface Config extends CuaConfig {
  /** Milliseconds to watch for other input after a window use. Set to off to disable watches. */
  recentActivityWindowMs: number | 'off'
  /** Desktop input checked before dispatching each foreground action. */
  inputGap: {
    /** Before showing an application or window. */
    show: InputGap
    /** Before bringing an application to the foreground. */
    activate: InputGap
    /** Before dispatching system keyboard or pointer input. */
    useSystemInput: InputGap
  }
  /** Interval in milliseconds between permission and position checks while the native guide is open. */
  permissionPollIntervalMs: number
  /** Idle milliseconds before hiding the control indicator. Zero keeps it visible until turn cleanup. */
  controlOverlayIdleMs: number
  /** Maximum matching accessibility controls returned for a filtered observation. */
  maxControlMatches: number
  /**
   * Source-build signing: `ad-hoc` (default) binds grants to the code hash;
   * an object selects an existing certificate in an explicitly configured keychain.
   * Installed packages and `helperPath` keep their own signature.
   */
  sourceSigning: SourceSigning
}
/** Validate shared operation bounds and macOS source signing before preparing the helper. */
export const Config = Schema.object({
  ...CuaConfigFields,
  recentActivityWindowMs: Schema.union([Schema.const('off'), Schema.number().step(1).min(1).max(2 ** 31 - 1)]).default(30_000),
  inputGap: InputGapConfig,
  maxElements: CuaConfigFields.maxElements.max(AX_TRAVERSAL_MAX.maxElements).default(5000),
  maxDepth: CuaConfigFields.maxDepth.max(AX_TRAVERSAL_MAX.maxDepth).default(50),
  maxControlMatches: Schema.number().step(1).min(1).max(1000).default(20),
  controlOverlayIdleMs: Schema.number().step(1).min(0).max(2 ** 31 - 1).default(0),
  permissionPollIntervalMs: Schema.number().step(1).min(100).max(2 ** 31 - 1).default(1000),
  sourceSigning: Schema.union([
    Schema.const('ad-hoc'),
    Schema.object({
      identity: Schema.string().pattern(/^[^-\s]/).required(),
      keychain: Schema.string().pattern(/^\/.+/).required(),
    }),
  ]).default('ad-hoc'),
}) satisfies Schema<Record<string, unknown>, Config>


/**
 * Mount logged native operations with separate Agent connections to the shared helper.
 * @param ctx - Host context with computer-use, subprocess and tool services.
 * @param config - Validated native preparation and operation bounds.
 * @param packageRoot Directory containing the provider manifest.
 * @returns Completion after native preparation and tool registration.
 */
export async function apply(ctx: Context, config: Config, packageRoot: string): Promise<void> {
  // Custom executables may implement only the original protocol 1 handshake.
  const controlOverlay = config.helperPath === undefined
  const recentActivityWindowMs = config.helperPath === undefined ? config.recentActivityWindowMs : 'off'
  const createChannel: NativeChannelFactory = (owner, native) => createSharedNativeChannel(owner, native, {
    inputGap: config.inputGap, recentActivityWindowMs,
    ...(controlOverlay ? { controlOverlayIdleMs: config.controlOverlayIdleMs } : {}),
  })
  const backend = { createChannel, controlOverlay, viewport: config.helperPath === undefined, maxControlMatches: config.maxControlMatches,
    heldInputState: true,
    capabilities: CAPABILITIES, nativeControls: config.helperPath === undefined, ocr: config.helperPath === undefined,
    acceptsPidSelector: true, permissionParameters: createPermissionParameters(config.permissionPollIntervalMs) }
  let helperPath = config.helperPath
  if (helperPath !== undefined) {
    if (!isAbsolute(helperPath)) throw new Error('macOS CUA helperPath must be absolute')
  } else {
    const architecture = nativeHostArchitecture(process.platform, process.arch)
    const controller = new AbortController()
    const prepared = prepareNativeExecutable({
      packageRoot,
      architecture, sourceSigning: config.sourceSigning, subprocess: ctx.subprocess,
      timeoutMs: config.buildTimeoutMs, graceMs: config.graceMs, signal: controller.signal,
    })
    ctx.effect(() => async () => {
      controller.abort()
      // The Loader receives preparation failures through apply; disposal only awaits quiescence.
      await prepared.catch(() => {})
    }, 'cua-macos.native-preparation')
    helperPath = await prepared
    controller.signal.throwIfAborted()
  }
  installCua(ctx, config, { helperPath, ...backend,
    ...recentActivityWindowMs === 'off' ? {} : { windowActivity: watchWindowActivity(ctx, recentActivityWindowMs) } })
}
