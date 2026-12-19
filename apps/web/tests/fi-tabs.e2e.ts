// Exercise the packaged extension in a temporary Chromium profile without access to personal tabs.
import { createHmac, randomBytes } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page, type Worker } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'

const extension = fileURLToPath(new URL('../../desktop/resources/fi-tabs', import.meta.url))

async function activePanelUrl(worker: Worker) {
  const id = await worker.evaluate<number>('chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.id)')
  return new URL('popup.html?tabId=' + String(id), worker.url())
}

it('opens fi independently per tab and retains the panel across same-tab navigation', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-toolbar-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: ['--enable-unsafe-extension-debugging', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    expect(await worker.evaluate('chrome.runtime.getManifest()')).toMatchObject({
      commands: { _execute_action: { suggested_key: { default: 'Alt+Shift+F' } } },
    })
    const panel = await context.newPage()
    await panel.setViewportSize({ width: 320, height: 540 })
    await panel.goto((await activePanelUrl(worker)).href)
    await panel.locator('#pair').waitFor()
    expect(await panel.locator('#feed').evaluate(feed => feed.scrollHeight - feed.clientHeight)).toBe(0)
    expect(await panel.getByRole('link', { name: 'Get pairing code in fi Desktop' }).getAttribute('href')).toBe('dsh://connect-chrome')
    expect(await panel.locator('#pair').innerText()).toContain('Copy pairing code')
    await panel.locator('#pair summary').click()
    await panel.getByText(/choose Connect Chrome/u).waitFor()
    await panel.locator('#code').fill('mistyped')
    await panel.locator('#pair button').click()
    await panel.getByText(/Check your code/u).waitFor()
    expect(await panel.locator('#code').isEnabled()).toBe(true)
    await panel.close()
    const page = context.pages()[0]!
    await context.route('https://*.test/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Schedule</title>' }))
    await page.goto('https://fixture.test/')
    const read = () => worker.evaluate(`chrome.tabs.query({active: true, currentWindow: true}).then(([tab]) =>
      chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => document.title}).then(([row]) => row.result))`)
    expect(await read()).toBe('Schedule')
    const browser = await context.browser()!.newBrowserCDPSession()
    const open = async (target: Page) => {
      const tabs = await browser.send('Target.getTargets', { filter: [{ type: 'tab' }] })
      const tab = tabs.targetInfos.find(item => item.url === target.url())!
      await browser.send('Extensions.triggerAction', { id: new URL(worker.url()).host, targetId: tab.targetId })
    }
    const panels = () => worker.evaluate<string[]>(`chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']})
      .then(rows => rows.map(row => row.documentUrl).sort())`)
    const first = await activePanelUrl(worker)
    await open(page)
    await expect.poll(panels).toEqual([first.href])
    expect(await read()).toBe('Schedule')
    await page.goto('https://other.test/')
    expect(await read()).toBe('Schedule')
    const other = await context.newPage()
    await other.goto(page.url())
    const second = await activePanelUrl(worker)
    expect(first.href).not.toBe(second.href)
    const secondId = Number(second.searchParams.get('tabId'))
    expect(await worker.evaluate(`chrome.sidePanel.getOptions({tabId:${secondId}})`)).not.toHaveProperty('enabled', true)
    await page.bringToFront()
    expect(await panels()).toEqual([first.href])
    await other.bringToFront()
    await other.goto('https://third.test/')
    await open(other)
    await expect.poll(panels).toEqual([first.href, second.href].sort())
    await other.close()
    await expect.poll(panels).toEqual([first.href])
    const origins = await worker.evaluate<string[]>('chrome.permissions.getAll().then(result => result.origins)')
    expect(origins.sort()).toEqual(['http://*/*', 'https://*/*'])
  } finally { await context.close() }
})

