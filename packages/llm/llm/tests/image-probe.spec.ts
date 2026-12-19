/** Session-independent image challenges exercise arbitrary registered adapters. */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { SaveImageAttachment } from '@deepseek-ai/dsh-attachment'
import { expect, it, onTestFinished, vi } from 'vitest'
import LlmRuntime, { LlmAdapter, LlmError } from '../src/index.ts'
import type { GenerateOptions, PreparedAdapterCall, StreamChunk } from '../src/index.ts'

const provider = 'future-gateway'
const model = 'unlisted'
const ref = { attachmentId: AttachmentId('sha256:' + 'd'.repeat(64)), mediaType: 'image/png' as const, bytes: 1, width: 1, height: 1 }

function readStripes(data: Uint8Array): string {
  const png = Buffer.from(data)
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const idat = png.indexOf('IDAT')
  const rows = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)))
  const names = new Map([[0xff0000, 'red'], [0x00ff00, 'green'], [0x0000ff, 'blue'], [0xffff00, 'yellow'], [0, 'black'], [0xffffff, 'white']])
  return Array.from({ length: 5 }, (_, index) => {
    const pixel = Math.floor(height / 2) * (width * 3 + 1) + 1 + Math.floor((index + 0.5) * width / 5) * 3
    return names.get(rows.readUIntBE(pixel, 3))
  }).join(', ')
}

async function collect(stream: AsyncIterable<StreamChunk>) {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

class Gateway extends LlmAdapter {
  calls: GenerateOptions[] = []
  answer = ''
  scope = 'account-one'
  declaration: ('text' | 'image')[] | undefined
  reply: (signal?: AbortSignal) => Promise<string> = async () => this.answer
  override async prepareCall(provider: string, id: string): Promise<PreparedAdapterCall> {
    return {
      model: { provider, id, name: id, ...this.declaration && { inputModalities: this.declaration } },
      imageProbeScope: this.scope,
      stream: options => this.stream(options),
    }
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls.push(options)
    const text = await this.reply(options.signal)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function setup(config: Record<string, unknown> = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const adapter = new Gateway()
  await ctx.plugin(LlmRuntime, Object.assign(LlmRuntime.Config(), config))
  ctx.effect(() => ctx.llm.registerAdapter([provider], adapter))
  const saveImage = vi.fn(async (input: SaveImageAttachment) => {
    adapter.answer = readStripes(input.data)
    return { ...ref, bytes: input.data.byteLength }
  })
  ctx.provide('attachments', { saveImage } as never)
  const check = (signal?: AbortSignal) => ctx.llm.resolveImageInput(provider, model, signal)
  return { ctx, adapter, saveImage, check }
}

it('uses only pixels for the answer, shares a pending check, and honors later declarations and account changes', async () => {
  const { ctx, adapter, saveImage, check } = await setup()
  await ctx.llm.prepareCall({ provider, model })
  expect(adapter.calls).toHaveLength(0)
  expect(await Promise.all([check(), check()])).toEqual([true, true])
  expect(await check()).toBe(true)
  expect(saveImage).toHaveBeenCalledOnce()
  expect(adapter.calls).toHaveLength(1)
  const call = adapter.calls[0]!
  expect(call.messages).toHaveLength(1)
  expect(call.messages[0]?.role).toBe('user')
  expect(JSON.stringify(call.messages)).not.toMatch(/red|blue|green|black|white|yellow/)
  expect(call.system).toBeUndefined()
  expect(call.tools).toBeUndefined()
  expect(call.sessionId).toBeUndefined()
  adapter.declaration = ['text']
  expect(await check()).toBe(false)
  adapter.declaration = ['text', 'image']
  expect(await check()).toBe(true)
  expect(adapter.calls).toHaveLength(1)
  adapter.declaration = undefined
  adapter.scope = 'account-two'
  adapter.reply = async () => 'NO_IMAGE'
  expect(await check()).toBe(false)
  expect(await check()).toBe(false)
  expect(adapter.calls).toHaveLength(2)
})

it('verifies an unknown model before dispatching an image and sends the real input only after success', async () => {
  const { ctx, adapter } = await setup()
  const options: GenerateOptions = { provider, model, messages: [{ role: 'user', content: [
    { type: 'text', text: 'private' }, { type: 'image', attachment: ref },
  ] }] }
  const call = await ctx.llm.prepareCall({ provider, model })
  await collect(call.stream(options))
  expect(adapter.calls).toHaveLength(2)
  expect(JSON.stringify(adapter.calls[0])).not.toContain('private')
  expect(adapter.calls[1]?.messages).toEqual(options.messages)
  await collect(ctx.llm.stream(options))
  expect(adapter.calls).toHaveLength(3)
})

it('reuses definitive answers across hosts, without writing account or prompt data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fi-image-probe-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const { check } = await setup({ imageProbeCacheDirectory: dir })
  expect(await check()).toBe(true)
  const next = await setup({ imageProbeCacheDirectory: dir })
  expect(await next.check()).toBe(true)
  expect(next.adapter.calls).toHaveLength(0)
  const files = await readdir(dir)
  expect(files).toHaveLength(1)
  const cached = await readFile(join(dir, files[0]!), 'utf8')
  expect(files[0]! + cached).not.toMatch(/account-one|future-gateway|unlisted|messages|image\/png/)
})

it('shares the check until its last caller cancels, and retries an inconclusive response after a cooldown', async () => {
  const { adapter, check } = await setup({ imageProbeRetryMs: 50 })
  const started = Promise.withResolvers<undefined>()
  const complete = Promise.withResolvers<string>()
  adapter.reply = async () => { started.resolve(undefined); return complete.promise }
  const abort = new AbortController()
  const pending = check(abort.signal)
  const other = check()
  await started.promise
  abort.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  complete.resolve('I cannot tell')
  expect(await other).toBeUndefined()
  expect(await check()).toBeUndefined()
  expect(adapter.calls).toHaveLength(1)
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => { vi.useRealTimers() })
  vi.setSystemTime(Date.now() + 100)
  adapter.reply = async () => adapter.answer
  expect(await check()).toBe(true)
  expect(adapter.calls).toHaveLength(2)
})

it.each([
  ['rate limit', 'RATE_LIMIT', 429, undefined],
  ['invalid image size', 'INVALID_REQUEST', 400, undefined],
  ['This model does not support image input', 'INVALID_REQUEST', 400, false],
] as const)('classifies %s without forwarding provider diagnostics', async (message, code, status, expected) => {
  const { adapter, check } = await setup()
  adapter.reply = async () => { throw new LlmError(message, code, { status }) }
  expect(await check()).toBe(expected)
  expect(await check()).toBe(expected)
  expect(adapter.calls).toHaveLength(1)
})

it('rechecks stale or corrupt cache entries and persists a verified refusal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fi-image-probe-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const config = { imageProbeCacheDirectory: dir }
  const first = await setup(config)
  first.adapter.reply = async () => 'NO_IMAGE'
  expect(await first.check()).toBe(false)
  const second = await setup(config)
  expect(await second.check()).toBe(false)
  expect(second.adapter.calls).toHaveLength(0)
  const file = join(dir, (await readdir(dir))[0]!)
  for (const value of ['{', JSON.stringify({ checkedAt: 1, supported: false })]) {
    await writeFile(file, value)
    const next = await setup(config)
    expect(await next.check()).toBe(true)
    expect(next.adapter.calls).toHaveLength(1)
  }
})

