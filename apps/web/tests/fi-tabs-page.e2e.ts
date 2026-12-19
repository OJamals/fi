// Capture and recheck the tab via the actual unpacked extension, without a provider or personal profile.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'

const extension = fileURLToPath(new URL('../../desktop/resources/fi-tabs', import.meta.url))

it('finds visible controls after excluded sections and rechecks their accessible names', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'fi-page-'))
  onTestFinished(() => rm(profile, { recursive: true, force: true }))
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const site = context.pages()[0]!
    await context.route('https://fixture.test/**', route => route.fulfill({
      contentType: 'text/html',
      body: '<div hidden>' + '<button>Hidden</button>'.repeat(6100) + '</div>'
        + '<h1>Trip planner</h1><button>Continue</button>',
    }))
    await site.goto('https://fixture.test/')
    const id = await worker.evaluate<number>('chrome.tabs.query({active:true,currentWindow:true}).then(([tab]) => tab.id)')
    const panel = await context.newPage()
    await panel.goto(new URL('popup.html?tabId=' + String(id), worker.url()).href)
    await site.bringToFront()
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
  } finally {
    await context.close()
  }
})
