/** Awaited creation context shared by TypeScript and Python SDK snapshots. */
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'

export const name = 'serial-created-fixture'
export const inject = ['agents', 'sessionProjections']

/** Install ordered creation listeners whose context must precede the first turn. */
export function apply(ctx) {
  const ready = new WeakMap()
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const id = ready.get(agent)
    if (id === undefined) return next()
    const { claim } = ctx.sessionProjections.stateOf(agent.session, 'inbox')
    if (!claim.pending.some(message => message.id === id)) throw new Error('creation input was not claimed')
    ready.delete(agent)
    const decision = await next()
    if (decision.kind !== 'enter') return decision
    const messages = decision.messages.map(message => message.id === id
      ? { ...message, content: [{ type: 'text', text: 'Serial agent creation completed and the loop claimed its input.' }] }
      : message)
    return { ...decision, messages }
  })
  ctx.on('agent/created', async ({ agent }) => {
    await setImmediate()
    const id = randomUUID()
    agent.inject({
      id,
      role: 'user',
      content: [{ type: 'text', text: 'Serial agent creation completed.' }],
      source: { kind: `plugin:${name}` },
    })
    ready.set(agent, id)
  })
  ctx.on('agent/created', ({ agent }) => {
    if (!ready.has(agent)) throw new Error('creation listeners ran out of order')
  })
}
