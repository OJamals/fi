/** Popular plugins from each publisher, with a review page before anything is installed. */
import clsx from 'clsx'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, IconChevronLeftOutlineMedium, Input, SegmentedControl, StateDot, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  DirectoryEntry, DirectoryImage, DirectorySource, IntegrationRequest, IntegrationSettings, ManagedPluginId, PluginContents,
  PluginContentsTarget, PluginDirectory,
} from '@deepseek-ai/dsh-plugin-compat/types'
import { ContentList, useContents } from './Contents.tsx'
import type { CardParts } from './PluginCard.tsx'
import type { Translate } from './presentation.ts'
import css from './IntegrationPage.module.css'

/** Entries added by each "Show more". */
const PAGE_SIZE = 24
/** Typing pauses this long before images load for the new results. */
const IMAGE_DELAY_MS = 150
const SOURCES = ['claude', 'codex', 'dsh'] as const satisfies readonly DirectorySource[]
const sourceLabels = { claude: 'sourceClaude', codex: 'sourceCodex', dsh: 'sourceFi' } as const
const rankings = { installs: 'rankInstalls', downloads: 'rankDownloads', catalog: 'rankCatalog' } as const

/** Host reads and page navigation used by the directory. */
export interface DirectoryActions {
  /** Read one publisher's list. Null means the Host disabled integrations. */
  readonly list: (source: DirectorySource) => Promise<PluginDirectory | null>
  /** Deliver images for the named entries until all are read or the signal aborts. */
  readonly images: (
    source: DirectorySource, names: readonly string[], receive: (image: DirectoryImage) => void, signal: AbortSignal,
  ) => Promise<void>
  readonly contents: (target: PluginContentsTarget) => Promise<PluginContents | null>
  /** Open the npm installation dialog with this package entered. */
  readonly installPackage: (name: string) => void
  /** Open an installed npm package's page. */
  readonly openPackage: (name: string) => void
  /** Active interface language, used to format counts. */
  readonly language: () => string
}

/**
 * Move an element into view after the page replaces its content. The page keeps its scroll position otherwise.
 * @param element - element to show, if it is rendered.
 * @param block - where it lands in the visible area.
 */
export function reveal(element: Element | null | undefined, block: 'start' | 'center'): void {
  // jsdom has no layout and omits this method.
  if (element && typeof element.scrollIntoView === 'function') element.scrollIntoView({ block })
}

/**
 * Browse one publisher at a time and open an entry to review it.
 * @param props - registry snapshot, Host actions and installed npm packages.
 * @returns the entry list, or the open entry.
 */
