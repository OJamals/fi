import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, LlmError, MODEL_NOT_FOUND_CODE } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmFailure, StreamChunk } from '@deepseek-ai/dsh-llm'
import { rejectsModel } from '../src/model-rejection.ts'

const DAY_MS = 86_400_000
const REJECTED: LlmFailure = {
  message: '400: {"message":"The model opencode/old is not supported by this server","type":"invalid_request_error","code":"model_not_found"}',
  code: 'INVALID_REQUEST', status: 400,
}
const STOP: StreamChunk[] = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'hi' } },
  { type: 'finish', reason: { kind: 'stop' } },
]

/** Lists two models and answers each request with the next scripted outcome. */
class RouteAdapter extends LlmAdapter {
  constructor(private readonly outcomes: (LlmFailure | Error | 'stop' | 'aborted')[]) { super() }

  override listModels(provider: string) {
    return Promise.resolve(['old', 'new'].map(id => ({ provider, id, name: id })))
  }

  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    const outcome = this.outcomes.shift() ?? 'stop'
    if (outcome instanceof Error) throw outcome
    if (outcome === 'stop') yield * STOP
    else if (outcome === 'aborted') yield { type: 'finish', reason: { kind: 'aborted', failure: REJECTED } }
    else yield { type: 'finish', reason: { kind: 'error', failure: outcome } }
  }
}

async function setup(...outcomes: (LlmFailure | Error | 'stop' | 'aborted')[]) {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  const registration = ctx.llm.registerAdapter(['route'], new RouteAdapter(outcomes))
  const updated = vi.fn()
  ctx.on('llm/adapters-updated', updated)
  return {
    ctx, registration, updated,
    list: async () => (await ctx.llm.listModels('route')).map(model => model.id),
    call: async (model = 'old') => {
      let last: StreamChunk | undefined
      for await (const chunk of ctx.llm.stream({ provider: 'route', model, messages: [] })) last = chunk
      return last
    },
  }
}

afterEach(() => { vi.useRealTimers() })

describe('rejectsModel', () => {
  const rejects = (message: string, model: string, status: number | undefined = 400) =>
    rejectsModel({ message, code: 'INVALID_REQUEST', ...status === undefined ? {} : { status } }, model)

  it.each([
    ['an OpenAI code', '404 {"message":"The model `m` does not exist or you do not have access to it.","code":"model_not_found"}', 'm', 404],
    ['an OpenAI access refusal', '403: {"error":{"message":"Project has no access","code":"model_not_found"}}', 'm', 403],
    ['a gateway error_type', '404 {"error":"gone","error_type":"model_not_found"}', 'kilo/m', 404],
    ['an Anthropic body', '404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-old"}}', 'claude-old', 404],
    ['an unknown-model sentence', '400 {"error":{"type":"invalid_request_error","message":"Unknown model: a/b"}}', 'a/b', 400],
    ['an invalid-id sentence', '400 a/b:free is not a valid model ID', 'a/b:free', 400],
    ['a missing-model sentence', '404: The requested model \'a/b\' does not exist. Use a listed id.', 'a/b', 404],
    ['a sentence quoted as a JSON string', '404 "The requested model \'a/b\' does not exist."', 'a/b', 404],
    ['a sentence behind a provider prefix', 'gateway API error (400): a/b is not a valid model ID', 'a/b', 400],
    ['an Ollama sentence', '404 {"error":"model \\"qwen:1\\" not found"}', 'qwen:1', 404],
    ['a Gemini body', '{"error":{"code":404,"message":"models/gemini-old is not found for API version v1beta","status":"NOT_FOUND"}}', 'gemini-old', 404],
  ])('accepts %s', (_label, message, model, status) => {
    expect(rejects(message, model, status)).toBe(true)
  })

  it.each([
    ['a scope refusal that names no model', '400: {"type":"invalid_request_error","message":"Invalid OpenCode provider scope or model"}', 'opencode-go/step-5', 400],
    ['a sentence naming another model', '400 Unknown model: other', 'm', 400],
    ['an unsupported feature', '400 {"error":{"message":"model m does not support tools"}}', 'm', 400],
    ['a missing file', '404 {"error":{"type":"not_found_error","message":"file: f1"}}', 'm', 404],
    ['request text quoting the code', '400 {"error":{"message":"bad input: \\"model_not_found\\""}}', 'm', 400],
    ['a body that is not JSON', '400 {model_not_found', 'm', 400],
    ['a body without text', '400 {"error":{"code":12}}', 'm', 400],
    ['a bare JSON number', '400 7', 'm', 400],
    ['a JSON array', '400 [{"code":"model_not_found"}]', 'm', 400],
    ['a possible outage', '503 {"error":{"code":"model_not_found"}}', 'm', 503],
    ['a rate limit', '429 {"error":{"code":"model_not_found"}}', 'm', 429],
    ['a failure without an HTTP status', '{"error":{"code":"model_not_found"}}', 'm', undefined],
  ])('ignores %s', (_label, message, model, status) => {
    expect(rejectsModel({ message, code: 'X', ...status === undefined ? {} : { status } }, model)).toBe(false)
  })
})

