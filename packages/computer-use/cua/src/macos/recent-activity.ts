/** Deliver each native connection's pending window notices to the next accepted model step. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import type { ApplicationAccess } from '../application-access.ts'
import type { NativeClient } from '../native-client.ts'
import type { CuaAppHandle } from '../types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * The text records the observation. Readers can preserve it without recognizing the source.
     * @persistenceAttribution
     */
    'cua-activity': { kind: 'cua-activity'; form: 'notice'; summary: string }
  }
}

const rows = z.array(z.strictObject({
  appHandle: z.string().min(1).transform(handle => handle as CuaAppHandle),
  windowId: z.string().regex(/^[1-9][0-9]{0,9}$/).refine(value => Number(value) <= 0xffff_ffff),
  source: z.enum(['agent', 'external-input']),
}))
type Row = z.output<typeof rows>[number]
type Access = Pick<ApplicationAccess, 'run'>
interface Owner {
  client: NativeClient
  access: Access
  expires: number
  staged: Map<string, Row>
}

const list = new Intl.ListFormat('en', { type: 'conjunction' })

function activityText(notices: Row[]): string {
  const lines: string[] = []
  let count = 0
  for (const source of ['external-input', 'agent'] as const) {
    const windows = new Set(notices.filter(row => row.source === source).map(row => row.windowId))
    if (!windows.size) continue
    count += windows.size
    const ids = [...windows].sort((a, b) => Number(a) - Number(b))
    const actor = source === 'agent' ? 'Another agent' : 'A user or an automated program'
    lines.push(`${actor} interacted with ${ids.length === 1 ? 'window' : 'windows'} ${list.format(ids)}.`)
  }
  const body = count === 1
    ? lines.join('') + ' Check its current state before acting on an earlier observation.'
    : [...lines, 'Recheck any listed window before relying on an earlier observation.'].join('\n')
  return `<system-reminder>\n${body}\n</system-reminder>`
}

/**
 * Track a window use on the same agent connection that owns its grant and native watches.
 * @param agent Agent about to inspect or act in an app.
 * @param client Agent-owned helper connection.
 * @param access Application policy for this connection.
 */
export type WindowActivity = (agent: Agent, client: NativeClient, access: Access) => void

/**
 * Collect native hits without opening a second channel or exposing application handles in notices.
 * @param ctx Provider lifetime and step events.
 * @param durationMs Watch duration configured on the native connection.
 * @returns Registration for a successful native app operation.
 */
export function watchWindowActivity(ctx: Context, durationMs: number): WindowActivity {
  const owners = new WeakMap<Agent, Owner>()
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() })
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    const owner = owners.get(agent)
    if (decision.kind === 'reject' || !owner || signal.aborted) return decision
    if (owner.client.disposed) {
      owners.delete(agent)
      return decision
    }
    const active = AbortSignal.any([signal, lifetime.signal])
    const cancelled = () => active.aborted || owner.client.disposed || owners.get(agent) !== owner
    const started = performance.now()
    try {
      // Taking a batch clears it natively. Retain the reply if this particular step was cancelled.
      const result = await owner.client.request('takeWindowActivity', {}, lifetime.signal)
      for (const row of rows.parse(result)) owner.staged.set(JSON.stringify(row), row)
    } catch (error) {
      if (!cancelled()) ctx.logger.warn('Could not collect window activity: %s', error)
      if (!owner.staged.size) return decision
    }
    if (cancelled()) return decision
    if (!owner.staged.size) {
      if (started >= owner.expires) owners.delete(agent)
      return decision
    }
    const allowed = new Set<CuaAppHandle>()
    for (const handle of new Set([...owner.staged.values()].map(row => row.appHandle))) {
      try {
        await owner.access.run(owner.client, handle, active, () => Promise.resolve())
        allowed.add(handle)
      } catch (_denied) {
        // Revoked or unknown handles must not contribute to a reminder.
        if (cancelled()) return decision
      }
    }
    if (cancelled()) return decision
    const accepted = [...owner.staged.values()].filter(row => allowed.has(row.appHandle))
    owner.staged.clear()
    if (started >= owner.expires) owners.delete(agent)
    if (!accepted.length) return decision
    const notice = createUserMessage({
      source: { kind: 'cua-activity', form: 'notice', summary: 'Computer use activity update' },
      content: [{ type: 'text', text: activityText(accepted) }],
    })
    return { ...decision, messages: [...decision.messages, notice] }
  }, { prepend: true })
  return (agent, client, access) => {
    const owner = owners.get(agent)
    const expires = performance.now() + durationMs
    if (owner?.client === client) owner.expires = expires
    else owners.set(agent, { client, access, expires, staged: new Map() })
  }
}
