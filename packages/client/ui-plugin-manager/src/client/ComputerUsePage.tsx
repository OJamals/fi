/** The active Host owns the native process, OS permissions and application grants. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button, StateDot, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComputerUseRequest, ComputerUseSettings } from '@deepseek-ai/dsh-cua/access-types'
import type { ComputerUseProps } from './ComputerUseCard.tsx'
import css from './IntegrationPage.module.css'

/**
 * Inspect and change explicit profile settings without prompting the OS on page load.
 * @param props Host actions and localized text.
 * @returns Native controls or an explanation for unsupported profiles.
 */
export function ComputerUsePage({ request, t, language }: ComputerUseProps): ReactNode {
  const [state, setState] = useState<ComputerUseSettings | null>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const serial = useRef(0)
  const run = async (action: ComputerUseRequest): Promise<void> => {
    const id = ++serial.current
    setBusy(true)
    setError('')
    try {
      const next = await request(action)
      if (serial.current === id) setState(next)
    } catch (failure) {
      if (serial.current === id) setError(failure instanceof Error ? failure.message : t('unknownError'))
    } finally {
      if (serial.current === id) setBusy(false)
    }
  }
  const refresh = (): void => { void run({ action: 'status' }) }
  useEffect(() => {
    refresh()
    return () => { serial.current++ }
  }, [request])
  if (state === null) return t('computerUnavailable')
  const { permissions, applications } = state ?? {}
  const failure = error || state?.failure
  return <div className={css.stack} aria-busy={busy}>
    <div className={css.row}>
      <div className={css.grow}>{t('computerInfo')}</div>
      <Button size="sm" variant="outline" disabled={busy} onClick={refresh}>{t('refresh')}</Button>
    </div>
    {busy && <div className={css.status} role="status"><StateDot state="ongoing" />{t('computerBusy')}</div>}
    {failure && <div role="alert" className={css.error}>{failure}</div>}
    {state && <section className={css.box}>
      <div className={css.row}>
        <strong>{t('computerUse')}</strong>
        <Switch label={t('computerUse')} checked={state.enabled} disabled={busy}
          onChange={(enabled) => { void run({ action: 'enable', enabled }) }} />
      </div>
      {!state.enabled && <div className={css.hint}>{t('computerSetup')}</div>}
      {state.enabled && <>
        {!permissions && !failure && !busy && <div role="status">{t('computerStarting')}</div>}
        {permissions && ('accessibility' in permissions
          ? (['accessibility', 'screenRecording'] as const).map(permission => <div className={css.item} key={permission}>
            <div>{t(permission)}</div>
            {permissions[permission]
              ? <div className={css.status}><StateDot state="done" />{t('permissionGranted')}</div>
              : <Button size="sm" variant="outline" disabled={busy} onClick={() => {
                void run({ action: 'request', permission, locale: language() })
              }}>{t('grantPermission', { name: t(permission) })}</Button>}
          </div>)
          : <div className={css.item}>{t(permissions.captureAvailable ? 'captureReady' : 'captureBlocked')}</div>)}
        <div className={css.item}>
          <div className={css.grow}><strong>{t('systemInput')}</strong><div>{t('systemInputNote')}</div></div>
          <Switch label={t('systemInput')} checked={state.systemInput} disabled={busy}
            onChange={(enabled) => { void run({ action: 'systemInput', enabled }) }} />
        </div>
      </>}
    </section>}
    {state?.enabled && <details className={css.box}>
      <summary>{t('chromeTabs')}</summary>
      <p className={css.hint}>{t('chromeSetup')}</p>
      <p className={css.hint}>{t('chromeUse')}</p>
    </details>}
    {applications && <section className={css.box}>
      <strong>{t('savedDecisions')}</strong>
      <div className={css.hint}>{t(applications.persistentAvailable ? 'decisionNote' : 'sessionOnly')}</div>
      {(['allowedApps', 'blockedApps'] as const).map(group => applications[group].map(app =>
        <div className={css.item} key={app.id}>
          <div className={css.grow}>
            <strong>{app.name}</strong> · {t(group)}
            {app.executablePath && <div>{app.executablePath}</div>}
          </div>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => {
            void run({ action: group === 'allowedApps' ? 'revoke' : 'askAgain', id: app.id })
          }}>{t('forgetDecision')}</Button>
        </div>))}
    </section>}
  </div>
}
