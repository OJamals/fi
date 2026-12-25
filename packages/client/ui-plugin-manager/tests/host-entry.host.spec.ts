/** Host entry Remotes: registry-backed management, live MCP status and the Computer Use settings page. */
import type { ComputerUseRequest, CuaApplicationId } from '@deepseek-ai/dsh-cua/access-types'
import type { McpConnectionView } from '@deepseek-ai/dsh-plugin-compat/types'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import PluginRegistryProbe from '../src/index.ts'

const kernel = vi.hoisted(() => ({ release: '6.8.0-generic' }))
vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), release: () => kernel.release }))

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
function usePlatform(platform: NodeJS.Platform, release = '6.8.0-generic'): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  kernel.release = release
}
beforeEach(() => { usePlatform('darwin') })
afterEach(() => { if (realPlatform) Object.defineProperty(process, 'platform', realPlatform) })

async function mount() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(PluginRegistryProbe, PluginRegistryProbe.Config({}))
  return { ctx, probe: ctx.pluginRegistryProbe }
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const items: T[] = []
  for await (const item of stream) items.push(item)
  return items
}

describe('registry-backed management', () => {
  it('answers null and streams nothing on a profile without the registry', async () => {
    const { probe } = await mount()
    expect(await probe.integrations({ action: 'list' })).toBeNull()
    expect(await collect(probe.watchMcp(1, new AbortController().signal))).toEqual([])
    expect(await probe.directory('claude')).toBeNull()
    expect(await probe.pluginContents({ kind: 'directory', source: 'claude', name: 'notes' })).toBeNull()
    expect(await collect(probe.directoryImages('claude', ['notes'], new AbortController().signal))).toEqual([])
  })

  it('forwards requests and ends the MCP stream when the viewer or the service goes away', async () => {
    const { ctx, probe } = await mount()
    const settings = { revision: 3, plugins: [], servers: [] }
    const row: McpConnectionView = { profile: false, serverName: 'notes', transport: 'stdio', toolLoading: 'eager', state: 'connected', tools: [] }
    const integrations = vi.fn(async () => settings)
    const watchMcp = vi.fn(async function* (_revision: number, _signal: AbortSignal) { yield [row] })
    ctx.provide('pluginCompat', { integrations, watchMcp } as never)
    expect(await probe.integrations({ action: 'list' })).toBe(settings)
    expect(integrations).toHaveBeenCalledExactlyOnceWith({ action: 'list' })
    const viewer = new AbortController()
    expect(await collect(probe.watchMcp(3, viewer.signal))).toEqual([[row]])
    await collect(probe.watchMcp(4, new AbortController().signal))
    expect(watchMcp.mock.calls.map(call => call[0])).toEqual([3, 4])
    viewer.abort()
    expect(watchMcp.mock.calls[0]?.[1].aborted).toBe(true)
    expect(watchMcp.mock.calls[1]?.[1].aborted).toBe(false)
    await ctx.fiber.dispose()
    expect(watchMcp.mock.calls[1]?.[1].aborted).toBe(true)
  })
})

describe('plugin directory', () => {
  it('forwards catalog reads and stops an image stream when the viewer or the service goes away', async () => {
    const { ctx, probe } = await mount()
    const page = { source: 'claude', ranking: 'installs', state: 'current', entries: [] }
    const contents = { name: 'notes', starters: [], items: [], problems: [], fingerprint: 'f1' }
    const image = { name: 'notes', image: 'data:image/png;base64,AA==' }
    const directoryImages = vi.fn(async function* (_source: string, _names: readonly string[], _signal: AbortSignal) { yield image })
    const directory = vi.fn(async () => page)
    const read = vi.fn(async () => contents)
    ctx.provide('pluginCompat', { directory, contents: read, directoryImages } as never)
    expect(await probe.directory('claude')).toBe(page)
    expect(directory).toHaveBeenCalledExactlyOnceWith('claude')
    const target = { kind: 'directory', source: 'claude', name: 'notes' } as const
    expect(await probe.pluginContents(target)).toBe(contents)
    expect(read).toHaveBeenCalledExactlyOnceWith(target)
    const viewer = new AbortController()
    expect(await collect(probe.directoryImages('claude', ['notes'], viewer.signal))).toEqual([image])
    await collect(probe.directoryImages('claude', ['other'], new AbortController().signal))
    viewer.abort()
    expect(directoryImages.mock.calls.map(call => call[2].aborted)).toEqual([true, false])
    await ctx.fiber.dispose()
    expect(directoryImages.mock.calls[1]?.[2].aborted).toBe(true)
  })
})

const NAME = '@deepseek-ai/dsh-cua'
const APP = 'app-1' as CuaApplicationId
const APPLICATIONS = { applications: [], durable: true }
const MAC = { platform: 'darwin', accessibility: true, screenRecording: false }

function editor(config?: Record<string, unknown>, name = NAME) {
  const entry: { options: { id: string; name: string; config?: Record<string, unknown> } } = {
    options: { id: 'cua', name, ...config && { config } },
  }
  const edit = vi.fn(async (target: typeof entry, change: (current: Record<string, unknown>) => Record<string, unknown>) => {
    target.options.config = change(target.options.config ?? {})
  })
  return { entry, edit, service: { entries: () => [entry], edit } }
}

