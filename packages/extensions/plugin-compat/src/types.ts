/** Public records for scoped Claude and Codex compatibility plugins. */

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

/** Stable identity of one imported compatibility plugin. */
export type ManagedPluginId = Branded<'ManagedPluginId'>

/** Stable identity of a component declared by one imported plugin. */
export type ManagedPluginItemId = Branded<'ManagedPluginItemId'>

/** Persistent configuration plane selected by a plugin-management operation. */
export type ManagedPluginScope =
  | { readonly kind: 'global' }
  | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }

/** Imported format that supplied a compatibility plugin. */
export type ManagedPluginOrigin = 'claude' | 'codex'

/** Component kinds the Harness can activate from an imported compatibility plugin. */
export type ManagedPluginItemKind = 'skill' | 'prompt' | 'agent' | 'mcp' | 'lsp' | 'hook'

/** Why a declared plugin component cannot activate in the Harness. */
export interface ManagedPluginDiagnostic {
  readonly code: 'unsupported-component' | 'unsupported-hook' | 'invalid-configuration' | 'activation-failed'
  readonly message: string
}

/** A shell command runs with the session's workspace and receives the event on stdin. */
export interface HookCommand {
  readonly command: string
  readonly matcher?: string | undefined
  readonly timeoutSec?: number | undefined
}

/** Hook points available in the settings editor. */
export type HookEvent = 'SessionStart' | 'UserPromptSubmit' | 'PreToolUse' | 'PostToolUse' | 'Stop' | 'SubagentStart' | 'SubagentStop'

/** User-authored command with the protocol used for its input and output. */
export interface ManualHook extends HookCommand {
  readonly dialect: ManagedPluginOrigin
  readonly event: HookEvent
}

/** Identity allocated by the host when the user first saves a hook. */
export type ManualHookId = Branded<'ManualHookId'>

/** Global switches and individually approved commands. */
export interface HookSettings {
  readonly paused: boolean
  readonly commands: readonly (ManualHook & { readonly id: ManualHookId; readonly enabled: boolean })[]
}

/** Editing clears approval. Removing an imported hook only drops its registry item. */
export type HookChange =
  | { readonly action: 'pause'; readonly paused: boolean }
  | { readonly action: 'save'; readonly id?: ManualHookId; readonly hook: ManualHook }
  | { readonly action: 'toggle'; readonly id: ManualHookId; readonly enabled: boolean }
  | { readonly action: 'delete'; readonly id: ManualHookId }
  | { readonly action: 'remove-imported'; readonly pluginId: ManagedPluginId; readonly itemId: ManagedPluginItemId }

/** One declared compatibility component and its selected effective state. */
export interface ManagedPluginItem {
  readonly hook?: HookCommand
  readonly id: ManagedPluginItemId
  readonly kind: ManagedPluginItemKind
  readonly name: string
  readonly enabled: boolean
  readonly override?: boolean
  readonly diagnostics: readonly ManagedPluginDiagnostic[]
}

/** One local Claude or Codex plugin imported into a selected scope. */
export interface ManagedPlugin {
  readonly id: ManagedPluginId
  readonly name: string
  readonly origin: ManagedPluginOrigin
  readonly path: string
  readonly removable: boolean
  readonly enabled: boolean
  readonly override?: boolean
  readonly items: readonly ManagedPluginItem[]
  readonly diagnostics: readonly ManagedPluginDiagnostic[]
}

/** Scope snapshot used for a management mutation's optimistic-concurrency fence. */
export interface ManagedPluginSnapshot {
  readonly hooks?: HookSettings
  readonly repositories?: readonly PluginRepository[]
  readonly servers?: IntegrationSettings['servers']
  readonly scope: ManagedPluginScope
  readonly revision: number
  readonly activation: 'new-session-required'
  readonly plugins: readonly ManagedPlugin[]
}

/** Result of a successful management mutation. */
export interface ManagedPluginMutation { readonly snapshot: ManagedPluginSnapshot }

/** Target whose workspace-local override is reset to its inherited global value. */
export type ManagedPluginOverrideTarget =
  | { readonly kind: 'plugin'; readonly pluginId: ManagedPluginId }
  | { readonly kind: ManagedPluginItemKind; readonly pluginId: ManagedPluginId; readonly itemId: ManagedPluginItemId }

