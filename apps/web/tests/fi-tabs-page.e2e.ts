// Capture and recheck the tab via the actual unpacked extension, without a provider or personal profile.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'

const extension = fileURLToPath(new URL('../../desktop/resources/fi-tabs', import.meta.url))

it('finds visible controls after excluded sections and rechecks their accessible names', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-page-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  // Playwright's default focus emulation keeps inactive documents visible.
  const child = spawn(chromium.executablePath(), [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    // The private home has no macOS keychain; without these, Chromium opens a system dialog.
    '--use-mock-keychain', '--password-store=basic',
    '--user-data-dir=' + profile, '--remote-debugging-port=0',
    '--disable-extensions-except=' + extension, '--load-extension=' + extension, 'about:blank',
  ], { stdio: 'ignore', env: { HOME: profile, CFFIXED_USER_HOME: profile, XDG_CONFIG_HOME: profile,
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: profile, TMP: profile } })
  const closed = once(child, 'close')
  try {
    const port = await vi.waitFor(async () => {
      const contents = await readFile(join(profile, 'DevToolsActivePort'), 'utf8')
      const value = Number(contents.split('\n')[0])
      if (!value) throw Error('Waiting for the private Chrome profile')
      return value
    }, { timeout: 15000 })
    const connection = await chromium.connectOverCDP('http://127.0.0.1:' + String(port), { noDefaults: true })
    const context = connection.contexts()[0]!
    const connector = (entry: { url(): string }) => entry.url().endsWith('/worker.js')
    const worker = context.serviceWorkers().find(connector) ?? await context.waitForEvent('serviceworker', connector)
    const site = await context.newPage()
    await context.route('https://fixture.test/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<div hidden>' + '<button>Hidden</button>'.repeat(6100) + '</div>'
        + '<h1>Trip planner</h1><button>Continue</button>',
    }))
    await site.goto('https://fixture.test/')
    await site.bringToFront()
    const id = await worker.evaluate<number>('chrome.tabs.query({active:true,currentWindow:true}).then(([tab]) => tab.id)')
    const panel = await context.newPage()
    await panel.goto(new URL('popup.html', worker.url()).href)
    expect(await site.evaluate(() => document.visibilityState)).toBe('hidden')
    const read = () => panel.evaluate(`import('./page.js').then(async ({ readPage }) => {
      const capture = await readPage(await chrome.tabs.get(${id}), 'fixture')
      window.capture = capture
      return capture.data
    })`)
    expect(await read()).toMatchObject({
      content: 'H1: Trip planner\nContinue\n', truncated: false,
      targets: [{ kind: 'click', target: 0, label: 'Continue' }],
    })
    await site.setContent('<section style="display:none">' + '<button>Hidden</button>'.repeat(6100)
      + '</section><button>Continue</button><h2>Dates</h2>')
    expect(await read()).toMatchObject({
      content: 'Continue\nH2: Dates\n', truncated: false,
      targets: [{ kind: 'click', target: 0, label: 'Continue' }],
    })
    await site.setContent('<i></i>'.repeat(30001) + '<button>Beyond the scan limit</button>')
    expect(await read()).toMatchObject({ truncated: true, textTruncated: true, targetsTruncated: true, targets: [] })
    await site.setContent('<body data-private><button>Private</button></body>')
    expect(await read()).toMatchObject({ content: '', targets: [] })
    await site.setContent('<p>' + 'a'.repeat(16_500) + '</p>')
    expect(await read()).toMatchObject({ content: 'a'.repeat(15_999) + '\n', truncated: true })
    await site.setContent('<span id="city"><span data-private>' + '<b>Not shared</b>'.repeat(101)
      + '</span>City</span><span id="country">Canada</span>'
      + '<input aria-labelledby="city country" placeholder="Type here">'
      + '<span id="go">Search</span><button aria-labelledby="go" aria-label="Fallback">→</button>'
      + '<span id="private" data-private>Private</span><button aria-labelledby="private">Cancel</button>'
      + '<span id="code">Verification code</span><input aria-labelledby="code" placeholder="Enter digits">')
    expect(await read()).toMatchObject({
      targets: [{ kind: 'fill', label: 'City Canada' }, { kind: 'click', label: 'Search' }, { kind: 'click', label: 'Cancel' }],
    })
    await site.locator('#go').evaluate((label) => { label.textContent = 'Book instead' })
    const apply = () => panel.evaluate(`import('./page.js').then(({ applyAction }) =>
      applyAction(window.capture, { op: 'click', target: 1 }, new AbortController().signal))`)
    expect(await apply()).toBe(false)
    await read()
    expect(await apply()).toBe(true)
    // Use the extension's assignment and observation code for every subsequent operation.
    await panel.evaluate(`import('./tabs.js').then(({operate}) => {
      globalThis.runChrome = input => operate('test', {tabId:${id}, ...input}, new AbortController().signal)
    })`)
    type View = { snapshot: string; observation?: { snapshot: string }; content: string; targets: { label: string; target: number }[] }
    const run = (input: object) => panel.evaluate<View>('globalThis.runChrome(' + JSON.stringify(input) + ')')
    await run({ op: 'assign', origin: 'https://fixture.test' })
    await site.setContent(Array.from({ length: 80 }, (_, i) => '<button>Choice ' + String(i + 1) + '</button>').join(''))
    const buttons = await run({ op: 'read' })
    expect(buttons).toMatchObject({ truncated: true, targetsTruncated: true, nextOffset: 60 })
    expect((await run({ op: 'read', offset: 60 })).targets.at(-1)?.label).toBe('Choice 80')
    const located = await run({ op: 'read', find: { name: 'choice 80', role: 'button' } })
    expect(located.targets).toHaveLength(1)
    const repeat = await run({ op: 'read', reuse: true, since: located.snapshot })
    expect(repeat).toMatchObject({ base: located.snapshot, unchanged: true })
    expect(repeat.snapshot).not.toBe(located.snapshot)
    await site.setContent('<article><span>Row A</span><button onclick="document.title=\'wrong\'">Choose</button></article>')
    const row = await run({ op: 'read' })
    await site.locator('span').evaluate((node) => { node.textContent = 'Row B' })
    const click = (view: View) => run({ op: 'click', snapshot: view.snapshot, target: 0 })
    await expect(click(row)).rejects.toThrow('changed')
    await site.locator('body').evaluate((node) => { node.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0">Modal</div>') })
    await expect(click(await run({ op: 'read' }))).rejects.toThrow('covered')
    expect(await site.title()).not.toBe('wrong')
    await site.setContent('<button style="animation:move 1s infinite">Moving</button>'
      + '<style>@keyframes move {to {transform:translateX(40px)}}</style>')
    await expect(click(await run({ op: 'read' }))).rejects.toThrow('changed')
    await site.setContent('<textarea aria-label="Notes">private text</textarea><select aria-label="Route"><option>Park</option><option>Hill</option></select>'
      + '<input type="checkbox" aria-label="Remember"><input type="radio" aria-label="Later"><div id="widget"></div>'
      + '<iframe srcdoc="<button>Embedded</button>"></iframe><div data-private><div id="hidden"></div></div>')
    await site.evaluate(() => {
      for (const name of ['widget', 'hidden']) {
        document.getElementById(name)!.attachShadow({ mode: 'open' }).innerHTML = '<button>' + name + '</button>'
      }
    })
    const form = await run({ op: 'read' })
    expect(form.targets.map(entry => entry.label)).toEqual(['Notes', 'Route', 'Remember', 'Later', 'widget', 'Embedded'])
    expect(JSON.stringify(form)).not.toMatch(/private text|hidden/u)
    const fields = ['Draft', 'Hill', true, true].map((value, target) => ({ target, value }))
    const edited = await run({ op: 'fillForm', snapshot: form.snapshot, fields })
    expect(edited).toMatchObject({ done: true, completed: 4 })
    expect(edited.observation?.snapshot).toBeTypeOf('string')
    expect(await site.evaluate(() => [document.querySelector('textarea')!.value, document.querySelector('select')!.value,
      ...Array.from(document.querySelectorAll('input'), input => input.checked)])).toEqual(['Draft', 'Hill', true, true])
    await site.setContent('<input aria-label="First"><button>Changed</button>'
      + '<input aria-label="Second">')
    await site.locator('input').first().evaluate((el) => {
      el.oninput = () => { document.querySelectorAll('input')[1]!.setAttribute('aria-label', 'Changed') }
    })
    const edit = await run({ op: 'read' })
    const partial = await run({ op: 'fillForm', snapshot: edit.snapshot,
      fields: [{ target: 0, value: 'A' }, { target: 2, value: 'B' }] })
    expect(partial).toMatchObject({ done: false, completed: 1, stoppedAt: 2, reason: 'target_changed' })
    expect(await site.locator('input').last().inputValue()).toBe('')
    await site.setContent('<button onclick="this.textContent=\'Saved\'">Save</button>')
    const save = await run({ op: 'read' })
    const saved = await run({ op: 'click', snapshot: save.snapshot, target: 0, expect: 'Saved' })
    expect(saved).toMatchObject({ dispatched: true, verification: 'matched', observation: { content: 'Saved\n' } })
    const earlier = await run({ op: 'read' })
    expect(await run({ op: 'click', snapshot: earlier.snapshot, target: 0, expect: 'Saved' }))
      .toMatchObject({ verification: 'already_present' })
    await site.setContent('<button>Save</button><span></span>')
    const stale = await run({ op: 'read' })
    await site.locator('span').evaluate((el) => { el.textContent = 'Saved' })
    expect(await run({ op: 'click', snapshot: stale.snapshot, target: 0, expect: 'Saved' }))
      .toMatchObject({ verification: 'already_present' })
    const held = await run({ op: 'read' })
    expect(await run({ op: 'click', snapshot: held.snapshot, target: 0, expect: 'Missing', timeoutMs: 50 }))
      .toMatchObject({ dispatched: true, verification: 'timeout' })
    await site.setContent('<input aria-label="City"><input aria-label="Country" onchange="document.querySelector(\'input\').value=\'\'">')
    const reset = await run({ op: 'read' })
    expect(await run({ op: 'fillForm', snapshot: reset.snapshot,
      fields: [{ target: 0, value: 'York' }, { target: 1, value: 'UK' }] }))
      .toMatchObject({ done: false, completed: 0, stoppedAt: 2, verification: 'incomplete' })
    await run({ op: 'release' })
    expect(await site.evaluate(() => document.visibilityState)).toBe('hidden')
    expect(await worker.evaluate('chrome.tabs.get(' + String(id) + ').then(tab => tab.active)')).toBe(false)
    await connection.close()
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill()
    await closed
  }
})
