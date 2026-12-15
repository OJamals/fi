/** Manual continuation through the Session command and the production driver. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished } from 'vitest'
import { createSessionTestRemote } from './test-remote.ts'
import type { SessionRequestId } from '../src/types.ts'

async function failedGeneration(code: string) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  const loop = await mountAgentLoopTestHarness(ctx)
  const target = { provider: 'fixture', model: 'mock' }
  const requests: GenerateOptions[] = []
  ctx.llm.registerAdapter([target.provider], new class extends LlmAdapter {
    override async listModels(provider: string) { return [{ provider, id: target.model, name: target.model }] }
    override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      requests.push(options)
      if (requests.length < 3) {
        yield { type: 'finish', reason: { kind: 'error', failure: { code, message: 'failed' } } }
        return
      }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'recovered' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }())
  const remote = createSessionTestRemote(ctx, { defaultModelSelection: () => target, cwd: '/workspace' })
  const agent = await loop.create(SessionId('manual-continuation'), target)
  const prompt = createUserMessage({ content: [{ type: 'text', text: 'original' }], source: { kind: 'user' } })
  agent.followup(prompt)
  await agent.whenIdle()
  const ending = () => SessionSeq(agent.session.seq - 1)
  const retry = (id: string, continueFrom = ending()) => remote.prompt({
    sessionId: agent.id, requestId: id as SessionRequestId, mode: 'queue', content: [], continueFrom,
  })
  return { ctx, agent, prompt, requests, ending, retry, remote }
}

it('retries a failed instruction from its original position without continuing the failed request', async () => {
  const { ctx, agent, requests, remote } = await failedGeneration('TIMEOUT')
  ctx.provide('workspaceRegistry', { list: () => [], archivedSessionIds: [] } as never)
  const original = agent.session.snapshotEvents()
  const first = original.find(event => event.type === 'user/message')!
  for (const text of ['original', 'different direction']) {
    const result = await remote.fork({ sessionId: agent.id, revision: { messageSeq: first.seq, text } })
    if (!result.ok) throw result.error
    const child = ctx.agents.get(result.value.sessionId)!
    await child.whenIdle()
    const events = child.session.snapshotEvents()
    expect(events.filter(event => event.type === 'user/message').map(event => event.data.content))
      .toEqual([[{ type: 'text', text }]])
    expect(events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind))
      .toEqual([text === 'original' ? 'error' : 'completed'])
  }
  expect(requests).toHaveLength(3)
  expect(agent.session.snapshotEvents()).toEqual(original)
})

it.each(['SERVER', 'INVALID_TOOL_ARGUMENTS'])('continues %s once per action without duplicating the instructions', async (code) => {
  const { agent, prompt, requests, ending, retry } = await failedGeneration(code)
  const first = ending()
  expect(await Promise.all([retry('once'), retry('once')])).toMatchObject([{ ok: true }, { ok: true }])
  await agent.whenIdle()
  expect(await retry('stale', first)).toMatchObject({ ok: false, error: { code: 'session/agent-busy' } })
  expect(await retry('again')).toMatchObject({ ok: true })
  await agent.whenIdle()
  expect(await retry('finished')).toMatchObject({ ok: false })
  expect(requests).toHaveLength(3)
  expect(requests[2]?.messages.filter(message => 'id' in message && message.id === prompt.id)).toHaveLength(1)
  const events = agent.session.snapshotEvents()
  expect(events.flatMap(event => event.type === 'turn/end' ? [event.data.reason.kind] : [])).toEqual(['error', 'error', 'completed'])
  expect(events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user' ? [event.data.content] : []))
    .toEqual([prompt.content, [], []])
})

it.each(['AUTH', 'QUOTA', 'BAD_REQUEST', 'UNKNOWN'])('excludes %s failures', async (code) => {
  const { retry, requests } = await failedGeneration(code)
  expect(await retry('blocked')).toMatchObject({ ok: false, error: { code: 'session/agent-busy' } })
  expect(requests).toHaveLength(1)
})

it('does not consume pending human input to continue an earlier failure', async () => {
  const { agent, retry, requests } = await failedGeneration('TIMEOUT')
  agent.inject(createUserMessage({ content: [{ type: 'text', text: 'parked' }], source: { kind: 'user' } }))
  expect(await retry('pending')).toMatchObject({ ok: false })
  expect(agent.inbox.nextStep).toHaveLength(1)
  expect(requests).toHaveLength(1)
})
