/** Product-wide, versioned preview notice. */

import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WelcomeNoticeState, WelcomeNoticeStore } from './welcome-store.ts'
import type { en } from './locales.ts'
import { OnboardingModal } from './OnboardingModal.tsx'
import css from './WelcomeNotice.module.css'

/** Registration-side dependencies of {@link WelcomeNotice}. */
export interface WelcomeNoticeInjected {
  hooks: {
    /** Durable or process-local acknowledgement state. */
    welcome: SnapshotStore<WelcomeNoticeState>
  }
  /** Welcome acknowledgement controller. */
  controller: WelcomeNoticeStore
  /** Onboarding copy. */
  t: (key: keyof typeof en) => string
}

/** Coordinator owner props plus this step's injected face. */
export type WelcomeNoticeProps =
  PropsRuntime<'settings.onboarding'> & InjectFace<WelcomeNoticeInjected>

/**
 * Present the setup choice in the same dialog as a pending Web notice.
 * @param props - localized copy, pending notice and choice handler.
 * @returns the setup or combined welcome dialog.
 */
export function SetupPrompt({ t, notice, onFinish }: {
  t: WelcomeNoticeInjected['t']
  notice?: WelcomeNoticeState
  onFinish: (choose: boolean) => void
}): ReactNode {
  const saving = notice?.status === 'saving'
  return (
    <OnboardingModal title={t(notice ? 'welcomeTitle' : 'onboardingTitle')} focusTitle>
      <div className={css.copy}><p>{t(notice ? 'welcomeBody' : 'onboardingDescription')}</p></div>
      {notice?.error && <p className={css.error} role="alert">{t('welcomeError')}</p>}
      <div className={css.actions}>
        <Button variant="primary" className={css.primary} disabled={saving} onClick={() => { onFinish(true) }}>
          {t('onboardingChoose')}
        </Button>
        <Button disabled={saving} onClick={() => { onFinish(false) }}>{t('onboardingLater')}</Button>
      </div>
    </OnboardingModal>
  )
}

/**
 * Acknowledge the Web notice before applying the user's setup choice.
 * @param props - settings owner, notice source and current model readiness.
 * @returns one dialog once the notice status resolves.
 */
export function WelcomeNotice(props: WelcomeNoticeProps & { needsSetup?: boolean }): ReactNode {
  const { complete, controller, openSection, useWelcome, t, needsSetup = false } = props
  const state = useWelcome(snapshot => snapshot)
  const choice = useRef<boolean | undefined>(undefined)

  useEffect(() => {
    if (state.status === 'idle') void controller.load()
  }, [controller, state.status])

  useEffect(() => {
    if (state.status === 'error') choice.current = undefined
    if (!state.acknowledged || (needsSetup && choice.current === undefined)) return
    complete()
    if (choice.current) openSection('models')
  }, [complete, needsSetup, openSection, state.acknowledged, state.status])

  if (state.status === 'idle' || state.status === 'loading') return null
  const finish = (choose: boolean): void => {
    if (state.acknowledged) {
      complete()
      if (choose) openSection('models')
      return
    }
    choice.current = choose
    void controller.acknowledge()
  }
  if (state.acknowledged && choice.current !== undefined) return null
  if (needsSetup) {
    return <SetupPrompt t={t} onFinish={finish} {...state.acknowledged ? {} : { notice: state }} />
  }
  if (state.acknowledged) return null

  return (
    <OnboardingModal title={t('welcomeTitle')} focusTitle>
      <div className={css.copy}><p>{t('welcomeBody')}</p></div>
      {state.error === null ? null : <p className={css.error} role="alert">{t('welcomeError')}</p>}
      <div className={css.actions}>
        <Button variant="primary" className={css.primary} disabled={state.status === 'saving'} onClick={() => { finish(false) }}>
          {t('welcomeContinue')}
        </Button>
      </div>
    </OnboardingModal>
  )
}
