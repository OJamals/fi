/** Exercise the pairing handshake over a real loopback connection without Desktop credentials. */
import { createHmac, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import { WebSocket } from 'ws'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installChromeChat } from '../src/chrome-chat.ts'

const origin = 'chrome-extension://' + 'b'.repeat(32)
const proof = (key: string, data: string) => createHmac('sha256', key).update(data).digest('hex')

async function fixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  const bridge = installChromeChat(ctx)
  const address = `ws://127.0.0.1:${ctx.webServer.port}/fi-chrome-v1`
  const connect = (from = origin): WebSocket => {
    const socket = new WebSocket(address, { origin: from })
    socket.on('error', () => { /* Refused upgrades end the socket. */ })
    return socket
  }
  return { bridge, connect }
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