it('reconnects with the derived key after a socket loss and a Chrome restart until disconnected', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-reconnect-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const code = randomBytes(32).toString('hex')
  let key = code
  let connections = 0
  let drop: () => Promise<void> = async () => { throw Error('No connection') }
  for (const phase of ['pair', 'restart', 'disconnected']) {
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: true,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    })
    try {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
      const panel = context.pages()[0]!
      panel.setDefaultTimeout(5000)
      const url = await activePanelUrl(worker)
      await panel.routeWebSocket('**/fi-chrome-v1', (socket) => {
        const challenge = randomBytes(32).toString('hex')
        const origin = 'chrome-extension://' + url.host
        const proof = (label: string) => createHmac('sha256', key).update(label).digest('hex')
        socket.onMessage((message) => {
          if (message === proof(`panel:${origin}:${challenge}`)) {
            const first = key === code
            socket.send(JSON.stringify({ type: 'ready', first, proof: proof(`desktop:${origin}:${challenge}`) }))
            if (first) key = proof(`session:${challenge}`)
            drop = () => socket.close()
            connections++
          } else if (String(message).includes('"list"')) {
            socket.send(JSON.stringify({ type: 'list', chats: [], workspaces: [{ id: 'ws', title: 'Workspace' }] }))
          }
        })
        socket.send(JSON.stringify({ type: 'challenge', challenge }))
      })
      await panel.goto(url.href)
      const workspace = panel.locator('#workspace option')
      if (phase === 'pair') {
        await panel.locator('#code').fill(`fi-12345-${code}`)
        await panel.locator('#pair button').click()
        await workspace.waitFor({ state: 'attached' })
        await panel.locator('#input').fill('Keep this draft')
        await drop()
        await expect.poll(() => connections).toBe(2)
        await workspace.waitFor({ state: 'attached' })
        expect(await panel.locator('#input').inputValue()).toBe('Keep this draft')
      } else if (phase === 'restart') {
        await workspace.waitFor({ state: 'attached' })
        expect(connections).toBe(3)
        await panel.locator('#menu').click()
        await panel.locator('#connection').click()
        await panel.getByText('Chrome disconnected.', { exact: true }).waitFor()
        await expect.poll(() => panel.evaluate<boolean>(`new Promise(resolve => {
          const open = indexedDB.open('fi-pairing')
          open.onsuccess = () => {
            const db = open.result
            const read = db.transaction('desktop').objectStore('desktop').count()
            db.close()
            read.onsuccess = () => resolve(read.result === 0)
          }
        })`)).toBe(true)
      } else {
        await panel.locator('#pair').waitFor()
        expect(connections).toBe(3)
      }
    } finally { await context.close() }
  }
})

type ChromeAsk = { choice?: { provider: string; model: string }; op: string; text: string; requestId: string; id?: string }

async function pairPanel(panel: Page, url: URL,
  reply: (request: ChromeAsk, send: (event: object) => void) => void, openingSnapshot = false) {
  const key = randomBytes(32).toString('hex')
  const challenge = randomBytes(32).toString('hex')
  const proof = (side: string) => createHmac('sha256', key).update(`${side}:chrome-extension://${url.host}:${challenge}`).digest('hex')
  const prompts: string[] = []
  await panel.routeWebSocket('**/fi-chrome-v1', (socket) => {
    socket.onMessage((message) => {
      if (message === proof('panel')) {
        socket.send(JSON.stringify({ type: 'ready', models: true, proof: proof('desktop') }))
        return
      }
      const request = JSON.parse(String(message)) as ChromeAsk
      if (request.op === 'models') socket.send(JSON.stringify({
        type: 'models', default: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
        groups: [{ id: 'deepseek-official', name: 'DeepSeek', models: [
          { id: 'deepseek-v4-pro', name: 'Pro' }, { id: 'deepseek-v4-flash', name: 'Flash' },
        ] }, { id: 'another', name: 'Another provider', models: [{ id: 'flash', name: 'Flash' }] }],
      }))
      if (request.op === 'list') socket.send(JSON.stringify({
        type: 'list', chats: [], workspaces: [{ id: 'workspace', title: 'Workspace' }],
      }))
      if (request.op === 'temporary') {
        socket.send(JSON.stringify({ type: 'temporaryDelta', text: request.choice?.provider ?? 'default' }))
        socket.send(JSON.stringify({ type: 'temporaryEnd' }))
      }
      if (request.op === 'ask') {
        if (request.choice?.provider === 'another') {
          socket.send(JSON.stringify({ type: 'modelFailed' }))
          return
        }
        prompts.push(request.text)
        if (!request.id) socket.send(JSON.stringify({ type: 'created', id: 'chat', title: 'Store', workspace: 'workspace' }))
        socket.send(JSON.stringify({ type: 'accepted', id: 'chat', requestId: request.requestId }))
        const message = { user: true, text: request.text, requestId: request.requestId }
        if (openingSnapshot && !request.id) {
          socket.send(JSON.stringify({ type: 'history', id: 'chat', running: true, messages: [message] }))
        } else {
          socket.send(JSON.stringify({ type: 'status', id: 'chat', running: true }))
          socket.send(JSON.stringify({ type: 'message', id: 'chat', message }))
        }
        reply(request, (event) => { socket.send(JSON.stringify({ id: 'chat', ...event })) })
      }
    })
    socket.send(JSON.stringify({ type: 'challenge', challenge }))
  })
  await panel.goto(url.href)
  await panel.locator('#code').fill(`fi-12345-${key}`)
  await panel.locator('#pair button').click()
  await panel.locator('#workspace option').waitFor({ state: 'attached' })
  return prompts
}

