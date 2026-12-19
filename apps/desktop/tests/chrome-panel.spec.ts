/** Exercise the unpacked extension modules against the same wire limits as the Desktop host. */
import { createHmac } from 'node:crypto'
import { expect, it, onTestFinished, vi } from 'vitest'

const panel = '../resources/fi-tabs/'

it('does not authenticate a replacement socket while the previous pairing is being saved', async () => {
  type Link = {
    connect: (config: { port: number; key: string }) => void
    paired: boolean
    send: (request: object) => void
  }
  const { desktop } = await import(panel + 'connection.js') as {
    desktop: (receive: (message: object) => void, closed: () => void, changed: () => void, storage: () => Promise<undefined>) => Link
  }
  const origin = 'chrome-extension://' + 'a'.repeat(32)
  const key = 'b'.repeat(64)
  const challenge = 'c'.repeat(64)
  const proof = createHmac('sha256', key).update(`desktop:${origin}:${challenge}`).digest('hex')
  const saving = Promise.withResolvers<undefined>()
  const saved = Promise.withResolvers<undefined>()
  const sockets: Socket[] = []
  class Socket {
    static OPEN = 1
    readyState = Socket.OPEN
    onmessage?: (message: { data: string }) => void
    onclose?: () => void
    send = vi.fn()
    constructor() { sockets.push(this) }
    close() { this.readyState = 3; this.onclose?.() }
  }
  onTestFinished(() => {
    for (const socket of sockets) socket.close()
    vi.unstubAllGlobals()
  })
  vi.stubGlobal('WebSocket', Socket)
  vi.stubGlobal('location', { origin })
  const receive = vi.fn()
  const link = desktop(receive, vi.fn(), vi.fn(), () => { saving.resolve(undefined); return saved.promise })
  link.connect({ port: 1000, key })
  sockets[0]!.onmessage!({ data: JSON.stringify({ type: 'challenge', challenge }) })
  sockets[0]!.onmessage!({ data: JSON.stringify({ type: 'ready', proof, first: true }) })
  await saving.promise
  link.connect({ port: 2000, key })
  saved.resolve(undefined)
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(link.paired).toBe(false)
  expect(receive).not.toHaveBeenCalled()
  expect(() => { link.send({ op: 'list' }) }).toThrow()
  expect(sockets[1]!.send).not.toHaveBeenCalled()
})

it('keeps the request and controls within the Desktop limit even for heavily escaped page text', async () => {
  const { withPage } = await import(panel + 'page.js') as { withPage: (text: string, capture: object) => string }
  const question = 'a'.repeat(12_000)
  const targets = Array.from({ length: 60 }, (_, target) => ({ kind: 'click', target, label: '"'.repeat(100) }))
  const capture = { key: 'page', step: 0, data: { title: 'Sample', targets, content: '\u0001'.repeat(16_000), truncated: false } }
  const text: string = withPage(question, capture)
  expect(text.length).toBeLessThanOrEqual(60_000)
  expect(text.startsWith(question)).toBe(true)
  expect(JSON.parse(text.slice(text.lastIndexOf('\n') + 1))).toMatchObject({ targets, truncated: true })
})
