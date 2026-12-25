// @vitest-environment jsdom
/** Plugins page: the Computer Use and repository entries, which stay reachable while the plugin list loads. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SettingsMirrorSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfigLedger } from '../src/client/config-ledger.ts'
import type { PluginManagerPageProps } from '../src/client/index.ts'
import { en, type PluginManagerLocaleKey } from '../src/client/locales.ts'
import type { PluginManagerState } from '../src/client/manager-store.ts'
import { createNavigationStore } from '../src/client/navigation-store.ts'
import { PluginManagerPage } from '../src/client/PluginManagerPage.tsx'

afterEach(cleanup)

const t = ((key: PluginManagerLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as PluginManagerPageProps['t']

function renderPage(status: PluginManagerState['status']) {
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
    items: [{ id: 'repositories', label: 'Plugin repositories' }, { id: 'computerUse', label: 'Computer Use' }],
    bundles: new Set(), rows: new Set(),
  })
  const unused = (): never => { throw new Error('The list and official-item views do not use this member') }
  const action = vi.fn()
  const props: PluginManagerPageProps = {
    t, actions: navigation.actions, useStore: bindSnapshotSelector(navigation),
    usePluginManager: bindSnapshotSelector(store), useConfigLedger: bindSnapshotSelector(ledger),
    useConfigurations: bindSnapshotSelector(createSnapshotStore<SettingsMirrorSnapshot>({ status: 'ready', error: null, view: undefined })),
    usePanelInfo: unused, useWorkspaces: unused, useSessions: unused, useSessionStatus: unused,
    useSessionRetainInfo: unused, useResource: unused, configForm: unused, resolveText: unused,
    ensure: action, refresh: action, openInstall: action, closeInstall: action, editInstallSpec: action, runInstall: action,
    cancelInstall: action, reconcileInstall: action, toggleInstallDetails: action, toggleRegistryOptions: action,
    chooseRegistry: action, changeRegistry: action, useGithubMirror: action, approveBuildsAndRetry: action,
    enableInstalled: action, clearHighlight: action, setEnabled: action, uninstall: action, confirm: action,
    cancelConfirm: action, setRowEnabled: action, dismissNotice: action,
    renderSlot: (_name, owner, opts) => 'view' in owner && owner.view === 'page' ? <form aria-label={`${opts?.only} form`} /> : null,
  }
  render(<PluginManagerPage {...props} />)
}

describe('integration entries', () => {
  it.each(['loading', 'ready'] as const)('opens Computer Use from its card and repositories from the header while %s', (status) => {
    renderPage(status)
    expect(screen.getByRole('heading', { name: en.integrationTitle })).toBeTruthy()
    // Repositories has a header button instead of a second card.
    expect(screen.queryByRole('button', { name: en.openDetail.replace('{name}', 'Plugin repositories') })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.openDetail.replace('{name}', 'Computer Use') }))
    expect(screen.getByRole('form', { name: 'computerUse form' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.backToList }))
    fireEvent.click(screen.getByRole('button', { name: en.repositories }))
    expect(screen.getByRole('form', { name: 'repositories form' })).toBeTruthy()
  })
})
