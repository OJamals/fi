/** A paired Chrome panel sees conversation text, never the Desktop cookie or general RPC surface. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionRequestId, SessionSummary, SessionWireEvent } from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { WebSocket, WebSocketServer } from 'ws'
import { z } from 'zod'

const id = z.string().min(1).max(256)
const choice = z.strictObject({ provider: id, model: id })
type Choice = z.infer<typeof choice>
const prompt = z.string().max(60_000).refine(text => text.trim().length > 0)
const request = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list') }),
  z.strictObject({ op: z.literal('models') }),
  z.strictObject({ op: z.literal('open'), id }),
  z.strictObject({ op: z.literal('more'), id }),
  z.strictObject({ op: z.literal('leave') }),
  z.strictObject({ op: z.literal('cancel'), id }),
  z.strictObject({ op: z.literal('ask'), text: prompt, requestId: z.uuid(), id: id.optional(), workspace: id.optional(), choice: choice.optional() }),
  z.strictObject({ op: z.literal('temporary'), text: prompt, choice: choice.optional() }),
  z.strictObject({ op: z.literal('stopTemporary') }),
  z.strictObject({ op: z.literal('disconnect') }),
])
type Request = z.infer<typeof request>
type SessionId = SessionSummary['sessionId']
type Send = (value: object) => void
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

// Keep error messages and provider details in Desktop. The panel only needs the outcome.
function outcome(event?: SessionWireEvent) {
  if (event?.type !== 'turn/end') return
  const reason = object(object(event.data)['reason'])
  if (reason['kind'] === 'error' && object(reason['error'])['code'] === 'RATE_LIMIT') return 'rate-limit'
  return reason['kind']
}

// Request headers can include tools and provider options. Only expose the route.
function route(value: unknown): Choice | undefined {
  const { provider, model } = object(value)
  if (typeof provider === 'string' && typeof model === 'string') return { provider, model }
}

const pageMarker = '\n\n[fi · Chrome page]\n'

// Only human-authored text and final answers belong in the compact transcript.
function visibleMessage(event: SessionWireEvent) {
  if (event.surfaceOp !== 'append') return
  const data = object(event.data)
  const user = event.type === 'user/message'
  if (user ? object(data['source'])['kind'] !== 'user' : event.type !== 'assistant/message') return
  const parts = (user ? data : object(data['message']))['content']
  if (!Array.isArray(parts)) return
  const text = parts.map(object).flatMap(part => part['type'] === 'text' && typeof part['text'] === 'string' ? [part['text']] : []).join('')
  if (!text && !user) return
  // The model sees the capture in the original message. History and live echoes only need its badge.
  const page = user ? text.indexOf(pageMarker) : -1
  const visible = page < 0 ? text : text.slice(0, page)
  // A cut immediately after a fenced action must never look like a complete proposal.
  return { seq: event.seq, user, text: visible.length > 64_000 ? visible.slice(0, 63_999) + '…' : visible,
    ...(page < 0 ? {} : { attached: true }), ...(user ? { requestId: object(data['source'])['rpcId'] } : {}) }
}

/** One connection follows at most one shared chat. Closing it leaves the desktop agent running. */
class Panel {
  private readonly ids = new Map<string, SessionId>()
  private current?: { id: SessionId; abort: AbortController; cursor: number; before?: number }
  private routes = new Map<string, Set<string>>()
  private loadingModels = false
  private temporary: AbortController | undefined
  private readonly lifetime = new AbortController()
  private readonly jobs = new Set<Promise<void>>()

  constructor(private readonly ctx: Context, private readonly send: Send) {}

  close(): void {
    this.lifetime.abort()
    this.leave()
    this.temporary?.abort()
  }

  private leave(): void {
    this.current?.abort.abort()
    delete this.current
  }

  private async list(): Promise<void> {
    const { signal } = this.lifetime
    const { items } = await this.ctx.sessionController.list({}, signal)
    signal.throwIfAborted()
    const registry = this.ctx.workspaceRegistry
    const archived = new Set(registry.archivedSessionIds)
    const workspaces = registry.list()
    const bySession = new Map(workspaces.flatMap(space => space.sessionIds.map(session => [session, space.id] as const)))
    this.ids.clear()
    const chats = items.flatMap((row) => {
      if (row.origin === 'subagent' || archived.has(row.sessionId)) return []
      this.ids.set(row.sessionId, row.sessionId)
      const title = row.projections?.values['title']
      return [{ id: row.sessionId, title: typeof title === 'string' ? title : '', updated: row.updatedAt,
        running: row.running, workspace: bySession.get(row.sessionId), blank: row.blank }]
    })
    this.send({ type: 'list', chats, workspaces: workspaces.map(({ id, title }) => ({ id, title })) })
  }

