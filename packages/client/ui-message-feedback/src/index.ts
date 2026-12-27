/**
 * Message feedback surface plugin, node half: publishes the page facts the
 * dialog states. The browser half ships via exports["./client"], discovered
 * through the package.json dsh.client declaration.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-session-telemetry'
import type { Config } from './config.ts'
import { FEEDBACK_PAGE_GLOBAL, type FeedbackPage } from './page.ts'

export { Config } from './config.ts'

/**
 * Publish whether recorded feedback stays on the Host, and where to report AI
 * content. The telemetry backend is optional and read per page render.
 * @param ctx - Host context serving browser pages.
 * @param config - validated report address.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.on('webserver/index-inject', (table) => {
    const sharing = ctx.get('sessionTelemetry')?.sharing ?? 'disabled'
    table.push({
      kind: 'global',
      name: FEEDBACK_PAGE_GLOBAL,
      value: {
        localOnly: sharing === 'disabled',
        ...(config.reportUrl === undefined ? {} : { reportUrl: config.reportUrl }),
      } satisfies FeedbackPage,
    })
  })
}
