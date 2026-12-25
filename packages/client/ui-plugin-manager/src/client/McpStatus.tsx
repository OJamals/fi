/** One compact server row owns its disclosure and last discovery. A probe never replaces a live session. */
import clsx from 'clsx'
import { useEffect, useState, type ReactNode } from 'react'
import { Button, IconChevronRightOutlineRegular, Input, StateDot, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { IntegrationRequest, IntegrationSettings, McpConnectionView, ServerChange } from '@deepseek-ai/dsh-plugin-compat/types'
import type { ProfileMcpChange, ProfileMcpServer } from '@deepseek-ai/dsh-plugin-manager/types'
import type { IntegrationProps } from './IntegrationSection.tsx'
import type { Translate } from './presentation.ts'
import css from './IntegrationPage.module.css'

const failures = { access: 'testAccess', timeout: 'testTimeout', failed: 'testFailed' } as const
const states = {
  connected: 'mcpConnected', connecting: 'mcpConnecting', reconnecting: 'mcpReconnecting', disconnected: 'mcpDisconnected',
} as const
type Saved = IntegrationSettings['servers'][number]
type Check = NonNullable<IntegrationSettings['test']>

function Tools({ t, tools, entry, change, busy }: {
  t: Translate
  tools: string[]
  entry: Saved | undefined
  change: (value: ServerChange) => void
  busy: boolean
}): ReactNode {
  const [open, setOpen] = useState(false)
  if (!tools.length) return <span className={css.hint}>{t('mcpNoTools')}</span>
  return <div className={css.tools}>
    <button className={css.disclosure} type="button" aria-expanded={open} onClick={() => { setOpen(!open) }}>
      <IconChevronRightOutlineRegular size={14} aria-hidden="true" />
      {tools.length === 1 ? t('mcpOneTool') : t('mcpTools', { count: tools.length })}
    </button>
    {open && <ul>{tools.map(tool => <li key={tool}>
      <code>{tool}</code>
      {entry && <Switch checked={!entry.server.disabledTools?.includes(tool)} label={t('enableServer', { name: tool })}
        disabled={busy} onChange={(enabled) => { change({ action: 'tool', serverName: entry.server.serverName, tool, enabled }) }} />}
    </li>)}</ul>}
  </div>
}

/** Fields for the values a publisher leaves to the person. Saved values are never shown. */
function Values({ t, variables, save, busy }: {
  t: Translate
  variables: NonNullable<Saved['variables']>
  save: (inputs: Readonly<Record<string, string>>) => void
  busy: boolean
}): ReactNode {
  const [inputs, setInputs] = useState<Readonly<Record<string, string>>>({})
  const entered = Object.fromEntries(Object.entries(inputs).filter(([, value]) => value))
  return <form className={css.stack} onSubmit={(event) => { event.preventDefault(); save(entered) }}>
    <div className={css.hint}>{t('valuesInfo')}</div>
    <div className={css.columns}>
      {variables.map(({ name, required, set }) => <label key={name} className={css.field}>
        <span>{required ? name : t('optionalValue', { name })}</span>
        <Input type="password" autoComplete="new-password" disabled={busy} value={inputs[name] ?? ''} placeholder={set ? t('valueSaved') : undefined}
          onChange={(event) => { setInputs({ ...inputs, [name]: event.target.value }) }} />
      </label>)}
    </div>
    <div className={css.transport}>
      <Button size="sm" variant="outline" type="submit" disabled={busy || Object.keys(entered).length === 0}>{t('saveValues')}</Button>
      {variables.some(({ set }) => set) && <Button size="sm" variant="ghost" type="button" disabled={busy}
        onClick={() => { save(Object.fromEntries(variables.map(({ name }) => [name, '']))) }}>{t('clearValues')}</Button>}
    </div>
  </form>
}

/** Start and finish a browser sign-in, with the person's own OAuth client when the publisher requires one. */
function SignIn({ t, entry, revision, run, change, busy, finished }: {
  t: Translate
  entry: Saved
  revision: number
  run: (action: IntegrationRequest) => Promise<IntegrationSettings | null | undefined>
  change: (value: ServerChange) => void
  busy: boolean
  finished: () => void
}): ReactNode {
  const { oauth, signIn, server: { serverName } } = entry
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [link, setLink] = useState('')
  useEffect(() => { setLink('') }, [revision])
  const own = signIn?.needsClient ? signIn : undefined
  const id = clientId.trim()
  const start = (): void => {
    void run({ action: 'authorize', serverName, revision, ...id && { clientId: id, ...clientSecret && { clientSecret } } })
      .then((next) => { setLink(next?.authorizationUrl ?? '') })
  }
  let step: ReactNode
  if (oauth === 'connected') step = <Button size="sm" disabled={busy} onClick={() => { change({ action: 'disconnect', serverName }) }}>{t('disconnect')}</Button>
  else if (link) {
    step = <>
      <a href={link} target="_blank" rel="noopener noreferrer">{t('openAuthorization')}</a>
      <Button size="sm" disabled={busy} onClick={() => { void run({ action: 'finish', serverName, revision }).then(() => { setLink(''); finished() }) }}>{t('finishSignIn')}</Button>
    </>
  } else {
    const label = t(own ? 'ownClientId' : 'clientId')
    step = <>
      <Input className={clsx(css.grow)} aria-label={label} placeholder={label} value={clientId}
        onChange={(event) => { setClientId(event.target.value) }} />
      {(own || id) && <Input className={clsx(css.grow)} type="password" autoComplete="new-password" aria-label={t('clientSecret')} placeholder={t('clientSecret')}
        value={clientSecret} onChange={(event) => { setClientSecret(event.target.value) }} />}
      <Button size="sm" disabled={busy || (own !== undefined && !id)} onClick={start}>{t('signIn')}</Button>
    </>
  }
  return <>
    <div className={css.item}><span>{t('oauthTitle')}</span>{step}</div>
    {own && <div className={css.hint}>
      {t('ownClientInfo')}
      {own.callback && <> {t('ownClientCallback')} <code>{own.callback}</code></>}
      {own.scopes && <> {t('ownClientScopes')} <code>{own.scopes.join(' ')}</code></>}
    </div>}
  </>
}

/**
 * Keep server actions visible while connection details and tool controls are collapsed.
 * @param props - matching sessions, optional editable server and reviewed registry actions.
 * @returns a single disclosure with its live or last checked status.
 */
export function ServerRow({ t, rows, entry, profile, request, revision, test, busy, run, change, edit, auto, open, toggle }: {
  t: Translate
  profile?: { server: ProfileMcpServer; change: (action: ProfileMcpChange['action']) => void } | undefined
  request: IntegrationProps['request']
  revision: number
  test?: Check | undefined
  busy: boolean
  run: (action: IntegrationRequest) => Promise<IntegrationSettings | null | undefined>
  change: (value: ServerChange) => void
  edit: (entry: Saved) => void
  auto: boolean
  open: boolean
  toggle: () => void
} & ({ entry: Saved; rows: readonly McpConnectionView[] } | { entry?: never; rows: readonly [McpConnectionView] })): ReactNode {
  const [check, setCheck] = useState<Check>()
  const [confirm, setConfirm] = useState<'test' | 'delete'>()
  const [testing, setTesting] = useState(false)
  const server = entry ? entry.server : rows[0]
  const { serverName } = server
  const name = entry?.plugin?.item ?? serverName
  const enabled = entry?.enabled ?? profile?.server.enabled
  const disabled = enabled === false
  const connected = rows.filter(row => row.state === 'connected')
  const active = connected.length > 0
  const value = test ?? check
  const passed = typeof value?.result === 'number'

  useEffect(() => {
    if (test) { setCheck(test); return }
    if (!auto || disabled || check || rows.length) return
    let current = true
    const fail = (): void => { if (current) setCheck({ serverName, result: 'failed' }) }
    void request({ action: 'test', revision, serverName }).then(
      (settings) => { if (current && settings?.test) setCheck(settings.test); else fail() }, fail,
    )
    return () => { current = false }
  }, [test, auto, check, request, revision, serverName, disabled, rows.length])
  useEffect(() => { setCheck(undefined) }, [disabled, entry?.oauth])
  useEffect(() => { if (!open) setConfirm(undefined) }, [open])

  const live = rows.at(0)
  const incomplete = Boolean(entry?.variables?.some(({ required, set }) => required && !set))
  const status = incomplete ? t('valuesMissing') : disabled ? t('mcpDisabled')
    : rows.length > 1 ? t('mcpSessions', { connected: connected.length, total: rows.length })
      : live ? t(states[live.state])
        : passed ? t('mcpReachable') : !value && auto ? t('testing') : t('mcpDisconnected')
  const tools = [...new Set([
    ...active ? connected.flatMap(row => row.tools) : value?.tools ?? [],
    ...entry?.server.disabledTools ?? [],
  ])].sort()
  const showOAuth = entry?.server.transport === 'streamable-http' && (entry.oauth || value?.oauth)
  const confirmAction = async (): Promise<void> => {
    setConfirm(undefined)
    if (confirm === 'delete') {
      if (entry) change({ action: 'delete', serverName })
      else profile?.change('remove')
    } else {
      setTesting(true)
      await run({ action: 'test', serverName, revision })
      setTesting(false)
    }
  }
  return <section className={css.server} data-mcp-server={serverName}>
    <div className={css.serverHeader}>
      <button type="button" className={css.disclosure} aria-expanded={open} onClick={toggle}>
        <StateDot state={!disabled && (active || (!rows.length && passed)) ? 'done' : 'error'} />
        <span className={css.name}>{name}</span>
        {entry?.plugin && <span className={css.hint}>{entry.plugin.name}</span>}
        <span role="status" className={css.hint}>{status}</span>
        <IconChevronRightOutlineRegular size={14} aria-hidden="true" />
      </button>
      {enabled !== undefined && <Switch checked={enabled} disabled={busy || incomplete || entry?.plugin?.enabled === false}
        label={t('enableServer', { name })} onChange={(checked) => {
          if (entry) change({ action: 'toggle', serverName, enabled: checked })
          else profile?.change(checked ? 'enable' : 'disable')
        }} />}
      {(entry || profile?.server.removable) && <Button size="sm" variant="ghost" disabled={busy}
        aria-label={t('removeNamed', { name })} onClick={() => {
          if (!open) toggle()
          setConfirm('delete')
        }}>{t('remove')}</Button>}
    </div>
    {open && <div className={css.body}>
      <div className={css.row}>
        <div className={css.grow}>
          <div>{t(server.transport === 'stdio' ? 'localProcess' : 'remoteHttp')} · {t(server.toolLoading === 'on-demand' ? 'onDemand' : 'always')}</div>
          {entry && <code>{entry.server.transport === 'stdio' ? [entry.server.command, ...entry.server.args].join(' ') : entry.server.url}</code>}
        </div>
      </div>
      {entry?.plugin?.enabled === false && <span className={css.hint}>{t('pluginDisabled')}</span>}
      {entry && <div className={css.transport}>
        <Button size="sm" variant="outline" disabled={busy || incomplete} onClick={() => { setConfirm('test') }}>{t('testConnection')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { edit(entry) }}>{t('edit')}</Button>
      </div>}
      {confirm && <div className={css.item}>
        <span className={css.grow}>{confirm === 'delete' ? t('uninstallServer', { name }) : t(server.transport === 'stdio' ? 'testLocal' : 'testRemote')}</span>
        <Button size="sm" disabled={busy} onClick={() => { setConfirm(undefined) }}>{t('cancel')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { void confirmAction() }}>{t(confirm === 'delete' ? 'confirmRemove' : 'runTest')}</Button>
      </div>}
      {testing && <span role="status">{t('testing')}</span>}
      {!testing && value && (!rows.length || test) && (typeof value.result === 'string'
        ? <div role="alert" className={css.error}>
          {t(value.result === 'access' && showOAuth && entry.oauth !== 'connected' ? 'testSignIn' : failures[value.result])}
        </div>
        : <div className={css.status}><span>{t('mcpLastCheck')}</span>
          <span>{value.result === 1 ? t('connectedOne') : t('connected', { count: value.result })}</span></div>)}
      {entry?.variables && <Values key={revision} t={t} variables={entry.variables} busy={busy}
        save={(inputs) => { change({ action: 'inputs', serverName, inputs }) }} />}
      {showOAuth && <SignIn t={t} entry={entry} revision={revision} run={run} change={change} busy={busy}
        finished={() => { setCheck(undefined) }} />}
      {(active || passed || tools.length > 0) && <Tools t={t} tools={tools} entry={entry} change={change} busy={busy} />}
    </div>}
  </section>
}
