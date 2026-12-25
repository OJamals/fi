// @vitest-environment jsdom
/** Integrations page: loading, registry mutations, the server editor, profile servers and installed plugins. */
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type {
  DirectorySource, IntegrationRequest, IntegrationSettings, ManagedPlugin, ManagedPluginId, ManagedPluginItemId, McpConnectionView,
  PluginContentItem, PluginContents, PluginContentsTarget, PluginDirectory,
} from '@deepseek-ai/dsh-plugin-compat/types'
import type { ProfileMcpChange, ProfileMcpKey, ProfileMcpServer, ProfileMcpSettings } from '@deepseek-ai/dsh-plugin-manager/types'
import { IntegrationSection, PluginSections } from '../src/client/IntegrationSection.tsx'
import type { DirectoryActions } from '../src/client/Directory.tsx'
import { IntegrationPage } from '../src/client/IntegrationPage.tsx'
import type { PluginSection } from '../src/client/navigation-store.ts'
import { cardParts } from '../src/client/PluginCard.tsx'
import type { Translate } from '../src/client/presentation.ts'
import { en, type PluginManagerLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = ((key: PluginManagerLocaleKey, params?: Record<string, string | number>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])) as Translate

type Kind = 'repositories' | 'mcp' | 'hooks'
type Saved = IntegrationSettings['servers'][number]
interface Inventory { revision: number; rows: readonly McpConnectionView[]; status: 'loading' | 'ready' | 'failed' }

const stdio = { serverName: 'notes', toolLoading: 'on-demand', toolCallTimeoutMs: 1500, transport: 'stdio', command: 'fixture', args: ['-a', '-b'], cwd: '/work' } as const
const http = { serverName: 'web', toolLoading: 'eager', toolCallTimeoutMs: 60000, transport: 'streamable-http', url: 'https://example.com/mcp' } as const
const saved = (server: Saved['server'], keys: string[] = []): Saved => ({ server, keys, enabled: true })
const connection = (serverName: string, profile = false): McpConnectionView =>
  ({ profile, serverName, transport: 'stdio', toolLoading: 'eager', state: 'connected', tools: [] })
const profileServer = (serverName: string, enabled: boolean): ProfileMcpServer =>
  ({ key: `key-${serverName}` as ProfileMcpKey, serverName, transport: 'stdio', toolLoading: 'eager', enabled, removable: true })
const state = (over: Partial<IntegrationSettings> = {}): IntegrationSettings => ({ revision: 1, plugins: [], servers: [], ...over })

/** Stand in for the page's tabs, which own the selected section. */
function Sections(props: Omit<Extract<Parameters<typeof IntegrationPage>[0], { kind: 'repositories' }>, 'section' | 'onSection'>) {
  const [section, setSection] = useState<PluginSection>('browse')
  return <>
    {([['browse', en.tabBrowse], ['installed', en.tabInstalled], ['sources', en.tabSources]] as const).map(([value, label]) =>
      <button key={value} type="button" role="tab" aria-selected={section === value} onClick={() => { setSection(value) }}>{label}</button>)}
    <IntegrationPage {...props} section={section} onSection={setSection} />
  </>
}

function setup(kind: Kind, initial: IntegrationSettings, options: { profiles?: ProfileMcpServer[]; inventory?: Partial<Inventory> } = {}) {
  const request = vi.fn<(action: IntegrationRequest) => Promise<IntegrationSettings | null>>().mockResolvedValue(initial)
  const profileMcp = vi.fn<(change?: ProfileMcpChange) => Promise<ProfileMcpSettings>>()
    .mockResolvedValue({ servers: options.profiles ?? [] })
  const store = createSnapshotStore<Inventory>({ revision: initial.revision, rows: [], status: 'loading', ...options.inventory })
  const watchMcp = vi.fn<(revision: number) => () => void>(() => vi.fn())
  const contents = vi.fn<(target: PluginContentsTarget) => Promise<PluginContents | null>>().mockResolvedValue(null)
  const directory = {
    contents, language: () => 'en', installPackage: vi.fn(), openPackage: vi.fn(),
    images: vi.fn<DirectoryActions['images']>().mockResolvedValue(undefined),
    list: vi.fn<(source: DirectorySource) => Promise<PluginDirectory | null>>()
      .mockResolvedValue({ source: 'claude', ranking: 'catalog', state: 'current', entries: [] }),
  }
  const props = { t, request, profileMcp, watchMcp, useMcpInventory: bindSnapshotSelector(store) }
  const page = (over: Partial<typeof props> = {}) => kind === 'repositories'
    ? <Sections {...props} {...over} kind={kind} directory={directory} packages={new Set()} cards={cardParts} />
    : <IntegrationPage {...props} {...over} kind={kind} />
  return { request, profileMcp, store, watchMcp, props, contents, directory, page, mount: () => render(page()) }
}

