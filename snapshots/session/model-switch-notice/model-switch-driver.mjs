/** Select the next assembly's route after the first step's tool call. */

const SELECTED = Object.freeze({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })

export const name = 'model-switch-driver'
export const inject = ['agents']

/**
 * Headless already installs model selection. Change its step snapshot after `todo_write`.
 * @param {import('@deepseek-ai/cordis').Context} ctx - composition context.
 */
export function apply(ctx) {
  const switched = new WeakSet()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'todo/write') switched.add(session)
  })
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const selected = context.agent !== undefined && switched.has(context.agent.session)
    const assembled = await next()
    if (!selected) return assembled
    return {
      ...assembled,
      modelSelection: SELECTED,
      variables: { ...assembled.variables, ...SELECTED },
    }
  })
}
