/** Curated entries remain available offline. Refresh reads the publisher's full local-directory catalog. */
import type { PluginRepository } from './types.ts'

/**
 * Create the initial marketplaces for a registry that has no saved repository choices.
 * @returns independent repository records for the current registry.
 */
export function initialCatalog(): PluginRepository[] {
  return [
    {
      repo: 'anthropics/claude-plugins-official', origin: 'claude',
      plugins: [
        ...['frontend-design', 'skill-creator', 'security-guidance', 'claude-md-management'].map(name => ({ name, path: 'plugins/' + name })),
        ...['playwright', 'context7', 'linear'].map(name => ({ name, path: 'external_plugins/' + name })),
      ],
    },
    {
      repo: 'openai/plugins', origin: 'codex',
      plugins: ['superpowers', 'figma', 'linear', 'openai-developers', 'sentry', 'vercel', 'github']
        .map(name => ({ name, path: 'plugins/' + name })),
    },
  ]
}
