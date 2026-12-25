/** Everything a plugin declares, grouped by kind. Bodies stay collapsed until opened. */
import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { IconChevronRightOutlineRegular, Input, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PluginContentItem, PluginContents, PluginContentsTarget } from '@deepseek-ai/dsh-plugin-compat/types'
import { HookDetails } from './HookSettingsPage.tsx'
import type { PluginManagerLocaleKey } from './locales.ts'
import type { Translate } from './presentation.ts'
import css from './IntegrationPage.module.css'

/** Lists beyond this length get a search field. */
const SEARCH_THRESHOLD = 10

const GROUPS = [
  ['skill', 'contentSkills'], ['prompt', 'contentPrompts'], ['agent', 'contentAgents'], ['mcp', 'mcp'], ['lsp', 'componentLsp'], ['hook', 'hooks'],
  ['other', 'contentOther'],
] as const satisfies readonly (readonly [PluginContentItem['kind'], PluginManagerLocaleKey])[]

/** Component names from plugin manifests. Names a newer manifest adds are shown as written. */
const COMPONENT_LABELS: Readonly<Partial<Record<string, PluginManagerLocaleKey>>> = {
  agents: 'contentAgents', commands: 'contentPrompts', lspServers: 'componentLsp', apps: 'componentApps', workflows: 'componentWorkflows',
  outputStyles: 'componentStyles', channels: 'componentChannels', dependencies: 'componentDependencies', userConfig: 'componentConfig',
}

/**
 * Read a plugin's contents and keep the last result while a newer one loads.
 * @param load - Host request.
 * @param target - plugin to read, or undefined to read nothing.
 * @param version - reads again when it changes.
 * @returns the contents or the reason they are missing, with a retry action.
 */
export function useContents(
  load: (target: PluginContentsTarget) => Promise<PluginContents | null>, target: PluginContentsTarget | undefined, version: number,
): { value?: PluginContents | null; failure?: string; retry: () => void } {
  const [state, setState] = useState<{ value?: PluginContents | null; failure?: string }>({})
  const [attempt, setAttempt] = useState(0)
  const key = target && JSON.stringify(target)
  useEffect(() => {
    if (key === undefined) return
    let current = true
    load(JSON.parse(key) as PluginContentsTarget).then(
      (value) => { if (current) setState({ value }) },
      (failure: unknown) => { if (current) setState({ failure: failure instanceof Error ? failure.message : String(failure) }) },
    )
    return () => { current = false }
  }, [load, key, version, attempt])
  return { ...state, retry: () => { setState({}); setAttempt(value => value + 1) } }
}

/**
 * List components with their descriptions and an optional control for each.
 * @param props - components, localized copy, and renderers for a component's control or its whole row.
 * @returns one section for each kind that occurs.
 */
export function ContentList({ t, items, control, row }: {
  t: Translate
  items: readonly PluginContentItem[]
  control?: (item: PluginContentItem) => ReactNode
  row?: (item: PluginContentItem) => ReactNode
}): ReactNode {
  const [query, setQuery] = useState('')
  const words = query.trim().toLowerCase()
  const matches = items.filter(item => `${item.name} ${item.description ?? ''}`.toLowerCase().includes(words))
  return <div className={css.stack}>
    {items.length > SEARCH_THRESHOLD && <Input type="search" aria-label={t('searchContents')} placeholder={t('searchContents')}
      value={query} onChange={(event) => { setQuery(event.target.value) }} />}
    {matches.length === 0 && <span className={css.hint}>{t(items.length ? 'noContentMatches' : 'contentEmpty')}</span>}
    {GROUPS.map(([kind, label]) => {
      const group = matches.filter(item => item.kind === kind)
      return group.length > 0 && <section key={kind} className={css.group} aria-label={t(label)} data-plugin-contents={kind}>
        <h4 className={css.groupTitle}>{t(label)}<span className={css.hint}>{group.length}</span></h4>
        <div className={css.serverList}>
          {group.map(item => <Fragment key={item.id}>
            {row?.(item) ?? <ContentRow t={t} item={item} control={control?.(item)} />}
          </Fragment>)}
        </div>
      </section>
    })}
  </div>
}

/**
 * Name declared settings that have no effect, so a person does not rely on them.
 * @param props - localized copy and setting names.
 * @returns one line of text.
 */
export function IgnoredSettings({ t, names }: { t: Translate; names: readonly string[] }): ReactNode {
  return <div className={css.hint}>{t('contentIgnored', { names: names.join(', ') })}</div>
}

function ContentRow({ t, item, control }: { t: Translate; item: PluginContentItem; control: ReactNode }): ReactNode {
  const [open, setOpen] = useState(false)
  const { kind, name, description, supported, reason, ignored, text, truncated, hook, server } = item
  const label = kind === 'other' ? COMPONENT_LABELS[name] : undefined
  const head = <>
    <span className={css.contentName}>
      <span className={css.name}>{label ? t(label) : name}</span>
      {description && <span className={css.contentDesc}>{description}</span>}
    </span>
    {!supported && <Tag tone="neutral">{t('notUsed')}</Tag>}
    {server?.missing && <Tag tone="warning">{t('programMissing')}</Tag>}
  </>
  return <div className={css.server}>
    <div className={css.serverHeader}>
      {text || hook || server || reason || ignored
        ? <button type="button" className={css.disclosure} aria-expanded={open} onClick={() => { setOpen(!open) }}>
          {head}<IconChevronRightOutlineRegular size={14} aria-hidden="true" />
        </button>
        : <div className={css.contentHead}>{head}</div>}
      {control}
    </div>
    {open && <div className={css.body}>
      {reason && <div className={css.hint}>{t('contentReason', { reason })}</div>}
      {ignored && <IgnoredSettings t={t} names={ignored} />}
      {hook && <HookDetails t={t} hook={hook} />}
      {server && <>
        {server.missing && <div role="note">{t('programMissingInfo', { program: server.missing })}</div>}
        <div>{t(server.transport === 'stdio' ? 'localProcess' : 'remoteHttp')}</div>
        <code className={css.command}>{server.target}</code>
        {server.extensions && <div className={css.hint}>{t('contentExtensions', { extensions: server.extensions.join(', ') })}</div>}
        {server.keys.length > 0 && <div className={css.hint}>{t('contentKeys', { keys: server.keys.join(', ') })}</div>}
        {server.variables && <div className={css.hint}>{t('contentValues', { names: server.variables.join(', ') })}</div>}
      </>}
      {text && <pre className={`${css.command} ${css.document}`} tabIndex={0} aria-label={name}>{text}</pre>}
      {truncated && <div className={css.hint}>{t('contentTruncated')}</div>}
    </div>}
  </div>
}
