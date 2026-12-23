// @vitest-environment jsdom
/** Run the connector's actual page script with a hidden document and simulated layout. */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, it, onTestFinished, vi } from 'vitest'

interface Capture {
  data: { targets: { kind: string; label: string }[]; content: string }
}
interface Script {
  func: (job: object) => unknown
  args: [object]
}

it('fills and clicks a hidden tab, rejecting changed, released and new-window controls', async () => {
  const current = { id: 12, url: location.href, groupId: 2, windowId: 1, active: false }
  vi.stubGlobal('chrome', {
    tabs: { get: async () => current },
    scripting: { executeScript: async ({ func, args }: Script) => [{ result: func(...args), documentId: 'doc' }] },
  })
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
  document.body.innerHTML = '<h1>Orders</h1><div data-private>Secret</div><form><input aria-label="City">'
    + '<input type="password" value="Private"><input placeholder="Verification code">'
    + '<button type="button">Check</button><a href="/new" target="_blank">External</a></form>'
  for (const element of document.querySelectorAll('*')) {
    Object.assign(element, { checkVisibility: () => true, getClientRects: () => [{}],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 20, bottom: 20 }),
      scrollIntoView: () => { document.elementFromPoint = () => element } })
  }
  const directory = '../resources/fi-tabs/'
  const page = await import(directory + 'page.js') as {
    readPage(tab: object, key: string): Promise<Capture>
    applyAction(capture: Capture, input: object, signal: AbortSignal): Promise<boolean>
  }
  const read = () => page.readPage({ ...current }, randomUUID())
  const apply = (capture: Capture, target = 1) =>
    page.applyAction(capture, { op: 'click', target }, new AbortController().signal)
  const first = await read()
  expect(first.data.targets.map(item => item.label)).toEqual(['City', 'Check', 'External'])
  expect(first.data.content).toContain('H1: Orders')
  expect(JSON.stringify(first.data)).not.toMatch(/Secret|Private|Verification/u)
  const input = document.querySelector('input')!
  const changed = vi.fn()
  input.oninput = changed
  expect(await page.applyAction(first, { op: 'fill', target: 0, value: 'Detroit' }, new AbortController().signal)).toBe(true)
  expect(input.value).toBe('Detroit')
  expect(changed).toHaveBeenCalledOnce()
  const button = document.querySelector('button')!
  const clicked = vi.fn()
  button.onclick = clicked
  expect(await apply(first)).toBe(false)
  const stale = await read()
  button.textContent = 'Buy'
  expect(await apply(stale)).toBe(false)
  const form = await read()
  document.querySelector('form')!.action = '/changed'
  expect(await apply(form)).toBe(false)
  expect(await apply(await read(), 2)).toBe(false)
  expect(clicked).not.toHaveBeenCalled()
  expect(await apply(await read())).toBe(true)
  const released = await read()
  current.groupId = -1
  expect(await apply(released)).toBe(false)
  expect(clicked).toHaveBeenCalledOnce()
  vi.unstubAllGlobals()
})

it('offers tab and connection controls without a code or chat field', async () => {
  const folder = 'apps/desktop/resources/fi-tabs/'
  const messages = JSON.parse(readFileSync(folder + '_locales/en/messages.json', 'utf8')) as Record<string, { message: string }>
  const markup = readFileSync(folder + 'popup.html', 'utf8')
  document.body.innerHTML = new DOMParser().parseFromString(markup, 'text/html').body.innerHTML
  const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!
  const sendMessage = vi.fn(async ({ action }: { action: string }) => ({
    connected: action !== 'pause', paused: action === 'pause', current: 19, canAssign: action !== 'assign',
    tabs: action === 'assign' ? [{ tabId: 19, title: '<b>My orders</b>', origin: 'https://store.test' }] : [],
  }))
  vi.stubGlobal('chrome', {
    i18n: { getUILanguage: () => 'en', getMessage: (name: string) => messages[name]!.message },
    runtime: { sendMessage },
  })
  vi.stubGlobal('setInterval', vi.fn())
  onTestFinished(() => { vi.unstubAllGlobals() })
  const directory = '../resources/fi-tabs/'
  await import(directory + 'popup.js')
  expect(document.querySelector('textarea,input')).toBeNull()
  expect(document.querySelector('#status')?.textContent).toBe('Connected')
  expect(button('#assign').hidden).toBe(false)
  button('#assign').click()
  await Promise.resolve()
  expect(sendMessage).toHaveBeenLastCalledWith({ action: 'assign', id: 19 })
  expect(document.querySelector('li strong')?.textContent).toBe('<b>My orders</b>')
  expect(document.querySelector('li b')).toBeNull()
  button('li button').click()
  await Promise.resolve()
  expect(sendMessage).toHaveBeenLastCalledWith({ action: 'release', id: 19 })
  expect(document.querySelector('li')).toBeNull()
  button('#pause').click()
  await Promise.resolve()
  expect(button('#connection').textContent).toBe('Resume access')
  expect(button('#assign').hidden).toBe(true)
})
