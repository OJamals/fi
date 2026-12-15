import { afterEach, describe, expect, it } from 'vitest'
import type { AssistantMessageEvent, Model } from '@earendil-works/pi-ai'
import { stream as streamCompletions } from '@earendil-works/pi-ai/api/openai-completions'
import { stream as streamResponses } from '@earendil-works/pi-ai/api/openai-responses'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { toStreamChunks } from '../src/stream.ts'
import { closeMockServers, mockServer } from './mock-server.ts'

afterEach(closeMockServers)

/** A write call whose arguments arrive in many small deltas. */
const args = { file_path: 'notes.md', content: 'x'.repeat(2048) }
const argsJson = JSON.stringify(args)
const fragments = argsJson.match(/.{1,7}/gs) ?? []

function model<A extends 'openai-completions' | 'openai-responses'>(api: A, baseUrl: string): Model<A> {
  return {
    id: 'm', name: 'm', api, provider: 'test', baseUrl, reasoning: false, input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024,
  }
}

/** Collect the delta strings consumed by fi and the finalized SDK arguments. */
async function collect(events: AsyncIterable<AssistantMessageEvent>): Promise<{ deltas: string[]; final: unknown }> {
  const deltas: string[] = []
  let final: unknown
  for await (const event of events) {
    if (event.type === 'toolcall_delta' && event.delta.length > 0) {
      deltas.push(event.delta)
    } else if (event.type === 'toolcall_end') {
      final = event.toolCall.arguments
    } else if (event.type === 'error') {
      throw new Error(event.error.errorMessage)
    }
  }
  return { deltas, final }
}

const context = normalizeContext({ messages: [{ role: 'user' as const, content: 'hi', timestamp: 0 }] })

describe('incremental tool-call arguments', () => {
  it('openai-completions delivers each fragment and the complete call', async () => {
    const server = await mockServer([{ events: [
      JSON.stringify({ choices: [{
        delta: {
          role: 'assistant',
          tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'write', arguments: '' } }],
        },
        index: 0, finish_reason: null,
      }] }),
      ...fragments.map(fragment => JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: fragment } }] }, index: 0, finish_reason: null }],
      })),
      '{"choices":[{"delta":{},"index":0,"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":3,"completion_tokens":1}}',
      '[DONE]',
    ] }])
    const events = streamCompletions(model('openai-completions', server.url), context, { apiKey: 'test-key' })
    const { deltas, final } = await collect(events)
    expect(deltas).toEqual(fragments)
    expect(final).toEqual(args)
  })

  it('openai-responses delivers each fragment and the complete call', async () => {
    const item = { type: 'function_call', call_id: 'call_1', id: 'fc_1', name: 'write' }
    const server = await mockServer([{ events: [
      '{"type":"response.created","response":{"id":"resp_1"}}',
      JSON.stringify({ type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } }),
      ...fragments.map(fragment => JSON.stringify({ type: 'response.function_call_arguments.delta', output_index: 0, delta: fragment })),
      JSON.stringify({ type: 'response.function_call_arguments.done', output_index: 0, arguments: argsJson }),
      JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: { ...item, arguments: argsJson } }),
      JSON.stringify({ type: 'response.completed', response: {
        id: 'resp_1', status: 'completed', output: [], usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
      } }),
    ] }])
    const events = streamResponses(model('openai-responses', server.url), context, { apiKey: 'test-key' })
    const { deltas, final } = await collect(events)
    expect(deltas).toEqual(fragments)
    expect(final).toEqual(args)
  })
})

it.each(['tool_calls', 'length'])('discards a malformed tool call ending with %s', async (finish) => {
  const server = await mockServer([{ events: [
    JSON.stringify({ choices: [{ index: 0, delta: {
      role: 'assistant',
      tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'write', arguments: '["private"]' } }],
    }, finish_reason: null }] }),
    JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 3, completion_tokens: 2 } }),
    '[DONE]',
  ] }])
  const events = streamCompletions(model('openai-completions', server.url), context, { apiKey: 'test-key' })
  const received: StreamChunk[] = []
  const consume = async () => {
    for await (const chunk of toStreamChunks(events)) received.push(chunk)
  }
  if (finish === 'length') {
    await consume()
    expect(received.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'max-tokens' } })
  } else {
    await expect(consume()).rejects.toMatchObject({
      code: 'INVALID_TOOL_ARGUMENTS', message: 'Tool call "write" returned invalid JSON arguments.',
    })
    expect(received.at(-1)).toMatchObject({ type: 'usage', usage: { totalTokens: 5 } })
  }
  expect(received.some(chunk => chunk.type === 'block-end')).toBe(false)
})
