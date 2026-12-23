/** Exercise the extension-only discovery response, authenticated tool lifetime and action reviews. */
import { execFileSync } from 'node:child_process'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { duplexPair } from 'node:stream'
import type { Socket } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { jsonSchemaToTs, type ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import type { WebUpgradeRoute } from '@deepseek-ai/dsh-host-webserver'
import { WebSocket } from 'ws'
import { expect, it, onTestFinished, vi } from 'vitest'
import { chromeConnectorRoot, chromeOrigin, publishChromeEndpoint } from '../src/chrome-native.ts'
import { installChromeConnector } from '../src/chrome-connector.ts'
import { registerChromeTool } from '../src/chrome-tool.ts'

const manifest = JSON.parse(readFileSync(new URL('../../desktop/resources/fi-tabs/manifest.json', import.meta.url), 'utf8')) as { key: string; action: { default_popup: string }; permissions: string[] }
const key = randomBytes(32).toString('hex')
const proof = (text: string) => createHmac('sha256', key).update(text).digest('hex')
const agent = { session: {} } as Agent
const command = (ctx: Context, input: object, signal = new AbortController().signal) => ctx.tools.execute({
  name: 'chrome', agent, callId: 'chrome-test' as ToolExecutionInput['callId'], arguments: input, signal,
})
async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  return ctx
}

it('places the native reader outside macOS Documents while keeping profiles separate', () => {
  const home = join(homedir(), 'Documents', 'fi')
  const root = chromeConnectorRoot(home)
  expect(root).not.toBe(chromeConnectorRoot(join(home, 'other')))
  if (process.platform === 'darwin') expect(root).toContain(join(homedir(), 'Library', 'Application Support', 'fi', 'chrome-connector'))
  else expect(root).toBe(join(home, 'chrome-connector'))
})

it('pins the installed extension and omits side panel access', () => {
  const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)
    .replace(/./gu, digit => String.fromCharCode(97 + parseInt(digit, 16)))
  expect(chromeOrigin).toBe('chrome-extension://' + id)
  expect(manifest.action.default_popup).toBe('popup.html')
  expect(manifest.permissions).not.toContain('sidePanel')
  expect(manifest.permissions).toContain('nativeMessaging')
})

it.skipIf(process.platform === 'win32')('returns the private endpoint only for the lifetime of Desktop', async () => {
  const root = mkdtempSync(join(tmpdir(), "fi chrome '"))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const endpoint = { port: 19387, key }
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warning.mockRestore() })
  const unavailable = join(root, 'host', 'connect')
  await expect(publishChromeEndpoint(join(root, 'host'), endpoint, [unavailable])).rejects.toThrow('Cannot install')
  const cleanup = await publishChromeEndpoint(join(root, 'host'), endpoint, [unavailable, root])
  expect(warning).toHaveBeenCalledOnce()
  const host = JSON.parse(readFileSync(join(root, 'NativeMessagingHosts/com.fi.connector.json'), 'utf8')) as { path: string; allowed_origins: string[] }
  expect(host.allowed_origins).toEqual([chromeOrigin + '/'])
  const output = execFileSync(host.path, [chromeOrigin])
  expect(output.readUInt32LE()).toBe(output.length - 4)
  expect(JSON.parse(output.subarray(4).toString())).toEqual(endpoint)
  const file = join(root, 'host/endpoint.bin')
  expect(statSync(file).mode & 0o777).toBe(0o600)
  await cleanup()
  expect(existsSync(file)).toBe(false)
})

it('shows the Chrome operations and both form value types in the generated SDK', async () => {
  const ctx = await setup()
  const dispose = registerChromeTool(ctx, vi.fn(), vi.fn())
  onTestFinished(dispose)
  const declaration = jsonSchemaToTs(ctx.tools.get('chrome', agent)?.parameters)
  expect(declaration).toContain('"fillForm"')
  expect(declaration).toContain('value: string | boolean')
})

