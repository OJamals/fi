/* global chrome */
/** Serialize changes to Chrome groups while processing cancellation and connection events immediately. */
import { desktop } from './connection.js'
import { operate, refresh, releaseAll, resetTabs, toolbar } from './tabs.js'
import { tabQueue } from './scheduler.js'

const enqueue = tabQueue(resetTabs())
const pageCommands = new Set(['read', 'click', 'fill', 'fillForm', 'scroll'])
const running = new Map()
function cancelAll(owner) {
  for (const job of running.values()) if (!owner || job.owner === owner) job.controller.abort()
  void enqueue(() => releaseAll(owner))
}
function cancelTab(id) {
  for (const job of running.values()) if (job.tabId === id) job.controller.abort()
}
const link = desktop((message, send) => {
  const { type, id, owner, input } = message
  if (type === 'cancel') { running.get(id)?.controller.abort(); return }
  if (type === 'release' && owner) { cancelAll(owner); return }
  if (type !== 'command' || !owner || !id || running.has(id)) return
  const controller = new AbortController()
  running.set(id, { controller, owner, tabId: input.tabId })
  const tabId = pageCommands.has(input.op) ? input.tabId : undefined
  void enqueue(async () => {
    controller.signal.throwIfAborted()
    const result = await operate(owner, input, controller.signal)
    controller.signal.throwIfAborted()
    return result
  }, tabId).then(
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
function tabUnavailable(id) {
  cancelTab(id)
  void enqueue(() => refresh(id), id)
}
chrome.tabs.onRemoved.addListener(tabUnavailable)
chrome.tabs.onDetached.addListener(tabUnavailable)
chrome.tabs.onUpdated.addListener((id, change) => {
  if ('groupId' in change || 'url' in change || 'status' in change || 'pinned' in change) void enqueue(() => refresh(id), id)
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
  if (action === 'release') cancelTab(id)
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
