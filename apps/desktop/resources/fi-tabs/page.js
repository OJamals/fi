/* global chrome */
/** Runs in Chrome's isolated world. No page-provided script or model-supplied selector is evaluated. */
function interact(job) {
  const text = (value, length = 100) => (value ?? '').replace(/\s+/gu, ' ').trim().slice(0, length)
  const excluded = 'script,style,template,noscript,textarea,select,[hidden],[inert],[aria-hidden="true"],[contenteditable],[data-private]'
  const painted = element => element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })
  // A child can override visibility:hidden. Only skip a whole branch when no descendant can appear.
  function hiddenBranch(element) {
    for (let parent = element; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      if (style.display === 'none' || style.opacity === '0' || style.contentVisibility === 'hidden') return parent
    }
  }
  const visible = element => !element.closest(excluded) && painted(element)
  const button = element => element instanceof HTMLInputElement && ['button', 'submit'].includes(element.type)
  // Walk text directly, jumping over an excluded subtree without inspecting each descendant.
  function* textNodes(root) {
    if (root.closest(excluded)) return
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node) {
      const parent = node.parentElement
      let omitted = parent.closest(excluded)
      if (!omitted && !painted(parent)) {
        omitted = hiddenBranch(parent)
        if (!omitted) { node = walker.nextNode(); continue }
      }
      if (omitted) {
        if (omitted.contains(root)) return
        walker.currentNode = omitted
        node = walker.nextSibling()
      } else {
        yield node
        node = walker.nextNode()
      }
    }
  }
  const readable = element => {
    if (!element || !visible(element)) return ''
    if (!element.childElementCount) return element.textContent
    let name = ''
    let visited = 0
    for (const node of textNodes(element)) {
      if (visited++ >= 100 || name.length >= 100) break
      name += node.nodeValue
    }
    return name
  }
  const references = element => element.getAttribute('aria-labelledby')?.trim().split(/\s+/u, 16)
    .map(id => document.getElementById(id)).filter(Boolean) ?? []
  // Resolve label text again before dispatch. Never include hidden or private references in a capture.
  const label = element => (element.hasAttribute('aria-labelledby') && text(references(element).map(readable).join(' ')))
    || text(element.getAttribute('aria-label')
      || (button(element) && element.getAttribute('value')) || readable(element.labels?.[0])
      || element.getAttribute('placeholder') || readable(element) || element.title || element.name)
  // Keep destinations in the isolated world. Replacing a form action invalidates the original approval.
  const destination = el => el instanceof HTMLInputElement || el instanceof HTMLButtonElement
    ? JSON.stringify([el.form?.action, el.form?.method, el.form?.target, el.formAction, el.formMethod, el.formTarget, el.type, el.name])
    : el.target
  const control = (element) => {
    if (element.matches(':disabled,[aria-disabled="true"]')) return
    if (button(element)) return 'click'
    if (element instanceof HTMLInputElement) {
      if (!['search', 'text', 'url', 'tel', 'email'].includes(element.type) || element.readOnly
        || /password|otp|passcode|one.time|(?:verification|security|sms).?code|验证码|密码|secret|token|credit.card|cc-|card.number|cvc|cvv|ssn|pin\b/iu.test(
          [element.name, element.id, element.autocomplete, element.title, element.placeholder,
            element.getAttribute('aria-label'), ...Array.from(element.labels, item => item.textContent),
            ...references(element).map(item => item.textContent)].join(' '))) return
      return 'fill'
    }
    if (element instanceof HTMLAnchorElement && (!/^https?:$/u.test(element.protocol) || element.hasAttribute('download'))) return
    if (element.matches('label,iframe') || element.querySelector('input,textarea,[contenteditable]')) return
    return 'click'
  }
  if (job.command === 'apply') {
    const snapshot = globalThis.fiPageSnapshot
    delete globalThis.fiPageSnapshot
    if (!snapshot || snapshot.href !== location.href || job.key !== snapshot.key) return false
    if (job.op === 'scroll') {
      if (!['up', 'down'].includes(job.value)) return false
      window.scrollBy(0, (job.value === 'up' ? -1 : 1) * Math.round(innerHeight * 0.8))
      return true
    }
    const item = snapshot.handles[job.target]
    const el = item?.element.deref()
    if (!el?.isConnected || !visible(el) || item.label !== label(el) || item.href !== el.href || item.form !== el.form
      || item.destination !== destination(el) || control(el) !== item.kind || !el.getClientRects().length) return false
    if (job.op !== item.kind) return false
    el.scrollIntoView({ block: 'center', behavior: 'instant' })
    if (job.op === 'click') {
      // Do not let a declared new-window link or form take focus.
      const target = el.getAttribute('formtarget') || el.target || el.form?.target || document.querySelector('base')?.target
      if (target && !['_self', '_parent', '_top'].includes(target.toLowerCase())) return false
      el.click()
    } else if (job.op === 'fill' && typeof job.value === 'string') {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, job.value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    } else return false
    return true
  }
  if (job.href !== location.href || !/^https?:$/u.test(location.protocol)) return null
  const handles = []
  const targets = []
  // Ignore excluded subtrees before counting candidates, but recheck visibility before dispatch.
  const controls = 'a[href],button,input,[role="button"],[role="tab"],[role="link"]'
  let candidates = 0
  let omitted
  for (const el of document.querySelectorAll(controls)) {
    if (omitted?.contains(el)) continue
    if (!(el instanceof HTMLElement)) continue
    omitted = el.closest(excluded)
    if (omitted) continue
    if (!painted(el)) { omitted = hiddenBranch(el); continue }
    if (++candidates > 1500) break
    if (scrollY > 0 && el.getBoundingClientRect().bottom < 0) continue
    const kind = control(el)
    const name = kind && label(el)
    if (!name || !el.getClientRects().length) continue
    targets.push({ target: handles.length, kind, label: name, ...(kind === 'fill' && el.value ? { filled: true } : {}) })
    handles.push({ element: new WeakRef(el), label: name, href: el.href, form: el.form, destination: destination(el), kind })
    if (handles.length === 60) break
  }
  globalThis.fiPageSnapshot = { key: job.key, href: location.href, handles }
  let content = ''
  let visited = 0
  for (const node of textNodes(document.body ?? document.documentElement)) {
    if (content.length >= 16_000 || visited >= 6000) break
    visited++
    if (!node.nodeValue.trim()) continue
    const heading = node.parentElement.closest('h1,h2,h3,h4,h5,h6,[role="heading"]')
    const prefix = heading ? (heading.getAttribute('role') === 'heading' ? 'Heading' : heading.tagName) + ': ' : ''
    content += text(prefix + node.nodeValue, 16_000 - content.length - 1) + '\n'
  }
  return { url: (location.origin + location.pathname).slice(0, 700), title: text(document.title, 180),
    content, targets, ...(scrollY ? { scrollY } : {}), truncated: content.length >= 16_000 || visited >= 6000 }
}

/** Capture only the selected document, after checking the tab assignment. */
export async function readPage(tab, key) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: interact, args: [{ command: 'read', key, href: tab.url }],
  }).catch(() => { throw Error('Chrome could not read the assigned page. Check site access.') })
  if (!result?.result || !result.documentId) throw Error('The document changed. Read the tab again.')
  return { tab, key, documentId: result.documentId, data: result.result }
}

/** Match the original assignment, document and control even when Chrome is in the background. */
export async function applyAction(capture, action, signal) {
  const { tab, documentId, key } = capture
  const current = await chrome.tabs.get(tab.id)
  signal.throwIfAborted()
  if (current.incognito || current.pendingUrl || current.groupId !== tab.groupId || current.windowId !== tab.windowId || current.url !== tab.url) return false
  const [reply] = await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [documentId] },
    func: interact, args: [{ command: 'apply', key, op: action.op, target: action.target ?? null, value: action.value ?? null }] })
    .catch(() => { throw Error('Chrome lost access during the action. Check the page before retrying.') })
  return reply?.result === true
}
