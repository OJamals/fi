/** Find a saved chat by keyboard and use its controls at phone width. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, seedSession, selectedSessionFixture, watchConsole } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('opens a search result by keyboard and keeps chat and settings controls in view', async () => {
  const scaffold = await launchWebScaffold({})
  onTestFinished(() => scaffold.close())
  const fixture = await selectedSessionFixture(fileURLToPath(
    new URL('../../../snapshots/web/turn-tail-actions/session.v3.jsonl', import.meta.url),
  ))
  await seedSession(scaffold, await readFile(fixture, 'utf8'), 'responsive-chat')
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser)
  const tripwire = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Search sessions' }).click()
  const search = page.getByRole('textbox', { name: 'Search session names' })
  await search.fill('Begin your reply')
  const result = page.getByRole('treeitem', { name: /Begin your reply/ })
  await result.waitFor()
  await search.press('ArrowDown')
  expect(await result.evaluate(el => el === document.activeElement)).toBe(true)
  await page.keyboard.press('Enter')
  await page.getByText('DONE', { exact: true }).waitFor()
  await page.setViewportSize({ width: 390, height: 750 })

  const hint = page.locator('[data-composer-placeholder]').first()
  await expect.poll(() => hint.evaluate(el =>
    el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth
    && el.clientHeight > parseFloat(getComputedStyle(el).lineHeight),
  )).toBe(true)
  const timing = page.getByRole('button', { name: /^1 turn 2 steps ·/ })
  await expect.poll(() => timing.innerText()).toBe('1 turn 2 steps')
  const tokens = page.getByRole('button', { name: /tok · Cache hit/ })
  expect(await tokens.innerText()).toBe('15.8K tok')

  await page.setViewportSize({ width: 320, height: 625 })
  const readings = page.locator('[data-composer-stats] button')
  await expect.poll(() => readings.evaluateAll(buttons => buttons.length === 2 && buttons.every(button =>
    Array.from(button.querySelectorAll('span')).every(el => el.scrollWidth <= el.clientWidth),
  ))).toBe(true)

  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const categories = settings.getByRole('navigation').getByRole('button')
  await expect.poll(() => categories.allTextContents())
    .toEqual(expect.arrayContaining(['General', 'Models', 'Built-in plugins']))
  for (const category of await categories.all()) {
    await category.click()
    await expect.poll(() => category.evaluate((button) => {
      const rect = button.getBoundingClientRect()
      return rect.left >= 0 && rect.right <= window.innerWidth && rect.height >= 44
    })).toBe(true)
  }
  await categories.first().click()
  const themes = settings.getByRole('button', { name: /^(Light|Dark|System)$/ })
  await expect.poll(() => themes.count()).toBe(3)
  expect(await themes.evaluateAll(buttons => new Set(buttons.map(el => el.getBoundingClientRect().top)).size)).toBe(1)
  await settings.getByText('Performance & usage', { exact: true }).scrollIntoViewIfNeeded()
  await settings.getByRole('button', { name: 'Models', exact: true }).click()
  await settings.getByRole('button', { name: 'General', exact: true }).click()
  const permission = settings.getByText('Permission', { exact: true })
  await expect.poll(() => permission.evaluate(el => el.getBoundingClientRect().top > 0)).toBe(true)
  await settings.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  const addPlugin = page.getByRole('button', { name: 'Add plugin', exact: true })
  await expect.poll(() => addPlugin.evaluate(button =>
    button.scrollHeight <= button.clientHeight && button.getBoundingClientRect().right <= window.innerWidth,
  )).toBe(true)
  expect(tripwire.pageErrors).toEqual([])
})
