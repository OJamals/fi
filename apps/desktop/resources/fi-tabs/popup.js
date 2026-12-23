/* global chrome */
/** The popup manages access. Dismissing it never stops a browser operation. */
const t = key => chrome.i18n.getMessage(key)
const $ = selector => document.querySelector(selector)
document.documentElement.lang = chrome.i18n.getUILanguage()
for (const element of document.querySelectorAll('[data-i18n]')) element.textContent = t(element.dataset.i18n)

let previous
let revision = 0
let pending = 0
function render(state) {
  const { connected, paused, tabs, current, canAssign } = state
  const status = paused ? 'paused' : connected ? 'connected' : 'waiting'
  document.body.dataset.state = status
  $('#status').textContent = t(status)
  $('#connection').hidden = connected
  $('#connection').textContent = t(paused ? 'resume' : 'retry')
  $('#pause').hidden = paused
  const shared = tabs.some(tab => tab.tabId === current)
  $('#assign').hidden = !connected || shared || !canAssign
  $('#hint').textContent = t(!connected ? (paused ? 'pausedHint' : 'waitingHint') : canAssign || shared ? 'hint' : 'blocked')
  $('section').hidden = !tabs.length
  const focused = document.activeElement?.dataset.tab
  $('ul').replaceChildren(...tabs.map(tab => {
    const row = document.createElement('li')
    const label = document.createElement('div')
    const name = document.createElement('strong')
    name.textContent = tab.title || tab.origin || t('newTab')
    name.dir = 'auto'
    const site = document.createElement('small')
    site.textContent = tab.origin
    label.append(name, site)
    const button = document.createElement('button')
    button.dataset.tab = String(tab.tabId)
    button.textContent = t('release')
    button.setAttribute('aria-label', t('release') + ' ' + name.textContent)
    button.onclick = () => request('release', tab.tabId)
    row.append(label, button)
    return row
  }))
  if (focused) ($('button[data-tab="' + focused + '"]') ?? $('li button') ?? $('#assign')).focus()
}
async function request(action, id) {
  if (action === 'status' && pending) return
  const requestId = ++revision
  pending++
  if (action !== 'status') $('#error').hidden = true
  try {
    const state = await chrome.runtime.sendMessage({ action, id })
    if (revision !== requestId) return
    if (!state || state.failed) throw Error()
    if (JSON.stringify(state) !== JSON.stringify(previous)) render(state)
    previous = state
  } catch {
    if (revision === requestId) $('#error').hidden = false
  } finally {
    pending--
  }
}
$('#assign').onclick = () => request('assign', previous.current)
$('#pause').onclick = () => request('pause')
$('#connection').onclick = () => request(previous.paused ? 'resume' : 'retry')
void request('retry')
setInterval(() => request('status'), 1000)
