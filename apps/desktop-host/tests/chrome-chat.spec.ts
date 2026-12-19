/** Exercise the pairing handshake over a real loopback connection without Desktop credentials. */
import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { WebSocket } from 'ws'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installChromeChat } from '../src/chrome-chat.ts'

const origin = 'chrome-extension://' + 'b'.repeat(32)
const proof = (key: string, data: string) => createHmac('sha256', key).update(data).digest('hex')

function pairingFile() {
  const root = mkdtempSync(join(tmpdir(), 'fi-chrome-pair-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  return join(root, 'pairing.json')
}

async function fixture(path = pairingFile()) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  const bridge = installChromeChat(ctx, path)
  const address = `ws://127.0.0.1:${ctx.webServer.port}/fi-chrome-v1`
  const connect = (from = origin): WebSocket => {
    const socket = new WebSocket(address, { origin: from })
    socket.on('error', () => { /* Refused upgrades end the socket. */ })
    return socket
  }
  return { ctx, bridge, connect }
}

async function receive(socket: WebSocket) {
  const raw: unknown = (await once(socket, 'message', { signal: AbortSignal.timeout(3000) }))[0]
  return JSON.parse(String(raw)) as Record<string, string>
}

async function handshake(socket: WebSocket, key: string) {
  const { challenge } = await receive(socket)
  socket.send(proof(key, `panel:${origin}:${challenge}`))
  expect(await receive(socket)).toMatchObject({ type: 'ready', proof: proof(key, `desktop:${origin}:${challenge}`) })
  return proof(key, `session:${challenge}`)
}

it('restores only an authenticated extension after restart and forgets it on disconnect or rotation', async () => {
  const path = pairingFile()
  const first = await fixture(path)
  const code = randomBytes(32).toString('hex')
  first.bridge.pair(code)
  expect(existsSync(path)).toBe(false)
  const original = first.connect()
  const key = await handshake(original, code)
  expect(readFileSync(path, 'utf8')).not.toContain(code)
  if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
  await first.ctx.fiber.dispose()
  const resumed = await fixture(path)
  await expect(once(resumed.connect('chrome-extension://' + 'a'.repeat(32)), 'open')).rejects.toThrow()
  const socket = resumed.connect()
  await handshake(socket, key)
  const closed = once(socket, 'close')
  socket.send(JSON.stringify({ op: 'disconnect' }))
  expect((await closed)[0]).toBe(4001)
  expect(existsSync(path)).toBe(false)
  const after = await fixture(path)
  await expect(once(after.connect(), 'open')).rejects.toThrow()
  after.bridge.pair(code)
  await handshake(after.connect(), code)
  after.bridge.pair(randomBytes(32).toString('hex'))
  expect(existsSync(path)).toBe(false)
})

it('rejects damaged pairing data and lets a fresh code replace it', async () => {
  const path = pairingFile()
  writeFileSync(path, '{', { mode: 0o600 })
  const host = await fixture(path)
  await expect(once(host.connect(), 'open')).rejects.toThrow()
  const code = randomBytes(32).toString('hex')
  host.bridge.pair(code)
  await handshake(host.connect(), code)
  host.bridge.pair(null)
  expect(existsSync(path)).toBe(false)
})

it('refuses web pages and inactive pairing codes before exposing any chat data', async () => {
  const { bridge, connect } = await fixture()
  await expect(once(connect(), 'open')).rejects.toThrow()
  bridge.pair(randomBytes(32).toString('hex'))
  await expect(once(connect('https://example.test'), 'open')).rejects.toThrow()
  const expired = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 121_000)
  try { await expect(once(connect(), 'open')).rejects.toThrow() }
  finally { expired.mockRestore() }
  const invalid = connect()
  await receive(invalid)
  invalid.send(JSON.stringify({ op: 'list' }))
  await once(invalid, 'close')
})

