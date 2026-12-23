/** Exercise the shipped extension against independent tabs and a background Chrome window. */
import { afterEach, expect, it, vi } from 'vitest'
import { createHmac, randomBytes } from 'node:crypto'

const directory = '../resources/fi-tabs/'
interface Tab {
  id: number
  url: string
  title: string
  windowId: number
  groupId: number
  active: boolean
  status: string
  incognito?: boolean
  pinned?: boolean
  frozen?: boolean
  pendingUrl?: string
}
interface Tabs {
  operate(owner: string, input: object, signal: AbortSignal): Promise<Record<string, unknown>>
  toolbar(action: string, id?: number): Promise<{ tabs: object[] }>
  releaseAll(owner?: string): Promise<void>
  resetTabs(): Promise<void>
  refresh(id: number): Promise<Tab | undefined>
}
interface Link {
  connected: boolean
  connect(): Promise<void>
  pause(value: boolean): void
}
const tab = (id: number, title: string, active = false): Tab =>
  ({ id, url: 'https://store.test/' + String(id) + '?token=private', title, windowId: 12, groupId: -1, active, status: 'complete' })
async function fixture() {
  const selected = { ...tab(1, 'Personal', true), url: 'https://personal.test/' }
  const store = tab(2, 'Store')
  const rows: Tab[] = [selected, store, { ...tab(3, 'Store'), incognito: true }, { ...tab(4, 'Store'), pinned: true },
    { ...tab(5, 'Store'), groupId: 18 }, { ...tab(6, 'Store'), url: 'chrome://settings/' }]
  const group = { title: 'fi', color: 'blue', shared: false }
  const badge = vi.fn(async () => {})
  const update = vi.fn(async (id: number, fields: object) => Object.assign(rows.find(row => row.id === id)!, fields))
  const get = async (id: number) => ({ ...rows.find(row => row.id === id)! })
  const executeScript = vi.fn(async (job: { target: { tabId: number; documentIds?: string[] } }) => [
    { documentId: 'doc', result: job.target.documentIds ? true : { content: 'Orders', targets: [] } },
  ])
  const create = vi.fn(async (fields: Partial<Tab>) => {
    const next = { ...tab(rows.length + 1, ''), ...fields }
    rows.push(next)
    return next
  })
  const session = { set: vi.fn(), remove: vi.fn(), get: vi.fn().mockResolvedValue({}) }
  vi.stubGlobal('chrome', {
    storage: { session },
    action: { setBadgeText: badge, setBadgeBackgroundColor: vi.fn() },
    tabs: {
      get, update, create, query: async ({ active }: { active?: boolean }) => rows.filter(row => !active || row.active),
      group: async ({ tabIds, groupId = 99 }: { tabIds: number; groupId?: number }) => {
        rows.find(row => row.id === tabIds)!.groupId = groupId
        return groupId
      },
      ungroup: async (id: number) => { rows.find(row => row.id === id)!.groupId = -1 },
    },
    windows: { getLastFocused: async () => ({ id: 12, state: 'minimized' }) },
    tabGroups: { TAB_GROUP_ID_NONE: -1, get: async () => group, update: vi.fn() },
    scripting: { executeScript },
  })
  const api = await import(directory + 'tabs.js') as Tabs
  const call = (input: object, owner = 'first') => api.operate(owner, input, new AbortController().signal)
  return { api, call, store, selected, rows, group, badge, executeScript, update, create, session }
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

it('finds only ordinary matching tabs, binds one agent, and acts on the hidden document without selecting it', async () => {
  const { call, store, selected, badge, update, executeScript } = await fixture()
  expect(await call({ op: 'list' })).toEqual({ tabs: [], more: false })
  const origin = 'https://store.test'
  expect(await call({ op: 'list', query: 'STORE' })).toEqual({
    tabs: [{ tabId: 2, active: false, title: 'Store', origin, assigned: false }], more: false,
  })
  const read = { op: 'read', tabId: 2 }
  await expect(call(read)).rejects.toThrow('not assigned')
  await expect(call({ op: 'assign', tabId: 2, origin: 'https://other.test' })).rejects.toThrow('changed')
  for (const tabId of [3, 4, 5, 6]) await expect(call({ op: 'assign', tabId, origin })).rejects.toThrow()
  await call({ op: 'assign', tabId: 2, origin })
  expect(store.groupId).toBe(99)
  expect(badge).toHaveBeenCalledWith({ tabId: 2, text: 'fi' })
  await expect(call(read, 'second')).rejects.toThrow('not assigned')
  const { snapshot } = await call(read)
  const click = { op: 'click', tabId: 2, snapshot, target: 0 }
  expect(await call(click)).toMatchObject({ dispatched: true, verification: 'unchanged' })
  expect(executeScript.mock.calls.map(([job]) => job.target)).toEqual([{ tabId: 2 }, { tabId: 2, documentIds: ['doc'] }, { tabId: 2 }])
  await expect(call(click)).rejects.toThrow('changed')
  expect(update).not.toHaveBeenCalled()
  expect(selected.active).toBe(true)
  await call({ op: 'release', tabId: 2 })
  expect(store.groupId).toBe(-1)
  expect(badge).toHaveBeenLastCalledWith({ tabId: 2, text: '' })
  await expect(call(read)).rejects.toThrow('not assigned')
})

it('groups new background tabs with toolbar assignments and revokes on navigation or manual removal', async () => {
  const { api, call, store, selected, rows, create, update } = await fixture()
  await api.toolbar('assign', 1)
  const url = 'https://store.test/orders'
  const opened = await call({ op: 'open', url })
  expect(create).toHaveBeenCalledWith({ active: false, windowId: 12, url: 'about:blank' })
  expect(update).toHaveBeenCalledExactlyOnceWith(opened.tabId, { url })
  expect(rows.at(-1)!.groupId).toBe(selected.groupId)
  expect((await api.toolbar('status')).tabs).toHaveLength(2)
  await call({ op: 'read', tabId: 1 })
  selected.url = 'https://private.test/'
  await expect(call({ op: 'read', tabId: 1 })).rejects.toThrow('not assigned')
  expect(selected.groupId).toBe(-1)
  rows.at(-1)!.groupId = 18
  await expect(call({ op: 'read', tabId: opened.tabId })).rejects.toThrow('not assigned')
  expect(rows.at(-1)!.groupId).toBe(18)
  expect(store.groupId).toBe(-1)
})

it('waits for the initial background navigation and refuses suspended or redirected documents', async () => {
  const { call, rows, executeScript } = await fixture()
  const url = 'https://store.test/orders'
  const { tabId } = await call({ op: 'open', url })
  const page = rows.at(-1)!
  page.url = 'about:blank'
  page.status = 'loading'
  const read = { op: 'read', tabId }
  const waiting = call(read)
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(executeScript).not.toHaveBeenCalled()
  page.url = url
  page.status = 'complete'
  expect(await waiting).toMatchObject({ content: 'Orders' })
  page.frozen = true
  await expect(call(read)).rejects.toThrow('suspended')
  page.frozen = false
  page.url = 'https://other.test'
  await expect(call(read)).rejects.toThrow('not assigned')
  expect(executeScript).toHaveBeenCalledOnce()
})

it('cleans up disconnected and interrupted work without adopting other groups', async () => {
  const { api, selected, store, call, group, session } = await fixture()
  await api.toolbar('assign', 1)
  await call({ op: 'assign', tabId: 2, origin: 'https://store.test' })
  await api.releaseAll('first')
  expect(store.groupId).toBe(-1)
  expect(selected.groupId).toBe(99)
  await api.releaseAll()
  expect(selected.groupId).toBe(-1)
  session.get.mockResolvedValue({ assignments: [[2, 99]] })
  store.groupId = 99
  await api.resetTabs()
  expect(store.groupId).toBe(-1)
  await api.toolbar('assign', 1)
  group.title = 'Personal'
  await api.refresh(1)
  expect(selected.groupId).toBe(99)
  expect((await api.toolbar('status')).tabs).toHaveLength(0)
})

it('discovers Desktop automatically and authenticates it before accepting commands, with a persistent pause control', async () => {
  const callback = vi.fn()
  const closed = vi.fn()
  const key = randomBytes(32).toString('hex')
  const challenge = randomBytes(32).toString('hex')
  const discover = vi.fn().mockResolvedValue({ port: 19888, key })
  vi.stubGlobal('chrome', { runtime: { sendNativeMessage: discover } })
  const sockets: Socket[] = []
  class Socket {
    static OPEN = 1
    readyState = 1
    onmessage!: (event: { data: string }) => void
    onclose!: () => void
    send = vi.fn<(data: string) => void>()
    constructor(readonly url: string) { sockets.push(this) }
    close() { this.readyState = 3; this.onclose() }
    inbound(data: object) { this.onmessage({ data: JSON.stringify(data) }) }
  }
  vi.stubGlobal('WebSocket', Socket)
  const { desktop } = await import(directory + 'connection.js') as { desktop: (receive: () => void, close: () => void) => Link }
  const link = desktop(callback, closed)
  await link.connect()
  const socket = sockets[0]!
  expect(socket.url).toBe('ws://127.0.0.1:19888/fi-chrome-v2')
  socket.inbound({ type: 'challenge', challenge })
  await vi.waitFor(() => { expect(socket.send).toHaveBeenCalledOnce() })
  const response = JSON.parse(socket.send.mock.calls[0]![0]) as { nonce: string; proof: string }
  const sign = (label: string) => createHmac('sha256', key).update(label + ':' + challenge + ':' + response.nonce).digest('hex')
  expect(response.proof).toBe(sign('chrome'))
  socket.inbound({ type: 'ready', proof: sign('desktop') })
  socket.inbound({ type: 'ping' })
  socket.inbound({ type: 'command' })
  await vi.waitFor(() => { expect(callback).toHaveBeenCalledOnce() })
  expect(link.connected).toBe(true)
  expect(socket.send).toHaveBeenLastCalledWith('{"type":"pong"}')
  link.pause(true)
  await link.connect()
  expect(link.connected).toBe(false)
  expect(closed).toHaveBeenCalledOnce()
  expect(discover).toHaveBeenCalledOnce()
})
