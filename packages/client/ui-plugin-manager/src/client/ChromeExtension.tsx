/** The Chrome connector works independently of the native Computer Use helper. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComputerUseProps } from './ComputerUseCard.tsx'
import css from './IntegrationPage.module.css'

type Action = 'setup' | 'launch'
type ChromeBridge = {
  chromeExtension?: (action: Action | 'available') => Promise<boolean>
  /** Desktop sets this for an installation that Chrome cannot discover. */
  chromeUnavailable?: boolean
}

/**
 * Offer a download in Web and native setup in Desktop, or say that this installation cannot connect.
 * @param props Localized Computer Use text.
 * @returns The Chrome connector setup controls.
 */
export function ChromeExtension({ t }: Pick<ComputerUseProps, 't'>): ReactNode {
  const desktop = (window as Window & { dshDesktop?: ChromeBridge }).dshDesktop
  const chrome = desktop?.chromeExtension
  const [automatic, setAutomatic] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<'setup' | 'launch' | 'error'>()
  useEffect(() => {
    if (!chrome) return
    let active = true
    void chrome('available').then((available) => { if (active) setAutomatic(available) }, () => {
      // Manual setup stays available when browser detection fails.
    })
    return () => { active = false }
  }, [chrome])
  const run = async (bridge: NonNullable<ChromeBridge['chromeExtension']>, action: Action): Promise<void> => {
    setBusy(true)
    setStatus(undefined)
    try {
      const opened = await bridge(action)
      if (action === 'setup') setStatus('setup')
      else if (!opened) setStatus('error')
      else setStatus('launch')
    } catch {
      setStatus('error')
    } finally {
      setBusy(false)
    }
  }
  if (desktop?.chromeUnavailable) {
    return <section className={css.box} data-fi-chrome="">
      <div className={css.row}><strong>{t('chromeTitle')}</strong></div>
      <div className={css.hint}>{t('chromeUnavailable')}</div>
    </section>
  }
  return <section className={css.box} data-fi-chrome="" aria-busy={busy}>
    <div className={css.row}>
      <strong>{t('chromeTitle')}</strong>
      {!chrome && <a href="./assets/fi-for-chrome.zip" download="fi-for-chrome.zip">{t('chromeDownload')}</a>}
    </div>
    <div className={css.hint}>{t('chromeUse')}</div>
    {chrome ? <>
      <div className={css.item}>
        <div className={css.grow}>{t('chromeRegular')}</div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { void run(chrome, 'setup') }}>{t('chromeInstall')}</Button>
      </div>
      {automatic && <div className={css.item}>
        <div className={css.grow}>{t('chromeAutomatic')}</div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { void run(chrome, 'launch') }}>{t('chromeLaunch')}</Button>
      </div>}
      {status === 'error' && <div role="alert" className={css.error}>{t('chromeError')}</div>}
      {status === 'setup' && <div role="status" className={css.hint}>{t('chromeSetup')}</div>}
      {status === 'launch' && <div role="status" className={css.hint}>{t('chromeOpen')}</div>}
    </> : <div className={css.hint}>{t('chromeUnzip')} {t('chromeSetup')}</div>}
  </section>
}
