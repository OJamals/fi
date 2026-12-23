/* global chrome */
/** Membership requires a recorded assignment and the original Chrome group. Never adopt a group by name. */
import { applyAction, readPage, stopWatching } from './page.js'
import { modifyGroup } from './scheduler.js'

const assigned = new Map()
const get = id => chrome.tabs.get(id).catch(() => undefined)
const site = url => /^https?:\/\//u.test(url ?? '') ? new URL(url).origin : undefined
const available = tab => tab && !tab.incognito && !tab.pinned && tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE
const item = tab => ({ tabId: tab.id, title: (tab.title || '').slice(0, 180), active: tab.active,
  origin: site(tab.url) ?? '', assigned: assigned.has(tab.id) })
const ownedGroup = async id => {
  const group = await chrome.tabGroups.get(id).catch(() => undefined)
  return group?.title === 'fi' && group.color === 'blue' && !group.shared
}
const badge = (tabId, text) => chrome.action.setBadgeText({ tabId, text }).catch(() => undefined)
const persist = () => chrome.storage.session.set({ assignments: Array.from(assigned, ([id, record]) => [id, record.groupId]) })

async function unmark(id, groupId) {
  await badge(id, '')
  if ((await get(id))?.groupId === groupId && await ownedGroup(groupId)) {
    await chrome.tabs.ungroup(id).catch(() => undefined)
  }
}

/** A restarted worker has no live agent assignments. Clear only its own remaining marks. */
export async function resetTabs() {
  const { assignments = [] } = await chrome.storage.session.get('assignments')
  for (const [id, groupId] of assignments) await unmark(id, groupId)
  await chrome.storage.session.remove('assignments')
}

/** Release leaves the page open, including when Desktop goes away. */
export async function release(id) {
  const record = assigned.get(id)
  if (!record) return
  assigned.delete(id)
  await modifyGroup(async () => {
    await unmark(id, record.groupId)
    await persist()
  })
}

/** Release a single agent's tabs or all tabs on disconnect. */
export async function releaseAll(owner) {
  for (const [id, record] of assigned) if (!owner || record.owner === owner) await release(id)
}

/** Stop sharing immediately on removal, regrouping or a change of origin. */
export async function refresh(id) {
  const record = assigned.get(id)
  if (!record) return
  const [tab, owned] = await Promise.all([get(id), ownedGroup(record.groupId)])
  if (!tab || tab.incognito || tab.pinned || tab.groupId !== record.groupId || tab.windowId !== record.windowId
    || !owned) {
    await release(id)
    return
  }
  const origin = site(tab.url)
  if (record.blank && origin) {
    record.origin = origin
    record.blank = false
  }
  // Chrome can report an empty or blank URL until a newly opened tab commits its first page.
  if (origin) delete record.opening
  const starting = (!tab.url || tab.url === 'about:blank')
    && (record.blank || (record.opening && (!tab.pendingUrl || site(tab.pendingUrl) === record.origin)))
  if (!starting && (!origin || origin !== record.origin)) {
    await release(id)
    return
  }
  if (record.capture?.tab.url !== tab.url || tab.status === 'loading') delete record.capture
  if (record.hint?.url !== tab.url || tab.status === 'loading') delete record.hint
  return tab
}

async function assign(tab, owner, origin) {
  if (!available(tab) || assigned.has(tab.id)) throw Error('Choose an unpinned tab outside other groups.')
  const peer = [...assigned.values()].find(record => record.windowId === tab.windowId)
  const groupId = peer && await ownedGroup(peer.groupId) ? peer.groupId : undefined
  const fresh = await get(tab.id)
  if (!available(fresh) || fresh.windowId !== tab.windowId || (origin && site(fresh.pendingUrl || fresh.url) !== origin)) {
    throw Error('Chrome tab changed. List tabs again.')
  }
  const group = await chrome.tabs.group({ tabIds: tab.id, ...(groupId === undefined
    ? { createProperties: { windowId: tab.windowId } } : { groupId }) })
  try {
    if (groupId === undefined) await chrome.tabGroups.update(group, { title: 'fi', color: 'blue' })
    assigned.set(tab.id, { groupId: group, windowId: tab.windowId, origin, owner, blank: !origin })
    await persist()
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#215AD8' })
    await badge(tab.id, 'fi')
    const result = await refresh(tab.id)
    if (!result) throw Error('Chrome tab changed during assignment.')
    return { ...item(result), origin: origin ?? '' }
  } catch (error) {
    assigned.delete(tab.id)
    if ((await get(tab.id))?.groupId === group) await chrome.tabs.ungroup(tab.id).catch(() => undefined)
    await badge(tab.id, '')
    await persist()
    throw error
  }
}

async function list(owner, query) {
  const tabs = []
  const search = query?.toLowerCase()
  for (const tab of await chrome.tabs.query({ windowType: 'normal' })) {
    const record = assigned.get(tab.id)
    if (record?.owner && owner && record.owner !== owner) continue
    if (record ? !await refresh(tab.id) : !search || !available(tab) || !site(tab.url) || tab.pendingUrl) continue
    const row = item(tab)
    if (search && !(row.title + ' ' + row.origin).toLowerCase().includes(search)) continue
    if (owner && tabs.length === 50) return { tabs, more: true }
    tabs.push(row)
  }
  return { tabs, more: false }
}

