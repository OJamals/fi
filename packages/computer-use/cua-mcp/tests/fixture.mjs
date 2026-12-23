/** Minimal native provider substitute, explicitly loaded only by the stdio test. */
export const inject = ['tools', 'userQuestions']

/**
 * Bind approval to the Agent that requested it.
 * @param ctx The fixture's scoped plugin context.
 */
export function apply(ctx) {
  const approved = new WeakSet()
  ctx.tools.register({
    name: 'cua', description: 'Operate a test window.',
    parameters: { type: 'object', properties: { method: { type: 'string' } }, required: ['method'] },
    output: { schema: { type: 'string' }, render: (_input, text) => [{ type: 'text', text }] },
    async execute({ method }, { agent, signal }) {
      if (method === 'getApp') {
        const result = await ctx.userQuestions.ask({ agent, signal, questions: [{
          id: 'cua-app-access', question: 'Allow Fixture?', options: [{ label: 'Allow for this session' }, { label: 'Deny' }],
        }] })
        if (result.answers[0].selected[0] === 'Allow for this session') approved.add(agent)
      }
      if (!approved.has(agent)) throw new Error('Access denied')
      return 'Fixture window'
    },
  })
}
