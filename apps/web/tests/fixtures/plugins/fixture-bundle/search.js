/** Search plugin fixture: exported metadata, plus one tool and one command to switch off by themselves. */
export const inject = ['tools', 'commands']

/** Register the tool and the command. */
export function apply(ctx) {
  ctx.tools.register({
    name: 'fixture_search',
    description: 'Search the fixture records.',
    parameters: { type: 'object', properties: {} },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => 'none',
  })
  ctx.commands.register({
    name: 'fixture-index',
    description: 'Rebuild the fixture index.',
    handler: () => ({ kind: 'success', text: 'done' }),
  })
}