async function open(kind: Kind, initial: IntegrationSettings, options: Parameters<typeof setup>[2] = {}) {
  const page = setup(kind, initial, options)
  await act(async () => { page.mount() })
  return page
}

const click = async (name: string | RegExp): Promise<void> => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const flip = async (name: string): Promise<void> => { await act(async () => { fireEvent.click(screen.getByRole('switch', { name })) }) }
const type = (label: string, value: string): void => { fireEvent.change(screen.getByLabelText(label), { target: { value } }) }
const disclosure = (name: string): HTMLElement => screen.getByRole('button', { name: new RegExp(`^${name}`), expanded: false })
const openTab = async (name: string): Promise<void> => { await act(async () => { fireEvent.click(screen.getByRole('tab', { name })) }) }
const submit = async (): Promise<void> => {
  const form = screen.getByRole('button', { name: en.saveServer }).closest('form')
  if (!form) throw new Error('Missing server form')
  await act(async () => { fireEvent.submit(form) })
}

describe('slot entries', () => {
  it('shows one placeholder until the page sections load, and none over the installed plugins', async () => {
    const { props, directory, request } = setup('repositories', state())
    const answer = Promise.withResolvers<IntegrationSettings>()
    request.mockReturnValue(answer.promise)
    const sections = (section: PluginSection | undefined) =>
      <PluginSections {...props} directory={directory} packages={new Set(['dsh-notes'])} section={section} onSection={vi.fn()} />
    const view = render(sections('browse'))
    expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
    await vi.waitFor(() => { expect(request).toHaveBeenCalledOnce() })
    expect(screen.getAllByRole('status', { name: en.loading })).toHaveLength(1)
    view.rerender(sections('installed'))
    expect(screen.queryByRole('status')).toBeNull()
    await act(async () => { answer.resolve(state()) })
    expect(screen.getByRole('heading', { name: en.importedTitle })).toBeTruthy()
    // Hiding every section keeps them mounted, so the registry is not read again.
    view.rerender(sections(undefined))
    expect(screen.queryByRole('heading')).toBeNull()
    view.rerender(sections('installed'))
    expect(screen.getByRole('heading', { name: en.importedTitle })).toBeTruthy()
    expect(request).toHaveBeenCalledOnce()
  })

  it('opens the settings section for its kind', async () => {
    const { props } = setup('mcp', state())
    const input = { ...props, kind: 'mcp' as const }
    render(<IntegrationSection {...input as Parameters<typeof IntegrationSection>[0]} />)
    expect(await screen.findByText(en.emptyServers)).toBeTruthy()
    expect(screen.getByRole('heading', { name: en.mcp })).toBeTruthy()
  })
})

