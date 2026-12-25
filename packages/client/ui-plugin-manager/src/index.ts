/** Host registry-response probing for the plugin installation dialog. */

import { release } from 'node:os'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-cua'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ComputerUseRequest, ComputerUseSettings, CuaActivity, CuaPreviewId } from '@deepseek-ai/dsh-cua/access-types'
import type {} from '@deepseek-ai/dsh-plugin-compat'
import type {
  DirectoryImage, DirectorySource, IntegrationRequest, IntegrationSettings, McpConnectionView, PluginContents, PluginContentsTarget,
  PluginDirectory,
} from '@deepseek-ai/dsh-plugin-compat/types'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/cordis' {
  interface Context {
    pluginRegistryProbe: PluginRegistryProbe
  }
}

/** Registry-probe deadline and process-local cache policy. */
export interface Config {
  /** Whether the dialog can compare the public npm registries. */
  registryProbeEnabled: boolean
  /** Deadline for the parallel HTTPS probes, including response cleanup. */
  registryProbeTimeoutMs: number
  /** Lifetime of a winning registry or unavailable result. */
  registryProbeCacheTtlMs: number
}

/** Compares public registry responses on the Host; the Client owns the initial selection. */
export default class PluginRegistryProbe extends TypertRemoteService {
  static Config: z<Partial<Config>, Config> = z.object({
    registryProbeEnabled: z.boolean().default(true),
    registryProbeTimeoutMs: z.natural().min(1).max(MAX_TIMER_DELAY_MS).default(1500),
    registryProbeCacheTtlMs: z.natural().default(300000),
  })

