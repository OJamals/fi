/** Run Desktop's real Chrome tool against a separate browser profile and a local fixture page. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { type ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { installChromeConnector } from '../../desktop-host/src/chrome-connector.ts'
import { publishChromeEndpoint } from '../../desktop-host/src/chrome-native.ts'

const extension = fileURLToPath(new URL('../../desktop/resources/fi-tabs', import.meta.url))

// Windows discovers native applications through the real user's registry.
it.skipIf(process.platform === 'win32')('auto-connects and operates a hidden Chrome tab after the popup closes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fi-chrome-'))
  const profile = join(root, 'data')
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  })
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  ctx.provide('permissionPresets', { current: () => 'danger-full-access' } as never)
  await installChromeConnector(ctx, join(root, 'host'), (directory, endpoint) =>
    publishChromeEndpoint(directory, endpoint, [profile, join(root, 'Library/Application Support/Google/ChromeForTesting'),
      join(root, 'Library/Application Support/Chromium'), join(root, '.config/google-chrome-for-testing'), join(root, '.config/chromium')]))
  const agent = { session: {} } as Agent
  const run = async (input: object) => {
    const result = await ctx.tools.execute({ agent, signal: AbortSignal.timeout(8000), callId: 'chrome' as ToolExecutionInput['callId'],
      name: 'chrome', arguments: input })
    if (result.isError) throw Error(JSON.stringify(result.content))
    return result.value as Record<string, unknown>
  }
  const browser = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, env: { ...process.env, HOME: root, CFFIXED_USER_HOME: root, XDG_CONFIG_HOME: join(root, '.config') },
    args: ['--lang=en-US', '--disable-extensions-except=' + extension, '--load-extension=' + extension],
  })
  try {
    const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker')
    await browser.route('https://fixture.test/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<title>Orders</title><input placeholder="City"><input type="password" value="secret">'
        + '<button onclick="this.textContent=document.querySelector(\'input\').value">Confirm</button>',
    }))
    const target = browser.pages()[0]!
    await target.goto('https://fixture.test/orders?token=private')
    const popup = await browser.newPage()
    await popup.goto(new URL('popup.html', worker.url()).href)
    await popup.getByText('Connected', { exact: true }).waitFor({ timeout: 10000 })
    expect(await popup.locator('textarea, input').count()).toBe(0)
    await target.bringToFront()
    await popup.getByRole('button', { name: 'Assign this tab' }).evaluate((button: HTMLElement) => { button.click() })
    await popup.getByRole('button', { name: 'Release Orders' }).waitFor()
    const listed = await run({ op: 'list' })
    expect(listed).toMatchObject({ tabs: [{ title: 'Orders', assigned: true }] })
    await popup.getByRole('button', { name: 'Release Orders' }).evaluate((button: HTMLElement) => { button.click() })
    await expect.poll(async () => (await run({ op: 'list' })).tabs).toEqual([])
    await popup.close()
    const other = await browser.newPage()
    await other.goto('https://fixture.test/personal')
    await other.evaluate(() => { document.title = 'Personal' })
    const selection = () => worker.evaluate<number>('chrome.tabs.query({active:true,currentWindow:true}).then(([tab]) => tab.id)')
    const active = await selection()
    const matches = await run({ op: 'list', query: 'Orders' })
    const [{ tabId, origin }] = matches.tabs as [{ tabId: number; origin: string }]
    await run({ op: 'assign', tabId, origin })
    expect(await worker.evaluate('chrome.tabGroups.query({title:"fi",color:"blue"})')).toHaveLength(1)
    expect(await worker.evaluate('chrome.action.getBadgeText({tabId:' + String(tabId) + '})')).toBe('fi')
    const read = () => run({ op: 'read', tabId })
    const first = await read()
    expect(JSON.stringify(first)).not.toMatch(/secret|private/u)
    await run({ op: 'fill', tabId, snapshot: first.snapshot, target: 0, value: 'Detroit' })
    const next = await read()
    const confirmed = await run({ op: 'click', tabId, snapshot: next.snapshot, target: 1, expect: 'Detroit' })
    expect(confirmed).toMatchObject({ dispatched: true, verification: 'matched', observation: { content: 'Detroit\n' } })
    await target.setContent('<title>Orders</title><input aria-label="Item"><textarea aria-label="Notes"></textarea>'
      + '<select aria-label="Size"><option>Small</option><option>Large</option></select>'
      + '<input type="checkbox" aria-label="Gift"><button onclick="this.textContent=\'Saved\'">Save</button>')
    const form = await read()
    const repeat = await run({ op: 'read', tabId, since: form.snapshot })
    expect(repeat).toMatchObject({ base: form.snapshot, unchanged: true })
    const batch = await run({ op: 'fillForm', tabId, snapshot: repeat.snapshot,
      fields: ['Bike', 'For Sam', 'Large', true].map((value, index) => ({ target: index, value })) })
    expect(batch).toMatchObject({ done: true, dispatched: true, completed: 4, verification: 'matched' })
    expect(await target.evaluate(() => [document.querySelector('input')!.value, document.querySelector('textarea')!.value,
      document.querySelector('select')!.value, document.querySelectorAll('input')[1]!.checked])).toEqual(['Bike', 'For Sam', 'Large', true])
    const action = await run({ op: 'read', tabId, find: { role: 'button', name: 'Save' } })
    const saved = await run({ op: 'click', tabId, snapshot: action.snapshot, target: 0, expect: 'Saved' })
    expect(saved).toMatchObject({ dispatched: true, verification: 'matched' })
    expect(await target.locator('button').textContent()).toBe('Saved')
    expect(await selection()).toBe(active)
    await run({ op: 'release', tabId })
    await expect(read()).rejects.toThrow('not assigned')
    expect(await target.title()).toBe('Orders')
    const opened = await run({ op: 'open', url: 'https://fixture.test/new' })
    expect(opened.active).toBe(false)
    expect(await selection()).toBe(active)
    await expect.poll(async () => (await run({ op: 'list' })).tabs).toMatchObject([{ tabId: opened.tabId, title: 'Orders' }])
    const controls = await browser.newPage()
    await controls.goto(new URL('popup.html', worker.url()).href)
    await controls.getByRole('button', { name: 'Pause access' }).click()
    await expect.poll(() => ctx.tools.get('chrome')).toBeUndefined()
    await expect.poll(() => worker.evaluate('chrome.tabGroups.query({title:"fi"})')).toEqual([])
    await controls.getByRole('button', { name: 'Resume access' }).click()
    await expect.poll(() => ctx.tools.get('chrome')).toBeDefined()
  } finally {
    await browser.close()
  }
})