  private async models(): Promise<void> {
    const catalog = await this.ctx.sessionController.modelCatalog()
    this.lifetime.signal.throwIfAborted()
    const groups = catalog.groups.map(({ id, name, models }) => ({
      id, name, models: models.map(({ id, name }) => ({ id, name })),
    }))
    this.routes = new Map(groups.map(group => [group.id, new Set(group.models.map(model => model.id))]))
    this.send({ type: 'models', groups, default: route(catalog.default), partial: catalog.failures.length > 0 })
  }

  private async follow(id: SessionId, signal: AbortSignal): Promise<void> {
    const source = this.ctx.sessionController.follow({ address: { kind: 'session', sessionId: id },
      maxMessages: 40, assistantStream: true }, signal)
    for await (const frame of source) {
      if (signal.aborted) break
      if (frame.type === 'snapshot') {
        const attempt = frame.assistantStream?.activeAttempt
        const draft = attempt?.stream.map(object).flatMap(record => record['type'] === 'text-chunks'
          && Array.isArray(record['texts']) ? record['texts'].filter((text): text is string => typeof text === 'string') : []).join('')
        if (this.current) {
          this.current.cursor = frame.cursor
          this.current.before = frame.records[0]?.event.seq ?? 0
        }
        this.send({ type: 'history', id, choice: route(frame.projections.values.modelSelection?.next),
          messages: frame.records.flatMap(row => visibleMessage(row.event) ?? []),
          reason: outcome(frame.records.findLast(row => row.event.type === 'turn/end' || row.event.type === 'turn/start')?.event),
          more: frame.hasMore, draft, running: this.ctx.agents.get(id)?.status === 'running' })
      } else if (frame.type === 'assistant-stream') {
        const live = frame.frame
        if (live.type === 'chunk') {
          const chunk = object(live.chunk)
          if (chunk['type'] === 'text-delta') this.send({ type: 'delta', id, text: chunk['text'] })
        } else if (live.type === 'start' || live.outcome.kind === 'abandoned') this.send({ type: 'reset', id })
      } else {
        const event = frame.event
        const message = visibleMessage(event)
        if (message) {
          // Only the live chat can authorize a page action. Replayed history and model text carry no permission.
          const agent = !message.user && this.ctx.agents.get(id)
          const fullAccess = !!agent && this.ctx.get('permissionPresets')?.current(agent.session) === 'danger-full-access'
          this.send({ type: 'message', id, message, fullAccess })
        }
        if (event.type === 'model/selection' || event.type === 'request/header') {
          const selected = route(event.type === 'model/selection' ? event.data : object(object(event.data)['header'])['config'])
          if (selected) this.send({ type: 'model', id, choice: selected })
        }
        if (event.type === 'turn/start' || event.type === 'turn/end') {
          this.send({ type: 'status', id, running: event.type === 'turn/start', reason: outcome(event) })
        } else if (event.type === 'session/title') this.send({ type: 'title', id, title: object(event.data)['title'] })
        else if (event.type === 'assistant/attempt') this.send({ type: 'reset', id })
      }
    }
    if (!signal.aborted) this.send({ type: 'unavailable', id })
  }

  private start(id: SessionId): void {
    this.leave()
    const abort = new AbortController()
    this.current = { id, abort, cursor: 0 }
    this.track(this.follow(id, abort.signal), () => {
      if (!abort.signal.aborted) this.send({ type: 'unavailable', id })
    })
  }

  private track(work: Promise<void>, failed: () => void): void {
    const pending = work.catch(failed).finally(() => { this.jobs.delete(pending) })
    this.jobs.add(pending)
  }

  private async answer(text: string, signal: AbortSignal, selected?: Choice): Promise<void> {
    const model = selected ?? this.ctx.agentDefaultModel.currentSelection()
    if (!model) throw new Error('No default model')
    for await (const chunk of this.ctx.llm.stream({ ...model, signal, messages: [{ role: 'user', content: [{ type: 'text', text }] }] })) {
      if (signal.aborted) return
      if (chunk.type === 'text-delta') this.send({ type: 'temporaryDelta', text: chunk.text })
      if (chunk.type === 'finish') {
        if (chunk.reason.kind !== 'stop') throw new Error('Incomplete reply')
        return
      }
    }
    throw new Error('Missing finish reason')
  }