it('reviews discovery, assignment and the actual captured control, and fails closed without permission', async () => {
  const ctx = await setup()
  const request = vi.fn().mockResolvedValue('rejected')
  ctx.provide('approval', { request } as never)
  const snapshot = randomUUID()
  const dispatch = vi.fn(async (_owner: string, input: { op: string }) => {
    if (input.op === 'read') return { tabId: 17, snapshot, title: 'Store', content: 'Orders', truncated: false,
      url: 'https://example.test/', targets: [{ target: 0, kind: 'click', label: 'Show orders' }] }
    return { tabId: 17, done: true, dispatched: true }
  })
  const dispose = registerChromeTool(ctx, dispatch, vi.fn())
  for (const input of [{ op: 'assign', tabId: 17, origin: 'https://example.test' }, { op: 'list', query: 'Store' },
    { op: 'open', url: 'https://example.test' }]) {
    expect((await command(ctx, input)).isError).toBe(true)
  }
  expect(request).toHaveBeenCalledTimes(3)
  for (const input of [{ op: 'open', url: 'file:///secret' }, { op: 'open', url: 'https://me:secret@example.test' },
    { op: 'read', tabId: 17, code: '1' }, { op: 'ask', text: 'hi' }]) {
    expect((await command(ctx, input)).isError).toBe(true)
  }
  expect(dispatch).not.toHaveBeenCalled()
  const read = await command(ctx, { op: 'read', tabId: 17 })
  expect(JSON.stringify(read.content)).toContain('Show orders')
  const action = { op: 'click', snapshot, tabId: 17, target: 0 }
  expect((await command(ctx, action)).isError).toBe(true)
  expect(request.mock.calls.at(-1)?.[0]).toMatchObject({ reason: 'Click — "Show orders" on https://example.test/' })
  request.mockResolvedValue('allowed-once')
  expect((await command(ctx, action)).value).toEqual({ tabId: 17, done: true, dispatched: true })
  expect((await command(ctx, action)).isError).toBe(true)
  expect(dispatch).toHaveBeenCalledTimes(2)
  dispose()
  expect(ctx.tools.get('chrome')).toBeUndefined()
})

it('does not expose malformed replies or grant actions across agents', async () => {
  const ctx = await setup()
  const reply = vi.fn().mockResolvedValue({ tabs: [], more: false, private: 'hidden' })
  const dispose = registerChromeTool(ctx, reply, vi.fn())
  const result = await command(ctx, { op: 'list' })
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result.content)).not.toContain('hidden')
  reply.mockResolvedValue({ tabs: [], more: false })
  await ctx.tools.execute({ name: 'chrome', agent: { session: {} } as Agent, callId: 'other' as ToolExecutionInput['callId'],
    arguments: { op: 'list' }, signal: new AbortController().signal })
  expect(reply.mock.calls[0]![0]).not.toEqual(reply.mock.calls[1]![0])
  dispose()
})

async function receive(socket: WebSocket) {
  const raw: unknown = (await once(socket, 'message', { signal: AbortSignal.timeout(3000) }))[0]
  return JSON.parse(String(raw)) as { id: string; challenge: string; input: object }
}

async function localConnection() {
  const ctx = await setup()
  // Feed real HTTP upgrades and masked WebSocket frames through a local duplex pair.
  const server = createServer()
  ctx.provide('webServer', {
    port: 19387,
    registerUpgrade(route: WebUpgradeRoute) {
      server.on('upgrade', (req, socket, head) => { void route.handler(req, socket, head) })
      return () => { server.removeAllListeners('upgrade') }
    },
  } as never)
  let secret = ''
  const bridge = await installChromeConnector(ctx, '', async (_root, endpoint) => {
    secret = endpoint.key
    return async () => {}
  })
  const connect = (origin = chromeOrigin, url = 'ws://127.0.0.1:' + String(ctx.webServer.port) + '/fi-chrome-v2') => {
    const ws = new WebSocket(url, {
      origin, createConnection: () => {
        const [client, peer] = duplexPair()
        Object.assign(peer, { remoteAddress: '127.0.0.1' })
        peer.on('close', () => { client.destroy() })
        client.on('close', () => { peer.destroy() })
        server.emit('connection', peer)
        return client as Socket
      },
    })
    ws.on('error', () => { /* The Host rejects unknown origins before upgrade. */ })
    return ws
  }
  return { ctx, secret, bridge, connect }
}

