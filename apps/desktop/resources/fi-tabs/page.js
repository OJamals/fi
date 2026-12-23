/* global chrome */
/** Runs in the isolated world of the assigned document. No caller supplies code or a selector. */
function interact(job) {
  const text = (value, length = 100) => (value ?? '').replace(/\s+/gu, ' ').trim().slice(0, length)
  const excluded = 'script,style,template,noscript,[hidden],[inert],[aria-hidden="true"],[contenteditable],[data-private]'
  const omitText = excluded + ',input,textarea,select,option'
  const painted = el => el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })
  const parent = el => el.parentElement || el.getRootNode().host || el.ownerDocument.defaultView?.frameElement
  // A detached frame's document can still report connected descendants.
  function available(el) {
    for (let node = el; node; node = parent(node)) {
      if (!node.isConnected || node.matches(excluded)) return false
      if (!node.parentElement && !node.getRootNode().host) {
        const doc = node.ownerDocument
        if (doc === document) return true
        if (doc.defaultView?.frameElement?.contentDocument !== doc || !painted(doc.defaultView.frameElement)) return false
      }
    }
    return false
  }
  const visible = el => available(el) && painted(el) && el.getClientRects().length > 0
  const button = el => el.localName === 'input' && ['button', 'submit'].includes(el.type)
  const readable = el => {
    if (!el || el.matches(omitText) || !available(el) || !painted(el)) return ''
    if (!el.childElementCount) return text(el.textContent)
    let name = ''
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT
        return node.matches(omitText) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
      },
    })
    for (let i = 0; i < 100 && name.length < 100; i++) {
      const node = walker.nextNode()
      if (!node) break
      if (painted(node.parentElement)) name += node.nodeValue
    }
    return text(name)
  }
  const references = el => el.getAttribute('aria-labelledby')?.trim().split(/\s+/u, 16)
    .map(id => el.getRootNode().getElementById(id)).filter(Boolean) ?? []
  const explicitName = el => (el.hasAttribute('aria-labelledby') && text(references(el).map(readable).join(' ')))
    || text(el.getAttribute('aria-label') || el.title)
  // The walker and action checks have already validated the control. Referenced labels still need their own checks.
  const label = el => explicitName(el) || text((button(el) && el.getAttribute('value')) || readable(el.labels?.[0])
    || el.placeholder || (el.localName === 'button' && !el.childElementCount ? el.textContent : readable(el)) || el.name)
  const group = 'tr,li,article,fieldset,form,dialog,[role="row"],[role="listitem"],[role="dialog"],[role="option"]'
  function context(el) {
    const container = el.closest(group)
    if (!container) return ''
    return explicitName(container) || (container.matches('form,fieldset,dialog,[role="dialog"]')
      ? readable(container.querySelector('legend,h1,h2,h3,[role="heading"]')) : readable(container))
  }
  // Destinations, original field contents and element handles never cross the document boundary.
  const destination = el => JSON.stringify([el.getAttribute('role'), el.id, el.form?.action, el.form?.method,
    el.form?.target, el.formAction, el.formMethod, el.formTarget, el.type, el.name, el.href, el.target,
    el.ownerDocument.baseURI, el.ownerDocument.querySelector('base')?.target])
  function control(el) {
    if (el.matches(':disabled,[aria-disabled="true"]')) return
    if (button(el)) return 'click'
    if (el.matches('input,textarea,select')) {
      if (el.readOnly || /password|otp|passcode|one.time|(?:verification|security|sms).?code|验证码|密码|secret|token|credit.card|cc-|card.number|cvc|cvv|ssn|pin\b/iu.test(
        [el.name, el.id, el.autocomplete, el.title, el.placeholder, el.getAttribute('aria-label'),
          ...Array.from(el.labels ?? [], item => item.textContent), ...references(el).map(item => item.textContent)].join(' '))) return
      if (el.localName === 'select') return el.multiple ? undefined : 'select'
      if (['radio', 'checkbox'].includes(el.type)) return 'check'
      if (['textarea', 'search', 'text', 'url', 'tel', 'email'].includes(el.type)) return 'fill'
      return
    }
    if (el.localName === 'a' && (!/^https?:$/u.test(el.protocol) || el.hasAttribute('download'))) return
    if (el.matches('a[href],button,[role="button"],[role="tab"],[role="link"]')) {
      if (!el.querySelector('input,textarea,select,[contenteditable]')) return 'click'
    } else if (el.clientHeight && el.scrollHeight > el.clientHeight
      && /^(auto|scroll)$/u.test(getComputedStyle(el).overflowY)) return 'scroll'
  }
  const role = (el, kind) => text(el.getAttribute('role') || (kind === 'check' ? el.type : kind === 'fill' ? 'textbox'
    : kind === 'select' ? 'combobox' : kind === 'scroll' ? 'region' : el.localName === 'a' ? 'link' : 'button'), 40)
  const options = el => Array.from(el.options).filter(option => !option.matches(':disabled')
    && !option.closest(excluded) && !option.closest('optgroup:disabled'))
  const currentValue = (el, kind) => kind === 'check' ? el.checked : kind === 'select' || kind === 'fill' ? el.value : undefined

  function unobstructed(el) {
    // Background pages may suspend animation frames. Reject moving targets without waiting on a frame.
    for (let node = el; node; node = parent(node)) {
      if (node.getAnimations?.().some(animation => animation.playState === 'running'
        && animation.effect?.getKeyframes().some(frame => Object.keys(frame).some(key =>
          /^(transform|translate|scale|rotate|left|top|bottom|right|width|height|margin|padding|inset)/u.test(key))))) return false
    }
    const rect = el.getBoundingClientRect()
    const view = el.ownerDocument.defaultView
    const x = (Math.max(0, rect.left) + Math.min(view.innerWidth, rect.right)) / 2
    const y = (Math.max(0, rect.top) + Math.min(view.innerHeight, rect.bottom)) / 2
    if (x < rect.left || y < rect.top || x >= rect.right || y >= rect.bottom) return false
    let hit = el.ownerDocument.elementFromPoint(x, y)
    while (hit?.shadowRoot) {
      const next = hit.shadowRoot.elementFromPoint(x, y)
      if (!next || hit === next) break
      hit = next
    }
    if (!hit || !el.contains(hit)) return false
    const frame = view.frameElement
    if (!frame) return true
    return frame.ownerDocument.elementFromPoint(frame.getBoundingClientRect().left + frame.clientLeft + x,
      frame.getBoundingClientRect().top + frame.clientTop + y) === frame && unobstructed(frame)
  }
  function resolve(item, value, checkPoint) {
    const el = item?.element.deref()
    if (!el || !visible(el) || item.destination !== destination(el) || item.form !== el.form
      || item.kind !== control(el) || item.label !== label(el) || item.context !== context(el)
      || item.value !== currentValue(el, item.kind)) return
    if (checkPoint) {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
      if (!unobstructed(el) || !resolve(item, value, false)) return
    }
    if (item.kind === 'click') {
      const target = el.getAttribute('formtarget') || el.target || el.form?.target || el.ownerDocument.querySelector('base')?.target
      if (target && !['_self', '_parent', '_top'].includes(target.toLowerCase())) return
    } else if (item.kind === 'check') {
      if (typeof value !== 'boolean' || (el.type === 'radio' && !value)) return
    } else if (item.kind === 'select') {
      const matches = options(el).filter(option => text(option.label) === value)
      if (matches.length !== 1 || !item.choices.some(choice => choice.node.deref() === matches[0]
        && choice.label === value && choice.value === matches[0].value)) return
      return { el, option: matches[0] }
    } else if (item.kind === 'fill' && typeof value !== 'string') return
    return { el }
  }
  function edit({ el, option }, kind, value) {
    if (kind === 'check') {
      if (el.checked !== value) el.click()
      return el.isConnected && el.checked === value
    }
    const view = el.ownerDocument.defaultView
    if (option) el.selectedIndex = option.index
    else {
      const type = el.localName === 'input' ? view.HTMLInputElement : view.HTMLTextAreaElement
      Object.getOwnPropertyDescriptor(type.prototype, 'value').set.call(el, value)
    }
    el.dispatchEvent(new view.Event('input', { bubbles: true, composed: true }))
    el.dispatchEvent(new view.Event('change', { bubbles: true }))
    return el.isConnected && (option ? el.selectedOptions[0] === option : el.value === value)
  }
  if (job.command === 'apply') {
    const snapshot = globalThis.fiPageSnapshot
    delete globalThis.fiPageSnapshot
    if (!snapshot || snapshot.href !== location.href || job.key !== snapshot.key) return false
    // The page may have changed during user approval, or the reviewed text may be viewport-only.
    const prior = job.expect ? interact({ command: 'probe', href: snapshot.href, expect: job.expect }) : undefined
    const report = details => prior ? { ...details, prior } : details
    if (job.op === 'scroll' && job.target == null) {
      if (!['up', 'down'].includes(job.value)) return false
      const before = scrollY
      window.scrollBy({ top: (job.value === 'up' ? -1 : 1) * Math.round(innerHeight * 0.8), behavior: 'instant' })
      return report({ verification: scrollY === before ? 'unchanged' : 'changed' })
    }
    if (job.op === 'fillForm') {
      const fields = job.fields
      if (!fields?.length || fields.length > 16 || new Set(fields.map(f => f.target)).size !== fields.length) return false
      const valid = ({ target, value }) => {
        const item = snapshot.handles[target]
        return ['fill', 'select', 'check'].includes(item?.kind) && resolve(item, value, false)
      }
      if (!fields.every(valid)) return false
      const edited = []
      for (const { target, value } of fields) {
        const item = snapshot.handles[target]
        const resolved = snapshot.href === location.href && resolve(item, value, true)
        const completed = edited.length
        if (!resolved) return { completed, stoppedAt: completed + 1, reason: 'target_changed' }
        if (!edit(resolved, item.kind, value)) return { completed, stoppedAt: completed + 1, reason: 'unconfirmed' }
        edited.push({ ...resolved, kind: item.kind, value })
        // A later change handler can clear an earlier field or uncheck another radio.
        const lost = edited.findIndex(({ el, option, kind, value }) => !el.isConnected
          || (option ? el.selectedOptions[0] !== option : currentValue(el, kind) !== value))
        if (lost !== -1) return { completed: lost, stoppedAt: completed + 1, reason: 'unconfirmed' }
      }
      return report({ completed: edited.length })
    }
    const item = snapshot.handles[job.target]
    if (!item || job.op !== item.kind) return false
    const resolved = resolve(item, job.value, true)
    if (!resolved) return false
    const { el } = resolved
    if (job.op === 'click') el.click()
    else if (job.op === 'scroll' && ['up', 'down'].includes(job.value)) {
      const before = el.scrollTop
      el.scrollBy({ top: (job.value === 'up' ? -1 : 1) * Math.round(el.clientHeight * 0.8), behavior: 'instant' })
      return report({ verification: el.scrollTop === before ? 'unchanged' : 'changed' })
    } else if (job.op === 'fill') {
      if (!edit(resolved, item.kind, job.value)) return { completed: 0, stoppedAt: 1, reason: 'unconfirmed' }
    } else return false
    return prior ? report({}) : true
  }
  // Reuse the code in this isolated document. Every invocation still observes fresh DOM state.
  globalThis.fiReader = interact
  if (job.href !== location.href || !/^https?:$/u.test(location.protocol)) return null
  const { find, viewport, offset = 0 } = job
  let optionBudget = 120
  const handles = []
  const targets = []
  let content = ''
  let nodes = 0
  let visited = 0
  let candidates = 0
  let matches = 0
  let textTruncated = false
  let targetsTruncated = false
  const intersects = (a, b) => a.bottom > b.top && a.top < b.bottom && a.right > b.left && a.left < b.right
  function inView(el, bounds) {
    if (!viewport) return true
    const rect = bounds ?? el.getBoundingClientRect()
    const view = el.ownerDocument.defaultView
    if (!intersects(rect, { left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight })) return false
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (/hidden|auto|scroll|clip/u.test(getComputedStyle(node).overflow) && !intersects(rect, node.getBoundingClientRect())) return false
    }
    return !view.frameElement || inView(view.frameElement)
  }
  const equal = (a, b) => a?.toLowerCase() === b?.toLowerCase()
  function include(el) {
    if (targetsTruncated) return
    const kind = control(el)
    if (!kind || !painted(el)) return
    if (++candidates > 1500) { targetsTruncated = true; return }
    const name = label(el)
    if (!name || !el.getClientRects().length || !inView(el)
      || (!find && !viewport && scrollY > 0 && el.getBoundingClientRect().bottom < 0)) return
    const roleName = role(el, kind)
    const scope = context(el)
    if ((find?.name && !equal(name, find.name)) || (find?.role && !equal(roleName, find.role))
      || (find?.within && !equal(scope, find.within))) return
    if (matches++ < offset) return
    if (handles.length === 60) { targetsTruncated = true; return }
    const item = { target: handles.length, kind, label: name, role: roleName }
    if (scope) item.context = scope
    if (kind === 'fill' && el.value) item.filled = true
    if (kind === 'check') item.checked = el.checked
    for (const prop of ['selected', 'expanded']) {
      const state = el.getAttribute('aria-' + prop)
      if (state === 'true' || state === 'false') item[prop] = state === 'true'
    }
    const handle = { element: new WeakRef(el), label: name, context: scope, form: el.form,
      destination: destination(el), value: currentValue(el, kind), kind }
    if (kind === 'select') {
      const all = options(el)
      handle.choices = all.slice(0, Math.min(20, optionBudget)).map(option => ({ node: new WeakRef(option), label: text(option.label), value: option.value }))
      optionBudget -= handle.choices.length
      item.options = handle.choices.map(choice => choice.label)
      if (all.length > item.options.length) item.moreOptions = true
    }
    targets.push(item)
    handles.push(handle)
  }
  function append(node) {
    if (textTruncated || !node.nodeValue.trim()) return
    if (content.length >= 16_000 || ++visited > 6000) { textTruncated = true; return }
    const el = node.parentElement
    if (!el || el.closest(omitText) || !painted(el)) return
    let value = node.nodeValue
    if (viewport) {
      const range = el.ownerDocument.createRange()
      range.selectNodeContents(node)
      const rect = range.getBoundingClientRect()
      if (!inView(el, rect)) return
      // A single text node may span many screens. Find the first and last visible lines.
      const bottom = el.ownerDocument.defaultView.innerHeight
      if (rect.top < 0 || rect.bottom > bottom) {
        const boundary = upper => {
          let low = 0
          let high = value.length
          while (low < high) {
            const mid = (low + high) >>> 1
            range.setStart(node, mid)
            range.setEnd(node, mid + 1)
            const box = range.getBoundingClientRect()
            if (upper ? box.top < bottom : box.bottom <= 0) low = mid + 1
            else high = mid
          }
          return low
        }
        value = value.slice(boundary(false), boundary(true))
        if (!value.trim()) return
      }
    }
    const heading = el.closest('h1,h2,h3,h4,h5,h6,[role="heading"]')
    const prefix = heading ? (heading.getAttribute('role') === 'heading' ? 'Heading' : heading.tagName) + ': ' : ''
    content += text(prefix + value, 16_000 - content.length - 1) + '\n'
    if (content.length === 16_000) textTruncated = true
  }
  // Walk the main document and only embedded documents that the isolated world can read directly.
  const controls = 'a[href],button,input,textarea,select,[role="button"],[role="tab"],[role="link"],[aria-label],[aria-labelledby],[title]'
  function walk(root, depth) {
    if (!root || root.closest?.(excluded)) return
    if (depth > 12) { textTruncated = targetsTruncated = true; return }
    const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.matches(excluded)) return NodeFilter.FILTER_REJECT
          if (!painted(node)) {
            const style = getComputedStyle(node)
            if (style.display === 'none' || style.opacity === '0' || style.contentVisibility === 'hidden') return NodeFilter.FILTER_REJECT
          }
        }
        return NodeFilter.FILTER_ACCEPT
      },
    })
    while (!textTruncated || (job.command !== 'probe' && !targetsTruncated)) {
      const node = walker.nextNode()
      if (!node) break
      if (++nodes > 30_000) { textTruncated = targetsTruncated = true; return }
      if (node.nodeType === Node.TEXT_NODE) { append(node); continue }
      if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue
      if (job.command !== 'probe' && node.matches(controls)) include(node)
      if (node.shadowRoot) walk(node.shadowRoot, depth + 1)
      if (node.localName === 'iframe' && painted(node)) walk(node.contentDocument?.body, depth + 1)
    }
  }
  walk(document.body ?? document.documentElement, 0)
  if (job.command === 'probe') return content.includes(job.expect) ? 'present' : textTruncated ? 'unknown' : 'absent'
  globalThis.fiChangeWatch?.observer.disconnect()
  delete globalThis.fiChangeWatch
  if (job.watch) {
    const observer = new MutationObserver(() => {
      observer.disconnect()
      void chrome.runtime.sendMessage({ fiChange: job.watch }).catch(() => undefined)
    })
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
    globalThis.fiChangeWatch = { key: job.watch, observer }
  }
  globalThis.fiPageSnapshot = { key: job.key, href: location.href, handles }
  return { url: (location.origin + location.pathname).slice(0, 700), title: text(document.title, 180),
    content, targets, ...(scrollY ? { scrollY } : {}), truncated: textTruncated || targetsTruncated,
    ...(textTruncated ? { textTruncated } : {}), ...(targetsTruncated ? { targetsTruncated } : {}),
    ...(matches > offset + 60 ? { nextOffset: offset + 60 } : {}) }
}

