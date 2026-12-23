/* global chrome */
/** Membership requires a recorded assignment and the original Chrome group. Never adopt a group by name. */
import { applyAction, readPage } from './page.js'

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
  await unmark(id, record.groupId)
  await persist()
}

/** Release a single agent's tabs or all tabs on disconnect. */
export async function releaseAll(owner) {
  for (const [id, record] of assigned) if (!owner || record.owner === owner) await release(id)
}

/** Stop sharing immediately on removal, regrouping or a change of origin. */
export async function refresh(id) {
  const record = assigned.get(id)
  if (!record) return
  const tab = await get(id)
  if (!tab || tab.incognito || tab.pinned || tab.groupId !== record.groupId || tab.windowId !== record.windowId
    || !await ownedGroup(record.groupId)) {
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

// A read can immediately follow open or a navigation click in the same agent program.
async function waitForPage(tab, signal) {
  const deadline = performance.now() + 5000
  while (tab && !tab.discarded && !tab.frozen && (tab.pendingUrl || tab.status === 'loading' || assigned.get(tab.id)?.opening)) {
    signal.throwIfAborted()
    if (performance.now() >= deadline) break
    await new Promise(resolve => setTimeout(resolve, 100))
    signal.throwIfAborted()
    tab = await refresh(tab.id)
  }
  return tab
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
  if (op === 'read') {
    delete record.capture
    current = await waitForPage(current, signal)
    if (!current) throw Error('Tab is no longer assigned.')
  }
  if (!site(current.url) || current.pendingUrl || current.status !== 'complete' || current.discarded || current.frozen) {
    throw Error('Tab is loading or suspended. Read again when ready.')
  }
  record.owner = owner
  await badge(tabId, '•••')
  try {
    signal.throwIfAborted()
    if (op === 'read') {
      const snapshot = crypto.randomUUID()
      const capture = await readPage(current, snapshot)
      signal.throwIfAborted()
      if ((await refresh(tabId))?.url !== current.url) throw Error('Tab changed while reading.')
      record.capture = { tab: current, documentId: capture.documentId, key: snapshot }
      return { tabId, snapshot, ...capture.data }
    }
    const capture = record.capture
    delete record.capture
    if (!capture || capture.key !== input.snapshot || !await applyAction(capture, input, signal)) {
      throw Error('Page or control changed, or action unsupported. Read the tab again.')
    }
    return { tabId, done: true }
  } finally {
    if (assigned.has(tabId)) await badge(tabId, 'fi')
  }
}
