import type { Volatile } from '@deepseek-ai/cordis'
/** Public preset roster and selection configuration. */
/** One declared preset and its current activation failure, if any. */
export interface AgentPreset {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly order?: number
  readonly broken?: string
}

/** Registry selection policy. */
export interface Config {
  /** Deployment default when the caller omits a preset. */
  default: Volatile<string>
  /** Retired IDs that resolve to the deployment default when no declaration owns them. */
  legacyIds: Volatile<string[] | undefined>
  /** Whether saved picker choices can override the deployment default for new sessions. */
  allowSelectedDefault: Volatile<boolean | undefined>
  /** User-selected default, retained even if the deployment disables the picker. */
  selectedDefault: Volatile<string | undefined>
}