it('stops on timeout without dispatching the user image or classifying the model as text-only', async () => {
  const { ctx, adapter, check } = await setup({ imageProbeTimeoutMs: 50 })
  adapter.reply = () => new Promise<string>(() => {})
  const chunks = await collect(ctx.llm.stream({ provider, model, messages: [{ role: 'user', content: [
    { type: 'text', text: 'private' }, { type: 'image', attachment: ref },
  ] }] }))
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'MODEL_IMAGE_INPUT_UNKNOWN' } } })
  expect(await check()).toBeUndefined()
  expect(adapter.calls).toHaveLength(1)
  expect(adapter.calls[0]?.signal?.aborted).toBe(true)
  expect(JSON.stringify(adapter.calls[0])).not.toContain('private')
})

it('cancels a probe with its last waiter and permits an immediate retry', async () => {
  const { adapter, check } = await setup()
  const started = Promise.withResolvers<undefined>()
  adapter.reply = () => { started.resolve(undefined); return new Promise<string>(() => {}) }
  const controller = new AbortController()
  const request = check(controller.signal)
  await started.promise
  controller.abort()
  await expect(request).rejects.toMatchObject({ name: 'AbortError' })
  expect(adapter.calls[0]?.signal?.aborted).toBe(true)
  adapter.reply = async () => adapter.answer
  expect(await check()).toBe(true)
  expect(adapter.calls).toHaveLength(2)
})
