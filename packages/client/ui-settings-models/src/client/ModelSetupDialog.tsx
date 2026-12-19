/**
 * Model-universal first-run step. Readiness comes from the same
 * provider/settings/credential join as the Models page: any provider the user
 * can already talk to ends the step, and only a user with none is asked to
 * set a model up. No provider is presumed — the step routes to the Models
 * page, where every provider is configured, instead of collecting any one
 * vendor's credential.
 */

import { useEffect } from 'react'
import type { ReactNode } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ModelsSettingsState, ModelsSettingsStore } from './store.ts'
import { onboardingReadiness } from './store.ts'
import type { WelcomeNoticeInjected } from './WelcomeNotice.tsx'
import { WelcomeNotice, SetupPrompt } from './WelcomeNotice.tsx'
import type { en } from './locales.ts'

/** Registration-side dependencies of {@link ModelSetupDialog}. */
export interface ModelSetupDialogInjected {
  /** Whether first-run setup should show automatically; false leaves it to a native shell's own onboarding. */
  automatic: boolean
  /** Web shares the welcome acknowledgement with the model choice. */
  welcome: WelcomeNoticeInjected['controller'] | undefined
  hooks: WelcomeNoticeInjected['hooks'] & {
    /** Shared Models-page join state, bound by the slot renderer. */
    models: SnapshotStore<ModelsSettingsState>
  }
  /** Shared Models-page join controller. */
  controller: ModelsSettingsStore
  /** Feature copy. */
  t: (key: keyof typeof en) => string
}

/** Slot owner props plus the feature's injected dependencies. */
export type ModelSetupDialogProps =
  PropsRuntime<'settings.onboarding'> & InjectFace<ModelSetupDialogInjected>

/**
 * Prompt a first-run user without any usable provider to set a model up, by
 * routing them to the Models page.
 * @param props - settings-shell owner state and Models feature dependencies.
 * @returns the onboarding modal or null when onboarding needs no intervention.
 */
export function ModelSetupDialog(props: ModelSetupDialogProps): ReactNode {
  const { complete, openSection, controller, useModels, t, automatic, welcome, useWelcome } = props
  const state = useModels(snapshot => snapshot)
  const readiness = onboardingReadiness(state)

  useEffect(() => {
    if (automatic && state.status === 'idle') void controller.load()
  }, [automatic, controller, state.status])

  const needsSetup = readiness.kind === 'model-unconfigured'
  const loading = readiness.kind === 'loading'
  useEffect(() => {
    if (!automatic || (welcome === undefined && !loading && !needsSetup)) complete()
  }, [automatic, complete, loading, needsSetup, welcome])

  if (!automatic || loading) return null
  if (welcome !== undefined) {
    return <WelcomeNotice {...props} controller={welcome} useWelcome={useWelcome} needsSetup={needsSetup} />
  }
  if (!needsSetup) return null
  return <SetupPrompt t={t} onFinish={(choose) => {
    complete()
    if (choose) openSection('models')
  }} />
}
