/** One Host-generation model catalog shared by every Session selector. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ModelCatalog, ModelSelection, ModelProviderGroup } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

type ModelReasoning = ModelProviderGroup['models'][number]['reasoning']

/** Observable lifecycle of the shared model catalog. */
export interface ModelCatalogState {
  value: ModelCatalog | null
  status: 'idle' | 'loading' | 'ready' | 'error'
  error: string | null
}

/** Shares catalog requests and caches complete catalogs for the current Host generation. */
export class ModelCatalogDirectory {
  /** Current shared catalog value and load lifecycle. */
  readonly store: SnapshotStore<ModelCatalogState> = createSnapshotStore({
    value: null,
    status: 'idle',
    error: null,
  })

  private readonly reasoning = new Map<string, Map<string, NonNullable<ModelReasoning>>>()

  /**
   * Read the last advertised reasoning metadata, including unavailable models.
   * @param selection - provider and model whose effort is displayed.
   * @returns reasoning metadata observed during this Host generation.
   */
  reasoningFor(selection: ModelSelection): ModelReasoning {
    return this.reasoning.get(selection.provider)?.get(selection.model)
  }

  private refreshAt = Infinity
  private generation = 0
  private inflight: Promise<ModelCatalog> | undefined

  /**
   * @param ctx - the providing plugin's context, whose `remote.session`
   * namespace carries the Host-generation catalog.
   */
  constructor(private readonly ctx: ClientContext) {}

  /**
   * Return a complete cached catalog or retry a partial failure, sharing one in-flight load.
   * @param background - refresh while keeping the last usable catalog visible.
   * @returns the loaded global catalog.
   */
  load(background = false): Promise<ModelCatalog> {
    const state = this.store.getSnapshot()
    if (!background && state.status === 'ready' && state.value !== null && state.value.failures.length === 0) {
      return Promise.resolve(state.value)
    }
    if (this.inflight !== undefined) return this.inflight
    const generation = this.generation
    if (!background) this.store.update((draft) => {
      draft.status = 'loading'
      draft.error = null
    })
    const operation = this.ctx.remote.session.modelCatalog().then((response) => {
      if (!response.ok) {
        throw new Error(`${response.error.code}: ${response.error.message}`)
      }
      if (generation === this.generation) {
        const interval = response.value.refreshAfterMs
        this.refreshAt = interval ? Date.now() + interval : Infinity
        for (const group of response.value.groups) {
          let entries = this.reasoning.get(group.id)
          for (const model of group.models) {
            if (model.reasoning === undefined) entries?.delete(model.id)
            else {
              if (!entries) {
                entries = new Map()
                this.reasoning.set(group.id, entries)
              }
              entries.set(model.id, model.reasoning)
            }
          }
        }
        this.store.set({ value: response.value, status: 'ready', error: null })
      }
      return response.value
    }).catch((error: unknown) => {
      if (generation === this.generation) {
        const interval = state.value?.refreshAfterMs
        this.refreshAt = interval ? Date.now() + interval : Infinity
        if (background && state.status === 'ready' && state.value !== null) return state.value
        this.store.update((draft) => {
          draft.status = 'error'
          draft.error = error instanceof Error ? error.message : String(error)
        })
      }
      throw error
    }).finally(() => {
      if (generation === this.generation && this.inflight === operation) this.inflight = undefined
    })
    this.inflight = operation
    return operation
  }

  /**
   * Invalidate the loaded catalog; the next explicit menu read reloads it.
   * @param clear - whether values from the previous Host generation must be hidden.
   */
  private invalidate(clear = false): void {
    this.refreshAt = Infinity
    this.generation += 1
    this.inflight = undefined
    const value = clear ? null : this.store.getSnapshot().value
    this.store.set({ value, status: 'idle', error: null })
  }

  /**
   * Share one foreground timer across all chats. Hidden windows catch up on return.
   * @returns disposer for the timer and browser listeners.
   */
  watch(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    const schedule = (): void => {
      clearTimeout(timer)
      if (disposed || document.hidden || !navigator.onLine || !Number.isFinite(this.refreshAt)) return
      timer = setTimeout(() => {
        void this.load(true).then(schedule, schedule)
      }, Math.max(0, this.refreshAt - Date.now()))
    }
    const resume = (): void => {
      if (this.store.getSnapshot().status === 'error') this.refreshAt = Date.now()
      schedule()
    }
    const unsubscribe = this.store.subscribe(schedule)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    window.addEventListener('offline', schedule)
    schedule()
    return () => {
      disposed = true
      clearTimeout(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', schedule)
    }
  }

  /** Invalidate and reload the catalog after a Host-side model input changes. */
  refresh(): void {
    this.invalidate()
    const generation = this.generation
    queueMicrotask(() => {
      if (generation === this.generation) void this.load().catch(() => { /* the selector exposes the shared error */ })
    })
  }

  /** Clear Host-specific values and load the replacement Host generation. */
  resetGeneration(): void {
    this.reasoning.clear()
    this.invalidate(true)
    void this.load().catch(() => { /* the selector exposes the shared error */ })
  }
}
