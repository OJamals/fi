/** Native permission actions and saved application decisions available to the settings page. */
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { LivePreview, type PreviewLimits } from './live-preview.ts'
import type { CuaActivity, CuaPreviewId } from './access-types.ts'
import { ApplicationAccess, type AccessOptions } from './application-access.ts'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { z } from 'zod'
import { ApplicationIcon } from './protocol.ts'
import { NativeClient, type NativeClientConfig, type NativeChannelFactory } from './native-client.ts'
import type { CuaApplicationId, CuaApplicationState, CuaSystemPermission, CuaSystemPermissionState } from './access-types.ts'
export { ApplicationAuthorizationResult } from './application-access.ts'

interface ControlOptions extends AccessOptions {
  limits: PreviewLimits
  preview: boolean
  native: NativeClientConfig
  createChannel: NativeChannelFactory
  permissionParameters: (method: 'requestPermission' | 'openPermissionSettings', permission: CuaSystemPermission, locale: string) => Record<string, JsonValue>
}
type Control = (method: string, params: Record<string, JsonValue>) => Promise<JsonValue>
const permissionProcess = z.object({ path: z.string().optional(), name: z.string().optional() })
const macPermissionProcess = permissionProcess.extend({ pid: z.number().int().positive() })
const systemPermissions = z.discriminatedUnion('platform', [z.object({
  platform: z.literal('darwin'), accessibility: z.boolean(), screenRecording: z.boolean(),
  helper: macPermissionProcess, parent: macPermissionProcess,
  launchApplication: z.object({ name: z.string().min(1), path: z.string().min(1), icon: ApplicationIcon.optional() }).optional(),
}), z.object({
  platform: z.literal('windows'), sessionLocked: z.boolean().nullable(), captureAvailable: z.boolean(),
  elevated: z.boolean(), helper: permissionProcess,
})])

/** Browser controls for provider-owned native permission and application decisions. */
export class CuaAccess extends Service {
  private readonly policy: ApplicationAccess
  private readonly control: Control
  private readonly permissionParameters: ControlOptions['permissionParameters']
  private readonly monitor: LivePreview

  constructor(ctx: Context, policy: ApplicationAccess, control: Control,
    permissionParameters: ControlOptions['permissionParameters'], monitor: LivePreview) {
    super(ctx, 'cuaAccess')
    this.policy = policy
    this.control = control
    this.permissionParameters = permissionParameters
    this.monitor = monitor
  }

  /**
   * Observe the current session without sharing handles or adding images to agent history.
   * @param session Viewed session.
   * @param selection Window selection issued by the live monitor, or null for status only.
   * @param signal Viewer lifetime.
   * @returns Session activity and any requested preview.
   */
  watch(session: Agent['id'], selection: CuaPreviewId | null, signal: AbortSignal): AsyncIterable<CuaActivity | null> {
    return this.monitor.watch(session, selection, signal)
  }

  /** List saved decisions independently of current OS permissions.
   * @returns Current grants, refusals, and durable-storage availability.
   */
  applications(): Promise<CuaApplicationState> { return this.policy.status() }

  /**
   * Inspect system privileges independently of application decisions and icons.
   * @returns Platform-tagged access observations and native process metadata.
   */
  async systemStatus(): Promise<CuaSystemPermissionState> {
    return systemPermissions.parse(await this.control('permissionStatus', {}))
  }

  /**
   * Request the selected system privilege through the native provider.
   * @param permission macOS privilege to request.
   * @param locale Current Client language for provider-owned permission UI.
   * @returns Current permission observations; requesting does not establish consent.
   */
  async requestPermission(permission: CuaSystemPermission, locale: string): Promise<CuaSystemPermissionState> {
    return systemPermissions.parse(await this.control('requestPermission',
      this.permissionParameters('requestPermission', permission, locale)))
  }

  /**
   * Remove saved always-allow consent so future sessions ask again without interrupting active sessions.
   * @param id Application identity displayed on the permission page.
   * @returns Completion after the saved decision is removed.
   */
  revoke(id: CuaApplicationId): Promise<void> { return this.policy.revoke(id) }

  /**
   * Remove saved always-deny decisions and legacy session refusals so future selections ask again without interrupting active sessions.
   * @param id Refused application displayed on the permission page.
   * @returns Completion after clearing saved denials; no permission is granted and no action is replayed.
   */
  async retryApproval(id: CuaApplicationId): Promise<void> { await this.policy.retryApproval(id) }
}

/**
 * Install human-facing controls while keeping executor capabilities private to the provider.
 * @param ctx Provider context that owns decisions and operation lifetimes.
 * @param options Native transport and profile persistence.
 * @returns Consent selection, guarded dispatch, and task cleanup capabilities.
 */
export function installCuaAccess(ctx: Context, options: ControlOptions): Pick<ApplicationAccess, 'select' | 'run' | 'forget' | 'dispose'> & { monitor: LivePreview } {
  const policy = new ApplicationAccess(ctx, options)
  const lifetime = new AbortController()
  let client: NativeClient | undefined
  let tail: Promise<unknown> = Promise.resolve()
  const control: Control = (method, params) => {
    lifetime.signal.throwIfAborted()
    const perform = async () => {
      lifetime.signal.throwIfAborted()
      if (client?.disposed) {
        const previous = client
        try { await previous.dispose() } finally { client = undefined }
      }
      lifetime.signal.throwIfAborted()
      if (!client || client.disposed) client = new NativeClient(ctx, options.native, options.createChannel)
      const current = client
      return current.request(method, params, lifetime.signal).finally(() => {
        if (current.cleanupSettled) client = undefined
      })
    }
    const operation = tail.then(perform, perform)
    tail = operation
    return operation
  }
  const dispose = ctx.effect(() => async () => {
    lifetime.abort()
    await Promise.allSettled([policy.dispose(), tail])
    await client?.dispose()
  }, 'cua-access.dispose')
  const monitor = new LivePreview(policy, options.limits, options.preview, lifetime.signal)
  new CuaAccess(ctx, policy, control, options.permissionParameters, monitor)
  return { monitor, select: policy.select.bind(policy), run: policy.run.bind(policy),
    forget: policy.forget.bind(policy), dispose }
}
