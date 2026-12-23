/* global chrome */
/** Serialize changes to Chrome groups while processing cancellation and connection events immediately. */
import { desktop } from './connection.js'
import { operate, refresh, releaseAll, resetTabs, toolbar } from './tabs.js'

let queue = resetTabs()
function enqueue(task) {
  const pending = queue.then(task)
  queue = pending.catch(() => undefined)
  return pending
}

const running = new Map()
function cancelAll() {
  for (const { controller } of running.values()) controller.abort()
  void enqueue(() => releaseAll())
}
const link = desktop((message, send) => {
  const { type, id, owner, input } = message
  if (type === 'cancel') { running.get(id)?.controller.abort(); return }
  if (type === 'release') { void enqueue(() => releaseAll(owner)); return }
  if (type !== 'command' || !owner || !id || running.has(id)) return
  const controller = new AbortController()
  running.set(id, { controller, tabId: input.tabId })
  void enqueue(() => operate(owner, input, controller.signal)).then(
    result => send({ type: 'result', id, result }),
    error => send({ type: 'error', id, error: (error.message || 'Chrome could not access that page.').slice(0, 256) }),
  ).finally(() => running.delete(id))
}, cancelAll)

const start = chrome.storage.local.get('paused').then(({ paused }) => link.pause(!!paused))
const wake = async () => { await start; await link.connect() }
chrome.runtime.onStartup.addListener(wake)
chrome.runtime.onInstalled.addListener(wake)
chrome.alarms.onAlarm.addListener(wake)
void chrome.alarms.create('reconnect', { periodInMinutes: 1 })
chrome.tabs.onRemoved.addListener(id => { void enqueue(() => refresh(id)) })
chrome.tabs.onDetached.addListener(id => { void enqueue(() => refresh(id)) })
chrome.tabs.onUpdated.addListener((id, change) => {
  if ('groupId' in change || 'url' in change || 'status' in change || 'pinned' in change) void enqueue(() => refresh(id))
})
chrome.tabGroups.onUpdated.addListener(() => { void enqueue(() => toolbar('status')) })
chrome.commands.onCommand.addListener(command => {
  if (!link.connected) return
  if (command === 'new-fi-tab') void enqueue(() => toolbar('new'))
  if (command === 'next-fi-tab') void enqueue(() => toolbar('next'))
})
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.url !== chrome.runtime.getURL('popup.html')) return false
  const { action, id } = message
  if (action === 'release') {
    for (const job of running.values()) if (job.tabId === id) job.controller.abort()
  }
  if (action === 'pause') {
    link.pause(true)
    cancelAll()
  }
  void enqueue(async () => {
    await start
    if (action === 'pause' || action === 'resume') {
      const paused = action === 'pause'
      await chrome.storage.local.set({ paused })
      link.pause(paused)
    } else if (action === 'retry') void link.connect()
    else if (action !== 'status') {
      if (!link.connected) throw Error()
      await toolbar(action, id)
    }
    return { connected: link.connected, paused: link.paused, ...await toolbar('status') }
  }).then(reply, () => reply({ failed: true }))
  return true
})
