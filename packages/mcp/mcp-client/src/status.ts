/** Read-only MCP connection snapshots scoped to one running Host. */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { Config } from './index.ts'

/** Raw tool names are current only while discovery has completed on a live connection. */
export interface ConnectionStatus {
  readonly state: 'connecting' | 'connected' | 'reconnecting' | 'disconnected'
  readonly tools: readonly string[]
}

interface ServerStatus extends ConnectionStatus {
  readonly serverName: string
  readonly transport: Config['transport']
  readonly toolLoading: NonNullable<Config['toolLoading']>
  readonly profile: boolean
}

interface Entry {
  config: Config
  profile: boolean
  status: ConnectionStatus
}

interface Directory {
  entries: Set<Entry>
  wake: Set<() => void>
}

const hosts = new WeakMap<Context, Directory>()

function directory(ctx: Context): Directory {
  let host = hosts.get(ctx.root)
  if (!host) {
    host = { entries: new Set(), wake: new Set() }
    hosts.set(ctx.root, host)
  }
  return host
}

/**
 * Register a connection until its plugin unloads.
 * @param ctx - the connection's own plugin context.
 * @param config - resolved configuration retained locally for exact matching.
 * @param profile - whether this connection belongs to the whole Host.
 * @returns the supervisor's status publisher.
 */
export function trackServer(ctx: Context, config: Config, profile: boolean): (status: ConnectionStatus) => void {
  const host = directory(ctx)
  const entry: Entry = { config, profile, status: { state: 'connecting', tools: [] } }
  const notify = (): void => { for (const wake of host.wake) wake() }
  ctx.effect(() => {
    host.entries.add(entry)
    notify()
    return () => { host.entries.delete(entry); notify() }
  }, 'mcp-client.status')
  return (status) => {
    entry.status = status
    notify()
  }
}

/**
 * Observe profile connections and sessions using the exact approved manual settings.
 * A previous session that still uses an edited target cannot supply its replacement's status.
 * @param ctx - the Host to observe.
 * @param manual - enabled, resolved manual server configurations.
 * @param signal - ends the observation without affecting any connection.
 * @returns complete snapshots on registration, connection changes, tool updates and disposal.
 */
export async function* watchMcpServers(
  ctx: Context, manual: readonly Config[], signal: AbortSignal,
): AsyncGenerator<readonly ServerStatus[], void> {
  const host = directory(ctx)
  const approved = new Map(manual.map(config => [config.serverName, config]))
  let changed: PromiseWithResolvers<void> = Promise.withResolvers()
  const wake = (): void => { changed.resolve() }
  host.wake.add(wake)
  signal.addEventListener('abort', wake, { once: true })
  try {
    while (!signal.aborted) {
      const rows: ServerStatus[] = []
      for (const { config, profile, status } of host.entries) {
        if (!profile && !isDeepStrictEqual(config, approved.get(config.serverName))) continue
        rows.push({
          serverName: config.serverName,
          transport: config.transport,
          toolLoading: config.toolLoading ?? 'eager',
          profile,
          ...status,
        })
      }
      yield rows
      await changed.promise
      changed = Promise.withResolvers()
    }
  } finally {
    signal.removeEventListener('abort', wake)
    host.wake.delete(wake)
  }
}
