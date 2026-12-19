/** Verify undeclared image input with a session-independent visual challenge. */
import { createHash, randomInt } from 'node:crypto'
import { addAbortListener } from 'node:events'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { z } from 'zod'
import { normalizeLlmFailure } from './adapter-failure.ts'
import type { ImageProbeConfig, LlmFailure, PreparedAdapterCall } from './index.ts'

/**
 * Bind cached answers to one endpoint and account without retaining credentials.
 * @param identity - endpoint and credential or stable account identifiers captured by the adapter.
 * @returns a digest for prepared calls, never included in outbound requests.
 */
export function imageProbeScope(...identity: string[]): string {
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}

const colors = [
  ['red', 255, 0, 0], ['green', 0, 255, 0], ['blue', 0, 0, 255],
  ['yellow', 255, 255, 0], ['black', 0, 0, 0], ['white', 255, 255, 255],
] as const

function chunk(tag: string, bytes: Uint8Array) {
  const body = Buffer.concat([Buffer.from(tag), bytes])
  const result = Buffer.alloc(body.length + 8)
  result.writeUInt32BE(bytes.length)
  body.copy(result, 4)
  result.writeUInt32BE(crc32(body), body.length + 4)
  return result
}

/** Five distinct solid stripes. Only the pixels encode their randomly selected order. */
function challenge() {
  const remaining = [...colors]
  const stripes = []
  while (stripes.length < 5) stripes.push(...remaining.splice(randomInt(remaining.length), 1))
  const header = Buffer.alloc(13)
  header.writeUInt32BE(240)
  header.writeUInt32BE(96, 4)
  header.set([8, 2], 8)
  const row = Buffer.concat([Buffer.of(0), ...stripes.map(([, r, g, b]) => Buffer.alloc(48 * 3, Buffer.of(r, g, b)))])
  const data = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 96 }, () => row)))), chunk('IEND', Buffer.alloc(0)),
  ])
  return { data, answer: stripes.map(([name]) => name).join(' ') }
}

type Verdict = boolean | undefined

function scopeOf(call: PreparedAdapterCall) {
  return typeof call.imageProbeScope === 'function' ? call.imageProbeScope() : call.imageProbeScope
}
const stored = z.object({ checkedAt: z.number().int().positive(), supported: z.boolean() })
interface Entry { checkedAt: number; supported: Verdict }
interface Pending { result: Promise<Verdict>; controller: AbortController; users: number }