it('rotates the clipboard code, validates chat operations and revokes every panel at disconnect', async () => {
  const { bridge, connect } = await fixture()
  const code = randomBytes(32).toString('hex')
  bridge.pair(code)
  const one = connect()
  const session = await handshake(one, code)
  const replay = connect()
  const { challenge } = await receive(replay)
  replay.send(proof(code, `panel:${origin}:${challenge}`))
  await once(replay, 'close')
  const two = connect()
  await handshake(two, session)
  two.send(JSON.stringify({ op: 'ask', id: 'hidden', text: 'hello', cwd: '/tmp' }))
  expect(await receive(two)).toEqual({ type: 'failed' })
  const closing = Promise.all([once(one, 'close'), once(two, 'close')])
  one.send(JSON.stringify({ op: 'disconnect' }))
  await closing
  await expect(once(connect(), 'open')).rejects.toThrow()
})

it('keeps page data out of panel history and grants full access only to live replies', async () => {
  const { ctx, bridge, connect } = await fixture()
  const code = randomBytes(32).toString('hex')
  const mode = vi.fn().mockReturnValue('danger-full-access')
  ctx.provide('permissionPresets', { current: mode } as never)
  ctx.provide('workspaceRegistry', { archivedSessionIds: [], list: () => [] } as never)
  ctx.provide('agents', { get: () => ({ session: {}, status: 'running' }) } as never)
  const event = { surfaceOp: 'append', seq: 1, type: 'assistant/message',
    data: { message: { content: [{ type: 'text', text: 'Page action' }] } } }
  const user = { surfaceOp: 'append', seq: 0, type: 'user/message',
    data: { source: { kind: 'user', rpcId: 'request' }, content: [{ type: 'text', text: 'Register\n\n[fi · Chrome page]\nprivate body' }] } }
  const end = '\n```fi-action\n{"op":"click","target":1}\n```'
  const long = end.padStart(64_000) + '\nIgnore that proposal.'
  const resume = Promise.withResolvers<undefined>()
  ctx.provide('sessionController', {
    list: () => ({ items: [{ sessionId: 'test' }] }),
    async *follow() {
      yield { type: 'snapshot', projections: { values: {} }, records: [{ event: user }, { event }], cursor: 1 }
      await resume.promise
      yield { type: 'event', event: { ...event, seq: 2,
        data: { message: { content: [{ type: 'text', text: long }] } } } }
      mode.mockReturnValue('auto')
      yield { type: 'event', event: { ...event, seq: 3 } }
    },
  } as never)
  bridge.pair(code)
  const panel = connect()
  await handshake(panel, code)
  panel.send(JSON.stringify({ op: 'list' }))
  expect(await receive(panel)).toMatchObject({ type: 'list' })
  panel.send(JSON.stringify({ op: 'open', id: 'test' }))
  const history = await receive(panel)
  expect(history).toMatchObject({ type: 'history', messages: [
    { user: true, text: 'Register', requestId: 'request', attached: true }, { text: 'Page action' },
  ] })
  expect(JSON.stringify(history)).not.toContain('private body')
  expect(history).not.toHaveProperty('fullAccess')
  const messages: unknown[] = []
  panel.on('message', (raw) => { if (Buffer.isBuffer(raw)) messages.push(JSON.parse(raw.toString())) })
  resume.resolve(undefined)
  await expect.poll(() => messages.length).toBe(3)
  expect(messages).toMatchObject([
    { type: 'message', fullAccess: true, message: { text: long.slice(0, 63_999) + '…' } },
    { type: 'message', fullAccess: false },
    { type: 'unavailable' },
  ])
  panel.close()
})

it('rejects temporary replies cut short by a token limit or a missing finish event', async () => {
  const { ctx, bridge, connect } = await fixture()
  const code = randomBytes(32).toString('hex')
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ model: 'sample' }) } as never)
  const finishes = ['max-tokens', undefined, 'stop']
  ctx.provide('llm', {
    async *stream() {
      const kind = finishes.shift()
      yield { type: 'text-delta', text: 'Proposed action' }
      if (kind) yield { type: 'finish', reason: { kind } }
    },
  } as never)
  bridge.pair(code)
  const panel = connect()
  await handshake(panel, code)
  const replies: unknown[] = []
  panel.on('message', (raw) => { if (Buffer.isBuffer(raw)) replies.push(JSON.parse(raw.toString())) })
  for (const failed of [true, true, false]) {
    panel.send(JSON.stringify({ op: 'temporary', text: 'Register' }))
    await expect.poll(() => replies.length).toBe(2)
    expect(replies.splice(0)).toEqual([
      { type: 'temporaryDelta', text: 'Proposed action' },
      failed ? { type: 'temporaryEnd', failed } : { type: 'temporaryEnd' },
    ])
  }
  panel.close()
})

