export { ComputerUsePage } from './ComputerUsePage.tsx'

/** Host-owned integrations. Each mutation replaces the displayed revision with the committed snapshot. */
import clsx from 'clsx'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button, Input, StateDot, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { IntegrationRequest, IntegrationSettings, ManualServer, McpConnectionView, ServerChange } from '@deepseek-ai/dsh-plugin-compat/types'
import type { ProfileMcpChange, ProfileMcpServer } from '@deepseek-ai/dsh-plugin-manager/types'
import type { IntegrationProps } from './IntegrationCard.tsx'
import { ServerRow } from './McpStatus.tsx'
import { HookDetails, HookSettingsPage } from './HookSettingsPage.tsx'
import { Repositories } from './Repositories.tsx'
import type { Translate } from './presentation.ts'
import css from './IntegrationPage.module.css'

type Saved = IntegrationSettings['servers'][number]
type Editor = Saved | 'new'
const itemLabels = { skill: 'skillKind', mcp: 'mcpKind', hook: 'hookKind' } as const

/**
 * Show the selected registry list, its consent controls and the active editor.
 * @param props - host action, card identity and localized copy.
 * @returns one integrations page.
 */
export function IntegrationPage({ t, request, kind, useMcpInventory, watchMcp, profileMcp }: IntegrationProps & { kind: 'repositories' | 'mcp' | 'hooks' }): ReactNode {
  const [settings, setSettings] = useState<IntegrationSettings | null>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState<IntegrationRequest>()
  const [profileRows, setProfileRows] = useState<ProfileMcpServer[]>([])
  const [changingProfile, setChangingProfile] = useState(false)
  const busy = pending !== undefined || changingProfile
  const [notice, setNotice] = useState<'savedIntegration' | 'profileSaved' | 'restartNotice' | 'rescanned' | 'unchanged'>()
  const [confirm, setConfirm] = useState('')
  const [editor, setEditor] = useState<Editor>()
  const [path, setPath] = useState('')
  const serial = useRef(0)
  const inventory = useMcpInventory(snapshot => snapshot)
  const [refresh, setRefresh] = useState(0)
  const [expanded, setExpanded] = useState('')
  const [retry, setRetry] = useState(0)

  const run = async (action: IntegrationRequest): Promise<IntegrationSettings | null | undefined> => {
    const id = ++serial.current
    setPending(action)
    setNotice(undefined)
    setError('')
    try {
      const [next, profile] = await Promise.all([
        request(action),
        kind === 'mcp' && action.action === 'list' ? profileMcp().catch(() => null) : undefined,
      ])
      if (serial.current !== id) return
      if (profile === null) setError(t('profileError'))
      if (profile !== undefined) setProfileRows(profile?.servers ?? [])
      setSettings(next)
      if (action.action === 'list' && kind === 'mcp' && settings) {
        setRefresh(value => value + 1)
        if (inventory.status === 'failed') setRetry(value => value + 1)
      }
      if (action.action === 'server') {
        if (action.change.action === 'save') {
          setExpanded(action.change.server.serverName)
          setRefresh(value => value + 1)
        } else if (action.change.action === 'delete') setExpanded('')
      }
      if (action.action === 'rescan') setNotice(action.revision === next?.revision ? 'unchanged' : 'rescanned')
      else if (action.action !== 'list' && action.action !== 'test' && action.action !== 'authorize') setNotice('savedIntegration')
      setEditor(undefined)
      setPath('')
      setConfirm('')
      return next
    } catch (failure) {
      if (serial.current === id) setError(failure instanceof Error && failure.message ? failure.message : t('unknownError'))
    } finally {
      if (serial.current === id) setPending(undefined)
    }
  }
  useEffect(() => {
    setChangingProfile(false)
    void run({ action: 'list' })
    return () => { serial.current++ }
  }, [request, kind, profileMcp])

  const watched = kind === 'mcp' ? settings?.revision : undefined
  useEffect(() => {
    if (watched !== undefined) return watchMcp(watched)
  }, [watchMcp, watched, retry])
  const live = useMemo(() => {
    if (inventory.revision !== watched || inventory.status !== 'ready') return
    const groups = new Map<string | undefined, McpConnectionView[]>()
    for (const row of inventory.rows) {
      const key = row.profile ? undefined : row.serverName
      const group = groups.get(key)
      if (group) group.push(row)
      else groups.set(key, [row])
    }
    return groups
  }, [inventory, watched])
  const connections = live?.get(undefined) ?? []
  const profiles: { row: McpConnectionView; server?: ProfileMcpServer }[] = profileRows.map(server => ({
    server,
    row: (server.enabled ? connections.find(row => row.serverName === server.serverName) : undefined)
      ?? { ...server, profile: true, state: 'disconnected', tools: [] },
  }))
  for (const row of connections) {
    if (!profileRows.some(server => server.serverName === row.serverName)) profiles.push({ row })
  }

  const updateProfile = async (change: ProfileMcpChange): Promise<void> => {
    const id = ++serial.current
    setChangingProfile(true)
    setNotice(undefined)
    setError('')
    try {
      const result = await profileMcp(change)
      if (id !== serial.current) return
      setProfileRows(result.servers)
      if (result.application === 'restart-required') setNotice('restartNotice')
      else if (result.application === 'applied') setNotice('profileSaved')
      else setError(t('profileError'))
    } catch {
      if (id === serial.current) setError(t('profileError'))
    } finally {
      if (id === serial.current) setChangingProfile(false)
    }
  }

  let message: ReactNode = null
  if (notice) message = <div role="status" className={css.status}><StateDot state="done" />{t(notice)}</div>
  if (error) message = <div role="alert" className={css.error}>{error} <Button variant="outline" size="sm" onClick={() => { void run({ action: 'list' }) }}>{t('refresh')}</Button></div>
  if (settings === undefined) return message ?? t('loading')
  if (settings === null) return t('registryOff')

  const { servers, plugins, revision } = settings
  const change = (update: ServerChange): void => { void run({ action: 'server', revision, change: update }) }
  const remove = (id: string, onRemove: () => void): ReactNode => confirm === id
    ? <>
      <Button size="sm" disabled={busy} onClick={() => { setConfirm('') }}>{t('cancel')}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={onRemove}>{t('confirmRemove')}</Button>
    </>
    : <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setConfirm(id) }}>{t('remove')}</Button>
  const confirmAction = (hint: string, label: string, action: IntegrationRequest): ReactNode =>
    <div className={css.item}>
      <div className={css.grow}>{hint}</div>
      <Button size="sm" disabled={busy} onClick={() => { setConfirm('') }}>{t('cancel')}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => { void run(action) }}>{label}</Button>
    </div>
  const edit = (value?: Editor): void => {
    setEditor(value)
    setConfirm('')
    setError('')
    setNotice(undefined)
  }

  return (
    <div className={kind !== 'repositories' ? `${css.section} ${css.stack}` : css.stack} aria-busy={busy}>
      {kind !== 'repositories' && <h2>{t(kind)}</h2>}
      {kind === 'mcp' && <div className={css.hint}>{t('mcpInfo')}</div>}
      {kind === 'hooks' ? <div className={css.hint}>{t('hookIntro')} {t('hookTrust')}</div>
        : <div className={css.hint}>{t('newSessions')} {t('trust')}</div>}
      {kind === 'hooks' && <HookSettingsPage key={revision} t={t} settings={settings} busy={busy} run={run} message={message} />}
      {kind !== 'hooks' && message}
      {kind === 'mcp' && editor !== undefined
        ? <ServerEditor editor={editor} busy={busy} t={t} save={change} cancel={() => { edit() }} />
        : null}
      {kind === 'mcp'
        ? <div className={css.stack} hidden={editor !== undefined}>
          <div className={css.row}>
            <strong>{servers.length ? t('savedServers', { count: servers.length }) : t('emptyServers')}</strong>
            <div className={css.row}>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => { void run({ action: 'list' }) }}>{t('refresh')}</Button>
              <Button variant="primary" size="sm" disabled={busy} onClick={() => { edit('new') }}>{t('addServer')}</Button>
            </div>
          </div>
          {inventory.status === 'failed' && !busy && <div role="alert" className={css.error}>{t('mcpUnavailable')}</div>}
          {servers.length > 0 && <div className={css.serverList}>
            {servers.map((entry) => {
              const { serverName } = entry.server
              return <ServerRow key={serverName + ':' + String(refresh)} t={t} entry={entry} rows={live?.get(serverName) ?? []}
                auto={!!live} request={request} revision={revision}
                test={settings.test?.serverName === serverName ? settings.test : undefined}
                busy={busy} run={run} change={change} edit={edit} open={expanded === serverName}
                toggle={() => { setExpanded(expanded === serverName ? '' : serverName) }} />
            })}
          </div>}
          {servers.length > 0 && <div className={css.hint}>{t('mcpCheckHint')}</div>}
          {profiles.length > 0 && <>
            <strong>{t('mcpProfile')}</strong>
            <div className={css.serverList}>
              {profiles.map(({ row, server }) => <ServerRow key={server?.key ?? row.serverName} t={t} rows={[row]}
                request={request} revision={revision}
                profile={server && { server, change: (action) => { void updateProfile({ key: server.key, action }) } }}
                auto={false} busy={busy} run={run} change={change} edit={edit} open={expanded === 'profile:' + row.serverName}
                toggle={() => { setExpanded(expanded === 'profile:' + row.serverName ? '' : 'profile:' + row.serverName) }} />)}
            </div>
            <div className={css.hint}>{t('profileHint')}</div>
          </>}
        </div>
        : null}
      {kind === 'repositories' ? <>
        <div className={css.hint}>{t('importInfo')}</div>
        <Repositories t={t} settings={settings} pending={pending} run={run} />
        <strong>{t('installedPlugins')}</strong>
        <form className={css.box} onSubmit={(event) => {
          event.preventDefault()
          if (!busy && path.trim()) void run({ action: 'import', revision, path: path.trim() })
        }}>
          <label className={css.field}>{t('folder')}
            <Input required value={path} disabled={busy} onChange={(event) => { setPath(event.target.value) }} />
          </label>
          <div className={css.row}>
            <Button variant="primary" type="submit" disabled={busy || !path.trim()}>{t('importLocal')}</Button>
          </div>
        </form>
        {plugins.length === 0 ? <div className={css.hint}>{t('emptyLocal')}</div> : null}
        {plugins.map(plugin => <section key={plugin.id} className={css.box}>
          <div className={css.row}>
            <div className={css.grow}>
              <strong>{plugin.name}</strong> · {plugin.origin}
              <div className={css.hint}>{plugin.path}</div>
            </div>
            <Button variant="outline" size="sm" disabled={busy} onClick={() => { setConfirm('update:' + plugin.id) }}>{t('rescan')}</Button>
            {remove(plugin.id, () => { void run({ action: 'remove', id: plugin.id, revision }) })}
            <Switch checked={plugin.enabled} label={t('enableServer', { name: plugin.name })} disabled={busy}
              onChange={(enabled) => { void run({ action: 'enable', target: { kind: 'plugin', pluginId: plugin.id }, revision, enabled }) }} />
          </div>
          {confirm === 'update:' + plugin.id
            ? confirmAction(t('rescanWarning'), t('confirmRescan'), { action: 'rescan', revision, id: plugin.id })
            : null}
          {plugin.items.map(item => <div className={css.item} key={item.id}>
            <div className={css.grow}>{t(itemLabels[item.kind])} · {item.name}
              {item.kind === 'hook' && <HookDetails t={t} hook={item.hook} />}
            </div>
            <Switch label={t('enableServer', { name: item.name })} checked={item.enabled} disabled={busy || !plugin.enabled || (item.kind === 'hook' && !item.hook && !item.enabled)}
              onChange={(enabled) => { void run({ action: 'enable', target: { kind: item.kind, pluginId: plugin.id, itemId: item.id }, revision, enabled }) }} />
          </div>)}
          {plugin.diagnostics.map(({ message }, index) => <div className={css.hint} key={index}>{message}</div>)}
        </section>)}
      </> : null}
    </div>
  )
}

