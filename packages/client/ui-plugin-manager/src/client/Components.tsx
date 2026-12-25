/** Switches for the tools, skills and commands a fi plugin registered, on its detail page. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, Input, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ComponentInfo, ComponentKind, ComponentRef, PluginEntryId } from '@deepseek-ai/dsh-plugin-manager/types'
import type { PluginManagerLocaleKey } from './locales.ts'
import { ROW_FILTER_THRESHOLD, type Translate } from './presentation.ts'
import type { PluginDetailProps } from './slot-contract.ts'
import css from './PluginManagerPage.module.css'

const GROUPS = [
  ['tool', 'contentTools'], ['skill', 'contentSkills'], ['command', 'contentCommands'],
] as const satisfies readonly (readonly [ComponentKind, PluginManagerLocaleKey])[]

const keyOf = ({ entry, kind, name }: ComponentRef): string => JSON.stringify([entry, kind, name])

/** Host requests behind the section. */
export interface ComponentsFace {
  readonly list: (entries: PluginEntryId[]) => Promise<ComponentInfo[]>
  readonly setEnabled: (component: ComponentRef, enabled: boolean) => Promise<void>
}

/**
 * List the components of the open plugin or row. A page without a running row gets no section.
 * @param props - localized copy, the open page's subject and Host requests.
 * @returns the section, a read failure with its retry action, or null.
 */
export function Components({ t, subject, list, setEnabled }: ComponentsFace & PluginDetailProps & { readonly t: Translate }): ReactNode {
  const rows = subject.kind === 'bundle' ? subject.pkg.rows : subject.kind === 'row' ? [subject.row] : []
  const key = JSON.stringify(rows.flatMap(({ entryId, enabled }) => entryId && enabled ? [entryId] : []))
  const [components, setComponents] = useState<readonly ComponentInfo[]>([])
  const [loaded, setLoaded] = useState(false)
  const [failure, setFailure] = useState<'read' | 'save'>()
  const [attempt, setAttempt] = useState(0)
  const [pending, setPending] = useState<string>()
  const [filter, setFilter] = useState('')
  useEffect(() => {
    const entries = JSON.parse(key) as PluginEntryId[]
    setFailure(undefined)
    if (entries.length === 0) {
      setComponents([])
      setLoaded(false)
      return
    }
    let current = true
    list(entries).then(
      (value) => {
        if (!current) return
        setComponents(value)
        setLoaded(true)
      },
      () => { if (current) setFailure('read') },
    )
    return () => { current = false }
  }, [list, key, attempt])
  const words = filter.trim().toLowerCase()
  const shown = useMemo(() => components.filter(({ name, description }) =>
    `${name} ${description}`.toLowerCase().includes(words)), [components, words])
  const change = async (component: ComponentInfo, enabled: boolean): Promise<void> => {
    const { entry, kind, name } = component
    const id = keyOf(component)
    setPending(id)
    setFailure(undefined)
    try {
      await setEnabled({ entry, kind, name }, enabled)
      setComponents(items => items.map(item => keyOf(item) === id ? { ...item, enabled } : item))
    } catch {
      // The Host kept the previous choice, so the switch stays where it was.
      setFailure('save')
    } finally {
      setPending(undefined)
    }
  }
  if (!loaded && failure === undefined) return null
  const total = components.length
  return <section className={css.detailSection} data-plugin-components>
    <div className={css.sectionHead}>
      <h4 className={css.sectionTitle}>{t('componentsLabel')}</h4>
      {total > 0 && <span className={css.sectionCount}>
        {t('activeParts', { enabled: components.filter(item => item.enabled).length, total })}
      </span>}
    </div>
    {loaded && <p className={css.status}>{t(total > 0 ? 'componentsInfo' : 'componentsEmpty')}</p>}
    {failure && <p className={css.reason} role="alert">
      {t(failure === 'read' ? 'componentsFailed' : 'componentSaveFailed')}
      {failure === 'read' && <> <Button size="sm" variant="outline" onClick={() => { setAttempt(value => value + 1) }}>{t('retry')}</Button></>}
    </p>}
    {total > ROW_FILTER_THRESHOLD && <Input type="search" className={css.partsFilter as string} placeholder={t('searchContents')}
      aria-label={t('searchContents')} value={filter} onChange={(event) => { setFilter(event.target.value) }} />}
    {total > 0 && shown.length === 0 && <p className={css.status}>{t('noContentMatches')}</p>}
    {GROUPS.map(([kind, label]) => {
      const group = shown.filter(item => item.kind === kind)
      return group.length > 0 && <div key={kind} role="group" aria-label={t(label)}>
        <p className={css.status}>{t(label)}</p>
        <ul className={css.rows}>
          {group.map((item) => {
            const id = keyOf(item)
            return <li key={id} className={css.row} data-plugin-component={item.name} {...item.enabled ? {} : { 'data-state': 'off' }}>
              <div className={css.rowLine}>
                <div className={css.rowMain}>
                  <span className={css.rowId}>{item.name}</span>
                  {item.description !== '' && <span className={css.cardDesc}>{item.description}</span>}
                </div>
                <Switch checked={item.enabled} disabled={pending !== undefined} label={t('enableServer', { name: item.name })}
                  onChange={(enabled) => { void change(item, enabled) }} />
              </div>
            </li>
          })}
        </ul>
      </div>
    })}
  </section>
}
