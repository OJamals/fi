/** Client-owned presentation list for subscription model routes. */
import { Service, type Context } from '@deepseek-ai/cordis'
import { createLabelledIds, type IdLabel, type LabelledIds } from '@deepseek-ai/dsh-client-store'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Subscription route ids contributed by installed client plugins. */
    modelSubscriptions: ModelSubscriptionProviders
  }
}

/** Display-only subscription route registry consumed by the composer picker. */
export class ModelSubscriptionProviders extends Service {
  /** Live provider ids; an open picker re-renders when contributions change. */
  readonly store: LabelledIds['store']
  private readonly routes = createLabelledIds('ui-model-selection: subscription provider ids')

  /** @param ctx - client root context. */
  constructor(ctx: Context) {
    super(ctx, 'modelSubscriptions')
    this.store = this.routes.store
  }

  /**
   * Register route ids for the bottom picker section. No Host catalog or selection is changed.
   * @param label - optional presentation function for subscription profiles.
   * @param ids - non-empty provider route ids; blanks and duplicates fail at registration.
   * @returns disposer that removes this contribution from the visible section.
   */
  register(ids: readonly string[], label: IdLabel = (_id, name) => name): () => void {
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
