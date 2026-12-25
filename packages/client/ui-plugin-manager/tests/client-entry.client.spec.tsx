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
import type { PluginEntryId } from '@deepseek-ai/dsh-plugin-manager/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { activityFace } from '../src/client/ComputerActivity.tsx'
import type { ComponentsFace } from '../src/client/Components.tsx'
import type { ComputerUseProps } from '../src/client/ComputerUseCard.tsx'
import type { DirectoryProps, IntegrationProps } from '../src/client/IntegrationCard.tsx'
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
    directory: vi.fn(async (): Promise<Result<object | null>> => ok(null)),
    pluginContents: vi.fn(async (): Promise<Result<object | null>> => ok(null)),
    directoryImages: vi.fn(async function* () { yield { name: 'notes', image: 'data:image/png;base64,AA==' } }),
    watchMcp: vi.fn(),
    watchComputerUse: vi.fn(),
  }
  const profileMcp = vi.fn(async (): Promise<Result<object>> => ok({ servers: [] }))
  const listComponents = vi.fn(async (): Promise<Result<object[]>> => ok([]))
  const setComponentEnabled = vi.fn(async (): Promise<Result<undefined>> => ok(undefined))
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
    pluginManager: {
      profileMcp, listComponents, setComponentEnabled,
      registries: vi.fn(async () => ok({ registry: null, fallbackRegistries: [], resolved: null })),
    },
    $stream,
  })
  const panelInfo = createSnapshotStore<PanelInfo>({ activePanelId: null })
  const selectPanel = vi.fn()
  ctx.provide('layout', { panelInfo, selectPanel, beginNavigation: () => new AbortController().signal,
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
  const face = (name: 'plugins.item' | 'plugins.detail.section' | 'settings.section' | 'conversation.input.dock', id: string, arg?: SessionId): object => {
    const entry = slots.entries(name).find(item => item.options.id === id)
    if (!entry?.inject) throw new Error(`Missing ${name} ${id}`)
    return (entry.inject as (sessionId?: SessionId) => object)(arg)
  }
  return { ctx, slots, selectPanel, probe, listComponents, setComponentEnabled, profileMcp, $stream, frames, accept, dispose, face }
}

describe('contributed cards and sections', () => {
  it('lists the Computer Use and repository cards and the hook and MCP sections in order', async () => {
    const b = await bench()
    const labels = (name: 'plugins.item' | 'settings.section') => b.slots.entries(name)
      .map(({ options }) => [options.id, resolveSlotLabel(options.label)])
    expect(labels('plugins.item')).toEqual([['repositories', 'Plugin directory'], ['computerUse', 'Computer Use']])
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

  it('reads the plugin directory from the Host and surfaces a refusal', async () => {
    const b = await bench()
    const { directory } = b.face('plugins.item', 'repositories') as DirectoryProps
    b.probe.directory.mockResolvedValueOnce(ok({ entries: [] }))
    expect(await directory.list('codex')).toEqual({ entries: [] })
    expect(b.probe.directory).toHaveBeenLastCalledWith('codex')
    b.probe.directory.mockResolvedValueOnce(refused)
    await expect(directory.list('codex')).rejects.toThrow('host refused')
    const target = { kind: 'directory', source: 'claude', name: 'notes' } as const
    expect(await directory.contents(target)).toBeNull()
    expect(b.probe.pluginContents).toHaveBeenLastCalledWith(target)
    b.probe.pluginContents.mockResolvedValueOnce(refused)
    await expect(directory.contents(target)).rejects.toThrow('host refused')
    const receive = vi.fn()
    const { signal } = new AbortController()
    await directory.images('claude', ['notes'], receive, signal)
    expect(b.probe.directoryImages).toHaveBeenCalledExactlyOnceWith('claude', ['notes'], signal)
    expect(receive).toHaveBeenCalledExactlyOnceWith({ name: 'notes', image: 'data:image/png;base64,AA==' })
    expect(directory.language()).toBe('en')
  })

  it('opens the npm install dialog and installed package pages from the directory', async () => {
    const b = await bench()
    const { directory } = b.face('plugins.item', 'repositories') as DirectoryProps
    const main = b.slots.entries('main').find(item => item.options.key === 'plugins')
    if (!main?.inject) throw new Error('Missing the Plugins page')
    type Manager = { getSnapshot: () => { install: { open: boolean; spec: string } } }
    const { hooks } = (main.inject as () => { hooks: { pluginManager: Manager } })()
    directory.installPackage('dsh-notes')
    expect(hooks.pluginManager.getSnapshot()).toMatchObject({ install: { open: true, spec: 'dsh-notes' } })
    directory.openPackage('dsh-notes')
    expect(b.selectPanel).toHaveBeenCalledOnce()
  })

  it('lists and switches the components of an open plugin page and surfaces a Host refusal', async () => {
    const b = await bench()
    const { list, setEnabled } = b.face('plugins.detail.section', 'components') as ComponentsFace
    const entry = 'include:notes' as PluginEntryId
    const component = { entry, kind: 'tool', name: 'search' } as const
    expect(await list([entry])).toEqual([])
    expect(b.listComponents).toHaveBeenLastCalledWith([entry])
    await setEnabled(component, false)
    expect(b.setComponentEnabled).toHaveBeenLastCalledWith(component, false)
    b.listComponents.mockResolvedValueOnce(refused)
    await expect(list([entry])).rejects.toThrow('host refused')
    b.setComponentEnabled.mockResolvedValueOnce(refused)
    await expect(setEnabled(component, true)).rejects.toThrow('host refused')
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
