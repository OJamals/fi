// Desktop restarts must not change the destination or model of an unsent question.
import { createHmac, randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type WebSocketRoute } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'

const extension = fileURLToPath(new URL('../../desktop/resources/fi-tabs', import.meta.url))

it.each(['new', 'existing', 'removed workspace', 'removed chat'])('safeguards a draft on reconnect: %s', async (kind) => {
  const existing = kind === 'existing' || kind === 'removed chat'
  const profile = await mkdtemp(join(tmpdir(), 'fi-reconnect-draft-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const panel = await context.newPage()
    panel.setDefaultTimeout(5000)
    const tabId = await worker.evaluate<number>('chrome.tabs.query({active:true, currentWindow:true}).then(([tab]) => tab.id)')
    const url = new URL('popup.html?tabId=' + String(tabId), worker.url())
    const initial = randomBytes(32).toString('hex')
    let key = initial
    const chat = { id: 'existing', title: 'Original chat', workspace: 'second', updated: Date.now(), running: false }
    const workspaces = [{ id: 'first', title: 'First workspace' }, { id: 'second', title: 'Second workspace' }]
    const choice = { provider: 'example', model: 'custom' }
    const asks: object[] = []
    let firstSocket: WebSocketRoute | undefined
    let release: (() => void) | undefined
    await panel.routeWebSocket('**/fi-chrome-v1', (socket) => {
      const first = key === initial
      if (first) firstSocket = socket
      const challenge = randomBytes(32).toString('hex')
      const proof = (label: string) => createHmac('sha256', key).update(label).digest('hex')
      const send = (data: object) => { socket.send(JSON.stringify(data)) }
      socket.onMessage((message) => {
        if (message === proof(`panel:chrome-extension://${url.host}:${challenge}`)) {
          send({ type: 'ready', first, models: true, proof: proof(`desktop:chrome-extension://${url.host}:${challenge}`) })
          if (first) key = proof(`session:${challenge}`)
          return
        }
        const request = JSON.parse(String(message)) as { op: string; id?: string }
        if (request.op === 'list') {
          const list = () => {
            send({ type: 'list', chats: !first && kind === 'removed chat' ? [] : [chat],
              workspaces: !first && kind === 'removed workspace' ? workspaces.slice(0, 1) : workspaces })
          }
          if (first) list()
          else release = list
        }
        if (request.op === 'models') send({
          type: 'models', default: { provider: 'example', model: 'default' },
          groups: [{ id: 'example', name: 'Example', models: [{ id: 'default', name: 'Default' }, { id: 'custom', name: 'Custom' }] }],
        })
        if (request.op === 'open') send({
          type: 'history', id: request.id, running: false, messages: [{ user: false, text: first ? 'Before' : 'After' }],
        })
        if (request.op === 'ask') asks.push(request)
      })
      send({ type: 'challenge', challenge })
    })
    if (existing) await worker.evaluate(`chrome.storage.session.set({'chat-tab-${tabId}':'existing'})`)
    await panel.goto(url.href)
    await panel.locator('#code').fill('fi-12345-' + initial)
    await panel.locator('#pair button').click()
    if (existing) await panel.getByText('Before', { exact: true }).waitFor()
    else await panel.locator('#workspace').selectOption('second')
    await panel.locator('#model').click()
    await panel.getByRole('button', { name: 'Custom' }).click()
    const input = panel.locator('#input')
    await input.fill('Draft text')
    if (kind === 'existing') {
      await panel.locator('#new').click()
      expect(await input.inputValue()).toBe('')
      await input.fill('A separate question')
      await panel.locator('#history').click()
      await panel.locator('#search').fill('second workspace')
      expect(await panel.locator('#chats button').innerText()).toContain('Draft')
      await panel.locator('#search').press('ArrowDown')
      expect(await panel.locator('#chats button').evaluate(button => button === document.activeElement)).toBe(true)
      await panel.keyboard.press('Enter')
      await panel.getByText('Before', { exact: true }).waitFor()
      expect(await input.inputValue()).toBe('Draft text')
      expect(await panel.locator('#modelName').textContent()).toBe('Custom')
      await panel.getByRole('button', { name: 'Resume draft' }).click()
      expect(await input.inputValue()).toBe('A separate question')
      await panel.locator('#history').click()
      await panel.locator('#search').press('Enter')
      await panel.getByText('Before', { exact: true }).waitFor()
    }
    await firstSocket!.close()
    await expect.poll(() => !!release, { timeout: 5000 }).toBe(true)
    await panel.locator('#pair').waitFor({ state: 'hidden' })
    expect(await panel.locator('#send').isDisabled()).toBe(true)
    await input.press('Enter')
    release!()
    if (kind === 'existing') await panel.getByText('After', { exact: true }).waitFor()
    else await panel.locator('#workspace option').first().waitFor({ state: 'attached' })
    expect(await input.inputValue()).toBe('Draft text')
    expect(asks).toHaveLength(0)
    if (kind.startsWith('removed')) {
      expect(await panel.locator('#workspace').inputValue()).toBe('')
      expect(await panel.locator('#send').isDisabled()).toBe(true)
      await panel.locator('#workspace').selectOption('first')
    }
    await panel.locator('#send').click()
    await expect.poll(() => asks).toMatchObject([{
      text: 'Draft text', choice, ...(kind === 'existing' ? { id: chat.id } : { workspace: kind === 'new' ? 'second' : 'first' }),
    }])
  } finally { await context.close() }
})
