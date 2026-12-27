/** Host configuration of the feedback dialog. */

import z from '@deepseek-ai/schemastery'

/** Deployment configuration of the feedback dialog. */
export interface Config {
  /**
   * HTTPS page where people report harmful AI content. The dialog says that
   * reports there are public, and shows no report link when this is absent.
   */
  reportUrl?: string
}

/** Validate the feedback dialog configuration. */
export const Config: z<Config> = z.object({
  reportUrl: z.string().pattern(/^https:\/\/[^/\s]+\/\S*$/),
})
