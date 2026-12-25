/** Installed Claude and Codex plugins with a switch for each component fi can use. */
import { useMemo, useState, type ReactNode } from 'react'
import { Button, IconChevronRightOutlineRegular, Input, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  IntegrationRequest, IntegrationSettings, ManagedPlugin, ManagedPluginId, PluginContentItem, PluginContents, PluginContentsTarget,
} from '@deepseek-ai/dsh-plugin-compat/types'
import { ContentList, IgnoredSettings, useContents } from './Contents.tsx'
import type { Translate } from './presentation.ts'
import css from './IntegrationPage.module.css'

type Run = (action: IntegrationRequest) => Promise<IntegrationSettings | null | undefined>
type Server = IntegrationSettings['servers'][number]

/**
 * Show installed plugins and the local import form. One plugin is open at a time.
 * @param props - registry snapshot, pending state, Host actions and the shared MCP server row.
 * @returns the installed plugin list.
 */
export function InstalledPlugins({ t, settings, busy, run, contents, serverRow, open, setOpen }: {
  t: Translate
  settings: IntegrationSettings
  busy: boolean
  run: Run
  contents: (target: PluginContentsTarget) => Promise<PluginContents | null>
  serverRow: (entry: Server) => ReactNode
  open: ManagedPluginId | undefined
  setOpen: (id: ManagedPluginId | undefined) => void
}): ReactNode {
  const [path, setPath] = useState('')
  const { revision, plugins, servers } = settings
  return <>
    {plugins.length === 0 ? <div className={css.hint}>{t('emptyLocal')}</div> : null}
    {plugins.map(plugin => <InstalledPlugin key={plugin.id} t={t} plugin={plugin} revision={revision} busy={busy} run={run}
      contents={contents} servers={servers.filter(entry => entry.plugin?.id === plugin.id)} serverRow={serverRow}
      open={open === plugin.id} toggle={() => { setOpen(open === plugin.id ? undefined : plugin.id) }} />)}
    <form className={css.box} onSubmit={(event) => {
      event.preventDefault()
      if (!busy && path.trim()) void run({ action: 'import', revision, path: path.trim() }).then((next) => { if (next) setPath('') })
    }}>
      <label className={css.field}>{t('folder')}
        <Input required value={path} disabled={busy} onChange={(event) => { setPath(event.target.value) }} />
      </label>
      <div className={css.row}>
        <div className={css.grow}>{t('importInfo')}</div>
        <Button variant="primary" type="submit" disabled={busy || !path.trim()}>{t('importLocal')}</Button>
      </div>
    </form>
  </>
}

function InstalledPlugin({ t, plugin, servers, revision, busy, run, contents, serverRow, open, toggle }: {
  t: Translate
  plugin: ManagedPlugin
  servers: readonly Server[]
  revision: number
  busy: boolean
  run: Run
  contents: (target: PluginContentsTarget) => Promise<PluginContents | null>
  serverRow: (entry: Server) => ReactNode
  open: boolean
  toggle: () => void
}): ReactNode {
  const { id, name, items } = plugin
  const [confirm, setConfirm] = useState<'rescan' | 'remove'>()
  const target = useMemo(() => open ? { kind: 'installed', id } as const : undefined, [open, id])
  const { value, failure, retry } = useContents(contents, target, revision)
  // The registry already names every switchable component, so the switches never wait for the files.
  const listed: readonly PluginContentItem[] = value?.items
    ?? items.map(item => ({ id: item.id, kind: item.kind, name: item.name, supported: true, ...item.hook && { hook: item.hook } }))
  const selected = (item: PluginContentItem) => items.find(entry => entry.id === item.id)
  return <section className={css.serverList} data-installed-plugin={name}>
    <div className={css.serverHeader}>
      <button type="button" className={css.disclosure} aria-expanded={open} onClick={toggle}>
        <span className={css.name}>{name}</span>
        <span className={css.hint}>{t(plugin.origin === 'claude' ? 'sourceClaude' : 'sourceCodex')}</span>
        <span className={css.hint}>{t('activeParts', { enabled: items.filter(item => item.enabled).length, total: items.length })}</span>
        <IconChevronRightOutlineRegular size={14} aria-hidden="true" />
      </button>
      <Switch checked={plugin.enabled} label={t('enableServer', { name })} disabled={busy}
        onChange={(enabled) => { void run({ action: 'enable', target: { kind: 'plugin', pluginId: id }, revision, enabled }) }} />
    </div>
    {open && <div className={css.body}>
      {value?.description && <div>{value.description}</div>}
      <div className={css.row}>
        <div className={css.grow}>{[value?.version, value?.publisher, plugin.path].filter(Boolean).join(' · ')}</div>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => { setConfirm('rescan') }}>{t('rescan')}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setConfirm('remove') }}>{t('remove')}</Button>
      </div>
      {confirm && <div className={css.item}>
        <div className={css.grow}>{confirm === 'rescan' ? t('rescanWarning') : t('removePlugin', { name })}</div>
        <Button size="sm" disabled={busy} onClick={() => { setConfirm(undefined) }}>{t('cancel')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => {
          void run({ action: confirm, revision, id }).then(() => { setConfirm(undefined) })
        }}>{t(confirm === 'rescan' ? 'confirmRescan' : 'confirmRemove')}</Button>
      </div>}
      {value?.changed && <div role="alert" className={css.error}>{t('filesChanged')}</div>}
      {failure !== undefined && <div role="alert" className={css.error}>{failure} <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button></div>}
      {!plugin.enabled && <span className={css.hint}>{t('pluginDisabled')}</span>}
      <ContentList t={t} items={listed}
        row={(item) => {
          const entry = item.kind === 'mcp' ? servers.find(server => server.plugin?.item === item.name) : undefined
          return entry && <>{serverRow(entry)}{item.ignored && <IgnoredSettings t={t} names={item.ignored} />}</>
        }}
        control={(item) => {
          if (!item.supported) return null
          const entry = selected(item)
          // Only servers and hooks can be removed. Other missing components became usable with a newer fi.
          if (!entry) return <span className={css.hint}>{t(item.kind === 'mcp' || item.kind === 'hook' ? 'componentRemoved' : 'componentNew')}</span>
          return <Switch label={t('enableServer', { name: entry.name })} checked={entry.enabled}
            disabled={busy || !plugin.enabled || (entry.kind === 'hook' && !entry.hook && !entry.enabled)}
            onChange={(enabled) => {
              void run({ action: 'enable', revision, enabled, target: { kind: entry.kind, pluginId: id, itemId: entry.id } })
            }} />
        }} />
      {/* The row of an unsupported component already gives its reason. */}
      {plugin.diagnostics.filter(({ code }) => code !== 'unsupported-component')
        .map(({ message }, index) => <div className={css.hint} key={index}>{message}</div>)}
    </div>}
  </section>
}
