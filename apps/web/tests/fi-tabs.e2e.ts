// Exercise the packaged extension in a temporary Chromium profile without access to personal tabs.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'

const extension = fileURLToPath(new URL('../../desktop/resources/fi-tabs', import.meta.url))

it('opens the side panel with access to just the clicked tab and no standing site grant', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-toolbar-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: ['--enable-unsafe-extension-debugging', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const page = context.pages()[0]!
    await context.route('https://*.test/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Schedule</title>' }))
    await page.goto('https://fixture.test/')
    const read = () => worker.evaluate(`chrome.tabs.query({active: true, currentWindow: true}).then(([tab]) =>
      chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => document.title}).then(([row]) => row.result))`)
    await expect(read()).rejects.toThrow()
    const browser = await context.browser()!.newBrowserCDPSession()
    const tabs = await browser.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const tab = tabs.targetInfos.find(item => item.url === page.url())!
    await browser.send('Extensions.triggerAction', { id: new URL(worker.url()).host, targetId: tab.targetId })
    await expect.poll(() => worker.evaluate('chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]}).then(rows=>rows.length)')).toBe(1)
    expect(await read()).toBe('Schedule')
    await page.goto('https://other.test/')
    await expect(read()).rejects.toThrow()
    expect(await worker.evaluate('chrome.permissions.getAll()')).toMatchObject({ origins: [] })
  } finally { await context.close() }
})