describe('LlmRuntime model rejections', () => {
  it('reports a neutral code, omits the model from lists, and announces the change once', async () => {
    const { list, call, updated } = await setup(REJECTED, REJECTED)
    await expect(list()).resolves.toEqual(['old', 'new'])
    await expect(call()).resolves.toEqual({
      type: 'finish', reason: { kind: 'error', failure: { ...REJECTED, code: MODEL_NOT_FOUND_CODE } },
    })
    await expect(list()).resolves.toEqual(['new'])
    await call()
    expect(updated).toHaveBeenCalledTimes(1)
  })

  it('recognizes a rejection the adapter throws', async () => {
    const { list, call } = await setup(new LlmError(REJECTED.message, REJECTED.code, { status: 400 }))
    await expect(call()).resolves.toMatchObject({ reason: { failure: { code: MODEL_NOT_FOUND_CODE, status: 400 } } })
    await expect(list()).resolves.toEqual(['new'])
  })

  it('keeps the model listed after other failures and cancellation', async () => {
    const busy: LlmFailure = { message: '503 busy', code: 'SERVER', status: 503 }
    const { list, call, updated } = await setup(busy, 'aborted')
    await expect(call()).resolves.toMatchObject({ reason: { kind: 'error', failure: busy } })
    await expect(call()).resolves.toMatchObject({ reason: { kind: 'aborted', failure: REJECTED } })
    await expect(list()).resolves.toEqual(['old', 'new'])
    expect(updated).not.toHaveBeenCalled()
  })

  it('still dispatches an omitted model and lists it again once a call succeeds', async () => {
    const { list, call, updated } = await setup(REJECTED, 'stop', 'stop')
    await call()
    await call()
    await expect(list()).resolves.toEqual(['old', 'new'])
    await call()
    expect(updated).toHaveBeenCalledTimes(2)
  })

  it('offers the model again after the configured period and announces a renewed rejection', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const { list, call, updated } = await setup(REJECTED, REJECTED)
    await call()
    vi.setSystemTime(1_000_000 + DAY_MS - 1)
    await expect(list()).resolves.toEqual(['new'])
    vi.setSystemTime(1_000_000 + DAY_MS)
    await expect(list()).resolves.toEqual(['old', 'new'])
    await call()
    await expect(list()).resolves.toEqual(['new'])
    expect(updated).toHaveBeenCalledTimes(2)
  })

  it('forgets rejections when the route is registered again', async () => {
    const { list, call, registration } = await setup(REJECTED)
    await call()
    registration.replace(['route'])
    await expect(list()).resolves.toEqual(['old', 'new'])
  })

  it('does not apply an outcome to a route replaced during the call', async () => {
    const { ctx, list, registration, updated } = await setup(REJECTED, 'stop')
    const finish = async (stream: AsyncIterable<StreamChunk>) => { for await (const _chunk of stream) { /* drain */ } }
    const config = { provider: 'route', model: 'old' }
    const rejected = await ctx.llm.prepareCall(config)
    const succeeded = await ctx.llm.prepareCall(config)
    registration.replace(['route'])
    updated.mockClear()
    await finish(rejected.stream({ ...rejected.config, messages: [] }))
    await finish(succeeded.stream({ ...succeeded.config, messages: [] }))
    await expect(list()).resolves.toEqual(['old', 'new'])
    expect(updated).not.toHaveBeenCalled()
  })
})