it('keeps the reading position across stream updates, final replies and earlier history', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-reading-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, viewport: { width: 320, height: 540 }, colorScheme: 'dark',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const panel = context.pages()[0]!
    panel.setDefaultTimeout(5000)
    const started = Promise.withResolvers<(event: object) => void>()
    await pairPanel(panel, await activePanelUrl(worker), (_, send) => { started.resolve(send) })
    const input = panel.locator('#input')
    const height = () => input.evaluate(el => el.clientHeight)
    const initial = await height()
    await input.fill('A long question\n'.repeat(30))
    expect(await height()).toBeGreaterThan(initial)
    expect(await height()).toBeLessThan(120)
    await input.fill('Summarize the report')
    expect(await height()).toBe(initial)
    await panel.locator('#send').click()
    const send = await started.promise
    const start = 'Page 1\n' + 'Section\n'.repeat(40)
    send({ type: 'delta', text: start })
    const draft = panel.locator('#draft')
    await expect.poll(() => draft.textContent()).toBe(start)
    const first = await draft.evaluateHandle(el => el.firstChild)
    const feed = panel.locator('#feed')
    await feed.evaluate((el) => { el.scrollTop = 64 })
    const jump = panel.getByRole('button', { name: 'Jump to latest message' })
    await jump.waitFor()
    send({ type: 'delta', text: 'Page 2\n``' })
    await expect.poll(() => draft.textContent()).toBe(start + 'Page 2\n')
    expect(await draft.evaluate((el, node) => node === el.firstChild, first)).toBe(true)
    send({ type: 'delta', text: '`fi-action\n{"key":"hidden"}\n```' })
    send({ type: 'title', title: 'Report' })
    await panel.locator('#title').getByText('Report').waitFor()
    await panel.evaluate(() => new Promise(requestAnimationFrame))
    expect(await draft.textContent()).toBe(start + 'Page 2\n')
    send({ type: 'message', message: { text: start + 'Page 2' } })
    send({ type: 'status', running: false, reason: 'completed' })
    await panel.getByRole('button', { name: 'Copy reply' }).waitFor()
    expect(await feed.evaluate(el => el.scrollTop)).toBe(64)
    await jump.click()
    expect(await feed.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
    await panel.locator('#model:enabled').click()
    await panel.locator('#modelSearch').press('ArrowDown')
    await panel.keyboard.press('ArrowDown')
    const choice = panel.locator('#modelOptions button[title$="-flash"]')
    const focused = await choice.elementHandle()
    send({ type: 'title', title: 'Updated report' })
    await panel.locator('#title').getByText('Updated report').waitFor()
    expect(await choice.evaluate((button, previous) => button === previous && button === document.activeElement, focused)).toBe(true)
    await panel.keyboard.press('Enter')
    expect(await panel.locator('#modelName').innerText()).toBe('Flash')
    expect(await panel.locator('#modelOptions button').count()).toBe(0)
    send({ type: 'history', running: false, more: true, messages: [{ text: 'Anchor' }, { text: start }] })
    const anchor = panel.getByText('Anchor', { exact: true })
    await anchor.waitFor()
    await feed.evaluate((el) => { el.scrollTop = 64 })
    const position = () => anchor.evaluate(el => el.getBoundingClientRect().top)
    const before = await position()
    send({ type: 'older', more: false, messages: [{ text: 'Previous\n' + start }] })
    await panel.getByText('Previous', { exact: false }).waitFor()
    expect(Math.abs(await position() - before)).toBeLessThan(2)
    await input.fill('Keep this question')
    send({ type: 'unavailable' })
    await panel.getByText(/This chat is unavailable/u).waitFor()
    expect(await panel.locator('#send').isDisabled()).toBe(true)
    expect(await input.inputValue()).toBe('Keep this question')
    await panel.locator('#new').click()
    send({ type: 'list', chats: [], workspaces: [] })
    await panel.getByText(/Open a workspace/u).waitFor()
    await input.fill('New question')
    expect(await panel.locator('#send').isDisabled()).toBe(true)
    send({ type: 'list', chats: [], workspaces: [{ id: 'workspace', title: 'Workspace' }] })
    await panel.locator('#noWorkspace').waitFor({ state: 'hidden' })
    expect(await panel.locator('#send').isEnabled()).toBe(true)
    expect(await panel.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  } finally { await context.close() }
})