  private readonly lifetime = new AbortController()
  private pending: Promise<string | null> | undefined
  private cached: { registry: string | null; expiresAt: number } | undefined

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'pluginRegistryProbe')
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await this.pending
    })
  }

  /**
   * Race npm and npmmirror HTTPS ping responses through the Host's fetch proxy.
   * Concurrent readers share a probe; a winner cancels and awaits the other request.
   * @returns the first registry with a successful response, or null when disabled or neither responds successfully; results are cached.
   * @throws rejects when the service has been unloaded.
   */
  @Remote
  async fastest(): Promise<string | null> {
    this.lifetime.signal.throwIfAborted()
    if (!this.config.registryProbeEnabled) return null
    if (this.cached !== undefined && this.cached.expiresAt > Date.now()) return this.cached.registry
    this.pending ??= this.probe().finally(() => { this.pending = undefined })
    return this.pending
  }

  /**
   * Read or change the user's MCP and local plugin choices on hosts with the registry enabled.
   * @param request - one explicitly submitted management action.
   * @returns a redacted snapshot, or null when this profile disables the registry.
   */
  @Remote
  async integrations(request: IntegrationRequest): Promise<IntegrationSettings | null> {
    const registry = this.ctx.get('pluginCompat')
    return registry ? registry.integrations(request) : null
  }

  /**
   * List the plugins one publisher offers.
   * @param source - Claude, Codex or fi catalog.
   * @returns ordered entries, or null when this profile disables the registry.
   */
  @Remote
  async directory(source: DirectorySource): Promise<PluginDirectory | null> {
    const registry = this.ctx.get('pluginCompat')
    return registry ? registry.directory(source) : null
  }

  /**
   * Stream images for the directory entries on screen, so the browser never contacts a publisher's host.
   * @param source - catalog that lists the entries.
   * @param names - entries on screen.
   * @param signal - lifetime of the browser's list.
   * @returns each image as the Host receives it.
   */
  @Remote({ mode: 'stream' })
  async *directoryImages(source: DirectorySource, names: readonly string[], signal: AbortSignal): AsyncIterable<DirectoryImage> {
    const registry = this.ctx.get('pluginCompat')
    if (registry) yield* registry.directoryImages(source, names, AbortSignal.any([signal, this.lifetime.signal]))
  }

  /**
   * Describe a plugin's skills, prompts, agents, MCP servers and hooks without running it.
   * @param target - installed plugin or directory entry.
   * @returns its contents, or null when this profile disables the registry.
   */
  @Remote
  async pluginContents(target: PluginContentsTarget): Promise<PluginContents | null> {
    const registry = this.ctx.get('pluginCompat')
    return registry ? registry.contents(target) : null
  }

  /**
   * Stream the current MCP connections without exposing their credentials or launch settings.
   * @param revision - the manual server list currently displayed.
   * @param signal - lifetime of the browser's status view.
   * @returns the complete live connection list on every change.
   */
  @Remote({ mode: 'stream' })
  async *watchMcp(revision: number, signal: AbortSignal): AsyncIterable<readonly McpConnectionView[]> {
    const registry = this.ctx.get('pluginCompat')
    if (registry) yield* registry.watchMcp(revision, AbortSignal.any([signal, this.lifetime.signal]))
  }

  /**
   * Report only the selected session's latest native activity. Images require the exact current selection.
   * @param sessionId Session displayed by the client.
   * @param preview Host-issued selection after the user opens a preview, otherwise null.
   * @param signal Lifetime of the visible session monitor.
   * @returns Activity and requested frames until the view or provider closes.
   */
  @Remote({ mode: 'stream' })
  async *watchComputerUse(sessionId: SessionId, preview: CuaPreviewId | null, signal: AbortSignal): AsyncIterable<CuaActivity | null> {
    const access = this.ctx.get('cuaAccess')
    if (!access) {
      yield null
      return
    }
    yield* access.watch(sessionId, preview, AbortSignal.any([signal, this.lifetime.signal]))
  }

  /**
   * Manage the active profile's native provider and its saved application decisions.
   * @param request Explicit settings action. Only a permission request can prompt the operating system.
   * @returns Current controls, or null for an unsupported host or a profile without an editable provider.
   */
  @Remote
  async computerUse(request: ComputerUseRequest): Promise<ComputerUseSettings | null> {
    if (process.platform !== 'darwin' && process.platform !== 'win32'
      && !(process.platform === 'linux' && /microsoft/i.test(release()))) return null
    const editor = this.ctx.get('configEditor')
    const entry = editor?.entries().find(item => item.options.id === 'cua' && item.options.name === '@deepseek-ai/dsh-cua')
    if (!editor || !entry) return null
    if (request.action === 'enable' || request.action === 'systemInput') {
      if (typeof request.enabled !== 'boolean') throw new Error('Invalid Computer Use setting')
      await editor.edit(entry, config => request.action === 'enable'
        ? { ...config, enabled: request.enabled }
        : { ...config, blockSystemInput: !request.enabled })
    }
    const current = editor.entries().find(item => item.options.id === 'cua')
    const config = current?.options.config as Record<string, unknown> | undefined
    const state: ComputerUseSettings = { enabled: config?.enabled === true, systemInput: config?.blockSystemInput === false }
    if (!state.enabled) return state
    const access = this.ctx.get('cuaAccess')
    if (!access) return state
    if (request.action === 'revoke') await access.revoke(request.id)
    if (request.action === 'askAgain') await access.retryApproval(request.id)
    const status = request.action === 'request'
      ? access.requestPermission(request.permission, request.locale)
      : access.systemStatus()
    const [system, apps] = await Promise.allSettled([status, access.applications()])
    if (apps.status === 'fulfilled') state.applications = apps.value
    else state.failure = String(apps.reason)
    if (system.status === 'fulfilled') {
      const value = system.value
      state.permissions = value.platform === 'darwin'
        ? { accessibility: value.accessibility, screenRecording: value.screenRecording }
        : { captureAvailable: value.captureAvailable }
    } else state.failure = String(system.reason)
    return state
  }

  private async probe(): Promise<string | null> {
    const finished = new AbortController()
    const signal = AbortSignal.any([this.lifetime.signal, finished.signal, AbortSignal.timeout(this.config.registryProbeTimeoutMs)])
    const requests = ['https://registry.npmjs.org/-/ping', 'https://registry.npmmirror.com/-/ping'].map(async endpoint => ({
      registry: new URL('/', endpoint).href,
      response: await fetch(endpoint, { signal, redirect: 'error' }),
    }))
    const successful = requests.map(async (request) => {
      const { registry, response } = await request
      if (!response.ok) throw new Error(`Registry ping returned HTTP ${response.status}`)
      return registry
    })
    let registry: string | null
    try {
      registry = await Promise.any(successful)
    } catch (_unavailableRegistries) {
      registry = null
    } finally {
      finished.abort()
      const responses = await Promise.allSettled(requests)
      await Promise.allSettled(responses.map(async (result) => {
        if (result.status === 'fulfilled') await result.value.response.body?.cancel()
      }))
    }
    if (!this.lifetime.signal.aborted) this.cached = { registry, expiresAt: Date.now() + this.config.registryProbeCacheTtlMs }
    return registry
  }
}
