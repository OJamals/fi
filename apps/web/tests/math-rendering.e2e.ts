import { fileURLToPath } from 'node:url'
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { createMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import {
  assertFixtureInventory,
  captureStableAria,
  compareOrRefreshGolden,
  launchWebScaffold,
  seedSession,
  watchConsole,
  webSnapshotMode,
  type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, saveFailureShot, WEB_FIXTURE_TIME } from './support.ts'

const SNAPSHOT_DIR = fileURLToPath(new URL('./expected/math-rendering', import.meta.url))
const UI_EXPECTED = fileURLToPath(new URL('./expected/math-rendering/ui.expected.md', import.meta.url))
const MODE = webSnapshotMode()
const SEED_ID = 'math-rendering-web-e2e'
const TITLE = 'Math rendering'
const DONE = 'MATH_RENDERING_DONE'
const WIDE_SEED_ID = 'math-rendering-wide-web-e2e'
const WIDE_TITLE = 'Wide formulas'
const WIDE_DONE = 'MATH_RENDERING_WIDE_DONE'

/** Every supported math delimiter. */
const DELIMITERS = [
  '## Math rendering',
  '',
  'Inline dollar $\\theta$ and backslash \\(\\frac{1}{5}\\).',
  '',
  '\\[\\frac{\\pi}{4} < \\theta < \\frac{\\pi}{2}\\]',
  '',
  '$$\\theta \\in \\left(\\frac{\\pi}{4}, \\frac{\\pi}{2}\\right). \\tag{1}$$',
  '',
  '| Symbol | Value |',
  '| --- | --- |',
  '| $\\theta$ | \\(\\frac{1}{5}\\) |',
  '',
  DONE,
]

/** One inline formula KaTeX cannot break, wider than the transcript at every tested window size. */
const WIDE_FORMULA = `$\\text{${'one unbreakable label '.repeat(14)}}$`

/** The same wide formula in each kind of text block, beside the other content that scrolls in its own box. */
const WIDE_BLOCKS = [
  `Paragraph ${WIDE_FORMULA} end.`,
  '',
  `## Heading ${WIDE_FORMULA}`,
  '',
  '99. Short item $\\frac{1}{5}$',
  `100. Tight item **bold ${WIDE_FORMULA}** end`,
  '     | A | B | C | D |',
  '     | --- | --- | --- | --- |',
  `     | ${Array.from({ length: 4 }, () => 'unbroken'.repeat(12)).join(' | ')} |`,
  '',
  'Between lists.',
  '',
  `- Loose item ${WIDE_FORMULA}`,
  '',
  '- Parent item',
  '',
  `  1. Nested item ${WIDE_FORMULA}`,
  '',
  '```text',
  'code '.repeat(400),
  '```',
  '',
  WIDE_DONE,
]

/** Build one settled assistant reply containing the given Markdown lines. */
function mathFixture(title: string, lines: readonly string[]): string {
  const session = Session.create(SessionId('math-rendering-source'))
  session.append('turn/start', {
    turn: 1,
  })
  const user = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Render this mathematical proof.' }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('session/title', {
    title,
    messageSeqs: [user.seq],
    source: { kind: 'fallback' },
  })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    stream: [],
    turn: 1,
    step: 1,
    message: createMessage({
      role: 'assistant',
      content: [{
        type: 'text',
        text: lines.join('\n'),
      }],
      source: { kind: 'model', provider: 'fixture', model: 'fixture' },
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  return [
    JSON.stringify({
      type: 'session',
      version: SESSION_FORMAT_VERSION,
      id: '{{sessionId}}',
      createdAt: 0,
      cwd: '{{cwd}}',
      isSeeded: false,
      delegationDepth: 0,
    }),
    ...session.snapshotEvents().map(event => JSON.stringify({
      ...event,
      time: WEB_FIXTURE_TIME + event.seq * 1_000,
    })),
    '',
  ].join('\n')
}

describe('web e2e: settled Markdown math rendering', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    await seedSession(scaffold, mathFixture(TITLE, DELIMITERS), SEED_ID, undefined, { createdAt: WEB_FIXTURE_TIME })
    await seedSession(scaffold, mathFixture(WIDE_TITLE, WIDE_BLOCKS), WIDE_SEED_ID, undefined, { createdAt: WEB_FIXTURE_TIME - 3_600_000 })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    await page.clock.setFixedTime(WEB_FIXTURE_TIME)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
    await page.getByRole('treeitem', { name: /^Ungrouped/ }).click({ timeout: 15_000 })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
    await scaffold?.close()
  })

  /** Open a seeded session by its place under the workspace row; a session that was never opened has no title there. */
  const openSession = async (position: number): Promise<void> => {
    const expand = page.getByRole('button', { name: 'Open sidebar', exact: true })
    if (await expand.count() > 0) await expand.click()
    await page.locator('[role="treeitem"]').nth(position).click({ timeout: 10_000 })
  }

  it.skipIf(MODE === 'record')('renders the settled reply without KaTeX errors', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-math-rendering'))
    await openSession(1)
    await expect.poll(() => page.getByText(DONE, { exact: true }).count(), { timeout: 15_000 }).toBe(1)

    await expect.poll(() => page.locator('.katex').count(), { timeout: 10_000 }).toBe(6)
    await expect.poll(() => page.locator('.katex-display').count(), { timeout: 10_000 }).toBe(2)
    expect(await page.locator('.katex-error').count()).toBe(0)
    await expect.poll(
      () => page.getByText('1 turn 1 step', { exact: false }).count(),
      { timeout: 10_000 },
    ).toBe(1)

    const snapshot = (await captureStableAria(page, '[class*="centerCol"]', scaffold.workspaceCwd))
      .split(SEED_ID).join('{{seededId}}')
    await compareOrRefreshGolden(UI_EXPECTED, snapshot, MODE)
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
    await assertFixtureInventory(SNAPSHOT_DIR, ['ui.expected.md'])
  }, 60_000)

  /** Resize the window and wait until the conversation column has published the resulting width. */
  const settleAt = async (width: number): Promise<void> => {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForFunction((target) => {
      const frame = document.querySelector('[data-rightbar-collapsed]')
      const root = frame?.querySelector<HTMLElement>('div[data-phase]')
      return window.innerWidth === target && frame !== null && root !== null && root !== undefined
        && frame.getAnimations().every(animation => animation.playState === 'finished' || animation.playState === 'idle')
        && root.style.getPropertyValue('--dsh-conversation-column-width') === `${String(root.offsetWidth)}px`
    }, width, { timeout: 10_000 })
  }

  /** How far the conversation moves sideways when a script scrolls it, and its hidden horizontal range. */
  const sidewaysRange = (): Promise<{ range: number; reached: number }> =>
    page.locator('[data-conversation-scroll]').evaluate((host) => {
      host.scrollLeft = 10_000
      const reached = host.scrollLeft
      host.scrollLeft = 0
      return { range: host.scrollWidth - host.clientWidth, reached }
    })

  it.skipIf(MODE === 'record')('scrolls each wide formula in its own text block and never the conversation', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-math-rendering-wide'))
    await openSession(2)
    await page.getByText(WIDE_DONE, { exact: true }).waitFor({ timeout: 15_000 })
    await expect.poll(() => page.locator('.katex').count(), { timeout: 10_000 }).toBe(6)

    const layouts = [
      { sidebar: 'open', width: 1680 },
      { sidebar: 'open', width: 1257 },
      { sidebar: 'collapsed', width: 1257 },
      { sidebar: 'collapsed', width: 640 },
    ]
    for (const { sidebar, width } of layouts) {
      const collapse = page.getByRole('button', { name: 'Collapse sidebar', exact: true })
      if (sidebar === 'collapsed' && await collapse.count() > 0) await collapse.click()
      await settleAt(width)
      const label = `${sidebar} sidebar at ${String(width)}px`

      const blocks = await page.evaluate(() => {
        const host = document.querySelector('[data-conversation-scroll]')!
        const right = host.getBoundingClientRect().left + host.clientLeft + host.clientWidth
        // Overflow has no effect on inline boxes, such as the paragraphs of a nested ordered list.
        const scrolls = (element: Element): boolean => {
          const style = getComputedStyle(element)
          return style.display !== 'inline' && ['auto', 'scroll'].includes(style.overflowX)
        }
        return [...host.querySelectorAll('.katex')].map((formula) => {
          let box = formula.parentElement!
          while (box !== host && !scrolls(box)) box = box.parentElement!
          box.scrollLeft = 10_000
          const reached = Math.round(box.scrollLeft)
          box.scrollLeft = 0
          return {
            ownsScroll: box !== host,
            insideColumn: box.getBoundingClientRect().right <= right + 1,
            wide: box.scrollWidth > box.clientWidth + 1,
            reachesEnd: Math.abs(box.scrollWidth - box.clientWidth - reached) <= 1,
          }
        })
      })
      const contained = { ownsScroll: true, insideColumn: true, reachesEnd: true }
      expect(blocks, label).toEqual([
        { ...contained, wide: true },
        { ...contained, wide: true },
        // The short formula fits, so its line has nothing to scroll.
        { ...contained, wide: false },
        { ...contained, wide: true },
        { ...contained, wide: true },
        { ...contained, wide: true },
      ])
      expect(await sidewaysRange(), label).toEqual({ range: 0, reached: 0 })
    }

    // List numbers sit outside the list's padding box, so a list that scrolled would cut them off.
    expect(await page.locator('ol[start="99"]').evaluate(list => getComputedStyle(list).overflowX)).toBe('visible')
    await page.locator('[data-conversation-scroll]').getByRole('button', { name: 'Wrap lines', exact: true }).click()
    for (const selector of ['.md-table-wide', 'pre']) {
      const box = page.locator(`[data-conversation-scroll] ${selector}`)
      await box.hover()
      expect(await box.evaluate((element) => {
        element.scrollLeft = 10_000
        return element.scrollLeft
      }), selector).toBeGreaterThan(0)
    }
    expect(await sidewaysRange(), 'with unwrapped code').toEqual({ range: 0, reached: 0 })
    expect(tripwire.pageErrors).toEqual([])
  }, 60_000)

  it.skipIf(MODE === 'record')('ignores sideways gestures even when content has no scroll box of its own', async () => {
    onTestFailed(() => saveFailureShot(page, 'web-e2e-math-rendering-sideways'))
    await openSession(2)
    const done = page.getByText(WIDE_DONE, { exact: true })
    await done.waitFor({ timeout: 15_000 })
    await settleAt(1257)
    await done.evaluate((element) => {
      const wide = document.createElement('div')
      wide.style.cssText = 'width: 3000px; height: 24px'
      element.after(wide)
    })
    const host = page.locator('[data-conversation-scroll]')
    const position = () => host.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop }))

    await done.click()
    const before = await position()
    for (let press = 0; press < 5; press += 1) await page.keyboard.press('ArrowRight')
    await page.mouse.wheel(600, 0)
    // The browser delivers input in order, so a transcript that moved up has already handled the sideways input.
    await expect.poll(async () => {
      await page.mouse.wheel(0, -100)
      return (await position()).top
    }, { timeout: 5_000 }).toBeLessThan(before.top)
    expect((await position()).left).toBe(0)
    expect(await sidewaysRange()).toEqual({ range: 0, reached: 0 })
  }, 60_000)
})