it('routes requests for existing tabs to Desktop without reading or attaching the unrelated active page', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-existing-tab-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, viewport: { width: 340, height: 650 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const store = context.pages()[0]!
    await context.route('https://*.test/**', route => route.fulfill({
      contentType: 'text/html', body: route.request().url().includes('store.test')
        ? '<title>Store</title>Console in stock'
        : '<title>Schedule</title>Private appointment<button onclick="this.textContent=\'Done\'">Update</button>',
    }))
    await store.goto('https://store.test/')
    const schedule = await context.newPage()
    await schedule.goto('https://schedule.test/')
    const url = await activePanelUrl(worker)
    const panel = await context.newPage()
    panel.setDefaultTimeout(5000)
    let actions = 0
    const prompts = await pairPanel(panel, url, (request, send) => {
      if (request.text.includes('"label":"Done"')) {
        send({ type: 'message', message: { user: false, text: 'The button now says Done.' } })
      } else if (request.text.includes('[fi · Chrome page]')) {
        const action = { op: 'click', key: request.requestId, target: 0 }
        const text = 'Update\n```fi-action\n' + JSON.stringify(action) + '\n```'
        send({ type: 'message', fullAccess: ++actions === 2, message: { user: false, text } })
      }
      send({ type: 'status', running: false, reason: 'completed' })
    })
    await schedule.bringToFront()
    await panel.getByText('Schedule', { exact: true }).waitFor()
    const input = panel.locator('#input')
    const press = (selector: string) => panel.locator(selector).evaluate((element) => { (element as HTMLElement).click() })
    for (const text of ['Search my open tabs', 'Open the calendar in Chrome', '检查我的商店标签页']) {
      await input.fill(text)
      expect(await panel.locator('#chip').isVisible()).toBe(false)
    }
    for (const text of ['Summarize the current tab', 'No tools. Explain my Chrome tabs', 'Explain the tab key',
      'Sign me up in Chrome', 'Create an account using my browser', 'Use the browser-use agent on this page']) {
      await input.fill(text)
      expect(await panel.locator('#chip').isVisible()).toBe(true)
    }
    const question = 'check my amazon tab for any ps5 stock'
    await input.fill(question)
    expect(await panel.locator('#privacy').innerText()).toContain('Computer Use')
    expect(await panel.locator('#chip').isVisible()).toBe(false)
    await press('#send')
    await expect.poll(() => prompts.length).toBe(1)
    expect(prompts[0]).toContain(question)
    expect(prompts[0]).toContain('tools.cua')
    expect(prompts[0]).not.toMatch(/Chrome page|Schedule|Private appointment|schedule.test/u)
    await panel.getByText('Computer Use', { exact: true }).waitFor()
    expect(await panel.locator('#messages').innerText()).not.toContain('tools.cua')
    await press('#remove')
    await input.fill('Check the Store tab')
    await press('#send')
    await expect.poll(() => prompts.length).toBe(2)
    expect(prompts[1]).toContain('tools.cua')
    await panel.locator('#attach').waitFor()
    await press('#attach')
    await input.fill('Click Update on this tab')
    await press('#send')
    await panel.locator('#approve').waitFor()
    expect(prompts[2]).toContain('Private appointment')
    expect(await schedule.locator('button').textContent()).toBe('Update')
    await press('#decline')
    await input.fill('Click Update on this tab')
    await press('#send')
    await schedule.getByRole('button', { name: 'Done' }).waitFor()
    expect(await panel.locator('#review').isVisible()).toBe(false)
    await panel.getByText('The button now says Done.').waitFor()
    expect(prompts).toHaveLength(5)
    expect(await schedule.evaluate(() => document.visibilityState)).toBe('visible')
    // Another panel can revoke the attachment while this one is still open.
    await worker.evaluate("chrome.storage.session.set({'detached-chat':true,'detached-other':true})")
    await panel.locator('#attach').waitFor()
    await press('#attach')
    await expect.poll(() => worker.evaluate("chrome.storage.session.get(['detached-chat','detached-other'])"))
      .toEqual({ 'detached-other': true })
    const key = 'chat-tab-' + url.searchParams.get('tabId')!
    const selection = () => worker.evaluate(`chrome.storage.session.get('${key}')`)
    await expect.poll(selection).toEqual({ [key]: 'chat' })
    await store.bringToFront()
    await panel.locator('#chip').waitFor({ state: 'hidden' })
    await input.fill('Stay on Schedule')
    expect(await panel.locator('#send').isDisabled()).toBe(true)
    expect(await panel.locator('#pageTitle').textContent()).toBe('')
    await schedule.bringToFront()
    await panel.getByText('Schedule', { exact: true }).waitFor()
    expect(await input.inputValue()).toBe('Stay on Schedule')
    await schedule.close()
    await expect.poll(selection).toEqual({})
  } finally { await context.close() }
})