  async handle(input: Request): Promise<void> {
    const { signal } = this.lifetime
    signal.throwIfAborted()
    if (input.op === 'list') return this.list()
    if (input.op === 'models') {
      // Slow providers must not hold up chat, stop or disconnect.
      if (this.loadingModels) return
      this.loadingModels = true
      this.track(this.models().finally(() => { this.loadingModels = false }), () => { this.send({ type: 'models', failed: true }) })
      return
    }
    if ((input.op === 'ask' || input.op === 'temporary') && input.choice
      && !this.routes.get(input.choice.provider)?.has(input.choice.model)) {
      this.send({ type: 'modelFailed' })
      return
    }
    if (input.op === 'leave') { this.leave(); return }
    if (input.op === 'stopTemporary') { this.temporary?.abort(); return }
    if (input.op === 'temporary') {
      if (this.temporary) throw new Error('Already generating')
      const abort = this.temporary = new AbortController()
      this.track(this.answer(input.text, abort.signal, input.choice).finally(() => {
        this.temporary = undefined
      }).then(() => { this.send({ type: 'temporaryEnd' }) }), () => {
        this.send({ type: 'temporaryEnd', failed: !abort.signal.aborted })
      })
      return
    }
    if (input.op === 'disconnect') return
    let target = input.id === undefined ? undefined : this.ids.get(input.id)
    const api = this.ctx.sessionController
    if (input.op === 'ask' && input.id === undefined) {
      const workspace = this.ctx.workspaceRegistry.list().find(space => space.id === input.workspace)
      if (!workspace) throw new Error('Unknown workspace')
      target = (await api.create({ workspaceId: workspace.id })).sessionId
      signal.throwIfAborted()
      this.ids.set(target, target)
      this.send({ type: 'created', id: target, title: input.text.split('\n')[0]?.slice(0, 80), workspace: workspace.id })
      this.start(target)
    }
    if (!target || this.ctx.workspaceRegistry.archivedSessionIds.includes(target)
      || this.ctx.workspaceRegistry.deletedSessionIds?.has(target)) throw new Error('Unknown chat')
    if (input.op === 'open') { this.start(target); return }
    const selected = this.current
    if (selected?.id !== target) throw new Error('Chat changed')
    if (input.op === 'more') {
      if (!selected.before) throw new Error('No earlier messages')
      const page = await api.page({ address: { kind: 'session', sessionId: target }, throughSeq: selected.cursor,
        beforeSeq: selected.before, maxMessages: 40 }, selected.abort.signal)
      if (selected.abort.signal.aborted) return
      selected.before = page.records[0]?.event.seq ?? 0
      this.send({ type: 'older', id: target, messages: page.records.flatMap(row => visibleMessage(row.event) ?? []), more: page.hasMore })
    } else if (input.op === 'cancel') {
      api.cancel({ sessionId: target })
    } else {
      if (input.choice) {
        try {
          await api.selectModel({ sessionId: target, ...input.choice })
        } catch {
          this.send({ type: 'modelFailed' })
          return
        }
        signal.throwIfAborted()
      }
      await api.prompt({ sessionId: target, mode: 'queue', content: [{ type: 'text', text: input.text }],
        requestId: input.requestId as SessionRequestId }, signal)
      this.send({ type: 'accepted', id: target, requestId: input.requestId })
    }
  }

  async drained(): Promise<void> { await Promise.all(this.jobs) }
}
/** The secret stays off the wire. Both peers authenticate a fresh challenge before exchanging chat data. */
function proof(secret: string, label: string): string {
  return createHmac('sha256', secret).update(label).digest('hex')
}

const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/u
const savedPairing = z.strictObject({ origin: z.string().regex(extensionOrigin), key: z.string().regex(/^[0-9a-f]{64}$/u) })
type Pairing = { key: string; expires: number; origin?: string }

function restorePairing(path: string): Pairing | undefined {
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size > 512 || (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)) return
    const saved = savedPairing.parse(JSON.parse(readFileSync(path, 'utf8')))
    return { ...saved, expires: Infinity }
  } catch {
    // An unavailable or damaged pairing must never authorize a connection.
    return undefined
  }
}

