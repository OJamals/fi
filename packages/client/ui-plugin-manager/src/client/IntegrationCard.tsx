/** Load the shared registry editor when a repository card or settings section opens. */
import { lazy, Suspense, type ReactNode } from 'react'
import type { createMcpMonitor } from './mcp-monitor.ts'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { IntegrationRequest, IntegrationSettings } from '@deepseek-ai/dsh-plugin-compat/types'

const Page = lazy(async () => ({ default: (await import('./IntegrationPage.tsx')).IntegrationPage }))

/** Slot inputs and the single revision-checked management action. */
export type IntegrationProps = PropsLocale<'pluginManager'>
  & InjectFace<ReturnType<typeof createMcpMonitor>> & {
    readonly request: (action: IntegrationRequest) => Promise<IntegrationSettings | null>
  }

/**
 * Render a static card summary or the selected settings page.
 * @param props - slot view and host action.
 * @returns localized plugin content.
 */
export function IntegrationCard(props: IntegrationProps & PropsRuntime<'plugins.item'>): ReactNode {
  if (props.view === 'summary') return props.t('localInfo')
  return <Suspense fallback={props.t('loading')}><Page {...props} kind="repositories" /></Suspense>
}

/**
 * Open a profile-wide integration editor in Settings.
 * @param props - Section identity, localized copy and registry operations.
 * @returns The selected server or hook controls.
 */
export function IntegrationSection(props: IntegrationProps & PropsRuntime<'settings.section'> & {
  kind: 'hooks' | 'mcp'
}): ReactNode {
  return <Suspense fallback={props.t('loading')}><Page key={props.kind} {...props} /></Suspense>
}
