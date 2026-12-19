/** Custom-profile fixtures for sessions recorded with a manual picker. */
import { fileURLToPath } from 'node:url'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import type * as Boot from '@deepseek-ai/dsh-app-boot'

/**
 * Derive the native test profiles from the shipped plugin list.
 * @param surface - Web bundle patches.
 * @param boot - The test's source or built loader.
 * @returns Additional declarations used only in manual-profile scenarios.
 */
export function manualPresets(surface: PatchOptions[], { composeEntries, loadOverlayPatches }: Pick<typeof Boot, 'composeEntries' | 'loadOverlayPatches'>): PatchOptions[] {
  const automatic = composeEntries([surface]).find(row => row.id === 'preset-ptc')!.config as PresetDefinition
  const native = (id: 'standard' | 'cordis') => {
    const plugins = automatic.plugins.filter(row => row.id !== 'tool-presentation' && (id === 'cordis' || row.id !== 'tool-cordis')).map((row) => {
      if (row.id === 'persona') return { ...row, config: { prefix: 'You are a coding agent powered by the {{model}} model.', suffix: 'Your working directory is {{cwd}}.' } }
      if (row.id === 'tool-skill' || (row.id === 'skill-filesystem' && id === 'standard')) return { id: row.id, name: row.name }
      if (row.id === 'tool-plugin-manager' && id === 'standard') return { ...row, disabled: true }
      return row
    })
    return { id: 'preset-' + id, name: '@deepseek-ai/dsh-agent-preset', config: { id, order: id === 'standard' ? 1 : 4, plugins } }
  }
  return [
    { id: 'preset-ptc', config: { ...automatic, order: 2 } },
    { insert: [native('standard'), native('cordis')] },
    ...loadOverlayPatches('manual presets', fileURLToPath(new URL('./minimal.patch.yml', import.meta.url))),
  ]
}