function access() {
  return {
    systemStatus: vi.fn(async (): Promise<object> => MAC),
    requestPermission: vi.fn(async () => ({ ...MAC, screenRecording: true })),
    applications: vi.fn(async (): Promise<object> => APPLICATIONS),
    revoke: vi.fn(async () => {}),
    retryApproval: vi.fn(async () => {}),
  }
}

async function computer(config?: Record<string, unknown>) {
  const { ctx, probe } = await mount()
  const host = editor(config)
  const cua = access()
  ctx.provide('configEditor', host.service as never)
  ctx.provide('cuaAccess', cua as never)
  return { probe, host, cua }
}

describe('Computer Use settings', () => {
  it.each([
    ['darwin', '23.0.0'], ['win32', '10.0.22631'], ['linux', '5.15.90.1-microsoft-standard-WSL2'],
  ] as const)('offers controls on %s %s', async (platform, release) => {
    usePlatform(platform, release)
    const { probe } = await computer()
    expect(await probe.computerUse({ action: 'status' })).toEqual({ enabled: false, systemInput: false })
  })

  it.each(['linux', 'freebsd'] as const)('offers no controls on plain %s', async (platform) => {
    usePlatform(platform)
    const { probe, host } = await computer({ enabled: true })
    expect(await probe.computerUse({ action: 'enable', enabled: false })).toBeNull()
    expect(host.edit).not.toHaveBeenCalled()
  })

  it('offers no controls without an editable provider', async () => {
    const without = await mount()
    expect(await without.probe.computerUse({ action: 'status' })).toBeNull()
    const other = await mount()
    other.ctx.provide('configEditor', editor(undefined, 'other-module').service as never)
    expect(await other.probe.computerUse({ action: 'status' })).toBeNull()
  })

  it('saves the switches into the provider row without dropping its other settings', async () => {
    const { probe, host } = await computer({ helperPath: 'x' })
    expect(await probe.computerUse({ action: 'enable', enabled: true })).toMatchObject({ enabled: true, systemInput: false })
    expect(host.entry.options.config).toEqual({ helperPath: 'x', enabled: true })
    expect(await probe.computerUse({ action: 'systemInput', enabled: true })).toMatchObject({ enabled: true, systemInput: true })
    expect(host.entry.options.config).toEqual({ helperPath: 'x', enabled: true, blockSystemInput: false })
  })

  it('rejects a non-boolean switch value received over the wire', async () => {
    const { probe, host } = await computer()
    const request = JSON.parse('{"action":"enable","enabled":"yes"}') as ComputerUseRequest
    await expect(probe.computerUse(request)).rejects.toThrow('Invalid Computer Use setting')
    expect(host.edit).not.toHaveBeenCalled()
  })

  it('shows only the switches while the provider has not started', async () => {
    const { ctx, probe } = await mount()
    ctx.provide('configEditor', editor({ enabled: true, blockSystemInput: false }).service as never)
    expect(await probe.computerUse({ action: 'status' })).toEqual({ enabled: true, systemInput: true })
  })

  it('reports macOS permissions and saved application decisions', async () => {
    const { probe, cua } = await computer({ enabled: true })
    expect(await probe.computerUse({ action: 'status' })).toEqual({
      enabled: true, systemInput: false, applications: APPLICATIONS,
      permissions: { accessibility: true, screenRecording: false },
    })
    expect(cua.requestPermission).not.toHaveBeenCalled()
    expect(cua.revoke).not.toHaveBeenCalled()
  })

  it('reports only capture availability on Windows', async () => {
    usePlatform('win32')
    const { probe, cua } = await computer({ enabled: true })
    cua.systemStatus.mockResolvedValue({ platform: 'windows', captureAvailable: true, sessionLocked: false, elevated: false })
    expect((await probe.computerUse({ action: 'status' }))?.permissions).toEqual({ captureAvailable: true })
  })

  it('prompts the operating system only for an explicit permission request', async () => {
    const { probe, cua } = await computer({ enabled: true })
    const state = await probe.computerUse({ action: 'request', permission: 'screenRecording', locale: 'en' })
    expect(cua.requestPermission).toHaveBeenCalledExactlyOnceWith('screenRecording', 'en')
    expect(cua.systemStatus).not.toHaveBeenCalled()
    expect(state?.permissions).toEqual({ accessibility: true, screenRecording: true })
  })

  it.each([['revoke', 'revoke'], ['askAgain', 'retryApproval']] as const)('applies %s to the chosen application', async (action, method) => {
    const { probe, cua } = await computer({ enabled: true })
    await probe.computerUse({ action, id: APP })
    expect(cua[method]).toHaveBeenCalledExactlyOnceWith(APP)
  })

  it.each([
    ['applications', 'permissions'], ['systemStatus', 'applications'],
  ] as const)('keeps the other half when %s fails', async (method, kept) => {
    const { probe, cua } = await computer({ enabled: true })
    cua[method].mockRejectedValue(new Error('native helper gone'))
    const state = await probe.computerUse({ action: 'status' })
    expect(state?.failure).toBe('Error: native helper gone')
    expect(state?.[kept]).toBeDefined()
    expect(state?.[kept === 'permissions' ? 'applications' : 'permissions']).toBeUndefined()
  })
})