/** Capture a bounded view of the assigned tab without selecting it.
 * @param tab Current assignment.
 * @param key Single-use action key.
 * @param options Search and viewport constraints.
 * @returns Document-bound observation.
 */
export async function readPage(tab, key, options = {}) {
  const { installed, ...view } = options
  const target = { tabId: tab.id }
  const args = [{ command: 'read', key, href: tab.url, ...view }]
  const run = func => chrome.scripting.executeScript({ target, func, args })
    .catch(() => { throw Error('Chrome could not read the assigned page. Check site access.') })
  let result
  if (installed) [result] = await run(job => globalThis.fiReader?.(job))
  if (!result?.result) [result] = await run(interact)
  if (!result?.result || !result.documentId) throw Error('The document changed. Read the tab again.')
  return { tab, key, documentId: result.documentId, data: result.result }
}

/** Send one reviewed action to its original document without changing tab focus.
 * @param capture Snapshot selected by the caller.
 * @param action Validated operation.
 * @param signal Cancellation before dispatch.
 * @returns Dispatch acknowledgement or the completed field count.
 */
export async function applyAction(capture, action, signal) {
  const { tab, documentId, key } = capture
  const current = await chrome.tabs.get(tab.id)
  signal.throwIfAborted()
  if (current.incognito || current.pinned || current.frozen || current.discarded || current.pendingUrl
    || current.groupId !== tab.groupId || current.windowId !== tab.windowId || current.url !== tab.url) return false
  const [reply] = await chrome.scripting.executeScript({ target: { tabId: tab.id, documentIds: [documentId] },
    func: job => globalThis.fiReader?.(job), args: [{ command: 'apply', key, op: action.op, target: action.target ?? null,
      value: action.value ?? null, fields: action.fields ?? null, expect: action.expect ?? null }] })
    .catch(() => { throw Error('Chrome lost access during the action. Check the page before retrying.') })
  return reply?.result ?? false
}

/** Release a pending change listener, including after cancellation or loss of the document.
 * @param tabId Previously watched tab.
 * @param key Observation-specific listener key.
 * @param documentId Original watched document.
 */
export async function stopWatching(tabId, key, documentId) {
  await chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, args: [key], func: id => {
    if (globalThis.fiChangeWatch?.key !== id) return
    globalThis.fiChangeWatch.observer.disconnect()
    delete globalThis.fiChangeWatch
  } }).catch(() => undefined)
}
