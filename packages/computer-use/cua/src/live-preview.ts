/** Opt-in window frames for one visible Session. Native handles stay inside the provider. */
import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CuaActivity, CuaPreviewId } from './access-types.ts'
import type { ApplicationAccess } from './application-access.ts'
import type { NativeClient } from './native-client.ts'
import { NativeScreenshotResult } from './protocol.ts'
import type { CuaAppHandle } from './types.ts'

interface Target {
  owner: Agent
  client: NativeClient
  handle: CuaAppHandle
  window: string | undefined
  status: CuaActivity
  lifetime: AbortController
  idle: NodeJS.Timeout
}

function category(method: string): CuaActivity['action'] {
  switch (method) {
    case 'getState': case 'readControl': case 'screenshot': case 'listWindows': return 'reading'
    case 'pressKey': case 'typeText': case 'setValue': case 'paste': case 'sendKeyEvent': return 'typing'
    case 'scroll': return 'scrolling'
    case 'invoke': case 'click': case 'mouseMove': case 'drag': case 'toggleMouse': return 'pointing'
    default: return 'working'
  }
}

/** Time and pixel budgets for a single viewer. */
export interface PreviewLimits {
  previewSize: number
  previewIntervalMs: number
  previewIdleMs: number
}

/** The latest successful native operation in each session owns its preview selection. */
export class LivePreview {
  private readonly access: Pick<ApplicationAccess, 'run' | 'consentSession'>
  private readonly config: PreviewLimits
  private readonly enabled: boolean
  private readonly lifetime: AbortSignal
  private readonly targets = new Map<Agent['id'], Target>()
  private readonly listeners = new Map<Agent['id'], Set<() => void>>()
  private readonly names = new WeakMap<NativeClient, Map<CuaAppHandle, string>>()

  constructor(access: Pick<ApplicationAccess, 'run' | 'consentSession'>,
    config: PreviewLimits, enabled: boolean, lifetime: AbortSignal) {
    this.access = access
    this.config = config
    this.enabled = enabled
    this.lifetime = lifetime
    lifetime.addEventListener('abort', () => {
      for (const [session, target] of this.targets) this.clear(session, target)
    }, { once: true })
  }

  /** Keep only approved application names associated with this connection.
   * @param owner Agent selecting the application.
   * @param client Owner of the application handle.
   * @param handle Native handle after consent.
   * @param name Human-readable application name.
   */
  selected(owner: Agent, client: NativeClient, handle: CuaAppHandle, name: string): void {
    const names = this.names.get(client) ?? new Map<CuaAppHandle, string>()
    names.set(handle, name)
    this.names.set(client, names)
    const current = this.targets.get(this.access.consentSession(owner))
    if (current?.client !== client || current.handle !== handle) this.record(owner, client, handle, undefined, 'getApp')
  }

  /** Report a successful operation. No pixels are captured until a viewer explicitly selects its window.
   * @param owner Agent executing the operation.
   * @param client Connection holding the approved selection.
   * @param handle Application selected on this connection.
   * @param window Window targeted by the current request, if any.
   * @param method Native operation used for the activity label.
   */
  record(owner: Agent, client: NativeClient, handle: CuaAppHandle, window: string | undefined, method: string): void {
    const application = this.names.get(client)?.get(handle)
    if (!application || client.disposed || this.lifetime.aborted) return
    const session = this.access.consentSession(owner)
    const previous = this.targets.get(session)
    const action = category(method)
    const expires = (expired: () => Target): NodeJS.Timeout =>
      setTimeout(() => { this.clear(session, expired()) }, this.config.previewIdleMs).unref()
    if (previous?.client === client && previous.handle === handle && previous.window === window) {
      clearTimeout(previous.idle)
      previous.idle = expires(() => previous)
      if (previous.status.action === action) return
      previous.status = { ...previous.status, action }
    } else {
      if (previous) this.retire(previous)
      const preview = window && this.enabled ? randomUUID() as CuaPreviewId : null
      const target: Target = { owner, client, handle, window, status: { application, action, preview },
        idle: expires(() => target), lifetime: new AbortController() }
      this.targets.set(session, target)
    }
    this.notify(session)
  }

  private retire(target: Target): void {
    clearTimeout(target.idle)
    target.lifetime.abort()
  }

  private clear(session: Agent['id'], target: Target): void {
    this.targets.delete(session)
    this.retire(target)
    this.notify(session)
  }

  /** End a disposed agent's activity or close a root session and its delegated preview.
   * @param agent Owner whose operation lifetime ended.
   */
  end(agent: Agent): void {
    for (const [session, target] of this.targets) {
      if (session === agent.id || target.owner === agent) this.clear(session, target)
    }
  }

  private notify(session: Agent['id']): void {
    for (const wake of this.listeners.get(session) ?? []) wake()
  }

  /** Send status changes and, only for the requested live selection, freshly authorized PNGs.
   * @param session Viewed conversation.
   * @param preview Explicit user selection, or null for status only.
   * @param signal Viewer lifetime including disconnection.
   * @returns Latest activity, or null when the session has no active window.
   */
  async *watch(session: Agent['id'], preview: CuaPreviewId | null, signal: AbortSignal): AsyncIterable<CuaActivity | null> {
    const lifetime = AbortSignal.any([this.lifetime, signal])
    const listeners = this.listeners.get(session) ?? new Set<() => void>()
    this.listeners.set(session, listeners)
    let event = Promise.withResolvers<void>()
    const wake = (): void => { event.resolve() }
    listeners.add(wake)
    lifetime.addEventListener('abort', wake)
    let nextFrame = 0
    try {
      const stopped = (): boolean => lifetime.aborted
      while (!stopped()) {
        event = Promise.withResolvers<void>()
        const target = this.targets.get(session)
        const selected = target && preview && preview === target.status.preview && target.window
        if (target && selected && performance.now() >= nextFrame) {
          const active = AbortSignal.any([lifetime, target.lifetime.signal])
          try {
            const raw = await this.access.run(target.client, target.handle, active,
              approved => target.client.preview(target.handle, selected, this.config.previewSize, approved))
            if (active.aborted) continue
            if (raw !== undefined) {
              const frame = NativeScreenshotResult.parse(raw)
              if (frame.windowId !== selected || Math.max(frame.pixelHeight, frame.pixelWidth) > this.config.previewSize) {
                throw Error('Unexpected preview window or size')
              }
              yield { ...target.status, png: frame.data }
            }
          } catch {
            if (active.aborted) continue
            yield { ...target.status, unavailable: true }
            preview = null
          }
          nextFrame = performance.now() + this.config.previewIntervalMs
        } else yield target?.status ?? null
        if (lifetime.aborted) return
        const timer = selected && preview ? setTimeout(wake, Math.max(0, nextFrame - performance.now())) : undefined
        try { await event.promise } finally { clearTimeout(timer) }
      }
    } finally {
      lifetime.removeEventListener('abort', wake)
      listeners.delete(wake)
      if (!listeners.size) this.listeners.delete(session)
    }
  }
}