it('authenticates without a user code, correlates results and tears down on update', async () => {
  const { ctx, secret, bridge, connect } = await localConnection()
  await expect(once(connect('https://example.test'), 'open')).rejects.toThrow()
  const invalid = connect()
  await receive(invalid)
  invalid.send(JSON.stringify({ nonce: key, proof: proof('wrong') }))
  await once(invalid, 'close')
  expect(ctx.tools.get('chrome')).toBeUndefined()
  const socket = connect()
  const { challenge } = await receive(socket)
  const sign = (label: string) => createHmac('sha256', secret).update(label + ':' + challenge + ':' + key).digest('hex')
  socket.send(JSON.stringify({ nonce: key, proof: sign('chrome') }))
  expect(await receive(socket)).toEqual({ type: 'ready', proof: sign('desktop') })
  const first = command(ctx, { op: 'list' })
  const { id, input } = await receive(socket)
  expect(input).toEqual({ op: 'list' })
  socket.send(JSON.stringify({ type: 'result', id, result: { tabs: [], more: false } }))
  expect((await first).value).toEqual({ tabs: [], more: false })
  const abort = new AbortController()
  const second = command(ctx, { op: 'list' }, abort.signal)
  const pending = await receive(socket)
  abort.abort()
  expect(await receive(socket)).toEqual({ type: 'cancel', id: pending.id })
  await bridge.lock(true)
  expect((await second).isError).toBe(true)
  expect(ctx.tools.get('chrome')).toBeUndefined()
  await expect(once(connect(), 'open')).rejects.toThrow()
})

it('connects the shipped worker to the running host without opening the popup and reconnects after a pause', async () => {
  const { ctx, secret, connect } = await localConnection()
  const event = { addListener: vi.fn() }
  const discover = vi.fn(async () => ({ port: ctx.webServer.port, key: secret }))
  const save = vi.fn()
  type Listener = (message: object, sender: { url: string }, reply: (value: object) => void) => boolean
  const listen = vi.fn<(listener: Listener) => void>()
  const getURL = (name: string) => chromeOrigin + '/' + name
  vi.stubGlobal('chrome', {
    runtime: { getURL, sendNativeMessage: discover, onStartup: event, onInstalled: event, onMessage: { addListener: listen } },
    alarms: { create: vi.fn(), onAlarm: event },
    storage: { session: { get: async () => ({}), remove: vi.fn() }, local: { get: async () => ({}), set: save } },
    commands: { onCommand: event },
    tabGroups: { onUpdated: event },
    tabs: { query: async () => [], onRemoved: event, onDetached: event, onUpdated: event },
  })
  vi.stubGlobal('WebSocket', Object.assign(function socket(url: string) {
    return connect(chromeOrigin, url)
  }, { OPEN: WebSocket.OPEN }))
  onTestFinished(() => { vi.unstubAllGlobals() })
  const directory = '../../desktop/resources/fi-tabs/'
  await import(directory + 'worker.js')
  const popup = (action: string) => new Promise<object>((resolve) => {
    listen.mock.calls[0]![0]({ action }, { url: getURL('popup.html') }, resolve)
  })
  await vi.waitFor(() => { expect(ctx.tools.get('chrome')).toBeDefined() })
  expect(discover).toHaveBeenCalledExactlyOnceWith('com.fi.connector', { type: 'discover' })
  expect((await command(ctx, { op: 'list' })).value).toEqual({ tabs: [], more: false })
  expect(await popup('pause')).toMatchObject({ connected: false, paused: true })
  await vi.waitFor(() => { expect(ctx.tools.get('chrome')).toBeUndefined() })
  expect(save).toHaveBeenCalledWith({ paused: true })
  await popup('retry')
  expect(discover).toHaveBeenCalledOnce()
  await popup('resume')
  await vi.waitFor(() => { expect(ctx.tools.get('chrome')).toBeDefined() })
  expect(discover).toHaveBeenCalledTimes(2)
  await popup('pause')
})