function rejected(failure: LlmFailure): Verdict {
  if (failure.status !== undefined && ![400, 415, 422].includes(failure.status)) return undefined
  if (/^(?:unsupported_image_input|image_input_not_supported|model_does_not_support_images)$/i.test(failure.code)) return false
  if (failure.status === undefined) return undefined
  if (/\bmodel (?:does not|doesn't) (?:support|accept) (?:images?|vision)\b/i.test(failure.message)
    || /\b(?:image (?:inputs?|messages?) (?:is|are) not supported|text.only model)\b/i.test(failure.message)) return false
  return undefined
}

async function verify(
  call: PreparedAdapterCall, attachments: AttachmentStore, maxTokens: number, signal: AbortSignal,
): Promise<Verdict> {
  const { data, answer } = challenge()
  const attachment = await attachments.saveImage({ data, mediaType: 'image/png' })
  signal.throwIfAborted()
  const options = {
    provider: call.model.provider, model: call.model.id, signal, maxTokens,
    messages: [{ role: 'user' as const, content: [
      { type: 'text' as const,
        text: 'Name the five vertical stripes from left to right. Reply with just five color names. If no image arrived, reply NO_IMAGE.' },
      { type: 'image' as const, attachment },
    ] }],
  }
  let deltas = ''
  let blocks = ''
  try {
    const response = call.streamWithImages ? call.streamWithImages(options) : call.stream(options)
    for await (const part of response) {
      signal.throwIfAborted()
      if (part.type === 'text-delta') deltas += part.text
      if (part.type === 'block-end' && part.block.type === 'text') blocks += part.block.text
      if (part.type === 'finish') {
        if (part.reason.kind === 'error') return rejected(part.reason.failure)
        if (part.reason.kind !== 'stop') return undefined
        const text = (blocks || deltas).trim().toLowerCase()
        if (text === 'no_image') return false
        return text.match(/[a-z]+/g)?.join(' ') === answer ? true : undefined
      }
    }
  } catch (error) {
    signal.throwIfAborted()
    return rejected(normalizeLlmFailure(error))
  }
  return undefined
}

/** One registration owns its pending work and its memory cache. Only scoped results persist. */
export class ImageProbes {
  private readonly answers = new Map<string, Entry>()
  private readonly pending = new Map<string, Pending>()

  constructor(private readonly config: ImageProbeConfig) {}

  private fresh(entry: Entry): boolean {
    const age = Date.now() - entry.checkedAt
    return age >= 0 && age < (entry.supported === undefined ? this.config.imageProbeRetryMs : this.config.imageProbeTtlMs)
  }

  private async load(path: string): Promise<Entry | undefined> {
    try {
      const entry = stored.parse(JSON.parse(await readFile(path, 'utf8')))
      return this.fresh(entry) ? entry : undefined
    } catch (_unavailableCache) {
      // Missing and malformed records both require a new visual check.
      return undefined
    }
  }

  private async persist(path: string, entry: Entry) {
    const temporary = path + '.' + randomUUID()
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFile(temporary, JSON.stringify(entry), { flag: 'wx', mode: 0o600 })
      await rename(temporary, path)
    } catch (_cacheWriteFailure) {
      // An unwritable cache must not discard a verified result.
      await unlink(temporary).catch(() => undefined)
    }
  }

  /**
   * Coalesce callers while keeping cancellation local to each consumer.
   * @param call - prepared route for this check, independent of normal chat dispatch.
   * @param attachments - store used by the registered model transport.
   * @param signal - cancellation for this waiter.
   * @param prepare - get a separate diagnostic stream when the caller needs its prepared call for chat.
   * @returns confirmed support, confirmed refusal, or an inconclusive result.
   */
  async check(
    call: PreparedAdapterCall, attachments: AttachmentStore | undefined, signal?: AbortSignal,
    prepare?: (signal: AbortSignal) => Promise<PreparedAdapterCall>,
  ): Promise<Verdict> {
    signal?.throwIfAborted()
    const { provider, id, inputModalities } = call.model
    if (inputModalities !== undefined) return inputModalities.includes('image')
    if (attachments === undefined) return undefined
    const scope = await scopeOf(call)
    signal?.throwIfAborted()
    const key = imageProbeScope('stripes-v1', provider, id, scope ?? '')
    const cached = this.answers.get(key)
    if (cached && this.fresh(cached)) return cached.supported
    for (const [digest, entry] of this.answers) if (!this.fresh(entry)) this.answers.delete(digest)
    let pending = this.pending.get(key)
    if (!pending || pending.controller.signal.aborted) {
      const controller = new AbortController()
      const directory = this.config.imageProbeCacheDirectory
      const path = directory && scope ? join(directory, key + '.json') : undefined
      const run = this.run(async (probeSignal) => {
        const probe = prepare ? await prepare(probeSignal) : call
        if (prepare && await scopeOf(probe) !== scope) return undefined
        probeSignal.throwIfAborted()
        if (probe.model.inputModalities !== undefined) return probe.model.inputModalities.includes('image')
        return verify(probe, attachments, this.config.imageProbeMaxTokens, probeSignal)
      }, controller, key, path)
      const result = run.finally(() => {
        if (this.pending.get(key)?.controller === controller) this.pending.delete(key)
      })
      pending = { result, controller, users: 0 }
      this.pending.set(key, pending)
    }
    pending.users++
    const cancelled = Promise.withResolvers<never>()
    const listener = signal && addAbortListener(signal, () => { cancelled.reject(signal.reason) })
    try {
      return await Promise.race([pending.result, cancelled.promise])
    } finally {
      listener?.[Symbol.dispose]()
      if (--pending.users === 0 && this.pending.get(key) === pending) pending.controller.abort()
    }
  }

  private async run(check: (signal: AbortSignal) => Promise<Verdict>, controller: AbortController, key: string, path?: string) {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.config.imageProbeTimeoutMs)])
    const stopped = Promise.withResolvers<undefined>()
    const listener = addAbortListener(signal, () => { stopped.resolve(undefined) })
    try {
      const previous = path ? await this.load(path) : undefined
      if (previous) {
        this.answers.set(key, previous)
        return previous.supported
      }
      if (signal.aborted) return undefined
      const probe = check(signal).catch(() => undefined)
      const supported = await Promise.race([probe, stopped.promise])
      if (controller.signal.aborted) return undefined
      const entry = { checkedAt: Date.now(), supported }
      this.answers.set(key, entry)
      if (path && supported !== undefined) await this.persist(path, entry)
      return supported
    } finally {
      listener[Symbol.dispose]()
    }
  }

  /** Stop probes when the owning adapter registration is withdrawn. */
  dispose(): void {
    for (const pending of this.pending.values()) pending.controller.abort()
    this.pending.clear()
    this.answers.clear()
  }
}
