/* global chrome */
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false })
const panelPath = tabId => 'popup.html?tabId=' + tabId
chrome.action.onClicked.addListener(({ id: tabId }) => {
  // Waiting for setOptions would lose the toolbar gesture required by open.
  void chrome.sidePanel.setOptions({ tabId, path: panelPath(tabId), enabled: true })
  void chrome.sidePanel.open({ tabId })
})

// Session IDs distinguish our group from a similarly named personal or shared group.
async function groupFor(windowId) {
  const key = String(windowId)
  const id = (await chrome.storage.session.get(key))[key]
  if (id === undefined) return
  const group = await chrome.tabGroups.get(id).catch(() => null)
  if (group?.windowId === windowId && group.title === 'fi' && !group.shared) return id
  await chrome.storage.session.remove(key)
}

async function operate(action, expected) {
  const current = expected === undefined
    ? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]
    : await chrome.tabs.get(expected)
  if (!current?.active || current.incognito) throw Error()
  const { windowId } = current
  const groupId = await groupFor(windowId)
  const cycle = action === 'next' && groupId !== undefined ? await chrome.tabs.query({ windowId, groupId }) : undefined
  if (action !== 'status') {
    const target = await chrome.tabs.get(current.id)
    if (!target.active || target.windowId !== windowId || target.pinned !== current.pinned || target.groupId !== current.groupId) throw Error()
  }
  const assigned = groupId !== undefined && current.groupId === groupId
  const blocked = current.pinned || (!assigned && current.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
  if (action === 'status') return { id: current.id, hasGroup: groupId !== undefined, action: blocked ? 'blocked' : assigned ? 'release' : 'assign' }
  if (action === 'next') {
    if (!cycle?.length) throw Error()
    // Follow tab-strip order without reading page titles, history or URLs.
    cycle.sort((a, b) => a.index - b.index)
    const next = assigned ? cycle.find(tab => tab.index > current.index) ?? cycle[0] : cycle[0]
    if (next.id !== current.id) await chrome.tabs.update(next.id, { active: true })
    return
  }
  if (action === 'release' && assigned) return chrome.tabs.ungroup(current.id)
  if (action !== 'new' && (action !== 'assign' || blocked || assigned)) throw Error()
  // Group before activation to avoid briefly rendering the new tab outside its group.
  const tab = action === 'new' ? await chrome.tabs.create({ windowId, url: 'about:blank', active: groupId === undefined }) : current
  if (groupId !== undefined) {
    await chrome.tabs.group({ tabIds: tab.id, groupId })
    if (action === 'new') await chrome.tabs.update(tab.id, { active: true })
    return
  }
  const created = await chrome.tabs.group({ tabIds: tab.id, createProperties: { windowId } })
  try {
    await chrome.tabGroups.update(created, { title: 'fi', color: 'blue' })
    await chrome.storage.session.set({ [windowId]: created })
  } catch (error) {
    if ((await chrome.tabs.get(tab.id).catch(() => null))?.groupId === created) await chrome.tabs.ungroup(tab.id)
    throw error
  }
}

// Two rapid shortcuts must share the first group even while Chrome is still creating it.
let queue = Promise.resolve()
function enqueue(action, id) {
  const pending = queue.then(() => operate(action, id))
  queue = pending.catch(() => undefined)
  return pending
}

chrome.commands.onCommand.addListener(command => {
  if (command === 'new-fi-tab') void enqueue('new')
  if (command === 'next-fi-tab') void enqueue('next')
})
chrome.windows.onRemoved.addListener(id => { void chrome.storage.session.remove(String(id)) })
chrome.tabs.onRemoved.addListener(id => { void chrome.storage.session.remove('chat-tab-' + id) })
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!Number.isInteger(message?.id) || sender.url !== chrome.runtime.getURL(panelPath(message.id))) return false
  enqueue(message.action, message.id).then(data => reply(data ?? { ok: true }), () => reply({ failed: true }))
  return true
})
