/** Available subscription routes for Models-page provider placement. */
import { Service, type Context } from '@deepseek-ai/cordis'
import { createLabelledIds, type IdLabel, type LabelledIds } from '@deepseek-ai/dsh-client-store'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** OAuth routes contributed by mounted Models-page subscription interfaces. */
    modelSettingsSubscriptions: ModelSettingsSubscriptions
  }
}

/** Live route ids; configured profiles without an API-key reference render below the sign-in control. */
export class ModelSettingsSubscriptions extends Service {
  /** Mounted contributors' available OAuth routes. */
  readonly store: LabelledIds['store']
  private readonly routes = createLabelledIds('ui-settings-models: subscription provider ids')

  /** @param ctx - Client root context. */
  constructor(ctx: Context) {
    super(ctx, 'modelSettingsSubscriptions')
    this.store = this.routes.store
  }

  /**
   * Register available OAuth route ids; disposal returns their profiles to the main list.
   * @param label - optional presentation function for subscription profiles.
   * @param ids - non-empty unique route ids from one subscription interface.
   * @returns disposer for this contribution.
   */
  register(ids: readonly string[], label: IdLabel = (_id, name) => name.toLowerCase()): () => void {
    return this.routes.register(ids, label)
  }

  /**
   * Resolve the display name contributed for a subscription.
   * @param id - provider route.
   * @param name - directory label.
   * @returns the provider name when no contribution owns the route.
   */
  label(id: string, name: string): string {
    return this.routes.label(id, name)
  }
}
