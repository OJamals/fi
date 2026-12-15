/** Live server state and the last successful discovery for a server with no active session. */
import { useEffect, useState, type ReactNode } from 'react'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { IntegrationSettings, McpConnectionView } from '@deepseek-ai/dsh-plugin-compat/types'
import type { IntegrationProps } from './IntegrationCard.tsx'
import type { Translate } from './presentation.ts'
import css from './IntegrationPage.module.css'

const failures = { access: 'testAccess', timeout: 'testTimeout', failed: 'testFailed' } as const
const states = {
  connected: ['done', 'mcpConnected'],
  connecting: ['ongoing', 'mcpConnecting'],
  reconnecting: ['warning', 'mcpReconnecting'],
  disconnected: ['error', 'mcpDisconnected'],
} as const

function Tools({ t, tools }: { t: Translate; tools: readonly string[] }): ReactNode {
  const [open, setOpen] = useState(false)
  return <details className={css.tools} onToggle={(event) => { setOpen(event.currentTarget.open) }}>
    <summary>{tools.length === 1 ? t('mcpOneTool') : t('mcpTools', { count: tools.length })}</summary>
    {open && <ul>{tools.map((name, i) => <li key={i}><code>{name}</code></li>)}</ul>}
  </details>
}

/**
 * Show a live profile connection or the matching connections of active sessions.
 * @param props - localized text and the connections for one server.
 * @returns status and the available tool list, including tools loaded on demand.
 */
export function LiveMcpStatus({ t, rows }: { t: Translate; rows: readonly McpConnectionView[] }): ReactNode {
  if (!rows[0]) return null
  const connected = rows.filter(row => row.state === 'connected')
  const [dot, key] = states[connected.length ? 'connected' : rows[0].state]
  const partial = connected.length > 0 && connected.length < rows.length
  const tools = [...new Set(connected.flatMap(row => row.tools))].sort()
  return <div className={css.item}>
    <span className={css.status} role="status">
      <StateDot state={partial ? 'warning' : dot} />
      {rows.length > 1 ? t('mcpSessions', { connected: connected.length, total: rows.length }) : t(key)}
    </span>
    {connected.length > 0 && (tools.length > 0 ? <Tools t={t} tools={tools} /> : <span className={css.hint}>{t('mcpNoTools')}</span>)}
  </div>
}

type Check = NonNullable<IntegrationSettings['test']>

/**
 * Show a one-time check separately from active connections. An enabled server without
 * a session gets one check when the page opens or the user enables it.
 * @param props - reviewed server name, revision, eligibility and latest explicit test.
 * @returns the last discovery outcome without starting a disabled server.
 */
export function McpCheck({ t, request, serverName, revision, auto, test, hidden }: Pick<IntegrationProps, 'request' | 't'> & {
  serverName: string
  revision: number
  auto: boolean
  hidden?: boolean
  test: Check | undefined
}): ReactNode {
  const [check, setCheck] = useState<Check>()
  useEffect(() => {
    if (test) { setCheck(test); return }
    if (!auto || check) return
    let active = true
    void request({ action: 'test', revision, serverName }).then(
      (settings) => { if (active) setCheck(settings?.test ?? { serverName, result: 'failed' }) },
      () => { if (active) setCheck({ serverName, result: 'failed' }) },
    )
    return () => { active = false }
  }, [request, revision, serverName, auto, test, check])
  if (hidden) return null
  const value = test ?? check
  if (!value) return auto ? <div role="status" className={css.status}><StateDot state="ongoing" />{t('testing')}</div> : null
  const { result, tools } = value
  if (typeof result === 'string') return <div role="alert" className={css.status}><StateDot state="error" />{t(failures[result])}</div>
  return <div className={css.item}>
    <div className={css.status} role="status">
      <StateDot state="done" />
      <span>{t('mcpLastCheck')}</span>
      <span>{result === 1 ? t('connectedOne') : t('connected', { count: result })}</span>
    </div>
    {tools && tools.length > 0 && <Tools t={t} tools={tools} />}
  </div>
}
