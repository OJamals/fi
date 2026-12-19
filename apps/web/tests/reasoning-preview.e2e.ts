/** Streaming reasoning previews through the assembled Chat and a paused model adapter. */
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import {
  captureStableAria, compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode,
} from './scaffold.ts'
import { connectFreshWorkspace, expandOwningTurnProcess, newEnglishPage, writeComposerDraft } from './support.ts'

const SUMMARY = `Next paragraph: ${'inspect the loaded context and pending tools '.repeat(8).trim()}`
const DELTAS = ['First paragraph', `\nDetails\n\n\n${SUMMARY}`, '\nMore detail']
const UI_EXPECTED = fileURLToPath(new URL('./expected/reasoning-preview/running.expected.md', import.meta.url))

class PausedReasoningAdapter extends LlmAdapter {
  override async listModels(provider: string) { return [{ provider, id: 'paused', name: `${provider}/paused` }] }
  readonly stages = DELTAS.map(text => ({
    text,
    arrived: Promise.withResolvers<undefined>(),
    proceed: Promise.withResolvers<undefined>(),
  }))

  release(): void {
    for (const stage of this.stages) stage.proceed.resolve(undefined)
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield { type: 'block-start', index: 0, blockType: 'reasoning' }
    for (const stage of this.stages) {
      yield { type: 'reasoning-delta', index: 0, text: stage.text }
      stage.arrived.resolve(undefined)
      await stage.proceed.promise
      options.signal?.throwIfAborted()
    }
    yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: DELTAS.join('') } }
    yield { type: 'block-start', index: 1, blockType: 'text' }
    yield { type: 'text-delta', index: 1, text: 'Done' }
    yield { type: 'block-end', index: 1, block: { type: 'text', text: 'Done' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it('shows a stable Thinking label during streaming and reveals reasoning on expansion', async () => {
  const scaffold = await launchWebScaffold()
  const adapter = new PausedReasoningAdapter()
  try {
    scaffold.ctx.effect(() => scaffold.ctx.llm.registerAdapter(['reasoning-preview-test'], adapter))
    await scaffold.ctx.agentDefaultModel.saveSelection({ provider: 'reasoning-preview-test', model: 'paused' })
    const browser = await chromium.launch()
    try {
      const page = await newEnglishPage(browser)
      const console = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await connectFreshWorkspace(page, scaffold.workspaceCwd)
      await page.setViewportSize({ width: 480, height: 1000 })
      const input = page.locator('[data-composer-input]').first()
      const settled = scaffold.whenTurnSettled()
      await writeComposerDraft(page, input, 'Show a streamed reasoning preview.')
      await input.press('Enter')

      const [first, second, third] = adapter.stages
      if (first === undefined || second === undefined || third === undefined) throw new Error('preview stages are incomplete')
      await first.arrived.promise
      const reasoning = page.locator('[data-variant="think"][data-state="running"]')
      await expandOwningTurnProcess(page, reasoning)
      await reasoning.waitFor()
      const mark = page.locator('[data-chat-running] span[aria-hidden="true"]:has(> svg)')
      await mark.waitFor()
      const animations = () => mark.evaluate(element => element.getAnimations({ subtree: true }).length)
      const expectStaticMark = async () => {
        await expect.poll(animations).toBe(0)
        expect(await mark.isVisible()).toBe(true)
        const paths = await mark.locator('svg path').evaluateAll((items) => {
          const probe = document.createElement('span')
          probe.style.cssText = 'color: Canvas; forced-color-adjust: none'
          document.body.append(probe)
          try {
            const canvas = getComputedStyle(probe).color
            return items.map(path => ({
              fill: getComputedStyle(path).fill,
              canvas,
              length: (path as SVGPathElement).getTotalLength(),
            }))
          } finally { probe.remove() }
        })
        expect(paths).toHaveLength(2)
        for (const path of paths) {
          expect(path.fill).not.toBe('none')
          expect(path.fill).not.toBe('transparent')
          expect(path.fill).not.toBe(path.canvas)
          expect(path.length).toBeGreaterThan(0)
        }
      }
      try {
        await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' })
        await expect.poll(animations).toBe(2)
        const firstFrame = await mark.screenshot({ animations: 'allow' })
        await expect.poll(async () => !(await mark.screenshot({ animations: 'allow' })).equals(firstFrame), {
          timeout: 5000,
        }).toBe(true)
        await page.emulateMedia({ reducedMotion: 'reduce' })
        await expectStaticMark()
        await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' })
        await expectStaticMark()
      } finally {
        await page.emulateMedia({ reducedMotion: null, forcedColors: null })
      }
      expect(await reasoning.getAttribute('data-preview')).toBeNull()

      first.proceed.resolve(undefined)
      await second.arrived.promise
      const toggle = reasoning.getByRole('button', { name: 'Thinking', exact: true })
      await toggle.waitFor()
      expect(await reasoning.getAttribute('data-preview')).toBeNull()
      expect(await reasoning.locator('[class*="summaryText"]:not([inert] *)').textContent()).toBe('')

      second.proceed.resolve(undefined)
      await third.arrived.promise
      expect(await toggle.textContent()).toBe('Thinking')
      expect(await toggle.getAttribute('aria-expanded')).toBe('false')
      expect(await reasoning.getAttribute('data-preview')).toBeNull()
      await compareOrRefreshGolden(UI_EXPECTED,
        await captureStableAria(page, '[data-variant="think"]', scaffold.workspaceCwd), webSnapshotMode())

      await toggle.click()
      const body = reasoning.locator('[class*="thinkBody"]')
      await expect.poll(() => body.textContent()).toContain(SUMMARY)
      expect(await toggle.getAttribute('aria-expanded')).toBe('true')

      third.proceed.resolve(undefined)
      await settled
      await page.getByText('Done', { exact: true }).waitFor()
      await mark.waitFor({ state: 'detached' })
      expect(console.pageErrors).toEqual([])
      expect(console.warnings).toEqual([])
    } finally {
      adapter.release()
      await browser.close()
    }
  } finally {
    adapter.release()
    await scaffold.close()
  }
})
