/** Exercise the hook editor, plugin approvals and startup commands through the Web profile. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { launchWebScaffold, watchConsole } from './scaffold.ts'
import { saveFailureShot } from './support.ts'

it('configures manual and imported command hooks in Settings and applies them to new sessions', async () => {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
  })
  try {
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 880 }, locale: 'en-US' })
      const tripwire = watchConsole(page)
      page.setDefaultTimeout(12_000)
      const open = async () => {
        await page.getByRole('button', { name: 'Settings', exact: true }).click()
        await dialog.getByRole('button', { name: 'Hooks', exact: true }).click()
      }
      const dialog = page.getByRole('dialog', { name: 'Settings' })
      const button = (name: string) => dialog.getByRole('button', { name, exact: true })
      const toggle = async (name: string, enabled: boolean) => {
        const control = dialog.getByRole('switch', { name, exact: true })
        await expect.poll(() => control.getAttribute('aria-checked')).toBe(String(!enabled))
        await control.click()
        await expect.poll(() => control.getAttribute('aria-checked')).toBe(String(enabled))
      }
      const startup = async (id: string) => {
        const handle = await scaffold.ctx.agents.create({
          sessionId: SessionId(id), meta: { cwd: scaffold.workspaceCwd },
          agentOptions: await scaffold.ctx.agentDefaultModel.resolveSelection() ?? {},
        })
        try { return JSON.stringify(handle.agent.session.snapshotEvents()) } finally { await handle.dispose() }
      }
      for (const dialect of ['claude', 'codex']) {
        const path = join(scaffold.harnessHome, 'plugin-' + dialect)
        const manifest = join(path, '.' + dialect + '-plugin')
        await mkdir(manifest, { recursive: true })
        await mkdir(join(path, 'hooks'))
        await writeFile(join(manifest, 'plugin.json'), JSON.stringify({ name: 'fixture-' + dialect }))
        await writeFile(join(path, 'hooks/hooks.json'), JSON.stringify({
          hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo context-from-' + dialect }] }] },
        }))
        const state = await scaffold.ctx.pluginCompat.integrations({ action: 'list' })
        await scaffold.ctx.pluginCompat.integrations({ action: 'import', revision: state.revision, path })
      }
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      await open()
      await button('Add hook').click()
      await dialog.getByRole('combobox', { name: 'Hook format' }).selectOption('codex')
      await dialog.getByRole('combobox', { name: 'Event', exact: true }).selectOption('SessionStart')
      await dialog.getByLabel('Shell command').fill('echo context-from-editor')
      const pattern = dialog.getByLabel(/Matcher/)
      await pattern.fill('[')
      expect(await button('Save hook').isDisabled()).toBe(true)
      await pattern.fill('startup')
      await dialog.getByLabel('Timeout in seconds').fill('5')
      await button('Save hook').click()
      await dialog.getByText('echo context-from-editor', { exact: true }).waitFor()
      expect(await startup('before-hooks')).not.toContain('context-from-')
      await toggle('Enable SessionStart · Codex', true)
      for (const dialect of ['claude', 'codex']) await toggle('Enable fixture-' + dialect + ' · SessionStart', true)
      await page.reload({ waitUntil: 'load' })
      await open()
      await dialog.getByText('echo context-from-editor', { exact: true }).waitFor()
      const active = await startup('active-hooks')
      for (const key of ['claude', 'codex', 'editor']) expect(active).toContain('context-from-' + key)
      await toggle('Enable fixture-claude · SessionStart', false)
      await button('Remove fixture-claude · SessionStart').click()
      await button('Cancel').click()
      await button('Remove fixture-claude · SessionStart').click()
      await button('Confirm removal').click()
      await dialog.getByText('echo context-from-claude', { exact: true }).waitFor({ state: 'detached' })
      await page.reload({ waitUntil: 'load' })
      await open()
      await dialog.getByText('echo context-from-codex', { exact: true }).waitFor()
      expect(await button('Remove fixture-claude · SessionStart').count()).toBe(0)
      const after = await startup('removed-hook')
      expect(after).not.toContain('context-from-claude')
      expect(after).toContain('context-from-codex')
      expect(after).toContain('context-from-editor')
      await toggle('Run custom and plugin hooks', false)
      expect(await startup('paused-hooks')).not.toContain('context-from-')
      await button('Edit').click()
      await dialog.getByLabel('Shell command').fill('echo changed')
      await button('Save hook').click()
      await dialog.getByRole('code').filter({ hasText: 'echo changed' }).waitFor()
      expect(await dialog.getByRole('switch', { name: 'Enable SessionStart · Codex' }).getAttribute('aria-checked')).toBe('false')
      await button('Remove').click()
      await button('Confirm removal').click()
      await dialog.getByRole('code').filter({ hasText: 'echo changed' }).waitFor({ state: 'detached' })
      expect(tripwire.pageErrors).toEqual([])
    } catch (error) {
      const page = browser.contexts()[0]?.pages()[0]
      if (page) await saveFailureShot(page, 'web-e2e-hooks-settings')
      throw error
    } finally { await browser.close() }
  } finally { await scaffold.close() }
}, 120_000)