it('groups new fi tabs and only reassigns the selected, ungrouped tab on request', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-tabs-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const first = context.pages()[0]!
    const selected = () => worker.evaluate<{ id: number; action: string }>("enqueue('status')")
    const initial = await selected()
    expect(initial).toMatchObject({ action: 'assign', hasGroup: false })
    await expect(worker.evaluate("enqueue('next')")).rejects.toThrow()
    await worker.evaluate("Promise.all([enqueue('new'), enqueue('new')])")
    const groups = await worker.evaluate<Array<{ id: number }>>('chrome.tabGroups.query({})')
    expect(groups).toEqual([expect.objectContaining({ title: 'fi', color: 'blue' })])
    const groupId = groups[0]!.id
    const count = () => worker.evaluate<number>(`chrome.tabs.query({groupId: ${groupId}}).then(tabs => tabs.length)`)
    expect(await count()).toBe(2)
    await expect(worker.evaluate(`enqueue('assign', ${initial.id})`)).rejects.toThrow()
    await first.bringToFront()
    expect(await selected()).toMatchObject({ ...initial, hasGroup: true })
    const groupTabs = await worker.evaluate<number[]>(`chrome.tabs.query({groupId: ${groupId}})
      .then(tabs => tabs.sort((a,b) => a.index - b.index).map(tab => tab.id))`)
    for (const id of [...groupTabs, groupTabs[0]]) {
      await worker.evaluate("enqueue('next')")
      expect((await selected()).id).toBe(id)
    }
    await first.bringToFront()
    await worker.evaluate(`enqueue('assign', ${initial.id})`)
    expect((await selected()).action).toBe('release')
    await worker.evaluate(`enqueue('release', ${initial.id})`)
    expect(await selected()).toMatchObject({ ...initial, hasGroup: true })
    await worker.evaluate(`chrome.tabs.update(${initial.id}, {pinned:true})`)
    expect((await selected()).action).toBe('blocked')
    await expect(worker.evaluate(`enqueue('assign', ${initial.id})`)).rejects.toThrow()
    await worker.evaluate(`chrome.tabs.update(${initial.id}, {pinned:false})
      .then(() => chrome.tabs.group({tabIds: ${initial.id}}))
      .then(id => chrome.tabGroups.update(id, {title:'fi', color:'red'}))`)
    expect((await selected()).action).toBe('blocked')
    await expect(worker.evaluate(`enqueue('release', ${initial.id})`)).rejects.toThrow()

    const other = await worker.evaluate<{ id: number }>("chrome.windows.create({url: 'about:blank', focused: true})")
    await expect(worker.evaluate("enqueue('next')")).rejects.toThrow()
    await worker.evaluate("enqueue('new')")
    expect(await worker.evaluate(`chrome.tabGroups.query({windowId: ${other.id}, title: 'fi'})`)).toHaveLength(1)
    expect(await count()).toBe(2)
    await worker.evaluate(`chrome.windows.remove(${other.id})`)
    await first.bringToFront()

    const popup = await context.newPage()
    await popup.goto(new URL('popup.html', worker.url()).href)
    await popup.getByRole('button', { name: /Tab tools and connection/ }).click()
    await popup.getByRole('button', { name: /Next fi tab/ }).waitFor()
    await popup.getByRole('button', { name: /New fi tab/ }).click()
    await expect.poll(count).toBe(3)
    await expect.poll(async () => (await selected()).action).toBe('release')
    await worker.evaluate(`chrome.tabGroups.update(${groupId}, {title:'Personal'})`)
    await expect(worker.evaluate("enqueue('next')")).rejects.toThrow()
    await worker.evaluate("enqueue('new')")
    expect(await count()).toBe(3)
    expect(await worker.evaluate("chrome.tabGroups.query({title:'fi',color:'blue'})")).toHaveLength(1)
  } finally {
    await context.close()
  }
})
it('uses the current page in an independent panel, checks actions against the original document and honors removal', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-side-panel-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  // Grant only the fixture origin so an unattended test never needs to accept a native permission prompt.
  const copy = join(profile, 'fi-tabs')
  await cp(extension, copy, { recursive: true })
  const manifestPath = join(copy, 'manifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
  expect(manifest).not.toHaveProperty('host_permissions')
  await writeFile(manifestPath, JSON.stringify({ ...manifest, host_permissions: ['https://fixture.test/*'] }))
  const context = await chromium.launchPersistentContext(join(profile, 'data'), {
    channel: 'chromium', headless: true, viewport: { width: 340, height: 650 },
    args: [`--disable-extensions-except=${copy}`, `--load-extension=${copy}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const target = context.pages()[0]!
    await context.route('https://fixture.test/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<title>Travel plans</title><h1>Monday flight</h1><button onclick="this.textContent=\'Confirmed\'">Confirm</button>'
        + '<input type="password" value="private-value"><span hidden>hidden-phrase</span><input placeholder="City">',
    }))
    await target.goto('https://fixture.test/page?token=private-query')
    const panel = await context.newPage()
    panel.setDefaultTimeout(5000)
    // Substitute the Chrome model in this isolated extension document only. No downloadable model or API key is needed.
    await panel.addInitScript(() => {
      Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: {
        availability: () => Promise.resolve('available'),
        create: () => Promise.resolve({
          destroy() {},
          async prompt(text: string, { responseConstraint }: { responseConstraint: { required: string[] } }) {
            if (!responseConstraint.required.includes('op') || !responseConstraint.required.includes('answer')) throw new Error('Unconstrained action')
            if (/hidden-phrase|private-value|private-query|"key":/u.test(text)) throw new Error('Unexpected context')
            if (!text.includes('H1: Monday flight')) throw new Error('Missing page text')
            if (text.endsWith('When?')) return JSON.stringify({ op: 'answer', answer: 'Monday.', target: 0 })
            if (text.endsWith('Only a proposal')) return JSON.stringify({ op: 'click', target: 1, answer: '' })
            if (text.endsWith('Missing target')) return JSON.stringify({ op: 'click', target: 999, answer: '' })
            const action = text.endsWith('Enter city') ? { op: 'fill', target: 1, value: 'Paris' } : { op: 'click', target: 0 }
            return JSON.stringify({ ...action, answer: 'Proposing one action.' })
          },
          async *promptStreaming(text: string) {
            if (text.includes('What changed after the action?') && text.includes('Monday flight')) {
              yield 'Checked the current page.'
              return
            }
            yield text.includes('Monday flight') ? 'Unexpected content' : 'No page'
          },
        }),
      } })
    })
    await panel.goto(new URL('popup.html', worker.url()).href)
    await target.bringToFront()
    const press = (selector: string) => panel.locator(selector).evaluate((element) => { (element as HTMLElement).click() })
    const ask = async (text: string) => {
      await panel.locator('#input').fill(text)
      await press('#send')
    }
    await panel.getByText('Travel plans').waitFor()
    await ask('When?')
    await panel.getByText('Monday.', { exact: true }).waitFor()
    expect(await panel.locator('#approve').isVisible()).toBe(false)
    await ask('Enter city')
    await panel.locator('#approve').waitFor()
    expect(await panel.locator('#review').ariaSnapshot()).toMatchInlineSnapshot(`
      "- paragraph: Review the action on fixture.test Fill in “City” → Paris
      - button "Run on page"
      - button "Dismiss""
    `)
    expect(await panel.locator('#composer').ariaSnapshot()).toMatchInlineSnapshot(`
      "- text: Travel plans
      - button "Remove page from context": ×
      - textbox "Message fi"
      - combobox "Chat mode":
        - option "Connect Desktop"
        - option "On device · Chrome" [selected]
      - button "Send message" [disabled]: ↑"
    `)
    expect(await target.locator('[placeholder=City]').inputValue()).toBe('')
    await press('#approve')
    await expect.poll(() => target.locator('[placeholder=City]').inputValue()).toBe('Paris')
    await press('#check')
    await panel.getByText('Checked the current page.', { exact: true }).waitFor()
    expect(await panel.locator('#approve').isVisible()).toBe(false)
    await ask('Only a proposal')
    await panel.getByText(/Focus “City”/u).waitFor()
    await press('#approve')
    await expect.poll(() => target.evaluate(() => document.activeElement?.getAttribute('placeholder'))).toBe('City')
    expect(await target.locator('[placeholder=City]').inputValue()).toBe('Paris')
    await ask('Missing target')
    await panel.getByText(/Couldn’t verify the proposed action/u).waitFor()
    expect(await panel.locator('#approve').isVisible()).toBe(false)
    await ask('Confirm')
    await panel.locator('#approve').waitFor()
    await target.locator('button').evaluate((el) => { el.replaceWith(el.cloneNode(true)) })
    await press('#approve')
    await panel.getByText(/page changed/u).waitFor()
    expect(await target.locator('button').innerText()).toBe('Confirm')
    await ask('Confirm again')
    await panel.locator('#approve').waitFor()
    await target.reload()
    await panel.locator('#review').waitFor({ state: 'hidden' })
    await press('#remove')
    await ask('Answer without context')
    await panel.getByText('No page', { exact: true }).waitFor()
    expect(await panel.locator('#pageTitle').innerText()).toBe('')
    await press('#attach')
    await panel.getByText('Travel plans').waitFor()
    expect(await panel.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
    await context.route('https://another.test/**', route => route.fulfill({
      contentType: 'text/html', body: '<title>Unapproved site</title><p>Do not share</p>',
    }))
    await target.goto('https://another.test/')
    await panel.getByText('Unapproved site').waitFor()
    await ask('Should not send')
    await panel.locator('#allow').waitFor()
    expect(await panel.locator('#input').inputValue()).toBe('Should not send')
    expect(await panel.locator('#messages').innerText()).not.toContain('Should not send')
  } finally { await context.close() }
})

it('keeps the question editable when stopping Chrome model setup and reuses the ready session', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-on-device-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const panel = await context.newPage()
    panel.setDefaultTimeout(5000)
    await panel.addInitScript(() => {
      let attempts = 0
      Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: {
        availability: async () => 'downloadable',
        async create({ signal }: { signal: AbortSignal }) {
          if (++attempts === 1) {
            return new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => { reject(new Error('Setup stopped')) })
            })
          }
          return {
            destroy() {},
            async *promptStreaming(text: string, { signal }: { signal: AbortSignal }) {
              if (text.endsWith('interrupt')) {
                yield 'unfinished'
                await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
                yield 'late text'
                return
              }
              for (const char of `Session ${attempts} received ${text}`) yield char
              await new Promise(requestAnimationFrame)
              for (let i = 0; i < 256; i++) yield ' word'
            },
          }
        },
      } })
    })
    await panel.goto(new URL('popup.html', worker.url()).href)
    await panel.locator('#mode').selectOption('local')
    await panel.locator('#input').fill('hello')
    await panel.locator('#send').click()
    await panel.locator('#stop').click()
    await expect.poll(() => panel.locator('#send').isEnabled()).toBe(true)
    expect(await panel.locator('#input').inputValue()).toBe('hello')
    const draft = panel.locator('#draft')
    await draft.evaluate((element) => {
      let writes = 0
      new MutationObserver((records) => {
        writes += records.length
        element.setAttribute('data-writes', String(writes))
      }).observe(element, { childList: true })
    })
    await panel.locator('#send').click()
    await panel.getByText('Session 2 received hello' + ' word'.repeat(256), { exact: true }).waitFor()
    const writes = Number(await draft.getAttribute('data-writes'))
    expect(writes).toBeGreaterThan(0)
    expect(writes).toBeLessThanOrEqual(3)
    await panel.locator('#input').fill('interrupt')
    await panel.locator('#send').click()
    await panel.getByText('unfinished', { exact: true }).waitFor()
    await panel.locator('#stop').click()
    await panel.locator('#stop').waitFor({ state: 'hidden' })
    expect(await draft.textContent()).toBe('')
    expect(await panel.locator('#messages article:not(.user)').count()).toBe(1)
  } finally { await context.close() }
})
