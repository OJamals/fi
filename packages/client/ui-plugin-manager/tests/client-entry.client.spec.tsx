// @vitest-environment jsdom
/** Browser entry: the Host requests behind each contributed card and section, and the MCP status stream. */
import { Context, Service } from '@deepseek-ai/cordis'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots'
import { TestRemote, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import * as settings from '@deepseek-ai/dsh-client-ui-settings/client'
import type { McpConnectionView } from '@deepseek-ai/dsh-plugin-compat/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { activityFace } from '../src/client/ComputerActivity.tsx'
import type { ComputerUseProps } from '../src/client/ComputerUseCard.tsx'
import type { IntegrationProps } from '../src/client/IntegrationCard.tsx'
import { apply, inject } from '../src/client/index.ts'
import type { createMcpMonitor } from '../src/client/mcp-monitor.ts'

usePinnedBrowserLanguages('en-US')
beforeEach(() => { localStorage.clear() })

type Result<T> = { ok: true; value: T } | { ok: false; error: { message: string } }
const ok = <T,>(value: T): Result<T> => ({ ok: true, value })
const refused: Result<never> = { ok: false, error: { message: 'host refused' } }
type Monitor = ReturnType<typeof createMcpMonitor>

async function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  class LocaleHolder extends Service {
    constructor(serviceCtx: Context) { super(serviceCtx, 'localeHolder') }
  }
  new LocaleHolder(ctx)
  const probe = {
    fastest: vi.fn(async () => ok(null)),
    integrations: vi.fn(async (): Promise<Result<object | null>> => ok(null)),
    computerUse: vi.fn(async (): Promise<Result<object | null>> => ok(null)),
    watchMcp: vi.fn(),
    watchComputerUse: vi.fn(),
  }
  const profileMcp = vi.fn(async (): Promise<Result<object>> => ok({ servers: [] }))
  const frames: PromiseWithResolvers<readonly McpConnectionView[]>[] = []
  const accept = vi.fn()
  const dispose = vi.fn()
  const $stream = vi.fn((options: { open: (signal: AbortSignal) => void }) => {
    options.open(new AbortController().signal)
    const next = Promise.withResolvers<readonly McpConnectionView[]>()
    frames.push(next)
    return {
      async *[Symbol.asyncIterator]() { yield { value: await next.promise, accept } },
      dispose,
    }
  })
  new TestRemote(ctx, {
    settings: { describe: vi.fn(async () => ok({ writable: true, hasDocument: true, namespaces: [] })) },
    pluginInventory: { list: vi.fn(async () => ok({ entries: [], managementAvailable: true })) },
    pluginRegistryProbe: probe,
    pluginManager: { profileMcp },
    $stream,
  })
  const panelInfo = createSnapshotStore<PanelInfo>({ activePanelId: null })
  ctx.provide('layout', { panelInfo, selectPanel: vi.fn(), beginNavigation: () => new AbortController().signal,
    toggleSidebar: vi.fn(), openRightbar: vi.fn(), closeRightbar: vi.fn() })
  await ctx.plugin(settings).await()
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({
    name: 'root',
    children: {
      'main': { kind: 'keyed', scope: 'root' },
      'settings.section': { kind: 'list', scope: 'root' },
      'conversation.input.dock': { kind: 'list', scope: 'session' },
    },
  } as never, () => null)
  await ctx.plugin({ inject: [...inject], apply }).await()
  const face = (name: 'plugins.item' | 'settings.section' | 'conversation.input.dock', id: string, arg?: SessionId): object => {
    const entry = slots.entries(name).find(item => item.options.id === id)
    if (!entry?.inject) throw new Error(`Missing ${name} ${id}`)
    return (entry.inject as (sessionId?: SessionId) => object)(arg)
  }
  return { ctx, slots, probe, profileMcp, $stream, frames, accept, dispose, face }
}

