/** The side panel works independently of the native Computer Use helper. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComputerUseProps } from './ComputerUseCard.tsx'
import css from './IntegrationPage.module.css'

type Action = 'setup' | 'launch' | 'connect'
type ChromeBridge = { chromeExtension?: (action: Action | 'available') => Promise<boolean> }

/**
 * Offer a download in Web and native setup and pairing in Desktop.
 * @param props Localized Computer Use text.
 * @returns The chat extension setup controls.
 */
export function ChromeExtension({ t }: Pick<ComputerUseProps, 't'>): ReactNode {
  const chrome = (window as Window & { dshDesktop?: ChromeBridge }).dshDesktop?.chromeExtension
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
  const run = async (action: Action): Promise<void> => {
    if (!chrome || busy) return
    setBusy(true)
    setStatus(undefined)
    try {
      const opened = await chrome(action)
      if (action === 'setup') setStatus('setup')
      else if (!opened) setStatus('error')
      else if (action === 'launch') setStatus('launch')
    } catch {
      setStatus('error')
    } finally {
      setBusy(false)
    }
  }
  return <section className={css.box} data-fi-chrome="" aria-busy={busy}>
    <div className={css.row}>
      <strong>{t('chromeTitle')}</strong>
      {chrome
        ? <Button size="sm" variant="outline" disabled={busy} onClick={() => { void run('connect') }}>{t('chromeConnect')}</Button>
        : <a href="./assets/fi-for-chrome.zip" download="fi-for-chrome.zip">{t('chromeDownload')}</a>}
    </div>
    <div className={css.hint}>{t('chromeUse')}</div>
    {chrome ? <>
      <div className={css.item}>
        <div className={css.grow}>{t('chromeRegular')}</div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { void run('setup') }}>{t('chromeInstall')}</Button>
      </div>
      {automatic && <div className={css.item}>
        <div className={css.grow}>{t('chromeAutomatic')}</div>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { void run('launch') }}>{t('chromeLaunch')}</Button>
      </div>}
      {status === 'error' && <div role="alert" className={css.error}>{t('chromeError')}</div>}
      {status === 'setup' && <div role="status" className={css.hint}>{t('chromeSetup')}</div>}
      {status === 'launch' && <div role="status" className={css.hint}>{t('chromeOpen')}</div>}
    </> : <div className={css.hint}>{t('chromeUnzip')} {t('chromeSetup')}</div>}
  </section>
}
