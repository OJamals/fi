/** Load the shared registry editor when the Plugins page or a settings section opens. */
import { lazy, Suspense, type ReactNode } from 'react'
import type { DirectoryActions } from './Directory.tsx'
import { cardParts, ListSkeleton } from './PluginCard.tsx'
import type { createMcpMonitor } from './mcp-monitor.ts'
import type { PluginSection } from './navigation-store.ts'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { IntegrationRequest, IntegrationSettings } from '@deepseek-ai/dsh-plugin-compat/types'

const Page = lazy(async () => ({ default: (await import('./IntegrationPage.tsx')).IntegrationPage }))

/** Slot inputs and the single revision-checked management action. */
export type IntegrationProps = PropsLocale<'pluginManager'>
  & InjectFace<ReturnType<typeof createMcpMonitor>> & {
    readonly request: (action: IntegrationRequest) => Promise<IntegrationSettings | null>
  }

/** Host actions of the Plugins page's sections: the registry, its MCP connections and catalog reads. */
export type DirectoryProps = IntegrationProps & { readonly directory: DirectoryActions }

/**
 * Render the plugin directory, the installed Claude and Codex plugins, or the added repositories.
 * @param props - the selected section, installed npm packages and Host actions. Without a section everything is hidden
 * and keeps its state.
 * @returns the section's content.
 */
export function PluginSections(props: DirectoryProps & {
  readonly section: PluginSection | undefined
  readonly onSection: (section: PluginSection) => void
  readonly packages: ReadonlySet<string>
}): ReactNode {
  // The installed section shows the profile's own plugins, which have their own placeholder.
  const fallback = props.section === 'installed' ? null : <ListSkeleton label={props.t('loading')} />
  return <Suspense fallback={fallback}><Page {...props} cards={cardParts} kind="repositories" /></Suspense>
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