it('continues a signup in the paired tab across navigation, form edits and a private step', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-signup-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, viewport: { width: 340, height: 650 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const site = context.pages()[0]!
    site.setDefaultTimeout(5000)
    await context.route('https://*.test/**', route => route.fulfill({
      contentType: 'text/html', body: route.request().url().endsWith('/') ?
        '<title>Sample</title><a href="/register?token=hidden-token">Sign up</a>' :
        '<title>Register</title><label>Email<input type="email" oninput="document.querySelector(\'button\').disabled = !this.validity.valid"></label>'
        + '<button disabled onclick="document.body.innerHTML = document.querySelector(\'template\').innerHTML"><span aria-hidden="true">hidden-icon</span>Continue<span data-private>private-label</span></button>'
        + '<template><p>Choose a password</p><input type="password" value="hidden-password"><input autocomplete="one-time-code" placeholder="Code">'
        + '<input aria-label="Phone" type="tel" placeholder="Verification code"><input type="submit" value="Create account" onclick="document.body.innerText = \'Welcome!\'"></template>',
    }))
    await site.goto('https://sample.test/')
    const url = await activePanelUrl(worker)
    const panel = await context.newPage()
    panel.setDefaultTimeout(5000)
    const fixture = new URL('../../../snapshots/session/chrome-signup/session.v4.jsonl', import.meta.url)
    const records = (await readFile(fixture, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as {
      type: string
      data: { content: [{ text: string }]; message: { content: [{ text: string }] }; header: { config: ChromeAsk['choice'] } }
    })
    const selected = records.find(row => row.type === 'request/header')!.data.header.config
    const choices: ChromeAsk['choice'][] = []
    const initial = records.find(row => row.type === 'user/message')!.data.content[0].text
    const answer = records.find(row => row.type === 'assistant/message')!.data.message.content[0].text
    const fixtureKey = /"key":"([a-f0-9-]+)"/u.exec(initial)![1]!
    const keys = new Set<string>()
    const steps = [
      answer,
      { op: 'fill', target: 0, value: 'user@example.test' },
      { op: 'click', target: 1 },
      'Enter your password directly on the site.',
      { op: 'click', target: 0 },
      'The site says Welcome!',
    ]
    const prompts = await pairPanel(panel, url, (request, send) => {
      choices.push(request.choice)
      keys.add(request.requestId)
      const step = steps.shift()!
      const text = typeof step === 'string' ? step.replace(fixtureKey, request.requestId)
        : 'Next step\n```fi-action\n' + JSON.stringify({ key: request.requestId, ...step }) + '\n```'
      send({ type: 'message', fullAccess: keys.size !== 2, message: { user: false, text } })
      send({ type: 'status', running: false, reason: 'completed' })
    }, true)
    await site.bringToFront()
    await panel.getByText('Sample', { exact: true }).waitFor()
    const input = panel.locator('#input')
    const press = (selector: string) => panel.locator(selector).evaluate((element) => { (element as HTMLElement).click() })
    const registration = 'Sign me up for this website using user@example.test'
    await input.fill(registration)
    await panel.getByRole('button', { name: 'Model Pro' }).waitFor()
    await press('#model')
    const search = panel.getByRole('searchbox', { name: 'Search models or providers' })
    await search.fill('another')
    await press('#modelOptions button')
    await press('#send')
    await panel.getByText(/That model is unavailable/u).waitFor()
    expect(await input.inputValue()).toBe(registration)
    expect(prompts).toHaveLength(0)
    await press('#model')
    await search.fill('deepseek')
    expect(await panel.locator('#models').ariaSnapshot()).toMatchInlineSnapshot(`
      "- dialog "Choose model":
        - searchbox "Search models or providers": deepseek
        - button "Refresh"
        - paragraph: DeepSeek
        - button "Pro"
        - button "Flash"
        - text: Send a message to use this model for this chat and as the default for new desktop chats."
    `)
    await search.press('ArrowDown')
    await panel.keyboard.press('ArrowDown')
    await panel.keyboard.press('Enter')
    expect(await panel.locator('#modelName').innerText()).toBe('Flash')
    expect(await panel.locator('#privacy').innerText()).toContain('Browser Use')
    await press('#send')
    await site.getByLabel('Email').waitFor()
    await expect.poll(() => prompts.length).toBe(2)
    await panel.locator('#approve').waitFor()
    expect(await site.getByLabel('Email').inputValue()).toBe('')
    await input.fill('Keep my draft')
    await press('#approve')
    await site.getByText('Choose a password').waitFor()
    await panel.getByText('Enter your password directly on the site.').waitFor()
    const firstReply = panel.locator('#messages article:not(.user)').first()
    expect(await firstReply.ariaSnapshot()).toMatchInlineSnapshot(`
      "- article:
        - text: I’ll open the signup form.
        - button "Copy reply""
    `)
    await panel.evaluate(`Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async value => { window.copied = value } },
    })`)
    await firstReply.getByRole('button', { name: 'Copy reply' }).evaluate((button) => { (button as HTMLButtonElement).click() })
    await expect.poll(() => panel.evaluate('window.copied')).toBe('I’ll open the signup form.')
    expect(prompts[0]).toBe(initial.replace(fixtureKey, [...keys][0]!))
    expect(choices).toEqual([selected, undefined, undefined, undefined])
    expect(keys.size).toBe(4)
    expect(prompts).toHaveLength(4)
    expect(prompts[1]).toContain('https://sample.test/register')
    expect(prompts[2]).toContain('"filled":true')
    expect(prompts[2]).toContain('Continue')
    expect(prompts[3]).toContain('Choose a password')
    expect(prompts.slice(1).join('')).not.toMatch(/hidden-token|hidden-password|hidden-icon|private-label|user@example.test|"label":"Code"|tools.cua/u)
    expect(await panel.locator('#messages').innerText()).not.toContain('fi-action')
    expect(await input.inputValue()).toBe('Keep my draft')
    expect(prompts[3]).toContain('"label":"Create account"')
    expect(prompts[3]).not.toMatch(/Verification code|"label":"Phone"/u)
    expect(prompts[2]).toContain('"contentUnchanged":true')
    expect(prompts[3]).not.toContain('contentUnchanged')
    await site.locator('input[type=password]').fill('test-only-secret')
    await press('#model')
    await panel.locator('#modelOptions button[title$="-pro"]').waitFor()
    await press('#modelOptions button[title$="-pro"]')
    await input.fill('Continue')
    await press('#send')
    await site.getByText('Welcome!', { exact: true }).waitFor()
    await panel.getByText('The site says Welcome!').waitFor()
    expect(choices[4]).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
    expect(choices[5]).toBeUndefined()
    expect(prompts[5]).toContain('Welcome!')
    expect(prompts.join('')).not.toContain('test-only-secret')

    await site.evaluate(() => {
      document.body.replaceChildren()
      for (let i = 0; i < 100; i++) {
        const button = document.createElement('button')
        button.style.cssText = 'display:block;height:50px'
        button.textContent = `Item ${i}`
        document.body.append(button)
      }
      window.scrollTo(0, document.body.scrollHeight)
    })
    const controls = await panel.evaluate<string[]>(`import('./page.js').then(async ({ readPage }) => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      const page = await readPage(tab, 'scrolled')
      return page.data.targets.map(target => target.label)
    })`)
    expect(controls).toContain('Item 99')
    expect(controls).not.toContain('Item 0')
    await panel.locator('#mode').selectOption('temporary')
    await press('#model')
    await search.fill('another')
    await press('#modelOptions button')
    await input.fill('Summarize the page')
    await press('#send')
    await panel.locator('#messages').getByText('another', { exact: true }).waitFor()
    expect(await panel.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  } finally { await context.close() }
})

it('stops paired actions on cancellation, repeated clicks, failed turns and origin changes', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-browser-stop-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const site = context.pages()[0]!
    await context.route('https://*.test/**', route => route.fulfill({
      contentType: 'text/html', body: route.request().url().includes('other.test')
        ? '<title>Other</title>Private destination'
        : '<title>Sample</title><button onclick="this.dataset.count = Number(this.dataset.count || 0) + 1">Register</button>'
          + '<a href="https://other.test/">Next site</a>',
    }))
    await site.goto('https://sample.test/')
    const url = await activePanelUrl(worker)
    const panel = await context.newPage()
    panel.setDefaultTimeout(5000)
    const prompts = await pairPanel(panel, url, (request, send) => {
      const action = { op: 'click', key: request.requestId, target: request.text.startsWith('Next site') ? 1 : 0 }
      const block = 'Register\n```fi-action\n' + JSON.stringify(action) + '\n```'
      const text = request.text.startsWith('Clipped') ? block.padStart(64_000) : block
      send({ type: 'message', fullAccess: true, message: { user: false, text } })
      send({ type: 'status', running: false, reason: request.text.startsWith('Failed') ? 'error' : 'completed' })
    })
    await site.bringToFront()
    await panel.getByText('Sample', { exact: true }).waitFor()
    const press = (selector: string) => panel.locator(selector).evaluate((element) => { (element as HTMLElement).click() })
    const ask = async (text: string) => {
      await panel.locator('#input').fill(text)
      await press('#send')
    }
    const clicks = () => site.locator('button').getAttribute('data-count')
    await ask('Failed turn')
    await panel.getByText(/Couldn’t complete this request/u).waitFor()
    expect(await clicks()).toBeNull()
    await ask('Register and stop')
    await panel.getByText('Checking the page…').waitFor()
    await expect.poll(clicks).toBe('1')
    await press('#stop')
    await panel.locator('#stop').waitFor({ state: 'hidden' })
    await ask('Register')
    await panel.getByText(/stopped before repeating/u).waitFor()
    expect(await clicks()).toBe('2')
    expect(prompts).toHaveLength(4)
    await ask('Register again')
    await expect.poll(clicks).toBe('3')
    await panel.bringToFront()
    await panel.getByText(/Browser task paused/u).waitFor()
    await site.bringToFront()
    await panel.getByText('Sample', { exact: true }).waitFor()
    await ask('Clipped reply')
    await panel.getByText(/Couldn’t verify the proposed action/u).waitFor()
    expect(await clicks()).toBe('3')
    await ask('No tools, just explain how to register')
    await panel.getByText(/Couldn’t verify the proposed action/u).waitFor()
    expect(prompts.at(-1)).toContain('Do not use tools or propose an action')
    expect(await clicks()).toBe('3')
    await ask('Next site')
    await panel.getByText('Other', { exact: true }).waitFor()
    await panel.getByText(/Browser task paused/u).waitFor()
    expect(prompts).toHaveLength(8)
    expect(prompts.join('')).not.toContain('Private destination')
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
    expect(await worker.evaluate(`enqueue('status', ${initial.id})`)).toMatchObject({ id: initial.id, action: 'blocked' })
    await expect(worker.evaluate("enqueue('next')")).rejects.toThrow()
    await worker.evaluate("enqueue('new')")
    expect(await worker.evaluate(`chrome.tabGroups.query({windowId: ${other.id}, title: 'fi'})`)).toHaveLength(1)
    expect(await count()).toBe(2)
    await worker.evaluate(`chrome.windows.remove(${other.id})`)
    await first.bringToFront()

    const popup = await context.newPage()
    await popup.goto((await activePanelUrl(worker)).href)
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
  expect(manifest).not.toHaveProperty('optional_host_permissions')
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
      body: '<title>Travel plans</title><h1>Monday flight</h1><form action="/one"><button type="button" onclick="this.textContent=\'Confirmed\'">Confirm</button>'
        + '<input type="password" value="private-value"><span hidden>hidden-phrase</span><input placeholder="City" id="city"></form>'
        + '<label for="city" data-private>private-label</label><a href="/x"><span data-private>private-link</span></a>',
    }))
    await target.goto('https://fixture.test/page?token=private-query')
    const url = await activePanelUrl(worker)
    const panel = await context.newPage()
    panel.setDefaultTimeout(5000)
    // Substitute the Chrome model in this isolated extension document only. No downloadable model or API key is needed.
    await panel.addInitScript(() => {
      Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: {
        availability: () => Promise.resolve('available'),
        create: () => Promise.resolve({
          destroy() {},
          async prompt(text: string, { responseConstraint }: {
            responseConstraint: { required: string[]; properties: { op: { enum: string[] } } }
          }) {
            const choices = responseConstraint.properties.op.enum
            if (responseConstraint.required.join() !== 'op,answer,value'
              || choices.join() !== 'answer,scroll:up,scroll:down,click:0,focus:0,fill:1,focus:1') throw new Error('Unconstrained action')
            if (/hidden-phrase|private-value|private-query|private-label|private-link|"key":/u.test(text)) throw new Error('Unexpected context')
            if (!text.includes('H1: Monday flight')) throw new Error('Missing page text')
            if (text.endsWith('When?')) return JSON.stringify({ op: 'answer', answer: 'Monday.', value: '' })
            if (text.endsWith('Only a proposal')) return JSON.stringify({ op: 'focus:1', value: '', answer: '' })
            if (text.endsWith('Scroll down')) return JSON.stringify({ op: 'scroll:down', value: '', answer: '' })
            if (text.endsWith('Empty fill')) return JSON.stringify({ op: 'fill:1', value: '', answer: '' })
            const action = text.endsWith('Enter city') ? { op: 'fill:1', value: 'Paris' } : { op: 'click:0', value: '' }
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
    await panel.goto(url.href)
    await target.bringToFront()
    const press = (selector: string) => panel.locator(selector).evaluate((element) => { (element as HTMLElement).click() })
    const ask = async (text: string) => {
      await panel.locator('#input').fill(text)
      await press('#send')
    }
    await panel.getByText('Travel plans').waitFor()
    const parser = await panel.evaluateHandle<(text: string, capture: object) => object | undefined>(
      "import('./page.js').then(module => module.proposal)",
    )
    const checkProposal = (body: string) => parser.evaluate((proposal, body) => {
      return proposal('Review\n```fi-action ' + body + '```', {
        key: 'current', data: { targets: [{ kind: 'click', label: 'Confirm' }, { kind: 'fill', label: 'City' }] },
      })
    }, body)
    expect(await checkProposal('{"key":"current","op":"fill","target":"1","value":"a`b"}'))
      .toMatchObject({ op: 'fill', target: 1, label: 'City', value: 'a`b' })
    expect(await checkProposal('{"key":"old","op":"click","target":0}')).toBeUndefined()
    expect(await checkProposal('{"key":"current","op":"click","target":999}')).toBeUndefined()
    expect(await checkProposal('{"key":"current","op":"fill","target":0,"value":"Paris"}')).toBeUndefined()
    expect(await checkProposal('bad```\n```fi-action {"key":"current","op":"click","target":0}')).toBeUndefined()
    await ask('When?')
    await panel.getByText('Monday.', { exact: true }).waitFor()
    expect(await panel.locator('#approve').isVisible()).toBe(false)
    await ask('Scroll down')
    await panel.getByText(/Scroll “down”/u).waitFor()
    await press('#decline')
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
    await ask('Empty fill')
    await panel.getByText(/Couldn’t verify the proposed action/u).waitFor()
    expect(await panel.locator('#approve').isVisible()).toBe(false)
    await ask('Confirm')
    await panel.locator('#approve').waitFor()
    await target.locator('button').evaluate((el) => { el.replaceWith(el.cloneNode(true)) })
    await press('#approve')
    await panel.getByText(/page changed/u).waitFor()
    expect(await target.locator('button').innerText()).toBe('Confirm')
    await ask('Confirm destination')
    await panel.locator('#approve').waitFor()
    await target.locator('form').evaluate((form) => { form.setAttribute('action', '/other') })
    await press('#approve')
    await panel.getByText(/page changed/u).waitFor()
    expect(await target.locator('button').innerText()).toBe('Confirm')
    await ask('Confirm again')
    await panel.locator('#approve').waitFor()
    await target.reload()
    await panel.locator('#review').waitFor({ state: 'hidden' })
    // Hold the capture response across a detach/reattach while the URL stays the same.
    await panel.evaluate(`{
      const execute = chrome.scripting.executeScript
      chrome.scripting.executeScript = async (...args) => {
        chrome.scripting.executeScript = execute
        const result = await execute(...args)
        await new Promise(resolve => window.releaseRead = resolve)
        return result
      }
    }`)
    await ask('Cancel this capture')
    await expect.poll(() => panel.evaluate('!!window.releaseRead')).toBe(true)
    await press('#remove')
    await press('#attach')
    await panel.evaluate('window.releaseRead()')
    await panel.getByText(/page changed/u).waitFor()
    expect(await panel.locator('#input').inputValue()).toBe('Cancel this capture')
    expect(await panel.locator('#messages').innerText()).not.toContain('Cancel this capture')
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
    await panel.getByText('Couldn’t read this tab.', { exact: false }).waitFor()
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
    await panel.goto((await activePanelUrl(worker)).href)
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
