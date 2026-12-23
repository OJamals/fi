/** Windows C# provider for the shared Computer Use application and window API. */
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { CuaConfig, installCua } from '../runtime.ts'
import type { CuaStartupCapabilities } from '../types.ts'
import { CuaConfigFields } from '../config.ts'
import { prepareNativeExecutable, nativeHostArchitecture } from './native-build.ts'
import { WindowsNativeRuntime } from './native-runtime.ts'
import { InputGapConfig } from './input-gap.ts'
import { windowsHost, prepareWsl, retainWslHelper } from './windows-host.ts'

const CAPABILITIES: CuaStartupCapabilities = {
  platform: 'windows',
  methods: [
    'getCapabilities', 'listApps', 'findApps', 'getApp', 'launchApp', 'activate', 'show', 'listWindows', 'getState',
    'listActions', 'getActionSchema', 'performAction', 'invoke', 'mouseMove', 'toggleMouse', 'click', 'setValue', 'selectText',
    'typeText', 'paste', 'pressKey', 'sendKeyEvent', 'scroll', 'drag', 'screenshot',
  ],
  appLevelAccessibility: false,
  systemInput: true,
  keyboard: ['window'],
  browser: false,
  coordinateSpace: 'screenshot-pixels',
}

/** Loader identity of the Windows provider. */
export const name = 'cua-windows'
/** Services required by shared CUA execution and managed native preparation. */
export const inject = ['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents']

/** Windows native waiting policy, alongside shared CUA resource limits. */
export interface Config extends CuaConfig {
  /** Per-action quiet interval, wait budget and input events checked before desktop dispatch. */
  inputGap: ReturnType<typeof InputGapConfig>
  /** Windows PowerShell executable used to query WSL interoperation and the Windows architecture. */
  windowsPowerShellPath: string
  /** Milliseconds between application-readiness and clipboard-release observations. */
  pollIntervalMs: number
  /** Maximum distinct UIA notifications per diff read. The Windows helper defaults to 50. */
  maxDiffNotifications?: number
  /** Maximum matches returned from a filtered UIA search. */
  maxControlMatches: number
}

/** Validate platform configuration before locating and launching the helper. */
export const Config = Schema.object({
  ...CuaConfigFields,
  inputGap: InputGapConfig,
  timeoutMs: CuaConfigFields.timeoutMs.default(60_000),
  connectTimeoutMs: CuaConfigFields.connectTimeoutMs.default(600_000),
  screenshotTimeoutMs: CuaConfigFields.screenshotTimeoutMs.default(60_000),
  axTimeoutMs: CuaConfigFields.axTimeoutMs.default(60_000),
  // Currently unused on Windows: paste does not wait for clipboard consumption.
  pasteReadTimeoutMs: CuaConfigFields.pasteReadTimeoutMs.default(60_000),
  graceMs: CuaConfigFields.graceMs.default(60_000),
  windowsPowerShellPath: Schema.string().min(1).default('powershell.exe'),
  pollIntervalMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(25),
  maxControlMatches: Schema.number().step(1).min(1).max(1000).default(20),
  maxDiffNotifications: Schema.number().step(1).min(1).max(2 ** 31 - 1),
  textEventIntervalMs: CuaConfigFields.textEventIntervalMs.default(0),
  maxRequestBytes: CuaConfigFields.maxRequestBytes.max(2 ** 31 - 1),
  maxResponseBytes: CuaConfigFields.maxResponseBytes.max(2 ** 31 - 1),
  maxClipboardBytes: CuaConfigFields.maxClipboardBytes.max(2 ** 31 - 1),
}) satisfies Schema<Record<string, unknown>, Config>

/**
 * Prepare the Windows payload and install the shared authorized operation pipeline.
 * @param ctx - Owning provider context.
 * @param config - Validated helper override, operation bounds, and application grants.
 * @param packageRoot Directory containing the provider manifest.
 * @returns Completion after preparation and reversible registrations.
 */
export async function apply(ctx: Context, config: Config, packageRoot: string): Promise<void> {
  const host = windowsHost()
  if (config.helperPath !== undefined && !isAbsolute(config.helperPath)) throw new Error('Windows CUA helperPath must be absolute')
  const controller = new AbortController()
  const prepare = async () => {
    const wsl = host === 'wsl' ? await prepareWsl({ subprocess: ctx.subprocess, signal: controller.signal,
      timeoutMs: config.timeoutMs, graceMs: config.graceMs, powershellPath: config.windowsPowerShellPath }) : undefined
    let helperPath = config.helperPath
    if (helperPath === undefined) {
      const architecture = wsl?.architecture ?? nativeHostArchitecture(process.platform, process.arch)
      helperPath = await prepareNativeExecutable({
        packageRoot, architecture,
        subprocess: ctx.subprocess, timeoutMs: config.buildTimeoutMs, graceMs: config.graceMs, signal: controller.signal,
      })
    }
    return wsl ? retainWslHelper(helperPath, wsl.cacheDirectory, controller.signal) : helperPath
  }
  const prepared = prepare()
  ctx.effect(() => async () => {
    controller.abort()
    // Activation owns preparation failures; disposal joins the same operation.
    await prepared.catch(() => {})
  }, 'cua-windows.native-preparation')
  const helperPath = await prepared
  controller.signal.throwIfAborted()
  const runtime = new WindowsNativeRuntime(ctx, config.pollIntervalMs, host === 'wsl' ? 'stdio' : 'pipe')
  installCua(ctx, config, {
    helperPath,
    createChannel: (_owner, native) => runtime.connect({ ...native, inputGap: config.inputGap,
      recentActivityWindowMs: 'off', maxDiffNotifications: config.maxDiffNotifications }),
    ...config.helperPath === undefined ? { nativeControls: true, maxControlMatches: config.maxControlMatches } : {},
    capabilities: CAPABILITIES, ocr: config.helperPath === undefined,
    disposeNative: () => runtime.dispose(), heldInputState: true,
    permissionParameters: (_method, permission) => ({ permission }),
  })
}