/**
 * Install the loopback chat transport. Pairing requires approval in the native Desktop dialog.
 * @param ctx Booted Desktop Host context.
 * @param path Private reconnect credential for this Desktop profile.
 * @returns Shell pairing control and the update admission guard.
 */
export function installChromeChat(ctx: Context, path: string) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, perMessageDeflate: false })
  const pending = new Set<Promise<void>>()
  let pairing = restorePairing(path)
  let locked = false
  const revoke = (): boolean => {
    pairing = undefined
    for (const client of sockets.clients) client.close(4001, 'Unpaired')
    try {
      rmSync(path, { force: true })
      return true
    } catch {
      ctx.logger('chrome-chat').warn('Could not remove the Chrome pairing file')
      return false
    }
  }
  ctx.effect(() => ctx.webServer.registerUpgrade({
    path: '/fi-chrome-v1',
    handler(req, socket, head) {
      const origin = req.headers.origin
      if (!pairing || locked || Date.now() >= pairing.expires || req.socket.remoteAddress !== '127.0.0.1'
        || req.headers.host !== `127.0.0.1:${ctx.webServer.port}` || req.url !== '/fi-chrome-v1'
        || !origin || !extensionOrigin.test(origin)
        || (pairing.origin !== undefined && pairing.origin !== origin) || sockets.clients.size >= 12) {
        socket.destroy()
        return
      }
      sockets.handleUpgrade(req, socket, head, (ws) => {
        const challenge = randomBytes(32).toString('hex')
        let panel: Panel | undefined
        let tail = Promise.resolve()
        let queued = 0
        const deadline = setTimeout(() => { ws.terminate() }, 10_000)
        const send = (value: object): void => {
          if (ws.readyState !== WebSocket.OPEN) return
          if (ws.bufferedAmount > 4_194_304) { ws.terminate(); return }
          ws.send(JSON.stringify(value))
        }
        const done = Promise.withResolvers<void>()
        pending.add(done.promise)
        ws.on('error', () => { ws.terminate() })
        ws.once('close', () => {
          clearTimeout(deadline)
          panel?.close()
          void tail.then(() => panel?.drained()).finally(() => { pending.delete(done.promise); done.resolve() })
        })
        ws.on('message', (raw, binary) => {
          if (binary || !Buffer.isBuffer(raw) || !pairing || locked || queued >= 12) { ws.terminate(); return }
          if (!panel) {
            const key = pairing.key
            const expected = Buffer.from(proof(key, `panel:${origin}:${challenge}`))
            if (Date.now() >= pairing.expires || raw.length !== expected.length || !timingSafeEqual(expected, raw)) {
              ws.terminate()
              return
            }
            clearTimeout(deadline)
            const first = !pairing.origin
            if (first) {
              const saved = { origin, key: proof(key, `session:${challenge}`) }
              try {
                // Persist only the derived key after proving possession of the one-time code.
                writeFileSync(path, JSON.stringify(saved), { flag: 'wx', mode: 0o600 })
              } catch {
                ctx.logger('chrome-chat').warn('Could not save the Chrome pairing file')
                ws.close(4002, 'Pairing unavailable')
                return
              }
              pairing = { ...saved, expires: Infinity }
            }
            panel = new Panel(ctx, send)
            send({ type: 'ready', models: true, proof: proof(key, `desktop:${origin}:${challenge}`), first })
            return
          }
          let data: unknown
          try { data = JSON.parse(raw.toString()) }
          catch { ws.terminate(); return }
          const parsed = request.safeParse(data)
          if (!parsed.success) { send({ type: 'failed' }); return }
          const input = parsed.data
          if (input.op === 'disconnect') { revoke(); return }
          const client = panel
          queued++
          tail = tail.then(async () => {
            if (locked || ws.readyState !== WebSocket.OPEN) return
            await client.handle(input)
          }).catch(() => { send({ type: 'failed', op: input.op }) }).finally(() => { queued-- })
        })
        send({ type: 'challenge', challenge })
      })
    },
  }))
  ctx.effect(() => async () => {
    locked = true
    for (const client of sockets.clients) client.terminate()
    sockets.close()
    await Promise.all(pending)
  })
  return {
    pair(key: string | null): void {
      if (revoke() && key !== null) pairing = { key, expires: Date.now() + 120_000 }
    },
    async lock(value: boolean): Promise<void> {
      locked = value
      if (!locked) return
      for (const client of sockets.clients) client.terminate()
      await Promise.all(pending)
    },
  }
}
