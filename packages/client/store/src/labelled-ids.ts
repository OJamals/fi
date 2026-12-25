/** Ids contributed by independent owners, published as one duplicate-free snapshot. */
import { createSnapshotStore, type ObservableSnapshot } from './index.ts'

/** Display name for a contributed id, given its directory name. */
export type IdLabel = (id: string, name: string) => string

/** Registry of ids whose contributors come and go independently. */
export interface LabelledIds {
  /** Current ids in contribution order, without duplicates. */
  readonly store: ObservableSnapshot<readonly string[]>
  /**
   * Contribute ids until the returned function is called.
   * @param ids - non-empty, unique ids; another contributor may own the same id.
   * @param label - display names for these ids; the first contribution holding an id labels it.
   * @returns disposer that removes this contribution.
   * @throws {Error} when an id is blank or repeated.
   */
  register(ids: readonly string[], label: IdLabel): () => void
  /**
   * Resolve the display name of an id.
   * @param id - contributed or unknown id.
   * @param name - directory name.
   * @returns the contributed label, or `name` for an unknown id.
   */
  label(id: string, name: string): string
}

/**
 * Create an empty registry.
 * @param subject - owner and id kind that open a registration error, such as `ui-example: provider ids`.
 * @returns a registry independent of every other one.
 */
export function createLabelledIds(subject: string): LabelledIds {
  const store = createSnapshotStore<readonly string[]>([])
  const entries = new Set<{ ids: readonly string[]; label: IdLabel }>()
  const publish = (): void => { store.set([...new Set([...entries].flatMap(entry => entry.ids))]) }
  return {
    store,
    register(ids, label) {
      if (ids.some(id => id.trim().length === 0) || new Set(ids).size !== ids.length) {
        throw new Error(`${subject} must be non-empty and unique`)
      }
      const entry = { ids, label }
      entries.add(entry)
      publish()
      return () => {
        entries.delete(entry)
        publish()
      }
    },
    label(id, name) {
      for (const entry of entries) if (entry.ids.includes(id)) return entry.label(id, name)
      return name
    },
  }
}