describe('loading', () => {
  it('shows progress, then that the Host disabled integrations', async () => {
    const page = setup('mcp', state())
    const answer = Promise.withResolvers<null>()
    page.request.mockReturnValueOnce(answer.promise)
    const view = page.mount()
    expect(view.container.textContent).toBe(en.loading)
    await act(async () => { answer.resolve(null) })
    expect(view.container.textContent).toBe(en.registryOff)
  })

  it('opens on the installed plugins without a registry and explains the empty directory on request', async () => {
    const page = setup('repositories', state())
    page.request.mockResolvedValue(null)
    await act(async () => { page.mount() })
    expect(screen.getByRole('tab', { name: en.tabInstalled }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText(en.registryOff)).toBeNull()
    await openTab(en.tabBrowse)
    expect(screen.getByRole('tab', { name: en.tabBrowse }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByText(en.registryOff, { exact: false })).toBeTruthy()
  })

  it.each([
    ['the Host message', new Error('Registry is locked'), 'Registry is locked'],
    ['a generic text for an empty message', new Error(''), en.unknownError],
    ['a generic text for a non-error', 'nope', en.unknownError],
  ])('reports a failed load with %s and retries', async (_name, failure, text) => {
    const page = setup('repositories', state())
    page.request.mockRejectedValueOnce(failure)
    await act(async () => { page.mount() })
    expect(screen.getByRole('alert').textContent).toContain(text)
    await click(en.refresh)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(en.emptyLocal)).toBeTruthy()
  })

  it('keeps saved servers usable and reports an unreadable launch profile', async () => {
    const page = setup('mcp', state())
    page.profileMcp.mockRejectedValueOnce(new Error('private'))
    await act(async () => { page.mount() })
    expect(screen.getByRole('alert').textContent).toContain(en.profileError)
    expect(screen.getByText(en.emptyServers)).toBeTruthy()
  })

  it.each(['resolve', 'reject'] as const)('ignores a superseded load that later %ss', async (outcome) => {
    const page = setup('repositories', state())
    const stale = Promise.withResolvers<IntegrationSettings>()
    page.request.mockReturnValueOnce(stale.promise)
    const view = page.mount()
    const next = vi.fn().mockResolvedValue(state())
    await act(async () => { view.rerender(page.page({ request: next })) })
    await act(async () => {
      if (outcome === 'resolve') stale.resolve(state({ plugins: [{ ...plugin(), name: 'stale' }] }))
      else stale.reject(new Error('stale failure'))
    })
    expect(screen.queryByText('stale')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText(en.emptyLocal)).toBeTruthy()
  })
})

describe('live connections', () => {
  it('watches the loaded revision, restarts a failed watch on refresh and groups sessions by server', async () => {
    const page = await open('mcp', state({ servers: [saved(stdio)] }), { inventory: { status: 'failed' } })
    expect(page.watchMcp).toHaveBeenCalledExactlyOnceWith(1)
    expect(screen.getByRole('alert').textContent).toBe(en.mcpUnavailable)
    await click(en.refresh)
    expect(page.watchMcp).toHaveBeenCalledTimes(2)
    act(() => { page.store.set({ revision: 1, status: 'ready', rows: [connection('notes'), connection('notes'), connection('cli', true)] }) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('2 of 2 sessions connected')).toBeTruthy()
    expect(screen.getByText(en.mcpProfile)).toBeTruthy()
    await click(en.refresh)
    expect(page.watchMcp).toHaveBeenCalledTimes(2)
  })

  it('does not show rows watched for another revision', async () => {
    await open('mcp', state(), { inventory: { revision: 9, status: 'ready', rows: [connection('cli', true)] } })
    expect(screen.queryByText(en.mcpProfile)).toBeNull()
  })

  it('shows the last check the Host recorded for a server', async () => {
    const page = await open('mcp', state({ servers: [saved(stdio), saved(http)], test: { serverName: 'web', result: 'timeout' } }))
    await act(async () => { fireEvent.click(disclosure('web')) })
    expect(screen.getByRole('alert').textContent).toBe(en.testTimeout)
    await click(/^web/)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(page.request).toHaveBeenCalledOnce()
  })
})

describe('profile servers', () => {
  const profiles = [profileServer('live', true), profileServer('idle', true), profileServer('off', false)]
  const inventory = { status: 'ready', rows: [connection('live', true), connection('off', true), connection('extra', true)] } as const

  it('merges the launch profile with live sessions and opens one server at a time', async () => {
    await open('mcp', state(), { profiles, inventory })
    const status = (name: string): string => screen.getByRole('button', { name: new RegExp(`^${name}`), expanded: false }).textContent ?? ''
    expect(status('live')).toContain(en.mcpConnected)
    expect(status('idle')).toContain(en.mcpDisconnected)
    expect(status('off')).toContain(en.mcpDisabled)
    expect(screen.getAllByRole('button', { name: /^off/, expanded: false })).toHaveLength(1)
    expect(screen.getByRole('button', { name: /^extra/ })).toBeTruthy()
    await act(async () => { fireEvent.click(disclosure('live')) })
    expect(screen.getByRole('button', { name: /^live/ }).getAttribute('aria-expanded')).toBe('true')
    await click(/^live/)
    expect(disclosure('live')).toBeTruthy()
  })

  it.each([
    ['applied', 'status', en.profileSaved],
    ['restart-required', 'status', en.restartNotice],
    ['failed', 'alert', en.profileError],
  ] as const)('reports a profile change that was %s', async (application, role, text) => {
    const page = await open('mcp', state(), { profiles: [profileServer('idle', true)] })
    page.profileMcp.mockResolvedValueOnce({ servers: [profileServer('idle', false)], application })
    await flip('Enable idle')
    expect(page.profileMcp).toHaveBeenLastCalledWith({ key: 'key-idle', action: 'disable' })
    expect(screen.getByRole('switch', { name: 'Enable idle' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.getAllByRole(role).map(node => node.textContent).join()).toContain(text)
  })

  it('enables and removes a profile server, reporting a rejected change', async () => {
    const page = await open('mcp', state(), { profiles: [profileServer('off', false)] })
    page.profileMcp.mockRejectedValueOnce(new Error('private'))
    await flip('Enable off')
    expect(page.profileMcp).toHaveBeenLastCalledWith({ key: 'key-off', action: 'enable' })
    expect(screen.getByRole('alert').textContent).toContain(en.profileError)
    await click('Remove off')
    await click(en.confirmRemove)
    expect(page.profileMcp).toHaveBeenLastCalledWith({ key: 'key-off', action: 'remove' })
  })

  it.each(['resolve', 'reject'] as const)('ignores a profile change that %ss after the page was rebound and unlocks the controls', async (outcome) => {
    const page = setup('mcp', state(), { profiles: [profileServer('idle', true)] })
    let view: ReturnType<typeof page.mount> | undefined
    await act(async () => { view = page.mount() })
    const stale = Promise.withResolvers<ProfileMcpSettings>()
    page.profileMcp.mockReturnValueOnce(stale.promise)
    await flip('Enable idle')
    await act(async () => { view?.rerender(<IntegrationPage {...page.props} request={vi.fn().mockResolvedValue(state())} kind="mcp" />) })
    await act(async () => {
      if (outcome === 'resolve') stale.resolve({ servers: [], application: 'applied' })
      else stale.reject(new Error('stale'))
    })
    expect(screen.getByRole('switch', { name: 'Enable idle' })).toHaveProperty('disabled', false)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText(en.profileSaved)).toBeNull()
  })
})

describe('server editor', () => {
  const add = async () => {
    const page = await open('mcp', state())
    await click(en.addServer)
    return page
  }
  const sent = (change: object) => ({ action: 'server', revision: 1, change })

  it('adds a local server with trimmed fields, one argument per line and environment values', async () => {
    const page = await add()
    type(en.serverName, 'files')
    type(en.timeout, '2.5')
    type(en.command, ' run ')
    type(en.args, '--a\n--b')
    type(en.cwd, ' /tmp/x ')
    await flip(en.onDemand)
    await click(en.addKey)
    type(en.keyName, 'DROPPED')
    await click(en.remove)
    await click(en.addKey)
    await click(en.addKey)
    const names = screen.getAllByLabelText(en.keyName)
    const values = screen.getAllByLabelText(en.keyValue)
    fireEvent.change(names[0]!, { target: { value: ' TOKEN ' } })
    fireEvent.change(values[0]!, { target: { value: 'secret' } })
    fireEvent.change(names[1]!, { target: { value: 'token' } })
    fireEvent.change(values[1]!, { target: { value: 'other' } })
    await submit()
    expect(page.request).toHaveBeenLastCalledWith(sent({ action: 'save', replace: false,
      server: { serverName: 'files', toolCallTimeoutMs: 2500, toolLoading: 'eager', transport: 'stdio', command: 'run', args: ['--a', '--b'], cwd: '/tmp/x' },
      values: { TOKEN: 'secret', token: 'other' } }))
    expect(screen.queryByRole('button', { name: en.saveServer })).toBeNull()
    expect(screen.getByRole('status').textContent).toBe(en.savedIntegration)
  })

  it('refuses names that differ only in case for headers, which are case insensitive', async () => {
    const page = await add()
    await click(en.remoteHttp)
    await click(en.addKey)
    await click(en.addKey)
    const names = screen.getAllByLabelText(en.keyName)
    fireEvent.change(names[0]!, { target: { value: 'Authorization' } })
    fireEvent.change(names[1]!, { target: { value: 'authorization ' } })
    expect(screen.getByRole('alert').textContent).toBe(en.duplicateKey)
    expect(screen.getByRole('button', { name: en.saveServer })).toHaveProperty('disabled', true)
    await submit()
    expect(page.request).toHaveBeenCalledOnce()
  })

  it('drops typed values when the transport changes, and keeps them when it is selected again', async () => {
    const page = await add()
    await click(en.addKey)
    await click(en.localProcess)
    expect(screen.getByLabelText(en.keyName)).toBeTruthy()
    await click(en.remoteHttp)
    expect(screen.queryByLabelText(en.keyName)).toBeNull()
    type(en.serverName, 'web')
    type(en.url, ' https://example.com/mcp ')
    await submit()
    expect(page.request).toHaveBeenLastCalledWith(sent({ action: 'save', replace: false,
      server: { serverName: 'web', toolCallTimeoutMs: 60000, toolLoading: 'on-demand', transport: 'streamable-http', url: 'https://example.com/mcp' },
      values: {} }))
  })

  it('adds a local server without arguments and does not resend while saving', async () => {
    const page = await add()
    page.request.mockReturnValueOnce(Promise.withResolvers<IntegrationSettings>().promise)
    type(en.serverName, 'bare')
    type(en.command, 'run')
    await submit()
    await submit()
    expect(page.request).toHaveBeenCalledTimes(2)
    expect(page.request).toHaveBeenLastCalledWith(sent({ action: 'save', replace: false,
      server: { serverName: 'bare', toolCallTimeoutMs: 60000, toolLoading: 'on-demand', transport: 'stdio', command: 'run', args: [], cwd: '' },
      values: {} }))
  })

  it.each([
    ['keeps saved values unless the user replaces them', false, {}],
    ['sends new values once the user replaces them', true, { values: {} }],
  ])('%s', async (_name, replace, values) => {
    const page = await open('mcp', state({ servers: [saved(stdio, ['TOKEN', 'ID'])] }))
    await act(async () => { fireEvent.click(disclosure('notes')) })
    await click(en.edit)
    expect(screen.getByLabelText(en.serverName)).toHaveProperty('readOnly', true)
    expect(screen.getByLabelText(en.args)).toHaveProperty('value', '-a\n-b')
    expect(screen.getByText('Saved keys · TOKEN, ID')).toBeTruthy()
    if (replace) await click(en.replaceKeys)
    await submit()
    expect(page.request).toHaveBeenLastCalledWith(sent({ action: 'save', replace: true, server: stdio, ...values }))
  })

  it('accepts an address whose host is a value the person enters', async () => {
    const server = { ...http, url: '${HOST}/mcp' }
    await open('mcp', state({ servers: [{ ...saved(server), variables: [{ name: 'HOST', required: true, set: true }] }] }))
    await act(async () => { fireEvent.click(disclosure('web')) })
    await click(en.edit)
    expect(screen.getByLabelText<HTMLInputElement>(en.url).checkValidity()).toBe(true)
  })

  it('edits a remote server without saved keys, then leaves on cancel', async () => {
    await open('mcp', state({ servers: [saved(http)] }))
    await act(async () => { fireEvent.click(disclosure('web')) })
    await click(en.edit)
    expect(screen.getByLabelText(en.url)).toHaveProperty('value', http.url)
    expect(screen.getByRole('button', { name: en.addKey })).toBeTruthy()
    await click(en.cancel)
    expect(screen.queryByRole('button', { name: en.saveServer })).toBeNull()
  })
})

describe('server list changes', () => {
  it('collapses a removed server and keeps the list otherwise unchanged', async () => {
    const page = await open('mcp', state({ servers: [saved(stdio)] }))
    await click('Remove notes')
    await click(en.confirmRemove)
    expect(page.request).toHaveBeenLastCalledWith({ action: 'server', revision: 1, change: { action: 'delete', serverName: 'notes' } })
    expect(disclosure('notes')).toBeTruthy()
  })

  it('keeps a server open after switching it off', async () => {
    const page = await open('mcp', state({ servers: [saved(stdio)] }))
    await act(async () => { fireEvent.click(disclosure('notes')) })
    await flip('Enable notes')
    expect(page.request).toHaveBeenLastCalledWith({ action: 'server', revision: 1, change: { action: 'toggle', serverName: 'notes', enabled: false } })
    expect(screen.getByRole('button', { name: /^notes/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('announces nothing for a connection test', async () => {
    const page = await open('mcp', state({ servers: [saved(stdio)] }))
    await act(async () => { fireEvent.click(disclosure('notes')) })
    await click(en.testConnection)
    await click(en.runTest)
    expect(page.request).toHaveBeenLastCalledWith({ action: 'test', revision: 1, serverName: 'notes' })
    expect(screen.queryByText(en.savedIntegration)).toBeNull()
  })
})

const plugin = (over: Partial<ManagedPlugin> = {}): ManagedPlugin => ({
  id: 'p1' as ManagedPluginId, name: 'helper', origin: 'claude', path: '/plugins/helper', removable: true, enabled: true,
  items: [], diagnostics: [], ...over,
})
const item = (name: string, kind: 'skill' | 'hook' | 'mcp' | 'lsp', enabled: boolean, hook?: { command: string }) =>
  ({ id: name as ManagedPluginItemId, kind, name, enabled, diagnostics: [], ...hook && { hook } })
const shown = (name: string, kind: PluginContentItem['kind'], over: Partial<PluginContentItem> = {}): PluginContentItem =>
  ({ id: name, kind, name, supported: true, ...over })
const described = (over: Partial<PluginContents> = {}): PluginContents =>
  ({ name: 'helper', starters: [], items: [], problems: [], fingerprint: 'f1', ...over })
const expand = async (name: string): Promise<void> => { await act(async () => { fireEvent.click(disclosure(name)) }) }

/** Open the Installed tab and expand its first plugin. */
async function openInstalled(initial: IntegrationSettings, contents: PluginContents | null | Error = null) {
  const page = setup('repositories', initial)
  if (contents instanceof Error) page.contents.mockRejectedValueOnce(contents)
  else page.contents.mockResolvedValue(contents)
  await act(async () => { page.mount() })
  await openTab(en.tabInstalled)
  const [first] = initial.plugins
  if (first) await expand(first.name)
  return page
}

describe('installed plugins', () => {
  const initial = state({ plugins: [
    plugin({
      items: [item('draft', 'skill', true), item('ready', 'hook', false, { command: 'echo ready' }), item('blind', 'hook', false), item('kept', 'hook', true)],
      diagnostics: [{ code: 'invalid-configuration', message: 'A hook file is empty' }],
    }),
    plugin({ id: 'p2' as ManagedPluginId, name: 'paused', origin: 'codex', enabled: false, items: [item('idle', 'skill', false)] }),
  ] })

  it('reads contents only for the open plugin and keeps its switches usable before they arrive', async () => {
    const page = await openInstalled(initial)
    expect(page.contents.mock.calls).toEqual([[{ kind: 'installed', id: 'p1' }]])
    expect(screen.getByText('2 of 4 on')).toBeTruthy()
    expect(screen.getByText('A hook file is empty')).toBeTruthy()
    const disabled = (name: string): boolean => screen.getByRole('switch', { name: `Enable ${name}` }).hasAttribute('disabled')
    expect(['draft', 'ready', 'blind', 'kept'].map(disabled)).toEqual([false, false, true, false])
    await expand('ready')
    expect(screen.getByText('echo ready')).toBeTruthy()
    await flip('Enable ready')
    expect(page.request).toHaveBeenLastCalledWith({ action: 'enable', revision: 1, enabled: true, target: { kind: 'hook', pluginId: 'p1', itemId: 'ready' } })
    await flip('Enable paused')
    expect(page.request).toHaveBeenLastCalledWith({ action: 'enable', revision: 1, enabled: true, target: { kind: 'plugin', pluginId: 'p2' } })
    expect(screen.getByRole('status').textContent).toBe(en.savedIntegration)
    await expand('paused')
    expect(screen.getByText(en.pluginDisabled)).toBeTruthy()
    expect(disabled('idle')).toBe(true)
    expect(screen.queryByText('A hook file is empty')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^paused/, expanded: true })) })
    expect(screen.queryByText(en.pluginDisabled)).toBeNull()
  })

  it('explains unused, removed and newly usable components, and ignored settings', async () => {
    const diagnostics = [{ code: 'unsupported-component', message: 'manifest declares unsupported apps' }] as const
    await openInstalled(state({ plugins: [plugin({ items: [item('read', 'skill', true)], diagnostics })] }), described({
      description: 'Helps with notes.', version: '1.2.0', publisher: 'Team', changed: true, items: [
        shown('read', 'skill', { description: 'Reads notes', text: 'Read the note.', ignored: ['model', 'effort'] }), shown('gone', 'hook'),
        shown('plan', 'prompt', { supported: false, text: 'Plan the day.' }), shown('reviewer', 'agent'),
        shown('socket', 'mcp', { supported: false, reason: 'fi does not support its transport "sse"' }),
      ],
    }))
    expect(screen.getByText('Helps with notes.')).toBeTruthy()
    // The component's own row gives the reason.
    expect(screen.queryByText('manifest declares unsupported apps')).toBeNull()
    expect(screen.getByText('1.2.0 · Team · /plugins/helper')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe(en.filesChanged)
    expect(screen.getAllByRole('switch').map(node => node.getAttribute('aria-label'))).toEqual(['Enable helper', 'Enable read'])
    expect(screen.getAllByText(en.notUsed)).toHaveLength(2)
    expect(screen.getByText(en.componentRemoved)).toBeTruthy()
    expect(screen.getByText(en.componentNew)).toBeTruthy()
    await expand('read')
    expect(screen.getByText('These settings have no effect in fi: model, effort')).toBeTruthy()
    await expand('socket')
    expect(screen.getByText('Cannot be used: fi does not support its transport "sse"')).toBeTruthy()
    await expand('plan')
    expect(screen.getByText('Plan the day.')).toBeTruthy()
  })

  it('switches a language server and still allows it while its program is missing', async () => {
    const page = await openInstalled(state({ plugins: [plugin({ items: [item('types', 'lsp', false)] })] }), described({ items: [
      shown('types', 'lsp', { server: { transport: 'stdio', target: 'types --stdio', keys: [], extensions: ['.ts'], missing: 'types' } }),
      shown('later', 'lsp', { server: { transport: 'stdio', target: 'later', keys: [], extensions: ['.go'] } }),
    ] }))
    expect(screen.getAllByText(en.programMissing)).toHaveLength(1)
    expect(screen.getByText(en.componentNew)).toBeTruthy()
    await flip('Enable types')
    expect(page.request).toHaveBeenLastCalledWith({ action: 'enable', revision: 1, enabled: true, target: { kind: 'lsp', pluginId: 'p1', itemId: 'types' } })
  })

  it('manages a plugin server and its tools in place, and watches connections only on this tab', async () => {
    const notes: Saved = {
      ...saved({ ...stdio, serverName: 'helper-notes' }), plugin: { id: 'p1' as ManagedPluginId, name: 'helper', item: 'notes', enabled: true },
    }
    const page = setup('repositories', state({ plugins: [plugin({ items: [item('notes', 'mcp', true), item('bare', 'mcp', false)] })], servers: [notes, saved(http)] }),
      { inventory: { status: 'ready', rows: [{ ...connection('helper-notes'), tools: ['search', 'delete'] }] } })
    page.contents.mockResolvedValue(described({ items: [shown('notes', 'mcp', { ignored: ['startup_timeout_sec'] }), shown('bare', 'mcp')] }))
    await act(async () => { page.mount() })
    expect(page.watchMcp).not.toHaveBeenCalled()
    await openTab(en.tabInstalled)
    expect(page.watchMcp).toHaveBeenCalledExactlyOnceWith(1)
    await expand('helper')
    expect(screen.queryByText('web')).toBeNull()
    expect(screen.getByRole('switch', { name: 'Enable bare' })).toBeTruthy()
    expect(screen.getByText('These settings have no effect in fi: startup_timeout_sec')).toBeTruthy()
    await expand('notes')
    await act(async () => { fireEvent.click(screen.getByText('2 tools')) })
    await flip('Enable delete')
    expect(page.request).toHaveBeenLastCalledWith({ action: 'server', revision: 1, change: { action: 'tool', serverName: 'helper-notes', tool: 'delete', enabled: false } })
    await click(en.edit)
    expect(screen.getByRole('button', { name: en.saveServer })).toBeTruthy()
    // The form replaces the list and stays in this section.
    expect(screen.queryByRole('heading', { name: en.importedTitle })).toBeNull()
    await openTab(en.tabBrowse)
    expect(screen.queryByRole('button', { name: en.saveServer })).toBeNull()
    await openTab(en.tabInstalled)
    await click(en.cancel)
    expect(screen.getByRole('heading', { name: en.importedTitle })).toBeTruthy()
  })

  it('reports unreadable contents and reads them again on request', async () => {
    const page = await openInstalled(state({ plugins: [plugin({ items: [item('read', 'skill', true)] })] }), new Error('Folder is missing'))
    expect(screen.getByRole('alert').textContent).toContain('Folder is missing')
    expect(screen.getByRole('switch', { name: 'Enable read' })).toBeTruthy()
    page.contents.mockRejectedValueOnce('gone')
    await click(en.retry)
    expect(screen.getByRole('alert').textContent).toContain('gone')
    page.contents.mockResolvedValueOnce(described({ description: 'Back again.' }))
    await click(en.retry)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('Back again.')).toBeTruthy()
  })

  it('removes a plugin only after confirmation', async () => {
    const page = await openInstalled(state({ plugins: [plugin()] }))
    await click(en.remove)
    expect(screen.getByText('Remove helper from fi?')).toBeTruthy()
    await click(en.cancel)
    expect(page.request).toHaveBeenCalledOnce()
    await click(en.remove)
    await click(en.confirmRemove)
    expect(page.request).toHaveBeenLastCalledWith({ action: 'remove', id: 'p1', revision: 1 })
    expect(screen.queryByRole('button', { name: en.confirmRemove })).toBeNull()
  })

  it.each([
    [1, en.unchanged],
    [2, en.rescanned],
  ])('confirms a rescan that returns revision %i', async (revision, notice) => {
    const page = await openInstalled(state({ plugins: [plugin()] }))
    await click(en.rescan)
    await click(en.cancel)
    expect(screen.queryByText(en.rescanWarning)).toBeNull()
    await click(en.rescan)
    page.request.mockResolvedValueOnce(state({ revision, plugins: [plugin()] }))
    await click(en.confirmRescan)
    expect(page.request).toHaveBeenLastCalledWith({ action: 'rescan', revision: 1, id: 'p1' })
    expect(screen.getByRole('status').textContent).toBe(notice)
    expect(page.contents).toHaveBeenCalledTimes(revision)
  })

  it('imports a trimmed folder path and clears it, ignoring blank or repeated submits', async () => {
    const page = await openInstalled(state())
    const folder = (): HTMLElement => screen.getByLabelText(en.folder)
    const send = async (): Promise<void> => { await act(async () => { fireEvent.submit(folder().closest('form') ?? folder()) }) }
    type(en.folder, '  ')
    await send()
    expect(page.request).toHaveBeenCalledOnce()
    type(en.folder, ' /plugins/new ')
    page.request.mockRejectedValueOnce(new Error('Not a plugin'))
    await send()
    expect(folder()).toHaveProperty('value', ' /plugins/new ')
    await send()
    expect(page.request).toHaveBeenLastCalledWith({ action: 'import', revision: 1, path: '/plugins/new' })
    expect(folder()).toHaveProperty('value', '')
    page.request.mockReturnValueOnce(Promise.withResolvers<IntegrationSettings>().promise)
    type(en.folder, '/plugins/next')
    await send()
    await send()
    expect(page.request).toHaveBeenCalledTimes(4)
  })
})

describe('installing from the directory', () => {
  it('sends the reviewed copy and opens the new plugin', async () => {
    const page = setup('repositories', state({ revision: 4 }))
    page.directory.list.mockResolvedValue({ source: 'claude', ranking: 'installs', state: 'current', entries: [{ name: 'helper', title: 'Helper', available: true }] })
    page.contents.mockResolvedValue(described({ items: [shown('read', 'skill')] }))
    await act(async () => { page.mount() })
    await click(/Helper/)
    page.request.mockResolvedValueOnce(state({ revision: 5, plugins: [plugin({ items: [item('read', 'skill', true)] })] }))
    await click(en.installPlugin)
    expect(page.request).toHaveBeenLastCalledWith({ action: 'add', revision: 4, source: 'claude', name: 'helper', fingerprint: 'f1' })
    expect(screen.getByRole('status').textContent).toBe(en.pluginAdded)
    expect(screen.getByRole('tab', { name: en.tabInstalled }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('switch', { name: 'Enable read' })).toBeTruthy()
    await openTab(en.tabSources)
    expect(screen.getByLabelText(en.repo)).toBeTruthy()
  })
})

describe('hooks', () => {
  it('shows the hook settings without watching MCP servers', async () => {
    const page = await open('hooks', state())
    expect(screen.getByRole('heading', { name: en.hooks })).toBeTruthy()
    expect(screen.getByRole('switch', { name: en.hooksEnabled })).toBeTruthy()
    expect(page.watchMcp).not.toHaveBeenCalled()
    expect(page.profileMcp).not.toHaveBeenCalled()
  })
})