/** Shared controls for an explicitly configured server. Only names of saved secrets reach the browser. */
interface ServerSettings {
  readonly serverName: string
  readonly toolLoading: 'eager' | 'on-demand'
  readonly toolCallTimeoutMs: number
  readonly disabledTools?: readonly string[] | undefined
}

/** What a person needs to know before signing in to a server. */
export interface ServerSignIn {
  /** The publisher expects each person to register an OAuth client, and none is saved. */
  readonly needsClient: boolean
  /** Redirect address to register for that client, when the publisher fixes the port. */
  readonly callback?: string
  readonly scopes?: readonly string[]
}

/** Editable fields. Arguments and the endpoint are visible in the settings page. */
export type ManualServer = ServerSettings & (
  | { readonly transport: 'stdio'; readonly command: string; readonly args: readonly string[]; readonly cwd: string }
  | { readonly transport: 'streamable-http'; readonly url: string }
)

/** Secret values are write-only. Omitting values retains them for an unchanged launch target. */
export type ServerChange =
  | { readonly action: 'save'; readonly server: ManualServer; readonly replace: boolean; readonly values?: Readonly<Record<string, string>> }
  | { readonly action: 'tool'; readonly serverName: string; readonly tool: string; readonly enabled: boolean }
  /** Fill in values the publisher leaves to the person. An empty value removes a saved one. */
  | { readonly action: 'inputs'; readonly serverName: string; readonly inputs: Readonly<Record<string, string>> }
  | { readonly action: 'disconnect'; readonly serverName: string }
  | { readonly action: 'toggle'; readonly serverName: string; readonly enabled: boolean }
  | { readonly action: 'delete'; readonly serverName: string }

/** A GitHub marketplace and the installable directories it declares. */
export interface PluginRepository {
  readonly repo: string
  readonly origin: ManagedPluginOrigin
  readonly plugins: readonly {
    readonly name: string
    readonly path: string
    readonly description?: string | undefined
  }[]
}

/** Publisher catalogs in the plugin directory. `dsh` lists npm packages that declare a fi bundle. */
export type DirectorySource = ManagedPluginOrigin | 'dsh'

/** One plugin advertised by its publisher's catalog. */
export interface DirectoryEntry {
  /** Unique within its source. An npm package name for `dsh`. */
  readonly name: string
  readonly title: string
  readonly description?: string
  readonly publisher?: string
  readonly category?: string
  readonly homepage?: string
  /** Published popularity in the unit named by the directory's `ranking`. */
  readonly count?: number
  /** False when the catalog names no copy the Host may download. */
  readonly available: boolean
}

/** One source's entries, most popular first when the publisher reports popularity. */
export interface PluginDirectory {
  readonly source: DirectorySource
  /** All-time installs, downloads in the last month, or the publisher's own order. */
  readonly ranking: 'installs' | 'downloads' | 'catalog'
  /** `stale` entries come from an earlier read. `starter` entries ship with fi. Both mean the last read failed. */
  readonly state: 'current' | 'stale' | 'starter'
  readonly entries: readonly DirectoryEntry[]
}

/** Image for one directory entry, embedded so the browser never contacts the publisher's host. */
export interface DirectoryImage {
  readonly name: string
  /** A `data:` URL holding a PNG, JPEG, WebP or SVG image. */
  readonly image: string
}

/** Plugin whose declared contents are read: an installed one, or one the directory lists. */
export type PluginContentsTarget =
  | { readonly kind: 'installed'; readonly id: ManagedPluginId }
  | { readonly kind: 'directory'; readonly source: ManagedPluginOrigin; readonly name: string }

/** Kinds of component a plugin can declare, including kinds fi can only display. */
export type PluginContentKind = ManagedPluginItemKind | 'other'

