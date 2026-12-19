/** General preferences grouped in registration order, including plugin contributions. */
import { Fragment } from 'react'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './GeneralSection.module.css'

/** Ordered ids of the visible preference registrations. */
export interface GeneralSectionInjected {
  hooks: { items: HostObservable<readonly { id: string; order: number }[]> }
}

/** General owns the groups and each item owns its controls. */
export type GeneralSectionComponentProps =
  PropsRuntime<'settings.section'> & PropsRenderSlots<'settings.general.item'>
  & PropsLocale<'settings'> & InjectFace<GeneralSectionInjected>

/**
 * Render nonempty groups without moving or copying feature-owned controls.
 * @param props - active preference registrations and their slot renderer.
 * @returns the General section.
 */
export function GeneralSection({ renderSlot, useItems, t }: GeneralSectionComponentProps) {
  const items = useItems(rows => rows)
  const groups = Object.groupBy(items, ({ order }) =>
    order < 12 ? 'general.preferences' : order < 90 ? 'general.conversation' : 'general.app')
  return (
    <div className={css.section}>
      {(['general.preferences', 'general.conversation', 'general.app'] as const).map((key) => {
        const group = groups[key]
        return group && (
          <section key={key} className={css.group}>
            <h2 className={css.heading}>{t(key)}</h2>
            {group.map(({ id }) => (
              <Fragment key={id}>{renderSlot('settings.general.item', {}, { only: id })}</Fragment>
            ))}
          </section>
        )
      })}
    </div>
  )
}