/** Handle user commands independently from agent operations. Only a user shortcut selects another tab. */
export async function toolbar(action, id) {
  if (action === 'release') return release(id)
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  if (action === 'status') {
    const { tabs } = await list()
    return { tabs, current: tab?.id, canAssign: !!(available(tab) && site(tab.url) && !tab.pendingUrl) }
  }
  if (!tab || tab.incognito) throw Error()
  if (action === 'new') return assign(await chrome.tabs.create({ windowId: tab.windowId, url: 'about:blank' }))
  if (action === 'next') {
    const group = (await chrome.tabs.query({ windowId: tab.windowId })).filter(entry => assigned.has(entry.id))
    const next = group.find(entry => entry.index > tab.index) ?? group[0]
    if (next && await refresh(next.id)) await chrome.tabs.update(next.id, { active: true })
    return
  }
  if (action !== 'assign' || id !== tab.id || !site(tab.url) || tab.pendingUrl) throw Error()
  return assign(tab, undefined, site(tab.url))
}

// Chrome can deliver a navigation or DOM event between inspection and waiting.
// Retain one wakeup and always bound the wait outside the background page.
function changes(id, signal) {
  let pending = false
  let resolve
  const wake = () => {
    if (resolve) resolve()
    else pending = true
  }
  const updated = (tabId, change) => {
    if (tabId === id && ('status' in change || 'url' in change || 'frozen' in change)) wake()
  }
  const key = crypto.randomUUID()
  const changed = (message, sender) => {
    if (sender.tab?.id === id && message?.fiChange === key) wake()
  }
  chrome.tabs.onUpdated?.addListener(updated)
  chrome.runtime?.onMessage.addListener(changed)
  signal.addEventListener('abort', wake)
  return {
    key,
    async wait(ms) {
      signal.throwIfAborted()
      if (pending) { pending = false; return }
      let timer
      await new Promise(done => { resolve = done; timer = setTimeout(done, ms) })
      clearTimeout(timer)
      resolve = undefined
      signal.throwIfAborted()
    },
    dispose() {
      signal.removeEventListener('abort', wake)
      chrome.tabs.onUpdated?.removeListener(updated)
      chrome.runtime?.onMessage.removeListener(changed)
    },
  }
}

function loading(tab) {
  return tab && !tab.discarded && !tab.frozen && (tab.pendingUrl || tab.status === 'loading' || assigned.get(tab.id)?.opening)
}

async function waitForPage(tab, signal, deadline = performance.now() + 5000) {
  if (!loading(tab)) return tab
  const events = changes(tab.id, signal)
  try {
    while (loading(tab) && performance.now() < deadline) {
      await events.wait(Math.min(250, deadline - performance.now()))
      tab = await refresh(tab.id)
    }
    return tab
  } finally {
    events.dispose()
  }
}

function requireReady(tab, record) {
  if (!tab || assigned.get(tab.id) !== record) throw Error('Tab is no longer assigned.')
  if (!site(tab.url) || tab.pendingUrl || tab.status !== 'complete' || tab.discarded || tab.frozen || record.opening) {
    throw Error('Tab is loading or suspended. Read again when ready.')
  }
}

function project(capture, base) {
  const { tab, key: snapshot, data } = capture
  const full = { tabId: tab.id, snapshot, ...data }
  if (!base || base.documentId !== capture.documentId || base.scope !== capture.scope) return full
  const { content, targets, ...rest } = data
  const previous = base.data
  const sameTargets = JSON.stringify(targets) === JSON.stringify(previous.targets)
  const sameText = content === previous.content
  if (sameTargets && sameText && JSON.stringify(data) === JSON.stringify(previous)) {
    return { tabId: tab.id, snapshot, base: base.key, unchanged: true }
  }
  const patch = { tabId: tab.id, snapshot, base: base.key, ...rest,
    ...(!sameText ? { content } : {}), ...(!sameTargets ? { targets } : {}) }
  return JSON.stringify(patch).length < JSON.stringify(full).length ? patch : full
}

async function capturePage(tab, record, signal, options, base, watch) {
  requireReady(tab, record)
  signal.throwIfAborted()
  const capture = await readPage(tab, crypto.randomUUID(), { ...options, installed: record.installed, watch: watch?.key })
  record.installed = true
  if (watch) watch.documentId = capture.documentId
  const fresh = await refresh(tab.id)
  signal.throwIfAborted()
  requireReady(fresh, record)
  if (fresh.url !== tab.url) throw Error('Tab changed while reading.')
  if (options.reuse && record.hint?.documentId !== capture.documentId) throw Error('Lookup expired. Read this document again.')
  capture.scope = JSON.stringify([options.find, options.viewport, options.offset])
  record.capture = capture
  if (options.find && !options.offset && !capture.data.targetsTruncated && capture.data.targets.length === 1) {
    record.hint = { find: options.find, documentId: capture.documentId, url: tab.url }
  }
  return project(capture, base)
}

