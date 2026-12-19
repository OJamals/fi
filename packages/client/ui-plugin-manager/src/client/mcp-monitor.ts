/** The MCP page owns one live inventory. A connection test never replaces that inventory. */
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { McpConnectionView } from '@deepseek-ai/dsh-plugin-compat/types'
import type { ProfileMcpChange, ProfileMcpSettings } from '@deepseek-ai/dsh-plugin-manager/types'

interface Inventory {
  revision: number
  rows: readonly McpConnectionView[]
  status: 'loading' | 'ready' | 'failed'
}

/**
 * Bind a reconnecting Host stream to the open MCP page and its reviewed registry revision.
 * @param ctx - browser plugin context with the registry Remote.
 * @returns the framework snapshot and page lifetime callback.
 */
export function createMcpMonitor(ctx: Context): {
  hooks: { mcpInventory: SnapshotStore<Inventory> }
  profileMcp: (change?: ProfileMcpChange) => Promise<ProfileMcpSettings>
  watchMcp: (revision: number) => () => void
} {
  const mcpInventory = createSnapshotStore<Inventory>({ revision: -1, rows: [], status: 'loading' })
  const watchMcp = (revision: number): (() => void) => {
    mcpInventory.set({ revision, rows: [], status: 'loading' })
    const failed = (): void => { mcpInventory.set({ revision, rows: [], status: 'failed' }) }
    const stream = ctx.remote.$stream<readonly McpConnectionView[]>({
      name: 'MCP connections',
      open: signal => ctx.remote.pluginRegistryProbe.watchMcp(revision, signal),
      ended: () => new Error('MCP inventory changed'),
      carrierFailed: failed,
    })
    const lifetime = new AbortController()
    void (async () => {
      for await (const frame of stream) {
        if (lifetime.signal.aborted) return
        mcpInventory.set({ revision, rows: frame.value, status: 'ready' })
        frame.accept()
      }
    })().catch(() => { if (!lifetime.signal.aborted) failed() })
    return () => {
      lifetime.abort()
      void stream.dispose()
    }
  }
  const profileMcp = async (change?: ProfileMcpChange): Promise<ProfileMcpSettings> => {
    const result = await ctx.remote.pluginManager.profileMcp(change)
    if (!result.ok) throw new Error(result.error.message)
    return result.value
  }
  return { hooks: { mcpInventory }, watchMcp, profileMcp }
}
