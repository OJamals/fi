/** Exercise the extension worker's message queue with controlled page operations. */
import { afterEach, expect, it, vi } from 'vitest'

const directory = '../resources/fi-tabs/'
type Output = { type: string; id: string; result?: object }
type Receive = (input: object, send?: (output: Output) => void) => void
type Popup = (message: object, sender: { url: string }, reply: (value: object) => void) => void

async function worker() {
  let receive!: Receive
  let disconnect!: () => void
  let popup!: Popup
  let detached!: (id: number) => void
  const event = { addListener: vi.fn() }
  const pause = vi.fn()
  const releaseAll = vi.fn()
  const toolbar = vi.fn()
  const operate = vi.fn(async (_owner: string, input: object, _signal: AbortSignal) => input)
  vi.stubGlobal('chrome', {
    storage: { local: { get: async () => ({ paused: false }), set: vi.fn() } },
    runtime: {
      onStartup: event, onInstalled: event, getURL: (path: string) => path,
      onMessage: { addListener: (fn: Popup) => { popup = fn } },
    },
    alarms: { onAlarm: event, create: vi.fn() },
    tabs: { onRemoved: event, onUpdated: event, onDetached: { addListener: (fn: (id: number) => void) => { detached = fn } } },
    tabGroups: { onUpdated: event },
    commands: { onCommand: event },
  })
  vi.doMock('../resources/fi-tabs/connection.js', () => ({
    desktop: (listener: Receive, closed: () => void) => {
      receive = listener
      disconnect = closed
      return { connected: true, pause }
    },
  }))
  vi.doMock('../resources/fi-tabs/tabs.js', () => ({
    resetTabs: async () => {}, operate, releaseAll, refresh: vi.fn(), toolbar,
  }))
  await import(directory + 'worker.js')
  const send = (id: string, tabId: number, op = 'read', owner = 'one') => new Promise<Output>((resolve) => {
    receive({ type: 'command', id, owner, input: { op, tabId } }, resolve)
  })
  const control = (action: string, id?: number) => new Promise<object>((resolve) => {
    popup({ action, id }, { url: 'popup.html' }, resolve)
  })
  const hold = () => {
    const first = Promise.withResolvers<AbortSignal>()
    const done = Promise.withResolvers<object>()
    operate.mockImplementationOnce(async (_owner, _input, signal) => {
      first.resolve(signal)
      return done.promise
    })
    return { started: first.promise, ...done }
  }
  return { send, control, receive, detached, disconnect, operate, releaseAll, pause, hold, toolbar }
}

afterEach(() => {
  vi.doUnmock('../resources/fi-tabs/connection.js')
  vi.doUnmock('../resources/fi-tabs/tabs.js')
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('lets another tab read while preserving same-tab order and exclusive assignment changes', async () => {
  const { send, operate, hold } = await worker()
  const gate = hold()
  const slow = send('a', 1)
  await gate.started
  const next = send('b', 1, 'fillForm')
  const ready = send('c', 2)
  const assign = send('d', 3, 'assign')
  const later = send('e', 2)
  expect(await ready).toMatchObject({ type: 'result', id: 'c' })
  expect(operate).toHaveBeenCalledTimes(2)
  gate.reject(new Error('navigated'))
  expect(await slow).toMatchObject({ type: 'error' })
  await Promise.all([next, assign, later])
  expect(operate.mock.calls.map(([, input]) => input)).toEqual([
    { op: 'read', tabId: 1 }, { op: 'read', tabId: 2 }, { op: 'fillForm', tabId: 1 },
    { op: 'assign', tabId: 3 }, { op: 'read', tabId: 2 },
  ])
})

it('cancels in-flight and queued commands of a disposed agent while a peer retains access', async () => {
  const { send, receive, operate, hold, releaseAll, control } = await worker()
  const first = hold()
  const second = hold()
  const active = send('active', 1)
  const queued = send('queued', 1, 'click')
  const peer = send('peer', 2, 'read', 'two')
  const signals = await Promise.all([first.started, second.started])
  receive({ type: 'release', owner: 'one' })
  expect(signals.map(signal => signal.aborted)).toEqual([true, false])
  first.resolve({})
  second.resolve({})
  expect((await Promise.all([active, queued, peer])).map(r => r.type)).toEqual(['error', 'error', 'result'])
  await control('status')
  expect(operate).toHaveBeenCalledTimes(2)
  expect(releaseAll).toHaveBeenCalledExactlyOnceWith('one')
})

it.each(['release', 'detach', 'pause', 'disconnect', 'cancel'])('discards a late reply on %s', async (reason) => {
  const { send, control, detached, disconnect, receive, hold, releaseAll, toolbar } = await worker()
  const gate = hold()
  const pending = send('a', 7)
  const signal = await gate.started
  let reply: Promise<object> | undefined
  if (reason === 'detach') detached(7)
  else if (reason === 'disconnect') disconnect()
  else if (reason === 'cancel') receive({ type: 'cancel', id: 'a' })
  else reply = control(reason, 7)
  expect(signal.aborted).toBe(true)
  gate.resolve({ late: true })
  expect(await pending).toMatchObject({ type: 'error' })
  await reply
  await control('status')
  if (reason === 'release') expect(toolbar).toHaveBeenCalledWith('release', 7)
  if (reason === 'disconnect' || reason === 'pause') expect(releaseAll).toHaveBeenCalledOnce()
})

it('serializes group removals when separate page refreshes revoke their assignments', async () => {
  const { modifyGroup } = await import(directory + 'scheduler.js') as {
    modifyGroup: (task: () => Promise<void>) => Promise<void>
  }
  const gate = Promise.withResolvers<undefined>()
  const first = modifyGroup(() => gate.promise)
  const remove = vi.fn(async () => {})
  const next = modifyGroup(remove)
  await Promise.resolve()
  expect(remove).not.toHaveBeenCalled()
  gate.reject(new Error('tab closed'))
  await expect(first).rejects.toThrow('tab closed')
  await next
  expect(remove).toHaveBeenCalledOnce()
})
