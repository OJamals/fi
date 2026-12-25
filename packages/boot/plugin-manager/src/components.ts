/** Per-component switches for running profile entries. Choices are saved in the plugin manager's own configuration. */
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-commands'
import type {} from '@deepseek-ai/dsh-config-editor'
import type { OwnedContribution, WithholdRule } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-tools'
import type { ComponentInfo, ComponentKind, ComponentRef, DisabledComponent, PluginEntryId } from './types.ts'

/** Registry methods the switches use. All three registries provide them. */
interface ComponentRegistry {
  contributions(): OwnedContribution[] | Promise<OwnedContribution[]>
  withhold(rule: WithholdRule): () => void
}

/** Service that registers each kind of component. */
const SERVICES = { tool: 'tools', skill: 'skills', command: 'commands' } as const satisfies Record<ComponentKind, string>
const KINDS = Object.keys(SERVICES) as ComponentKind[]

/**
 * Hide switched-off components while their registry runs, and apply configuration changes without restarting anything.
 * A saved name that no running entry registers has no effect.
 */
export class ComponentControls {
  private readonly registries = new Map<ComponentKind, { readonly registry: ComponentRegistry; readonly refresh: () => void }>()

  constructor(private readonly ctx: Context, private readonly disabled: Volatile<DisabledComponent[]>) {
    for (const kind of KINDS) {
      ctx.inject([SERVICES[kind]], (child) => {
        const registry: ComponentRegistry = child[SERVICES[kind]]
        const rule: WithholdRule = (name, owner) => this.isDisabled(this.entryOf(owner), kind, name)
        let undo = registry.withhold(rule)
        // A registry reads its rules again when the set of rules changes.
        const refresh = (): void => {
          const previous = undo
          undo = registry.withhold(rule)
          previous()
        }
        child.effect(() => {
          this.registries.set(kind, { registry, refresh })
          return () => { this.registries.delete(kind) }
        }, 'plugin-manager: component registry')
      })
    }
    ctx.on('loader/volatile-update', () => {
      for (const { refresh } of this.registries.values()) refresh()
    })
  }

  /**
   * List what entries registered, for every session or for a running one.
   * @param entries - Loader entries.
   * @returns components by kind, in registration order. A component that was switched off stays listed when nothing
   *   registers it, for example because no session is running, so it can be switched on again.
   */
  async list(entries: readonly PluginEntryId[]): Promise<ComponentInfo[]> {
    const lists = await Promise.all(KINDS.map(async (kind) => {
      const contributions = await this.registries.get(kind)?.registry.contributions() ?? []
      const found = new Map<string, ComponentInfo>()
      const add = (id: string | undefined, name: string, description: string): void => {
        const entry = entries.find(item => item === id)
        const key = JSON.stringify([id, name])
        if (entry !== undefined && !found.has(key)) {
          found.set(key, { entry, kind, name, description, enabled: !this.isDisabled(entry, kind, name) })
        }
      }
      for (const { name, description, owner } of contributions) add(this.entryOf(owner), name, description)
      for (const saved of this.disabled.get()) if (saved.kind === kind) add(saved.entry, saved.name, '')
      return [...found.values()]
    }))
    return lists.flat()
  }

  /**
   * Save one switch and apply it to running sessions.
   * @param component - entry, kind and registered name.
   * @param enabled - whether sessions can use the component.
   */
  async set(component: ComponentRef, enabled: boolean): Promise<void> {
    const { entry, kind, name } = component
    const editor = this.ctx.get('configEditor')
    const own = this.ctx.fiber.entry
    if (!editor || !own) throw new Error('This profile cannot save component settings')
    if (!(await this.list([entry])).some(item => item.kind === kind && item.name === name)) {
      throw new Error('Nothing registers this component. Refresh and try again.')
    }
    await editor.edit(own, ({ disabledComponents = [], ...current }) => {
      const others = (disabledComponents as DisabledComponent[])
        .filter(item => item.entry !== entry || item.kind !== kind || item.name !== name)
      const next = enabled ? others : [...others, { entry, kind, name }]
      return next.length > 0 ? { ...current, disabledComponents: next } : current
    })
  }

  private entryOf(owner: Context): string | undefined {
    return this.ctx.loader.locate(owner.fiber)
  }

  private isDisabled(entry: string | undefined, kind: ComponentKind, name: string): boolean {
    return this.disabled.get().some(item => item.entry === entry && item.kind === kind && item.name === name)
  }
}
