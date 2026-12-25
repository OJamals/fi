/** Card parts shared by the plugin list and the plugin directory. */
import { useId, useState, type ReactNode } from 'react'
import { IconChevronRightOutlineRegular, PluginArtworkDefault, PluginArtworkSubagent } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Translate } from './presentation.ts'
import css from './PluginManagerPage.module.css'

/** The size the 36-viewBox plugin artwork renders at inside a card's 48px frame. */
export const CARD_ARTWORK_SIZE = 36

/** The size the artwork renders at inside a row's 40px frame. */
const ROW_ARTWORK_SIZE = 30

/**
 * Show a plugin image outside the page DOM. A missing or undecodable image keeps the position's default artwork.
 * @param props - image address, row placement and rendered size.
 * @returns the image or its default artwork.
 */
export function PackageArtwork({ src, row = false, size = row ? ROW_ARTWORK_SIZE : CARD_ARTWORK_SIZE }: {
  readonly src: string | undefined
  readonly row?: boolean
  readonly size?: number
}): ReactNode {
  const [failedSource, setFailedSource] = useState<string>()
  const Fallback = row ? PluginArtworkSubagent : PluginArtworkDefault
  return src === undefined || src === failedSource
    ? <Fallback size={size} />
    : <img className={css.packageImage} src={src} width={size} height={size} alt="" onError={() => { setFailedSource(src) }} />
}

/**
 * Render the head every card shares: artwork, the name that opens the page beside its tags, summary and trailing controls.
 * @param props - card copy, artwork, open action and optional controls.
 * @returns the card head. A card without controls ends with a chevron.
 */
export function CardHead({ title, t, onOpen, icon, tags, description, end }: {
  readonly title: string
  readonly t: Translate
  readonly onOpen: () => void
  readonly icon: ReactNode
  readonly tags?: ReactNode
  readonly description: ReactNode
  readonly end?: ReactNode
}): ReactNode {
  const descriptionId = useId()
  return (
    <div className={css.cardHead}>
      <span className={css.cardIcon} aria-hidden="true">{icon}</span>
      <div className={css.cardMain}>
        <div className={css.titleRow}>
          <button type="button" className={`${css.cardTitle} ${css.cardOpen}`} aria-label={t('openDetail', { name: title })} aria-describedby={description === undefined ? undefined : descriptionId} onClick={onOpen}>{title}</button>
          {tags}
        </div>
        {description === undefined ? null : <span className={css.cardDesc} id={descriptionId}>{description}</span>}
      </div>
      {end === undefined
        ? <IconChevronRightOutlineRegular className={css.cardChevron} size={16} aria-hidden="true" />
        : <div className={css.cardEnd}>{end}</div>}
    </div>
  )
}

/**
 * Render first-read placeholders with the cards' icon and text-line layout.
 * @param props - localized status name.
 * @returns the placeholder list.
 */
export function ListSkeleton({ label }: { readonly label: string }): ReactNode {
  return (
    <section className={css.group} role="status" aria-label={label} data-plugin-loading>
      <div className={css.groupHead} aria-hidden="true">
        <span className={`${css.groupTitle} ${css.skeletonText} ${css.skeletonHeading}`}>
          <span className={`${css.skeletonFill} ${css.skeletonBar}`} />
        </span>
      </div>
      <ul className={css.cards} aria-hidden="true">
        {[0, 1, 2, 3].map(index => (
          <li key={index} className={css.card}>
            <div className={css.cardHead}>
              <span className={`${css.cardIcon} ${css.skeletonFill} ${css.skeletonIcon}`} />
              <div className={css.cardMain}>
                <div className={css.titleRow}>
                  <span className={`${css.cardTitle} ${css.skeletonText} ${css.skeletonTitle}`}>
                    <span className={`${css.skeletonFill} ${css.skeletonBar}`} />
                  </span>
                </div>
                <span className={`${css.cardDesc} ${css.skeletonText} ${css.skeletonDescription}`}>
                  <span className={`${css.skeletonFill} ${css.skeletonBar}`} />
                </span>
              </div>
              <div className={`${css.cardEnd} ${css.skeletonActions}`} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Card parts for pages in a lazy chunk. The module loader requires self-contained chunks, so a lazy page takes these
 * as a prop and imports only their types.
 */
export const cardParts = { CardHead, ListSkeleton, PackageArtwork, css }
/** Props type of {@link cardParts}. */
export type CardParts = typeof cardParts
