/**
 * The page global the Host half publishes and the browser half reads. It
 * imports no schema library, which each browser bundle would otherwise inline.
 */

/** What the dialog states about this Host; carries no Session content. */
export interface FeedbackPage {
  /** Recording feedback sends nothing: the Host's telemetry backend is disabled or absent. */
  localOnly: boolean
  /** Validated HTTPS address for reporting harmful AI content; absent when none is configured. */
  reportUrl?: string
}

/** Page-global key carrying {@link FeedbackPage}. */
export const FEEDBACK_PAGE_GLOBAL = '__DSH_FEEDBACK__'
