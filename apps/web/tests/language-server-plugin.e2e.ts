/** Import a language server plugin on the Plugins page, turn its server on and use it from a new Web session. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { saveFailureShot } from './support.ts'

const SERVER = fileURLToPath(new URL('../../../packages/extensions/plugin-compat/tests/fixtures/language-server.mjs', import.meta.url))
const MISSING = 'fi-test-language-server-that-does-not-exist'

it('runs an enabled language server for new sessions and says when a program is missing', async () => {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./plugin-directory.overlay.yml', import.meta.url)),
  })
  try {
    const { ctx, workspaceCwd } = scaffold
    const plugin = join(scaffold.harnessHome, 'navigation')
    await mkdir(join(plugin, '.claude-plugin'), { recursive: true })
    await writeFile(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'navigation', lspServers: {
      types: { command: process.execPath, args: [SERVER, '2'], extensionToLanguage: { '.ts': 'typescript' } },
      absent: { command: MISSING, extensionToLanguage: { '.go': 'go' } },
    } }))
    await writeFile(join(workspaceCwd, 'subject.ts'), 'const first = 1\n\nconst answer = first\n')
    let sessions = 0
    const session = async <T>(use: (agent: Agent) => T | Promise<T>): Promise<T> => {
      const handle = await ctx.agents.create({
        sessionId: SessionId(`language-server-${++sessions}`), meta: { cwd: workspaceCwd },
        agentOptions: await ctx.agentDefaultModel.resolveSelection() ?? {},
      })
      try { return await use(handle.agent) } finally { await handle.dispose() }
    }
    const offered = (agent: Agent) => ctx.tools.schemas(agent).some(tool => tool.name === 'lsp')
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 880 }, locale: 'en-US' })
      const tripwire = watchConsole(page)
      page.setDefaultTimeout(12_000)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Plugins', exact: true }).click()
      const panel = page.locator('[data-plugin-panel]')
      await panel.getByRole('button', { name: 'Plugin directory', exact: true }).click()
      await panel.getByRole('tab', { name: 'Installed', exact: true }).click()
      await panel.getByLabel('Absolute path to the plugin folder on the host').fill(plugin)
      await panel.getByRole('button', { name: 'Import plugin' }).click()
      await panel.getByRole('button', { name: /^navigation/ }).click()

      const group = panel.locator('[data-plugin-contents="lsp"]')
      const row = (name: string) => group.getByRole('button', { name: new RegExp(`^${name}`) })
      await row('absent').getByText('Not installed', { exact: true }).waitFor()
      expect(await row('types').getByText('Not installed', { exact: true }).count()).toBe(0)
      await row('absent').click()
      await group.getByText(`fi cannot find the program ${MISSING}. Install it on the computer that runs fi, then start a new session.`).waitFor()

      const control = (name: string) => group.getByRole('switch', { name: `Enable ${name}`, exact: true })
      for (const name of ['types', 'absent']) expect(await control(name).getAttribute('aria-checked')).toBe('false')
      expect(await session(offered)).toBe(false)
      // Turning on a server without its program is allowed and must not stop a session.
      for (const name of ['absent', 'types']) {
        await control(name).click()
        await expect.poll(() => control(name).getAttribute('aria-checked')).toBe('true')
      }
      const answer = await session(agent => ctx.tools.execute({
        callId: ToolCallId('definition'), name: 'lsp', agent, signal: new AbortController().signal,
        arguments: { operation: 'goToDefinition', file_path: 'subject.ts', line: 1, character: 7 },
      }))
      expect(answer.isError).toBeFalsy()
      expect(JSON.stringify(answer.content)).toContain('subject.ts:3:1')

      await control('types').click()
      await expect.poll(() => control('types').getAttribute('aria-checked')).toBe('false')
      expect(await session(offered)).toBe(false)
      expect(tripwire.pageErrors).toEqual([])
    } catch (error) {
      const page = browser.contexts()[0]?.pages()[0]
      if (page) await saveFailureShot(page, 'web-e2e-language-server-plugin')
      throw error
    } finally { await browser.close() }
  } finally { await scaffold.close() }
}, 120_000)
