/** Load the shared registry editor when a repository card or settings section opens. */
import { lazy, Suspense, useMemo, type ReactNode } from 'react'
import type { DirectoryActions } from './Directory.tsx'
import type { PluginManagerFace } from './manager-store.ts'
import { cardParts } from './PluginCard.tsx'
import type { createMcpMonitor } from './mcp-monitor.ts'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { IntegrationRequest, IntegrationSettings } from '@deepseek-ai/dsh-plugin-compat/types'

const Page = lazy(async () => ({ default: (await import('./IntegrationPage.tsx')).IntegrationPage }))

/** Slot inputs and the single revision-checked management action. */
export type IntegrationProps = PropsLocale<'pluginManager'>
  & InjectFace<ReturnType<typeof createMcpMonitor>> & {
    readonly request: (action: IntegrationRequest) => Promise<IntegrationSettings | null>
  }

/** Additional inputs of the plugin directory: catalog reads and the profile's npm packages. */
export type DirectoryProps = IntegrationProps
  & InjectFace<{ hooks: Pick<PluginManagerFace['hooks'], 'pluginManager'> }>
  & { readonly directory: DirectoryActions }

/**
 * Render a static card summary or the plugin directory.
 * @param props - slot view and Host actions.
 * @returns localized plugin content.
 */
export function IntegrationCard(props: DirectoryProps & PropsRuntime<'plugins.item'>): ReactNode {
  const installed = props.usePluginManager(snapshot => snapshot.packages)
  const packages = useMemo(() => new Set(installed.map(item => item.name)), [installed])
  if (props.view === 'summary') return props.t('localInfo')
  return <Suspense fallback={props.t('loading')}><Page {...props} packages={packages} cards={cardParts} kind="repositories" /></Suspense>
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