describe('contributed cards and sections', () => {
  it('lists the Computer Use and repository cards and the hook and MCP sections in order', async () => {
    const b = await bench()
    const labels = (name: 'plugins.item' | 'settings.section') => b.slots.entries(name)
      .map(({ options }) => [options.id, resolveSlotLabel(options.label)])
    expect(labels('plugins.item')).toEqual([['repositories', 'Plugin repositories'], ['computerUse', 'Computer Use']])
    expect(labels('settings.section')).toEqual([['hooks', 'Hooks'], ['mcp', 'MCP servers']])
  })

  it.each([
    ['plugins.item', 'repositories'], ['settings.section', 'hooks'], ['settings.section', 'mcp'],
  ] as const)('sends registry actions from %s %s and surfaces a Host refusal', async (name, id) => {
    const b = await bench()
    const { request } = b.face(name, id) as IntegrationProps
    b.probe.integrations.mockResolvedValueOnce(ok({ revision: 4 }))
    expect(await request({ action: 'list' })).toEqual({ revision: 4 })
    expect(b.probe.integrations).toHaveBeenLastCalledWith({ action: 'list' })
    b.probe.integrations.mockResolvedValueOnce(refused)
    await expect(request({ action: 'list' })).rejects.toThrow('host refused')
  })

  it('sends Computer Use actions in the current language and surfaces a Host refusal', async () => {
    const b = await bench()
    const { request, language } = b.face('plugins.item', 'computerUse') as ComputerUseProps
    expect(language()).toBe('en')
    expect(await request({ action: 'status' })).toBeNull()
    expect(b.probe.computerUse).toHaveBeenLastCalledWith({ action: 'status' })
    b.probe.computerUse.mockResolvedValueOnce(refused)
    await expect(request({ action: 'status' })).rejects.toThrow('host refused')
  })

  it('watches Computer Use for the session that owns the dock', async () => {
    const b = await bench()
    const session = 'session-1' as SessionId
    const { watch } = b.face('conversation.input.dock', 'computer-use.activity', session) as ReturnType<typeof activityFace>
    const stop = watch(null, vi.fn())
    expect(b.probe.watchComputerUse).toHaveBeenCalledExactlyOnceWith(session, null, expect.any(AbortSignal))
    stop()
    expect(b.dispose).toHaveBeenCalledOnce()
  })

  it('reads and changes profile MCP servers and surfaces a Host refusal', async () => {
    const b = await bench()
    const { profileMcp } = b.face('settings.section', 'mcp') as Monitor
    expect(await profileMcp()).toEqual({ servers: [] })
    expect(b.profileMcp).toHaveBeenLastCalledWith(undefined)
    b.profileMcp.mockResolvedValueOnce(refused)
    await expect(profileMcp({ key: 'k' as never, action: 'remove' })).rejects.toThrow('host refused')
    expect(b.profileMcp).toHaveBeenLastCalledWith({ key: 'k', action: 'remove' })
  })

  it.each(['frame', 'error'] as const)('ignores a late status %s after the MCP page closed', async (late) => {
    const b = await bench()
    const monitor = b.face('plugins.item', 'repositories') as Monitor
    const stop = monitor.watchMcp(7)
    expect(b.probe.watchMcp).toHaveBeenCalledExactlyOnceWith(7, expect.any(AbortSignal))
    stop()
    const pending = b.frames[0]
    if (late === 'frame') pending?.resolve([])
    else pending?.reject(new Error('carrier closed'))
    await pending?.promise.catch(() => {})
    // Let the monitor's reader settle before checking that nothing changed.
    await new Promise((resolve) => { setImmediate(resolve) })
    expect(b.accept).not.toHaveBeenCalled()
    expect(monitor.hooks.mcpInventory.getSnapshot()).toEqual({ revision: 7, rows: [], status: 'loading' })
    expect(b.dispose).toHaveBeenCalledOnce()
  })
})
