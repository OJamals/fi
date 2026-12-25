// @vitest-environment jsdom
/** Plugin directory: browsing each publisher, reviewing an entry's contents and the action offered for it. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DirectoryEntry, DirectorySource, IntegrationRequest, IntegrationSettings, ManagedPlugin, ManagedPluginId, PluginContentItem,
  PluginContents, PluginContentsTarget, PluginDirectory,
} from '@deepseek-ai/dsh-plugin-compat/types'
import { ContentList } from '../src/client/Contents.tsx'
import { Directory, type DirectoryActions } from '../src/client/Directory.tsx'
import { cardParts } from '../src/client/PluginCard.tsx'
import type { Translate } from '../src/client/presentation.ts'
import { en, type PluginManagerLocaleKey } from '../src/client/locales.ts'

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { cleanup(); vi.useRealTimers() })

const t = ((key: PluginManagerLocaleKey, params?: Record<string, string | number>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])) as Translate

const entry = (name: string, over: Partial<DirectoryEntry> = {}): DirectoryEntry => ({ name, title: name, available: true, ...over })
const list = (source: DirectorySource, entries: DirectoryEntry[], over: Partial<PluginDirectory> = {}): PluginDirectory =>
  ({ source, entries, ranking: 'installs', state: 'current', ...over })
const contents = (over: Partial<PluginContents> = {}): PluginContents =>
  ({ name: 'notes', starters: [], items: [], problems: [], fingerprint: 'f1', ...over })
const part = (name: string, kind: PluginContentItem['kind'], over: Partial<PluginContentItem> = {}): PluginContentItem =>
  ({ id: `${kind}:${name}`, name, kind, supported: true, ...over })
const installed = (name: string, origin: 'claude' | 'codex' = 'claude', id = 'p1'): ManagedPlugin =>
  ({ id: id as ManagedPluginId, name, origin, path: `/plugins/${name}`, removable: true, enabled: true, items: [], diagnostics: [] })

type Lists = Partial<Record<DirectorySource, PluginDirectory | null | Error>>

async function open(lists: Lists, options: { plugins?: ManagedPlugin[]; packages?: string[] } = {}) {
  const settings: IntegrationSettings = { revision: 4, servers: [], plugins: options.plugins ?? [] }
  const actions = {
    list: vi.fn<DirectoryActions['list']>(async (source) => {
      const value = lists[source]
      if (value instanceof Error) throw value
      return value ?? null
    }),
    images: vi.fn<DirectoryActions['images']>().mockResolvedValue(undefined),
    contents: vi.fn<(target: PluginContentsTarget) => Promise<PluginContents | null>>().mockResolvedValue(contents()),
    installPackage: vi.fn(), openPackage: vi.fn(), language: () => 'en',
  }
  const run = vi.fn<(action: IntegrationRequest) => Promise<IntegrationSettings | null | undefined>>().mockResolvedValue(settings)
  const onManage = vi.fn()
  const page = (pending?: IntegrationRequest) =>
    <Directory t={t} settings={settings} pending={pending} run={run} actions={actions} cards={cardParts}
      packages={new Set(options.packages)} onManage={onManage} />
  let view!: ReturnType<typeof render>
  await act(async () => { view = render(page()) })
  return { actions, run, onManage, settings, view, setPending: (pending?: IntegrationRequest) => { view.rerender(page(pending)) } }
}

const click = async (name: string | RegExp): Promise<void> => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const source = async (name: string): Promise<void> => { await act(async () => { fireEvent.click(screen.getByRole('tab', { name })) }) }
const search = (value: string): void => { fireEvent.change(screen.getByLabelText(en.searchPlugins), { target: { value } }) }
const cards = (): (string | null)[] => screen.queryAllByRole('listitem').map(node => node.getAttribute('data-directory-entry'))
const settleImages = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(150) }) }

describe('browsing', () => {
  it('states how each publisher list is ordered and shows counts only where they exist', async () => {
    const page = await open({
      claude: list('claude', [entry('notes', { title: 'Notes', description: 'Reads notes.', count: 1_234_567 }), entry('quiet')]),
      codex: list('codex', [entry('calendar')], { ranking: 'catalog' }),
      dsh: list('dsh', [entry('dsh-notes', { count: 950 })], { ranking: 'downloads' }),
    }, { plugins: [installed('notes')], packages: ['dsh-notes'] })
    expect(screen.getByText(en.rankInstalls)).toBeTruthy()
    const [notes, quiet] = screen.getAllByRole('listitem')
    expect(notes?.textContent).toContain('Reads notes.')
    expect(notes?.textContent).toContain('1.2M installs')
    expect(notes?.textContent).toContain(en.alreadyInstalled)
    expect(quiet?.textContent).not.toMatch(/installs|Installed/)
    await source(en.sourceCodex)
    expect(screen.getByText(en.rankCatalog)).toBeTruthy()
    expect(cards()).toEqual(['calendar'])
    await source(en.sourceFi)
    expect(screen.getByText(en.rankDownloads)).toBeTruthy()
    expect(screen.getByRole('listitem').textContent).toContain('950 downloads a month')
    expect(screen.getByRole('listitem').textContent).toContain(en.alreadyInstalled)
    expect(page.actions.list.mock.calls).toEqual([['claude'], ['codex'], ['dsh']])
  })

  it('searches every visible field and adds entries in steps', async () => {
    const many = Array.from({ length: 30 }, (_, index) => entry(`plugin-${index}`))
    await open({ claude: list('claude', [...many, entry('last', { publisher: 'Acme', category: 'Design' })]) })
    expect(cards()).toHaveLength(24)
    await click(en.showMore)
    expect(cards()).toHaveLength(31)
    expect(screen.queryByRole('button', { name: en.showMore })).toBeNull()
    search(' acme notes ')
    expect(cards()).toEqual([])
    expect(screen.getByText(en.noMatches)).toBeTruthy()
    search('ACME')
    expect(cards()).toEqual(['last'])
    search('')
    expect(cards()).toHaveLength(24)
  })

  it('shows placeholders, then a retry for a list that cannot be read or is disabled', async () => {
    const lists = { claude: new Error('offline') as Error | PluginDirectory, codex: null }
    await open(lists)
    expect(screen.getByRole('alert').textContent).toContain(en.directoryFailed)
    lists.claude = list('claude', [entry('notes')])
    await click(en.retry)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(cards()).toEqual(['notes'])
    await source(en.sourceCodex)
    expect(screen.getByRole('alert').textContent).toContain(en.directoryFailed)
  })

  it.each([['stale', en.directoryStale], ['starter', en.directoryStarter]] as const)('keeps %s entries usable beside the notice', async (state, notice) => {
    const page = await open({ claude: list('claude', [entry('notes')], { state }) })
    expect(screen.getByRole('alert').textContent).toContain(notice)
    expect(cards()).toEqual(['notes'])
    await click(en.retry)
    expect(page.actions.list).toHaveBeenCalledTimes(2)
  })

  it('ignores a list that arrives after another publisher was selected', async () => {
    const page = await open({ codex: list('codex', [entry('calendar')]) })
    const late = Promise.withResolvers<PluginDirectory>()
    page.actions.list.mockReturnValueOnce(late.promise)
    await click(en.retry)
    await source(en.sourceCodex)
    await act(async () => { late.resolve(list('claude', [entry('notes')])) })
    expect(cards()).toEqual(['calendar'])
  })
})

describe('images', () => {
  const image = 'data:image/png;base64,AA=='

  it('requests images once per entry on screen, after typing pauses', async () => {
    const page = await open({ claude: list('claude', [entry('notes'), entry('tasks')]) })
    search('notes')
    page.actions.images.mockImplementationOnce(async (_source, _names, receive) => { receive({ name: 'notes', image }) })
    await settleImages()
    expect(page.actions.images).toHaveBeenCalledExactlyOnceWith('claude', ['notes'], expect.any(Function), expect.any(AbortSignal))
    expect(page.view.container.querySelector('img')?.getAttribute('src')).toBe(image)
    search('')
    await settleImages()
    expect(page.actions.images.mock.lastCall?.[1]).toEqual(['tasks'])
    search('notes')
    await settleImages()
    expect(page.actions.images).toHaveBeenCalledTimes(2)
  })

  it('stops a request that is no longer needed, ignores what it still delivers and asks again after a failure', async () => {
    const page = await open({ claude: list('claude', [entry('notes'), entry('tasks')]) })
    page.actions.images.mockRejectedValueOnce(new Error('offline'))
    await settleImages()
    const held = Promise.withResolvers<undefined>()
    page.actions.images.mockReturnValueOnce(held.promise)
    search('tasks')
    await settleImages()
    expect(page.actions.images.mock.lastCall?.[1]).toEqual(['tasks'])
    const [, , receive, signal] = page.actions.images.mock.lastCall!
    search('notes')
    expect(signal.aborted).toBe(true)
    await act(async () => { receive({ name: 'tasks', image }); held.resolve(undefined) })
    search('tasks')
    expect(page.view.container.querySelector('img')).toBeNull()
    await settleImages()
    expect(page.actions.images.mock.lastCall?.[1]).toEqual(['tasks'])
  })
})

describe('reviewing an entry', () => {
  it('reads the contents, installs the reviewed copy and opens the plugin that was added', async () => {
    const page = await open({ claude: list('claude', [entry('notes', { title: 'Notes', publisher: 'Team', category: 'work', count: 1200, homepage: 'https://notes.example/' })]) }, { plugins: [installed('other', 'codex', 'p0')] })
    const answer = Promise.withResolvers<PluginContents>()
    page.actions.contents.mockReturnValueOnce(answer.promise)
    await click(/Notes/)
    expect(screen.getByRole('status', { name: en.loadingContents })).toBeTruthy()
    expect(screen.queryByRole('button', { name: en.installPlugin })).toBeNull()
    await act(async () => {
      answer.resolve(contents({ title: 'Notes app', description: 'Reads all notes.', version: '1.0.0', license: 'MIT', starters: ['Read my notes'], items: [part('read', 'skill')] }))
    })
    const detail = within(screen.getByRole('article', { name: 'Notes' }))
    expect(detail.getByText('Notes app')).toBeTruthy()
    expect(detail.getByText('By Team · work · 1.0.0 · MIT · 1.2K installs')).toBeTruthy()
    expect(detail.getByText('Reads all notes.')).toBeTruthy()
    expect(detail.getByText('Read my notes')).toBeTruthy()
    expect(detail.getByText(en.addInfo)).toBeTruthy()
    expect(detail.getByRole('link', { name: en.openWebsite }).getAttribute('href')).toBe('https://notes.example/')
    await click(en.installPlugin)
    expect(page.run).toHaveBeenCalledExactlyOnceWith({ action: 'add', revision: 4, source: 'claude', name: 'notes', fingerprint: 'f1' })
    expect(page.onManage).not.toHaveBeenCalled()
    page.run.mockResolvedValueOnce({ ...page.settings, plugins: [...page.settings.plugins, installed('notes', 'claude', 'p9')] })
    await click(en.installPlugin)
    expect(page.onManage).toHaveBeenCalledExactlyOnceWith('p9')
    expect(cards()).toEqual(['notes'])
  })

  it('names the running installation and locks the action during any other change', async () => {
    const page = await open({ claude: list('claude', [entry('notes')]) })
    page.actions.contents.mockResolvedValue(contents({ items: [part('read', 'skill')] }))
    await click(/notes/)
    page.setPending({ action: 'add', source: 'claude', name: 'notes', revision: 4, fingerprint: 'f1' })
    expect(screen.getByRole('button', { name: en.installingPlugin })).toHaveProperty('disabled', true)
    page.setPending({ action: 'list' })
    expect(screen.getByRole('button', { name: en.installPlugin })).toHaveProperty('disabled', true)
  })

  it.each([
    ['problems', { problems: ['Unknown field "scopes"'], items: [part('read', 'skill')] }, 'Unknown field "scopes"'],
    ['nothing fi can use', { items: [part('plan', 'prompt', { supported: false })] }, en.nothingUsable],
  ])('explains a plugin with %s and offers no installation', async (_case, value, text) => {
    const page = await open({ claude: list('claude', [entry('notes', { description: 'From the catalog.' })]) })
    page.actions.contents.mockResolvedValue(contents({ ...value, publisher: 'Team', homepage: 'https://team.example/' }))
    await click(/notes/)
    expect(screen.getByText(text)).toBeTruthy()
    expect(screen.getByText('From the catalog.')).toBeTruthy()
    expect(screen.getByText('By Team')).toBeTruthy()
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://team.example/')
    expect(screen.queryByRole('button', { name: en.installPlugin })).toBeNull()
  })

  it('explains an entry without a verifiable download and does not request it', async () => {
    const page = await open({ claude: list('claude', [entry('remote', { available: false })]) })
    await click(/remote/)
    expect(screen.getByText(en.notDownloadable)).toBeTruthy()
    expect(page.actions.contents).not.toHaveBeenCalled()
    await click(en.backToDirectory)
    expect(cards()).toEqual(['remote'])
  })

  it('retries contents that cannot be read', async () => {
    const page = await open({ claude: list('claude', [entry('notes')]) })
    page.actions.contents.mockRejectedValueOnce(new Error('This plugin is too large'))
    await click(/notes/)
    expect(screen.getByRole('alert').textContent).toContain('This plugin is too large')
    page.actions.contents.mockResolvedValueOnce(contents({ items: [part('read', 'skill')] }))
    await click(en.retry)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: en.installPlugin })).toBeTruthy()
  })

  it.each(['resolve', 'reject'] as const)('ignores contents that %s after the entry was closed', async (outcome) => {
    const page = await open({ claude: list('claude', [entry('notes'), entry('tasks')]) })
    const late = Promise.withResolvers<PluginContents>()
    page.actions.contents.mockReturnValueOnce(late.promise)
    await click(/notes/)
    await click(en.backToDirectory)
    await click(/tasks/)
    await act(async () => {
      if (outcome === 'resolve') late.resolve(contents({ title: 'Late' }))
      else late.reject(new Error('Late'))
    })
    expect(screen.queryByText('Late')).toBeNull()
  })

  it('opens an installed plugin, matching the name in its own manifest', async () => {
    const page = await open({ claude: list('claude', [entry('catalog-name')]) }, { plugins: [installed('other', 'codex', 'p0'), installed('own-name')] })
    page.actions.contents.mockResolvedValue(contents({ name: 'own-name', items: [part('read', 'skill')] }))
    await click(/catalog-name/)
    await click(en.managePlugin)
    expect(page.onManage).toHaveBeenCalledExactlyOnceWith('p1')
  })

  it('sends fi packages through the npm installation dialog', async () => {
    const page = await open({ dsh: list('dsh', [entry('dsh-notes'), entry('dsh-tasks')], { ranking: 'downloads' }) }, { packages: ['dsh-tasks'] })
    await source(en.sourceFi)
    await click(/dsh-notes/)
    expect(screen.getByText(en.packageInfo)).toBeTruthy()
    await click(en.reviewInstall)
    expect(page.actions.installPackage).toHaveBeenCalledExactlyOnceWith('dsh-notes')
    await click(en.backToDirectory)
    await click(/dsh-tasks/)
    await click(en.managePlugin)
    expect(page.actions.openPackage).toHaveBeenCalledExactlyOnceWith('dsh-tasks')
    expect(page.actions.contents).not.toHaveBeenCalled()
  })
})

it('shows the top of an opened entry and returns to its card', async () => {
  const shown: string[] = []
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value(this: HTMLElement, options: ScrollIntoViewOptions) {
    shown.push(`${this.dataset.directoryDetail ?? ''}${this.dataset.directoryEntry ?? ''} ${String(options.block)}`)
  } })
  try {
    await open({ claude: list('claude', [entry('notes'), entry('tasks')]) })
    expect(shown).toEqual([])
    await click(/tasks/)
    expect(shown).toEqual(['tasks start'])
    await click(en.backToDirectory)
    expect(shown).toEqual(['tasks start', 'tasks center'])
  } finally {
    if (descriptor) Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  }
})

describe('component list', () => {
  it('groups components with counts and opens the details each kind has', () => {
    render(<ContentList t={t} items={[
      part('read', 'skill', { description: 'Reads notes', text: 'Read the note.', truncated: true }),
      part('files', 'mcp', { server: { transport: 'stdio', target: './run --fast', keys: ['NOTES_KEY', 'TEAM'], variables: ['NOTES_KEY'] } }),
      part('web', 'mcp', { server: { transport: 'streamable-http', target: 'https://notes.example/mcp', keys: [] } }),
      part('types', 'lsp', { server: { transport: 'stdio', target: 'types --stdio', keys: [], extensions: ['.ts', '.tsx'], missing: 'types' } }),
      part('go', 'lsp', { server: { transport: 'stdio', target: 'gopls', keys: [], extensions: ['.go'] } }),
      part('Stop', 'hook', { hook: { command: 'echo done' } }),
      part('lspServers', 'other', { supported: false }), part('futureThing', 'other', { supported: false }),
    ]} />)
    const headings = screen.getAllByRole('heading').map(node => node.textContent)
    expect(headings).toEqual([`${en.contentSkills}1`, `${en.mcp}2`, `${en.componentLsp}2`, `${en.hooks}1`, `${en.contentOther}2`])
    expect(screen.queryByText('Read the note.')).toBeNull()
    // The missing program is visible before the row is opened.
    expect(screen.getByText(en.programMissing).closest('button')?.textContent).toBe(`types${en.programMissing}`)
    for (const node of screen.getAllByRole('button', { expanded: false })) fireEvent.click(node)
    expect(screen.getByLabelText('read').textContent).toBe('Read the note.')
    expect(screen.getByText(en.contentTruncated)).toBeTruthy()
    expect(screen.getByText('./run --fast')).toBeTruthy()
    expect(screen.getByText('Needs these variables: NOTES_KEY, TEAM')).toBeTruthy()
    expect(screen.getByText('You enter these values after installing: NOTES_KEY')).toBeTruthy()
    expect(screen.getByText('https://notes.example/mcp')).toBeTruthy()
    expect(screen.getByText('echo done')).toBeTruthy()
    expect(screen.getByRole('note').textContent).toBe('fi cannot find the program types. Install it on the computer that runs fi, then start a new session.')
    expect(screen.getByText('File types: .ts, .tsx')).toBeTruthy()
    // An unusable declaration without a server name keeps the general label.
    expect(screen.getAllByText(en.componentLsp)).toHaveLength(2)
    expect(screen.getByText('futureThing')).toBeTruthy()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('searches long lists by name and description and says when a plugin declares nothing', () => {
    const items = Array.from({ length: 11 }, (_, index) => part(`skill-${index}`, 'skill', { description: index === 7 ? 'Plans trips' : 'Other' }))
    const { rerender } = render(<ContentList t={t} items={items} />)
    const type = (value: string): void => { fireEvent.change(screen.getByLabelText(en.searchContents), { target: { value } }) }
    type('TRIPS')
    expect(screen.getByRole('region', { name: en.contentSkills }).textContent).toContain('skill-7')
    expect(screen.queryByText('skill-1')).toBeNull()
    type('absent')
    expect(screen.getByText(en.noContentMatches)).toBeTruthy()
    rerender(<ContentList t={t} items={[]} />)
    expect(screen.getByText(en.contentEmpty)).toBeTruthy()
  })
})
