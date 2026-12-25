// @vitest-environment jsdom
/** Repository form and catalog: what each control sends to the Host and what the catalog shows. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IntegrationRequest, IntegrationSettings } from '@deepseek-ai/dsh-plugin-compat/types'
import type { ManagedPluginId } from '@deepseek-ai/dsh-plugin-compat/types'
import { Repositories } from '../src/client/Repositories.tsx'
import type { Translate } from '../src/client/presentation.ts'
import { en, type PluginManagerLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

const t = ((key: PluginManagerLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as Translate

const settings: IntegrationSettings = {
  revision: 3, servers: [],
  plugins: [{ id: 'p1' as ManagedPluginId, name: 'calendar', origin: 'codex', path: '/plugins/calendar', removable: true, enabled: true, items: [], diagnostics: [] }],
  repositories: [{ repo: 'team/catalog', origin: 'codex', plugins: [
    { name: 'calendar', path: 'plugins/calendar' },
    { name: 'notes', path: 'plugins/notes', description: 'Keeps meeting minutes' },
  ] }],
}

type Run = (action: IntegrationRequest) => Promise<IntegrationSettings | null | undefined>

function show(pending?: IntegrationRequest, next: IntegrationSettings | null | undefined = settings, value = settings) {
  const run = vi.fn<Run>().mockResolvedValue(next)
  const view = render(<Repositories t={t} settings={value} pending={pending} run={run} />)
  return { run, view }
}

const input = (): HTMLElement => screen.getByLabelText(en.repo)
const submit = async (): Promise<void> => { await act(async () => { fireEvent.submit(input().closest('form') ?? input()) }) }

describe('adding a repository', () => {
  it('keeps the typed address when the Host did not add it, so the user can correct it', async () => {
    const { run } = show(undefined, null)
    fireEvent.change(input(), { target: { value: 'team/missing' } })
    await submit()
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'repository', operation: 'add', revision: 3, repo: 'team/missing' })
    expect(input()).toHaveProperty('value', 'team/missing')
  })

  it.each([
    ['a blank address', '   ', undefined],
    ['another request is pending', 'team/other', { action: 'list' } as const],
  ])('sends nothing for %s', async (_name, value, pending) => {
    const { run } = show(pending)
    fireEvent.change(input(), { target: { value } })
    expect(screen.getByRole('button', { name: en.addRepo })).toHaveProperty('disabled', true)
    await submit()
    expect(run).not.toHaveBeenCalled()
  })
})

describe('catalog', () => {
  it('marks installed plugins and searches descriptions', () => {
    show()
    const installed = screen.getByRole('button', { name: 'Install calendar' })
    expect(installed.textContent).toBe(en.alreadyInstalled)
    expect(installed).toHaveProperty('disabled', true)
    expect(screen.getByText('Keeps meeting minutes')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.searchPlugins), { target: { value: ' MINUTES ' } })
    expect(screen.queryByText('calendar')).toBeNull()
    expect(screen.getByText('notes')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(en.searchPlugins), { target: { value: 'absent' } })
    expect(screen.getByText(en.noMatches)).toBeTruthy()
  })

  it('labels only the plugin being installed and disables the other actions', () => {
    show({ action: 'install', revision: 3, repo: 'team/catalog', name: 'notes' }, settings, { ...settings, plugins: [] })
    expect(screen.getByRole('button', { name: 'Install notes' }).textContent).toBe(en.installingPlugin)
    expect(screen.getByRole('button', { name: 'Install calendar' }).textContent).toBe(en.installPlugin)
    for (const name of ['Install calendar', en.refresh, en.removeRepo]) expect(screen.getByRole('button', { name })).toHaveProperty('disabled', true)
  })

  it('refreshes a repository and removes it only after confirmation', async () => {
    const { run } = show()
    fireEvent.click(screen.getByRole('button', { name: en.refresh }))
    expect(run).toHaveBeenLastCalledWith({ action: 'repository', operation: 'refresh', revision: 3, repo: 'team/catalog' })
    fireEvent.click(screen.getByRole('button', { name: en.removeRepo }))
    fireEvent.click(screen.getByRole('button', { name: en.cancel }))
    expect(run).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: en.removeRepo }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.confirmRemove })) })
    expect(run).toHaveBeenLastCalledWith({ action: 'repository', operation: 'remove', revision: 3, repo: 'team/catalog' })
    expect(screen.getByRole('button', { name: en.removeRepo })).toBeTruthy()
  })

  it('offers only the form when the registry has no repositories', () => {
    const { repositories: _, ...bare } = settings
    show(undefined, settings, bare)
    expect(input()).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.removeRepo })).toBeNull()
  })
})