/** One declared component. Only the names of environment variables and headers are included. */
export interface PluginContentItem {
  /** Equals the managed item id for components fi can activate. */
  readonly id: string
  readonly kind: PluginContentKind
  readonly name: string
  readonly description?: string
  readonly supported: boolean
  /** Why fi cannot activate the component. */
  readonly reason?: string
  /** Declared settings of a supported component that have no effect in fi. */
  readonly ignored?: readonly string[]
  /** Markdown body of a skill, prompt or agent. */
  readonly text?: string
  /** The body was cut to fit the response limit. */
  readonly truncated?: boolean
  readonly hook?: HookCommand
  /** Launch details of an MCP server or a language server. */
  readonly server?: {
    readonly transport: ManualServer['transport']
    /** Command line, or the endpoint without its query. */
    readonly target: string
    readonly keys: readonly string[]
    /** Values the person enters before turning the server on. */
    readonly variables?: readonly string[]
    /** File extensions a language server handles. */
    readonly extensions?: readonly string[]
    /** Program a language server needs and the Host could not find when it read the contents. */
    readonly missing?: string
  }
}

/** Everything one plugin declares, read without running it. */
export interface PluginContents {
  readonly name: string
  readonly title?: string
  readonly description?: string
  readonly version?: string
  readonly publisher?: string
  readonly homepage?: string
  readonly license?: string
  /** Example requests the publisher suggests. */
  readonly starters: readonly string[]
  readonly items: readonly PluginContentItem[]
  /** Reasons the plugin cannot be installed. Empty when it can. */
  readonly problems: readonly string[]
  readonly fingerprint: string
  /** The files of an installed plugin differ from the reviewed ones. */
  readonly changed?: boolean
}

/** Integration requests operate on the global registry. Writes require the reviewed revision. */
export type IntegrationRequest =
  | { readonly action: 'list' }
  | { readonly action: 'repository'; readonly revision: number; readonly repo: string; readonly operation: 'add' | 'refresh' | 'remove' }
  | { readonly action: 'install'; readonly revision: number; readonly repo: string; readonly name: string }
  /** Install a directory entry. The fingerprint identifies the reviewed files that installation can activate. */
  | { readonly action: 'add'; readonly revision: number; readonly source: ManagedPluginOrigin; readonly name: string; readonly fingerprint: string }
  | { readonly action: 'authorize'; readonly revision: number; readonly serverName: string; readonly clientId?: string; readonly clientSecret?: string }
  | { readonly action: 'finish'; readonly revision: number; readonly serverName: string }
  | { readonly action: 'test'; readonly revision: number; readonly serverName: string }
  | { readonly action: 'rescan'; readonly revision: number; readonly id: ManagedPluginId }
  | { readonly action: 'import'; readonly revision: number; readonly path: string }
  | { readonly action: 'remove'; readonly revision: number; readonly id: ManagedPluginId }
  | { readonly action: 'enable'; readonly revision: number; readonly target: ManagedPluginOverrideTarget; readonly enabled: boolean }
  | { readonly action: 'hook'; readonly revision: number; readonly change: HookChange }
  | { readonly action: 'server'; readonly revision: number; readonly change: ServerChange }

/** Status of one running profile or matching session connection. */
export interface McpConnectionView {
  readonly profile: boolean
  readonly serverName: string
  readonly transport: ManualServer['transport']
  readonly toolLoading: ManualServer['toolLoading']
  readonly state: 'connecting' | 'connected' | 'reconnecting' | 'disconnected'
  readonly tools: readonly string[]
}

/** Editable global settings, without server environment values or request headers. */
export interface IntegrationSettings {
  readonly hooks?: HookSettings
  readonly repositories?: readonly PluginRepository[]
  readonly authorizationUrl?: string
  /** Only present in a test response. A numeric result counts advertised tools. */
  readonly test?: {
    readonly serverName: string
    readonly oauth?: boolean
    readonly result: number | 'access' | 'timeout' | 'failed'
    readonly tools?: readonly string[]
  }
  readonly revision: number
  readonly plugins: readonly ManagedPlugin[]
  readonly servers: readonly {
    readonly server: ManualServer
    readonly keys: readonly string[]
    readonly oauth?: 'available' | 'connected'
    readonly signIn?: ServerSignIn
    /** Values the publisher leaves to the person. `set` reports whether one is saved. */
    readonly variables?: readonly { readonly name: string; readonly required: boolean; readonly set: boolean }[]
    readonly plugin?: { readonly id: ManagedPluginId; readonly name: string; readonly item: string; readonly enabled: boolean }
    readonly enabled: boolean
  }[]
}