it('reviews one bounded form edit against the newest view and retains omitted targets only for that base', async () => {
  const ctx = await setup()
  const request = vi.fn().mockResolvedValue('allowed-once')
  ctx.provide('approval', { request } as never)
  const first = randomUUID()
  const second = randomUUID()
  const third = randomUUID()
  const tabId = 43
  const view = { tabId, snapshot: first, title: 'Trip', url: 'https://example.test/trip', content: 'Plan', truncated: false,
    targets: [
      { target: 0, kind: 'fill', label: 'City', context: 'Trip 2' },
      { target: 1, kind: 'select', label: 'Route', options: ['Park', 'Hill'] },
      { target: 2, kind: 'check', label: 'Later', role: 'radio' },
      { target: 3, kind: 'click', label: 'Submit' },
    ] }
  const dispatch = vi.fn().mockResolvedValueOnce(view)
    .mockResolvedValueOnce({ tabId, base: first, snapshot: second, unchanged: true })
    .mockResolvedValueOnce({ tabId, dispatched: true, done: true, completed: 3, verification: 'matched',
      observation: { tabId, base: second, snapshot: third, url: view.url, title: view.title, truncated: false, content: 'Ready' } })
    .mockResolvedValueOnce({ tabId, done: true, dispatched: true, verification: 'timeout', observation: { ...view, snapshot: randomUUID() } })
  const dispose = registerChromeTool(ctx, dispatch, vi.fn())
  const read = { op: 'read', tabId }
  expect((await command(ctx, read)).value).toEqual(view)
  expect((await command(ctx, { ...read, since: first })).value).toMatchObject({ unchanged: true, snapshot: second })
  const edit = { op: 'fillForm', tabId, snapshot: second }
  const city = { target: 0, value: 'Detroit' }
  for (const fields of [[], [city, city], [{ target: 1, value: 'Sky' }], [{ target: 2, value: false }],
    [{ target: 3, value: true }], [city, { target: 4, value: 'Unknown' }]]) {
    expect((await command(ctx, { ...edit, fields })).isError).toBe(true)
  }
  expect((await command(ctx, { ...edit, fields: [city], snapshot: first })).isError).toBe(true)
  expect(request).not.toHaveBeenCalled()
  const fields = [city, { target: 1, value: 'Hill' }, { target: 2, value: true }]
  expect((await command(ctx, { ...edit, fields, observe: 'changes' })).value).toMatchObject({ completed: 3 })
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0]![0]).toMatchObject({
    reason: 'Fill fields on https://example.test/trip\n"City" in "Trip 2" = "Detroit"\n"Route" = "Hill"\n"Later" = true',
  })
  const submit = { op: 'click', tabId, snapshot: third, target: 3, expect: 'Saved' }
  expect((await command(ctx, submit)).value).toMatchObject({ dispatched: true, verification: 'timeout' })
  expect((await command(ctx, submit)).isError).toBe(true)
  expect(dispatch).toHaveBeenCalledTimes(4)
  dispose()
})

it('refuses missing bases, inconsistent target numbering and replies for another tab', async () => {
  const ctx = await setup()
  const tabId = 20
  const snapshot = randomUUID()
  const stale = { tabId, snapshot, base: randomUUID(), unchanged: true }
  const page = { tabId, snapshot, url: 'https://example.test/', title: 'Example', content: '', truncated: false, targets: [] }
  const dispatch = vi.fn().mockResolvedValueOnce(stale).mockResolvedValueOnce({ ...page, tabId: 21 })
    .mockResolvedValueOnce({ ...page, targets: [{ target: 1, kind: 'click', label: 'Different' }] })
  const dispose = registerChromeTool(ctx, dispatch, vi.fn())
  for (let i = 0; i < 3; i++) expect((await command(ctx, { op: 'read', tabId })).isError).toBe(true)
  expect((await command(ctx, { op: 'read', tabId, find: { name: 'Hi' }, reuse: true })).isError).toBe(true)
  expect((await command(ctx, { op: 'click', tabId, snapshot, target: 0 })).isError).toBe(true)
  expect(dispatch).toHaveBeenCalledTimes(3)
  dispose()
})
