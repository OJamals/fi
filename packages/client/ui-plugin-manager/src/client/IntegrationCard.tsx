/** The two integration cards load their shared form only after a user opens a page. */
import { lazy, Suspense, type ReactNode } from 'react'
import type { createMcpMonitor } from './mcp-monitor.ts'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { IntegrationRequest, IntegrationSettings } from '@deepseek-ai/dsh-plugin-compat/types'

const Page = lazy(async () => ({ default: (await import('./IntegrationPage.tsx')).IntegrationPage }))

/** Slot inputs and the single revision-checked management action. */
export type IntegrationProps = PropsRuntime<'plugins.item'> & PropsLocale<'pluginManager'>
  & InjectFace<ReturnType<typeof createMcpMonitor>> & {
    readonly kind: 'mcp' | 'localPlugins'
    readonly request: (action: IntegrationRequest) => Promise<IntegrationSettings | null>
  }

/**
 * Render a static card summary or the selected settings page.
 * @param props - slot view and host action.
 * @returns localized plugin content.
 */
export function IntegrationCard(props: IntegrationProps): ReactNode {
  if (props.view === 'summary') return props.t(props.kind === 'mcp' ? 'mcpInfo' : 'localInfo')
  return <Suspense fallback={props.t('loading')}><Page {...props} /></Suspense>
}