export function Directory({ t, settings, pending, run, actions, packages, cards, onManage }: {
  t: Translate
  settings: IntegrationSettings
  pending: IntegrationRequest | undefined
  run: (action: IntegrationRequest) => Promise<IntegrationSettings | null | undefined>
  actions: DirectoryActions
  packages: ReadonlySet<string>
  cards: CardParts
  onManage: (id: ManagedPluginId) => void
}): ReactNode {
  const { CardHead, ListSkeleton, PackageArtwork, css: page } = cards
  const id = useId()
  const [source, setSource] = useState<DirectorySource>('claude')
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState(PAGE_SIZE)
  const [open, setOpen] = useState('')
  const [lists, setLists] = useState<Partial<Record<DirectorySource, PluginDirectory | 'failed'>>>({})
  const [attempt, setAttempt] = useState(0)
  const entries = useRef<HTMLUListElement>(null)
  const closed = useRef('')
  useEffect(() => {
    if (open === '') reveal(entries.current?.querySelector(`[data-directory-entry="${closed.current}"]`), 'center')
    closed.current = open
  }, [open])
  useEffect(() => {
    let current = true
    const store = (value: PluginDirectory | 'failed'): void => { if (current) setLists(previous => ({ ...previous, [source]: value })) }
    actions.list(source).then((value) => { store(value ?? 'failed') }, () => { store('failed') })
    return () => { current = false }
  }, [actions, source, attempt])

  const list = lists[source]
  const directory = list === 'failed' ? undefined : list
  const words = query.trim().toLowerCase()
  const matches = directory?.entries.filter(({ name, title, description, publisher, category }) =>
    [name, title, description, publisher, category].join(' ').toLowerCase().includes(words)) ?? []
  const visible = matches.slice(0, shown)
  const images = useImages(actions, source, visible)
  const installedId = (entry: DirectoryEntry): ManagedPluginId | undefined =>
    settings.plugins.find(plugin => plugin.origin === source && plugin.name === entry.name)?.id
  const isInstalled = (entry: DirectoryEntry): boolean => source === 'dsh' ? packages.has(entry.name) : installedId(entry) !== undefined
  const count = ({ count: value }: DirectoryEntry): string | undefined => value === undefined ? undefined
    : t(source === 'dsh' ? 'downloadCount' : 'installCount', {
      count: new Intl.NumberFormat(actions.language(), { notation: 'compact', maximumFractionDigits: 1 }).format(value),
    })

  // The key restarts decoding when an image arrives after the default artwork.
  const artwork = (image: string | undefined): ReactNode => <PackageArtwork key={image} src={image} />

  const selected = directory?.entries.find(entry => entry.name === open)
  if (selected) {
    return <DirectoryDetail key={source + ':' + selected.name} t={t} entry={selected} source={source} count={count(selected)}
      icon={<span className={page.cardIcon} aria-hidden="true">{artwork(images.get(source + ':' + selected.name))}</span>} actions={actions} installed={isInstalled(selected)} installedPlugins={settings.plugins}
      busy={pending !== undefined} installing={pending?.action === 'add'} onBack={() => { setOpen('') }} onManage={onManage}
      onInstall={(fingerprint) => {
        /* v8 ignore next -- fi packages install through the npm dialog and never offer this action */
        if (source === 'dsh') return
        void run({ action: 'add', revision: settings.revision, source, name: selected.name, fingerprint }).then((next) => {
          const added = next?.plugins.find(plugin => settings.plugins.every(item => item.id !== plugin.id))
          if (added) { setOpen(''); onManage(added.id) }
        })
      }} />
  }
  return <>
    <div className={css.directoryBar}>
      <SegmentedControl id={id} label={t('directorySource')} value={source} options={SOURCES.map(value => ({ value, label: t(sourceLabels[value]) }))}
        onChange={(value) => { setSource(value); setShown(PAGE_SIZE) }} />
      <Input className={clsx(css.grow)} type="search" aria-label={t('searchPlugins')} placeholder={t('searchPlugins')} value={query}
        onChange={(event) => { setQuery(event.target.value); setShown(PAGE_SIZE) }} />
    </div>
    <div className={css.stack} role="tabpanel" id={`${id}-${source}-panel`} aria-labelledby={`${id}-${source}`}>
      {list === undefined && <ListSkeleton label={t('loading')} />}
      {list === 'failed' && <Notice t={t} text={t('directoryFailed')} retry={() => { setAttempt(value => value + 1) }} />}
      {directory && directory.state !== 'current' && <Notice t={t} text={t(directory.state === 'stale' ? 'directoryStale' : 'directoryStarter')}
        retry={() => { setAttempt(value => value + 1) }} />}
      {directory && <>
        <div className={css.hint}>{t(rankings[directory.ranking])}</div>
        {matches.length === 0 && <span className={css.hint}>{t('noMatches')}</span>}
        <ul ref={entries} className={page.cards}>
          {visible.map(entry => <li key={entry.name} className={`${page.card} ${page.cardLink}`} data-directory-entry={entry.name}>
            <CardHead title={entry.title} t={t} onOpen={() => { setOpen(entry.name) }}
              icon={artwork(images.get(source + ':' + entry.name))}
              tags={isInstalled(entry) && <Tag tone="success">{t('alreadyInstalled')}</Tag>}
              description={entry.description}
              end={<span className={css.hint}>{count(entry)}</span>} />
          </li>)}
        </ul>
        {matches.length > shown && <div className={css.more}>
          <Button variant="outline" size="sm" onClick={() => { setShown(shown + PAGE_SIZE) }}>{t('showMore')}</Button>
        </div>}
      </>}
    </div>
  </>
}

/** Read images for entries on screen once each, and keep them while the page is open. */
function useImages(actions: DirectoryActions, source: DirectorySource, visible: readonly DirectoryEntry[]): ReadonlyMap<string, string> {
  const [images, setImages] = useState<ReadonlyMap<string, string>>(new Map())
  const settled = useRef(new Set<string>())
  const names = visible.map(entry => entry.name).join('\n')
  useEffect(() => {
    const missing = names.split('\n').filter(name => name && !settled.current.has(source + ':' + name))
    if (!missing.length) return
    const lifetime = new AbortController()
    const settle = (name: string): void => { settled.current.add(source + ':' + name) }
    const timer = setTimeout(() => {
      actions.images(source, missing, ({ name, image }) => {
        if (lifetime.signal.aborted) return
        settle(name)
        setImages(previous => new Map(previous).set(source + ':' + name, image))
      }, lifetime.signal).then(() => { if (!lifetime.signal.aborted) missing.forEach(settle) }, () => {
        // Cards keep their default artwork. The next change of the visible list asks again.
      })
    }, IMAGE_DELAY_MS)
    return () => { clearTimeout(timer); lifetime.abort() }
  }, [actions, source, names])
  return images
}

