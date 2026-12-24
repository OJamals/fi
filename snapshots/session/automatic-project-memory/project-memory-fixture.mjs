/** A second chat in a registered folder without code markers contributes a preference, a related decision, an unsettled question and an answer. */
import * as presentation from '../../../packages/core/agent-tool-presentation/src/index.ts'
import { createAssistantMessage, createUserMessage } from '../../../packages/llm/llm/src/index.ts'

export const name = 'project-memory-fixture'
export const inject = ['workspaceRegistry', 'sessions', 'sessionQuery', 'sessionProjectionCache', 'sessionProjections', 'ptcRuntime', 'tools']

export function apply(ctx) {
  ctx.on('agent/created', async ({ agent }) => {
    await agent.ctx.plugin(presentation, {
      mode: 'ptc', adaptive: true, memorySessions: 5, workspacePreferences: true, semanticMemoryBytes: 768,
    }).await()
    const workspace = await ctx.workspaceRegistry.create(agent.session.header.cwd)
    const prior = ctx.sessions.create('earlier-project-chat', { meta: { cwd: workspace.path } })
    await workspace.attachSession(prior.id)
    await workspace.attachSession(agent.id)
    prior.append('turn/start', { turn: 1 })
    prior.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'I prefer concise answers. Private workspace text.' }],
    }), { surfaceOp: 'append' })
    prior.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    prior.append('turn/start', { turn: 2 })
    prior.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'We decided to use Stripe for checkout.' }],
    }), { surfaceOp: 'append' })
    prior.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    prior.append('turn/start', { turn: 3 })
    prior.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Retry unsuccessful payments twice before canceling the order.' }],
    }), { surfaceOp: 'append' })
    prior.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    prior.append('turn/start', { turn: 4 })
    prior.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'When will the loyalty cards arrive?' }],
    }), { surfaceOp: 'append' })
    prior.append('assistant/message', {
      turn: 4, step: 1, stream: [], usage: { inputTokens: 0, outputTokens: 0 }, message: createAssistantMessage({
        source: { kind: 'model', provider: 'fixture', model: 'fixture' },
        content: [{ type: 'text', text: 'I have not heard back from the marketing team.' }],
      }),
    }, { surfaceOp: 'append' })
    prior.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
    prior.append('turn/start', { turn: 5 })
    prior.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'What is the gift card refund window?' }],
    }), { surfaceOp: 'append' })
    prior.append('assistant/message', {
      turn: 5, step: 1, stream: [], usage: { inputTokens: 0, outputTokens: 0 }, message: createAssistantMessage({
        source: { kind: 'model', provider: 'fixture', model: 'fixture' },
        content: [{ type: 'text', text: 'Thirty days with a receipt.' }],
      }),
    }, { surfaceOp: 'append' })
    prior.append('turn/end', { turn: 5, reason: { kind: 'completed' } })
  })
}
