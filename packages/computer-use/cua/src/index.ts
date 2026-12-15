/** Native Computer Use. Disabled profiles load only the settings schema. */
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { CuaAccess } from './access.ts'
export type { CuaAccess } from './access.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Native permission controls and executor-owned application consent. */
    cuaAccess: CuaAccess
  }
}

/** Profile switches for both native providers. */
export interface Config {
  /** Expose the native tool and prepare the platform helper. */
  enabled: boolean
  /** Exclude system-wide input from the advertised operations. */
  blockSystemInput: boolean
  /** Platform-specific overrides validated before preparing the helper. */
  native: Record<string, unknown>
}

/** Native preparation and tool registration require the active Host services. */
export const inject = ['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents', 'sessionProjections']
/** Profile configuration. Neither desktop access nor global input is implicit. */
export const Config = Schema.object({
  enabled: Schema.boolean().default(false),
  blockSystemInput: Schema.boolean().default(true),
  native: Schema.dict(Schema.any()).default({}),
}) satisfies Schema<Partial<Config>, Config>

/**
 * Load only the selected desktop backend when the profile opts in.
 * @param ctx Host context owning this registration.
 * @param config Profile preferences and provider limits.
 * @returns Completion after preparation and registration.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  if (!config.enabled) return
  const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
  const options = { ...config.native, blockSystemInput: config.blockSystemInput }
  if (process.platform === 'darwin') {
    const mac = await import('./macos/index.ts')
    await mac.apply(ctx, mac.Config(options), root)
  } else {
    const win = await import('./windows/index.ts')
    await win.apply(ctx, win.Config(options), root)
  }
}