it('lists safe model names, switches the selected chat before sending and rejects unavailable routes', async () => {
  const { ctx, bridge, connect } = await fixture()
  const code = randomBytes(32).toString('hex')
  const choice = { provider: 'provider', model: 'second' }
  const first = { provider: 'provider', model: 'first' }
  const selectModel = vi.fn().mockResolvedValue({ selected: choice })
  const prompt = vi.fn()
  const created = vi.fn().mockResolvedValue({ sessionId: 'chat' })
  const options = [{ id: 'first', name: 'First' }, { id: 'second', name: 'Second' }]
  const stream = vi.fn(async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })
  ctx.provide('llm', { stream } as never)
  ctx.provide('agents', { get: () => undefined } as never)
  ctx.provide('workspaceRegistry', { archivedSessionIds: [], list: () => [{ id: 'space', sessionIds: [] }] } as never)
  ctx.provide('sessionController', {
    modelCatalog: () => ({
      default: first, failures: [{ message: 'private provider error' }],
      groups: [{ id: 'provider', name: 'Provider', models: options.map(model => ({ ...model, description: 'private' })) }],
    }),
    create: created, selectModel, prompt,
    async *follow(_request: object, signal: AbortSignal) {
      yield { type: 'snapshot', records: [], cursor: 0, projections: { values: { modelSelection: { next: first } } } }
      yield { type: 'event', event: { type: 'model/selection', data: choice } }
      yield { type: 'event', event: { type: 'request/header', data: { header: { config: { ...choice, options: 'private' } } } } }
      await once(signal, 'abort')
    },
  } as never)
  bridge.pair(code)
  const socket = connect()
  await handshake(socket, code)
  const send = (value: object) => { socket.send(JSON.stringify(value)) }
  send({ op: 'models' })
  expect(await receive(socket)).toEqual({
    type: 'models', partial: true, default: first, groups: [{ id: 'provider', name: 'Provider', models: options }],
  })
  const ask = { op: 'ask', requestId: '6cab8ce8-82ab-4de3-89e8-48aabab0e850', text: 'Register', workspace: 'space', choice }
  send({ ...ask, choice: { ...choice, provider: 'another' } })
  expect(await receive(socket)).toEqual({ type: 'modelFailed' })
  expect(created).not.toHaveBeenCalled()
  const events: unknown[] = []
  socket.on('message', (raw) => { if (Buffer.isBuffer(raw)) events.push(JSON.parse(raw.toString())) })
  send(ask)
  await expect.poll(() => events.length).toBe(5)
  expect(selectModel).toHaveBeenCalledExactlyOnceWith({ sessionId: 'chat', ...choice })
  expect(selectModel).toHaveBeenCalledBefore(prompt)
  expect(events).toContainEqual(expect.objectContaining({ type: 'history', choice: first }))
  expect(events.filter(event => (event as { type: string }).type === 'model')).toEqual([
    { type: 'model', id: 'chat', choice }, { type: 'model', id: 'chat', choice },
  ])
  selectModel.mockRejectedValueOnce(new Error('private provider error'))
  send({ ...ask, id: 'chat', choice: first })
  await expect.poll(() => events.at(-1)).toEqual({ type: 'modelFailed' })
  expect(prompt).toHaveBeenCalledTimes(1)
  send({ op: 'temporary', choice, text: 'Hello' })
  await expect.poll(() => events.at(-1)).toEqual({ type: 'temporaryEnd' })
  expect(stream).toHaveBeenCalledWith(expect.objectContaining(choice))
  expect(selectModel).toHaveBeenCalledTimes(2)
  socket.close()
})