async function act(tab, record, input, signal, capture) {
  const { expect, observe, timeoutMs = 1500 } = input
  const events = expect ? changes(tab.id, signal) : undefined
  let watched
  try {
    const result = await applyAction(capture, input, signal)
    if (!result) throw Error('Page or control changed, is covered or unsupported. Read the tab again.')
    const { prior, ...details } = result === true ? {} : result
    const receipt = { tabId: tab.id, done: !details.stoppedAt, dispatched: true, ...details }
    if (input.op === 'fill' || input.op === 'fillForm') receipt.verification = details.stoppedAt ? 'incomplete' : 'matched'
    if (!observe && !expect && input.op !== 'fillForm' && input.op !== 'click' && !details.stoppedAt) return receipt
    const deadline = performance.now() + timeoutMs
    const present = prior === 'present' || (expect && capture.data.content.includes(expect))
    try {
      for (;;) {
        signal.throwIfAborted()
        const fresh = await waitForPage(await refresh(tab.id), signal, deadline)
        const waiting = events && prior !== 'unknown' && !present && !details.stoppedAt && performance.now() < deadline
        if (waiting) watched = { key: events.key }
        const observation = await capturePage(fresh, record, signal, {}, observe === 'changes' || (!observe && !expect && input.op === 'click') ? capture : undefined,
          waiting ? watched : undefined)
        if (!expect) {
          if (input.op === 'click') {
            const after = record.capture
            receipt.verification = capture.scope !== after.scope ? 'unknown'
              : after.documentId !== capture.documentId || JSON.stringify(after.data) !== JSON.stringify(capture.data) ? 'changed' : 'unchanged'
          }
          return { ...receipt, observation }
        }
        const matched = record.capture.data.content.includes(expect)
        const verification = details.stoppedAt ? 'incomplete' : present ? 'already_present'
          : prior === 'unknown' ? 'unknown' : matched ? 'matched' : performance.now() >= deadline ? 'timeout' : undefined
        if (verification) return { ...receipt, verification, observation }
        await events.wait(Math.min(250, deadline - performance.now()))
      }
    } catch {
      signal.throwIfAborted()
      delete record.capture
      return { ...receipt, verification: 'unknown', observationError: 'Read failed after dispatch. Do not repeat input.' }
    }
  } finally {
    events?.dispose()
    if (watched?.documentId) await stopWatching(tab.id, watched.key, watched.documentId)
  }
}

/** Execute in a specific tab. A change of active window or selected tab never retargets an operation. */
export async function operate(owner, input, signal) {
  const { op, tabId } = input
  signal.throwIfAborted()
  if (op === 'list') return list(owner, input.query)
  if (op === 'open') {
    const origin = site(input.url)
    const window = await chrome.windows.getLastFocused({ windowTypes: ['normal'] })
    if (!origin || window.incognito) throw Error('An ordinary Chrome window and web URL are required.')
    signal.throwIfAborted()
    const created = await chrome.tabs.create({ windowId: window.id, active: false, url: 'about:blank' })
    const row = await assign(created, owner)
    try {
      signal.throwIfAborted()
      const record = assigned.get(created.id)
      record.origin = origin
      record.opening = true
      record.blank = false
      await chrome.tabs.update(created.id, { url: input.url })
      return { ...row, origin }
    } catch (error) {
      await release(created.id)
      throw error
    }
  }
  if (op === 'assign') {
    const tab = await get(tabId)
    signal.throwIfAborted()
    if (!site(tab?.url) || tab.pendingUrl || site(tab.url) !== input.origin) throw Error('Tab changed. List tabs again.')
    return assign(tab, owner, input.origin)
  }
  let current = await refresh(tabId)
  const record = assigned.get(tabId)
  signal.throwIfAborted()
  if (!current || !record || (record.owner && record.owner !== owner)) throw Error('Tab is not assigned to this agent.')
  if (op === 'release') {
    await release(tabId)
    return { tabId, done: true }
  }
  const previous = record.capture
  delete record.capture
  if (op === 'read') current = await waitForPage(current, signal)
  requireReady(current, record)
  record.owner = owner
  await badge(tabId, '•••')
  try {
    signal.throwIfAborted()
    if (op === 'read') {
      const find = input.reuse ? record.hint?.find : input.find
      if (input.reuse && !find) throw Error('No saved lookup in this tab. Supply find.')
      const base = input.since && previous?.key === input.since ? previous : undefined
      return await capturePage(current, record, signal, { find, reuse: input.reuse,
        viewport: input.viewport, offset: input.offset }, base)
    }
    if (!previous || previous.key !== input.snapshot) throw Error('Page or control changed. Read the tab again.')
    return await act(current, record, input, signal, previous)
  } finally {
    if (assigned.has(tabId)) await badge(tabId, 'fi')
  }
}