function Notice({ t, text, retry }: { t: Translate; text: string; retry: () => void }): ReactNode {
  return <div role="alert" className={css.error}>{text} <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button></div>
}

function DirectoryDetail({
  t, entry, source, count, icon, actions, installed, installedPlugins, busy, installing, onBack, onInstall, onManage,
}: {
  t: Translate
  entry: DirectoryEntry
  source: DirectorySource
  count: string | undefined
  icon: ReactNode
  actions: DirectoryActions
  installed: boolean
  installedPlugins: IntegrationSettings['plugins']
  busy: boolean
  installing: boolean
  onBack: () => void
  onInstall: (fingerprint: string) => void
  onManage: (id: ManagedPluginId) => void
}): ReactNode {
  const target = useMemo(() => source !== 'dsh' && entry.available ? { kind: 'directory', source, name: entry.name } as const : undefined, [source, entry])
  const { value, failure, retry } = useContents(actions.contents, target, 0)
  const top = useRef<HTMLElement>(null)
  useEffect(() => { reveal(top.current, 'start') }, [])
  // A plugin's own manifest may use another name than the catalog.
  const plugin = installedPlugins.find(item => item.origin === source && (item.name === entry.name || item.name === value?.name))
  const problems = value?.problems ?? []
  const usable = value?.items.some(item => item.supported)
  const publisher = entry.publisher ?? value?.publisher
  const homepage = entry.homepage ?? value?.homepage
  let action: ReactNode = null
  if (source === 'dsh') {
    action = installed
      ? <Button size="sm" variant="outline" onClick={() => { actions.openPackage(entry.name) }}>{t('managePlugin')}</Button>
      : <Button size="sm" variant="primary" onClick={() => { actions.installPackage(entry.name) }}>{t('reviewInstall')}</Button>
  } else if (plugin) {
    action = <Button size="sm" variant="outline" onClick={() => { onManage(plugin.id) }}>{t('managePlugin')}</Button>
  } else if (value && usable && !problems.length) {
    action = <Button size="sm" variant="primary" disabled={busy} onClick={() => { onInstall(value.fingerprint) }}>
      {t(installing ? 'installingPlugin' : 'installPlugin')}
    </Button>
  }
  return <article ref={top} className={css.stack} aria-label={entry.title} data-directory-detail={entry.name}>
    <div className={css.back}><Button size="sm" variant="ghost" icon={<IconChevronLeftOutlineMedium size={16} />} onClick={onBack}>{t('backToDirectory')}</Button></div>
    <div className={css.detailHead}>
      {icon}
      <div className={css.grow}>
        <strong>{value?.title ?? entry.title}</strong>
        <div>{[publisher && t('publishedBy', { name: publisher }), entry.category, value?.version, value?.license, count].filter(Boolean).join(' · ')}</div>
      </div>
      {homepage && <a className={css.link} href={homepage} target="_blank" rel="noopener noreferrer">{t('openWebsite')}</a>}
      {action}
    </div>
    <p className={css.description}>{value?.description ?? entry.description}</p>
    {source === 'dsh' && !installed && <div className={css.hint}>{t('packageInfo')}</div>}
    {source !== 'dsh' && !entry.available && <div className={css.hint}>{t('notDownloadable')}</div>}
    {failure !== undefined && <Notice t={t} text={failure} retry={retry} />}
    {target && !value && failure === undefined && <div className={css.spinner} role="status" aria-label={t('loadingContents')}><StateDot state="ongoing" size={18} /></div>}
    {value && <>
      {problems.length > 0
        ? <div role="alert" className={css.error}>{t('cannotInstall')}<ul>{problems.map(problem => <li key={problem}>{problem}</li>)}</ul></div>
        : <div className={css.hint}>{t(usable ? 'addInfo' : 'nothingUsable')}</div>}
      {value.starters.length > 0 && <section className={css.group}>
        <h4 className={css.groupTitle}>{t('starters')}</h4>
        <ul className={css.starters}>{value.starters.map(text => <li key={text}>{text}</li>)}</ul>
      </section>}
      <ContentList t={t} items={value.items} />
    </>}
  </article>
}