function ServerEditor({ t, editor, cancel, save, busy }: {
  t: Translate
  editor: Editor
  cancel: () => void
  save: (change: ServerChange) => void
  busy: boolean
}): ReactNode {
  const initial = editor === 'new' ? undefined : editor.server
  const [transport, setTransport] = useState(initial?.transport ?? 'stdio')
  const [serverName, setName] = useState(initial?.serverName ?? '')
  const [command, setCommand] = useState(initial?.transport === 'stdio' ? initial.command : '')
  const [args, setArgs] = useState(initial?.transport === 'stdio' ? initial.args.join('\n') : '')
  const [cwd, setCwd] = useState(initial?.transport === 'stdio' ? initial.cwd : '')
  const [url, setUrl] = useState(initial?.transport === 'streamable-http' ? initial.url : '')
  const [timeout, setTimeoutSeconds] = useState(String((initial?.toolCallTimeoutMs ?? 60000) / 1000))
  const [onDemand, setOnDemand] = useState(initial?.toolLoading !== 'eager')
  const [replace, setReplace] = useState(editor === 'new' || !editor.keys.length)
  const [entries, setEntries] = useState<{ key: string; value: string }[]>([])
  const local = transport === 'stdio'
  const keys = entries.map(entry => local ? entry.key.trim() : entry.key.trim().toLowerCase())
  const duplicate = new Set(keys).size !== entries.length
  const submit = (): void => {
    if (busy || duplicate) return
    const toolLoading: ManualServer['toolLoading'] = onDemand ? 'on-demand' : 'eager'
    const common = { serverName, toolCallTimeoutMs: Math.round(Number(timeout) * 1000), toolLoading }
    const server: ManualServer = local
      ? { ...common, transport: 'stdio', command: command.trim(), args: args ? args.split('\n') : [], cwd: cwd.trim() }
      : { ...common, transport: 'streamable-http', url: url.trim() }
    save({ action: 'save', server, replace: Boolean(initial),
      ...replace && { values: Object.fromEntries(entries.map(({ key, value }) => [key.trim(), value])) } })
  }

  return <form className={css.box} onSubmit={(event) => { event.preventDefault(); submit() }}>
    <strong>{initial ? t('editServer') : t('addServer')}</strong>
    <fieldset className={css.stack} disabled={busy}>
      <div className={css.transport} role="group" aria-label={t('transport')}>
        {(['stdio', 'streamable-http'] as const).map(type => <Button key={type} size="sm" type="button"
          aria-pressed={transport === type} variant={transport === type ? 'primary' : 'outline'}
          onClick={() => {
            if (type !== transport) { setTransport(type); setEntries([]); setReplace(true) }
          }}>{t(type === 'stdio' ? 'localProcess' : 'remoteHttp')}</Button>)}
      </div>
      <div className={css.columns}>
        <label className={css.field}>{t('serverName')}
          <Input required readOnly={Boolean(initial)} value={serverName} placeholder={t('serverExample')} pattern="[a-zA-Z0-9_\-]{1,32}"
            title={t('nameHint')} onChange={(event) => { setName(event.target.value) }} />
        </label>
        <label className={css.field}>{t('timeout')}
          <Input type="number" min={0.001} max={2147483.647} step={0.001} required value={timeout} onChange={(event) => { setTimeoutSeconds(event.target.value) }} />
        </label>
      </div>
      {local ? <>
        <label className={css.field}>{t('command')}<Input required value={command} onChange={(event) => { setCommand(event.target.value) }} /></label>
        <label className={css.field}>{t('args')}<textarea rows={3} value={args} onChange={(event) => { setArgs(event.target.value) }} /></label>
        <label className={css.field}>{t('cwd')}<Input value={cwd} onChange={(event) => { setCwd(event.target.value) }} /></label>
      </> : <label className={css.field}>{t('url')}<Input required type="url" value={url} onChange={(event) => { setUrl(event.target.value) }} /></label>}
      <div className={css.row}>
        <div className={css.grow}>{t('onDemand')}<div className={css.hint}>{t('onDemandInfo')}</div></div>
        <Switch label={t('onDemand')} checked={onDemand} onChange={setOnDemand} />
      </div>
      <strong>{t(local ? 'environment' : 'headers')}</strong>
      <div className={css.hint}>{t('secretHint')}</div>
      {!replace && editor !== 'new'
        ? <div className={css.row}>
          <span>{t('savedKeys', { keys: editor.keys.join(', ') })}</span>
          <Button type="button" size="sm" onClick={() => { setReplace(true) }}>{t('replaceKeys')}</Button>
        </div>
        : <>
          {entries.map((entry, i) => <div className={css.row} key={i}>
            <Input className={clsx(css.grow)} aria-label={t('keyName')} placeholder={t('keyName')} required value={entry.key}
              onChange={(event) => { setEntries(entries.map((e, j) => i === j ? { ...e, key: event.target.value } : e)) }} />
            <Input className={clsx(css.grow)} aria-label={t('keyValue')} placeholder={t('keyValue')}
              autoComplete="new-password" type="password" value={entry.value}
              onChange={(event) => { setEntries(entries.map((e, j) => i === j ? { ...e, value: event.target.value } : e)) }} />
            <Button type="button" size="sm" onClick={() => { setEntries(entries.filter((_, j) => j !== i)) }}>{t('remove')}</Button>
          </div>)}
          {duplicate ? <span role="alert" className={css.error}>{t('duplicateKey')}</span> : null}
          <div><Button type="button" size="sm" variant="outline" onClick={() => { setEntries([...entries, { key: '', value: '' }]) }}>{t('addKey')}</Button></div>
        </>}
      <div className={css.item}>
        <div className={css.grow}>{t('consent')}</div>
        <Button type="button" size="sm" onClick={cancel}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" size="sm" disabled={busy || duplicate}>{t('saveServer')}</Button>
      </div>
    </fieldset>
  </form>
}
