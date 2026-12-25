// @vitest-environment jsdom
/** Plugins page: the directory it opens on, its other sections, and what stays in place while a detail is open. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsMirrorSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { DirectoryEntry, IntegrationSettings, PluginDirectory } from '@deepseek-ai/dsh-plugin-compat/types'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ConfigLedger } from '../src/client/config-ledger.ts'
import type { PluginManagerPageProps } from '../src/client/index.ts'
import { en, type PluginManagerLocaleKey } from '../src/client/locales.ts'
import type { PluginManagerState } from '../src/client/manager-store.ts'
import { createNavigationStore } from '../src/client/navigation-store.ts'
import { PluginManagerPage } from '../src/client/PluginManagerPage.tsx'

// The page loads its directory as a separate chunk. Its first import can outlast a query's timeout.
beforeAll(async () => { await import('../src/client/IntegrationPage.tsx') })
afterEach(cleanup)

const t = ((key: PluginManagerLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as PluginManagerPageProps['t']

const entry = (name: string): DirectoryEntry => ({ name, title: name, available: true })

async function renderPage(status: PluginManagerState['status']) {
  const navigation = createNavigationStore().create()
  const store = createSnapshotStore<PluginManagerState>({
    status, refreshStatus: 'idle', packages: [], busy: [], notice: null, confirm: null, highlight: null,
    install: {
      open: false, spec: '', registries: null, registry: { kind: 'offered', registry: null }, registryOpen: false,
      registryError: false, attempts: null, phase: 'idle', inputError: null, subject: null, runs: [], detailsOpen: false,
      installed: null, restartRequired: false, failure: null, approvedBuilds: [], enabling: false,
    },
  })
  const ledger = createSnapshotStore<ConfigLedger>({
    items: [{ id: 'computerUse', label: 'Computer Use' }],
    bundles: new Set(), rows: new Set(),
  })
  const unused = (): never => { throw new Error('The list and official-item views do not use this member') }
  const action = vi.fn()
  const refresh = vi.fn()
  const request = vi.fn(async (): Promise<IntegrationSettings> => ({ revision: 1, plugins: [], servers: [] }))
  const list = vi.fn(async (): Promise<PluginDirectory> =>
    ({ source: 'claude', ranking: 'installs', state: 'current', entries: [entry('notes'), entry('calendar')] }))
  const props: PluginManagerPageProps = {
    t, actions: navigation.actions, useStore: bindSnapshotSelector(navigation),
    usePluginManager: bindSnapshotSelector(store), useConfigLedger: bindSnapshotSelector(ledger),
    useConfigurations: bindSnapshotSelector(createSnapshotStore<SettingsMirrorSnapshot>({ status: 'ready', error: null, view: undefined })),
    usePanelInfo: unused, useWorkspaces: unused, useSessions: unused, useSessionStatus: unused,
    useSessionRetainInfo: unused, useResource: unused, configForm: unused, resolveText: unused,
    ensure: action, refresh, openInstall: action, closeInstall: action, editInstallSpec: action, runInstall: action,
    cancelInstall: action, reconcileInstall: action, toggleInstallDetails: action, toggleRegistryOptions: action,
    chooseRegistry: action, changeRegistry: action, useGithubMirror: action, approveBuildsAndRetry: action,
    enableInstalled: action, clearHighlight: action, setEnabled: action, uninstall: action, confirm: action,
    cancelConfirm: action, setRowEnabled: action, dismissNotice: action,
    request, profileMcp: vi.fn(async () => ({ servers: [] })), watchMcp: () => () => {},
    useMcpInventory: bindSnapshotSelector(createSnapshotStore({ revision: 1, rows: [], status: 'ready' as const })),
    directory: {
      list, images: async () => {}, contents: async () => null, installPackage: action, openPackage: action, language: () => 'en',
    },
    renderSlot: (_name, owner, opts) => 'view' in owner && owner.view === 'page' ? <form aria-label={`${opts?.only} form`} /> : null,
  }
  await act(async () => { render(<PluginManagerPage {...props} />) })
  await screen.findByRole('button', { name: en.openDetail.replace('{name}', 'notes') })
  return { store, refresh, request, list }
}

const click = async (role: 'button' | 'tab', name: string): Promise<void> => {
  await act(async () => { fireEvent.click(screen.getByRole(role, { name })) })
}
const open = (name: string): Promise<void> => click('button', en.openDetail.replace('{name}', name))
const selected = (): (string | null)[] => screen.getAllByRole('tab', { selected: true }).map(tab => tab.textContent)
const search = (): HTMLElement => screen.getByRole('searchbox', { name: en.searchPlugins })

describe('page sections', () => {
  it.each(['loading', 'ready', 'unavailable'] as const)('opens on the directory while the package list is %s', async (status) => {
    const page = await renderPage(status)
    expect(selected()).toEqual([en.tabBrowse, en.sourceClaude])
    expect(screen.getByRole('button', { name: en.openDetail.replace('{name}', 'notes') })).toBeTruthy()
    // The package list belongs to Installed, and so do its state and its refresh.
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('button', { name: en.refresh })).toBeNull()
    expect(screen.queryByRole('heading', { name: en.integrationTitle })).toBeNull()
    expect(page.list).toHaveBeenCalledExactlyOnceWith('claude')
  })

  it.each(['loading', 'ready'] as const)('keeps Computer Use reachable in Installed while the list is %s', async (status) => {
    await renderPage(status)
    await click('tab', en.tabInstalled)
    expect(screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual([en.importedTitle, en.integrationTitle])
    await open('Computer Use')
    expect(screen.getByRole('form', { name: 'computerUse form' })).toBeTruthy()
    expect(screen.queryByRole('tab')).toBeNull()
    await click('button', en.backToList)
    expect(selected()).toEqual([en.tabInstalled])
  })

  it('names the panel each tab controls and refreshes the package list from Installed', async () => {
    const page = await renderPage('ready')
    for (const name of [en.tabInstalled, en.tabSources, en.tabBrowse]) {
      await click('tab', name)
      const tab = screen.getByRole('tab', { name })
      expect(document.getElementById(tab.getAttribute('aria-controls') ?? '')?.getAttribute('aria-labelledby')).toBe(tab.id)
    }
    await click('tab', en.tabInstalled)
    await click('button', en.refresh)
    expect(page.refresh).toHaveBeenCalledOnce()
  })

  it('shows the installed plugins once a bundle added from the directory is enabled', async () => {
    const { store } = await renderPage('ready')
    const { install } = store.getSnapshot()
    act(() => { store.set({ ...store.getSnapshot(), install: { ...install, open: true, phase: 'done', installed: 'dsh-notes' } }) })
    await click('button', en.installEnableNow)
    act(() => { store.set({ ...store.getSnapshot(), install }) })
    expect(selected()).toEqual([en.tabInstalled])
  })

  it('keeps the directory search and its lists while another section or a detail is open', async () => {
    const page = await renderPage('ready')
    fireEvent.change(search(), { target: { value: 'cal' } })
    await click('tab', en.tabInstalled)
    await open('Computer Use')
    await click('button', en.backToList)
    await click('tab', en.tabBrowse)
    expect(search()).toHaveProperty('value', 'cal')
    expect(screen.queryByRole('button', { name: en.openDetail.replace('{name}', 'notes') })).toBeNull()
    expect(page.request).toHaveBeenCalledOnce()
    expect(page.list).toHaveBeenCalledOnce()
  })
})
