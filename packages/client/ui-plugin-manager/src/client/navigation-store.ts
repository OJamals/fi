/** Plugin page selection shared by the page and cross-plugin navigation. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

/** Sections of the Plugins page: the directory it opens on, what the profile has, and the catalogs the directory adds. */
export type PluginSection = 'browse' | 'installed' | 'sources'

/** A page section, the additional plugin list, or one bundle, official item, or bundle row. */
type View =
  | { readonly kind: PluginSection }
  | { readonly kind: 'more' }
  | { readonly kind: 'package'; readonly name: string; readonly from?: 'more' }
  | { readonly kind: 'item'; readonly id: string }
  | { readonly kind: 'row'; readonly name: string; readonly rowId: string; readonly from?: 'more' }

type NavigationState = { view: View }
type NavigationActions = { setView: (draft: NavigationState, view: View) => void }

/**
 * Create plugin page selection before the first page render.
 * @returns the registration-owned navigation store handle.
 */
export function createNavigationStore(): EngineStoreHandle<NavigationState, NavigationActions> {
  return defineStore({
    init: (): NavigationState => ({ view: { kind: 'browse' } }),
    actions: {
      setView: (draft, view: View) => { draft.view = view },
    },
  })
}
