/** Available subscription routes for Models-page provider placement. */
import { Service, type Context } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** OAuth routes contributed by mounted Models-page subscription interfaces. */
    modelSettingsSubscriptions: ModelSettingsSubscriptions
  }
}

/** Live route ids; configured profiles without an API-key reference render below the sign-in control. */
export class ModelSettingsSubscriptions extends Service {
  /** Mounted contributors' available OAuth routes. */
  readonly store: SnapshotStore<readonly string[]> = createSnapshotStore<readonly string[]>([])
  private readonly entries = new Set<{ ids: readonly string[]; label: (id: string, name: string) => string }>()

  /** @param ctx - Client root context. */
  constructor(ctx: Context) {
    super(ctx, 'modelSettingsSubscriptions')
  }

  /**
   * Register available OAuth route ids; disposal returns their profiles to the main list.
   * @param label - optional presentation function for subscription profiles.
   * @param ids - non-empty unique route ids from one subscription interface.
   * @returns disposer for this contribution.
   */
  register(ids: readonly string[], label: (id: string, name: string) => string = (_id, name) => name.toLowerCase()): () => void {
    if (ids.some(id => id.trim().length === 0) || new Set(ids).size !== ids.length) {
      throw new Error('ui-settings-models: subscription provider ids must be non-empty and unique')
    }
    // The Models page and composer own independent registries and contribution lifetimes.
    /* jscpd:ignore-start */
    const entry = { ids, label }
    this.entries.add(entry)
    this.publish()
    return () => {
      this.entries.delete(entry)
      this.publish()
    }
  }

  /**
   * Resolve the display name contributed for a subscription.
   * @param id - provider route.
   * @param name - directory label.
   * @returns the provider name when no contribution owns the route.
   */
  label(id: string, name: string): string {
    for (const entry of this.entries) if (entry.ids.includes(id)) return entry.label(id, name)
    return name
  }

  private publish(): void {
    this.store.set([...new Set([...this.entries].flatMap(entry => [...entry.ids]))])
  }
  /* jscpd:ignore-end */
}
