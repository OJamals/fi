/** One authenticated Chrome worker connects to the running Desktop Host on loopback. */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { WebSocket, WebSocketServer } from 'ws'
import { z } from 'zod'
import { chromeOrigin, publishChromeEndpoint } from './chrome-native.ts'
import { registerChromeTool } from './chrome-tool.ts'

const hex = z.string().regex(/^[a-f0-9]{64}$/u)
const hello = z.strictObject({ nonce: hex, proof: hex })
const reply = z.union([
  z.strictObject({ type: z.literal('pong') }),
  z.strictObject({ type: z.literal('result'), id: z.uuid(), result: z.record(z.string(), z.unknown()) }),
  z.strictObject({ type: z.literal('error'), id: z.uuid(), error: z.string().max(256) }),
])
const path = '/fi-chrome-v2'

function attach(ctx: Context, ws: WebSocket) {
  const requests = new Map<string, (error?: Error, result?: unknown) => void>()
  const send = (data: object) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data))
  }
  const unregister = registerChromeTool(ctx, async (owner, input, signal) => {
    if (ws.readyState !== WebSocket.OPEN) throw new Error('Chrome disconnected.')
    if (requests.size >= 32) throw new Error('Chrome is busy.')
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.terminate()
        finish(new Error('Chrome timed out. Check the page before retrying.'))
      }, 30_000)
      const cancel = () => { send({ type: 'cancel', id }) }
      const finish = (error?: Error, result?: unknown) => {
        clearTimeout(timeout)
        signal.removeEventListener('abort', cancel)
        requests.delete(id)
        if (error || signal.aborted) reject(error ?? new Error('Chrome command cancelled.'))
        else resolve(result)
      }
      requests.set(id, finish)
      signal.addEventListener('abort', cancel, { once: true })
      send({ type: 'command', id, owner, input })
    })
  }, (owner) => { send({ type: 'release', owner }) })
  let alive = true
  const heartbeat = setInterval(() => {
    if (!alive) { ws.terminate(); return }
    alive = false
    send({ type: 'ping' })
  }, 20_000)
  return {
    receive(value: unknown) {
      const data = reply.parse(value)
      if (data.type === 'pong') { alive = true; return }
      const finish = requests.get(data.id)
      if (data.type === 'error') finish?.(new Error(data.error))
      else finish?.(undefined, data.result)
    },
    stop() {
      clearInterval(heartbeat)
      for (const finish of requests.values()) finish(new Error('Chrome disconnected. Check the page before retrying.'))
      unregister()
    },
  }
}

/**
 * Discover Desktop through Chrome native messaging. Each startup rotates the in-memory connection key.
 * @param ctx Booted Desktop profile with a loopback Web server.
 * @param root Private directory for the native reader.
 * @param publish Register the native response for the current operating system.
 * @returns Update admission control. Locking closes connected and authenticating sockets.
 */
export async function installChromeConnector(ctx: Context, root: string, publish = publishChromeEndpoint) {
  const key = randomBytes(32).toString('hex')
  const proof = (label: string) => createHmac('sha256', key).update(label).digest('hex')
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false })
  let active: WebSocket | undefined
  let locked = false
  const pending = new Set<Promise<void>>()
  const lock = async (value: boolean) => {
    locked = value
    if (!value) return
    for (const socket of sockets.clients) socket.terminate()
    await Promise.all(pending)
  }
  ctx.effect(() => ctx.webServer.registerUpgrade({
    path,
    handler(req, socket, head) {
      if (locked || active || req.socket.remoteAddress !== '127.0.0.1' || req.url !== path
        || req.headers.host !== '127.0.0.1:' + String(ctx.webServer.port) || req.headers.origin !== chromeOrigin
        || sockets.clients.size >= 8) {
        socket.destroy()
        return
      }
      sockets.handleUpgrade(req, socket, head, (ws) => {
        const challenge = randomBytes(32).toString('hex')
        const deadline = setTimeout(() => { ws.terminate() }, 9000)
        const done = Promise.withResolvers<void>()
        pending.add(done.promise)
        let client: ReturnType<typeof attach> | undefined
        ws.on('error', () => { ws.terminate() })
        ws.once('close', () => {
          clearTimeout(deadline)
          if (active === ws) active = undefined
          client?.stop()
          pending.delete(done.promise)
          done.resolve()
        })
        ws.on('message', (raw, binary) => {
          if (locked || binary || !Buffer.isBuffer(raw) || ws.readyState !== WebSocket.OPEN) { ws.terminate(); return }
          try {
            const data: unknown = JSON.parse(raw.toString())
            if (client) { client.receive(data); return }
            const response = hello.parse(data)
            const token = challenge + ':' + response.nonce
            if (active || !timingSafeEqual(Buffer.from(response.proof), Buffer.from(proof('chrome:' + token)))) {
              ws.terminate()
              return
            }
            clearTimeout(deadline)
            client = attach(ctx, ws)
            active = ws
            ws.send(JSON.stringify({ type: 'ready', proof: proof('desktop:' + token) }))
          } catch {
            ws.terminate()
          }
        })
        ws.send(JSON.stringify({ type: 'challenge', challenge }))
      })
    },
  }))
  const cleanup = await publish(root, { port: ctx.webServer.port, key }).catch((error: unknown) => {
    ctx.logger('chrome').warn('Chrome connector unavailable: %s', String(error))
  })
  ctx.effect(() => async () => {
    await lock(true)
    sockets.close()
    await cleanup?.()
  })
  return { lock }
}
