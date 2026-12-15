/** Load native permission controls only when the user opens the settings page. */
import { lazy, Suspense, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ComputerUseRequest, ComputerUseSettings } from '@deepseek-ai/dsh-cua/access-types'

const Page = lazy(async () => ({ default: (await import('./IntegrationPage.tsx')).ComputerUsePage }))

/** Host actions and locale supplied to the Computer Use plugin card. */
export type ComputerUseProps = PropsRuntime<'plugins.item'> & PropsLocale<'pluginManager'> & {
  readonly language: () => string
  readonly request: (action: ComputerUseRequest) => Promise<ComputerUseSettings | null>
}

/**
 * Show a static summary until the settings page is opened.
 * @param props Slot view and localized Host actions.
 * @returns The card summary or the permission controls.
 */
export function ComputerUseCard(props: ComputerUseProps): ReactNode {
  if (props.view === 'summary') return props.t('computerSummary')
  return <Suspense fallback={props.t('loading')}><Page {...props} /></Suspense>
}
