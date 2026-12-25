/** Read-only description of everything a plugin declares. */
import { basename } from 'node:path'
import { splitFrontMatter, type PluginInventory } from './manifest.ts'
import { hookPreview, pluginServer } from './runtime.ts'
import type { PluginContentItem, PluginContents } from './types.ts'

/**
 * Describe a scanned plugin without running it. Values of environment variables and headers are left out.
 * @param inventory - scan of the plugin directory.
 * @param maxText - total Markdown characters in the result, divided equally between documents.
 * @param missing - ids of the language servers whose program the Host could not find.
 * @returns the plugin's details and components.
 */
export function describePlugin(inventory: PluginInventory, maxText: number, missing: ReadonlySet<string>): PluginContents {
  const manifest = inventory.manifest ?? {}
  const shown = record(manifest.interface)
  const status = new Map(inventory.capabilities.map(({ id, status, reason, ignored }) =>
    [id, { supported: status === 'supported', ...reason !== undefined && { reason }, ...ignored && { ignored } }]))
  const about = (id: string) => status.get(id) ?? { supported: false }
  const documents = inventory.documents.map(({ id, kind, name, description, body }) => ({ id, kind, name, description, body }))
  const skills = inventory.skills.map(skill => ({
    id: skill.id, kind: 'skill' as const, name: skill.name ?? skill.id.replace(/^skill:/, ''), description: skill.description,
    body: splitFrontMatter(skill.source.text).body,
  }))
  const limit = Math.floor(maxText / Math.max(1, skills.length + documents.length))
  const items: PluginContentItem[] = [
    ...[...skills, ...documents].map(({ body, description, ...item }) => ({
      ...item, ...about(item.id), text: body.slice(0, limit),
      ...description && { description }, ...body.length > limit && { truncated: true },
    })),
    ...inventory.mcpServers.map((server) => {
      const { server: target, values, variables } = pluginServer(inventory, server)
      return {
        id: server.id, kind: 'mcp' as const, name: server.name, ...about(server.id),
        server: {
          transport: target.transport, keys: Object.keys(values), ...variables && { variables: variables.map(item => item.name) },
          // The scanner expands the plugin root. Show it relative so a private directory name stays out of the page.
          target: target.transport === 'stdio' ? [target.command, ...target.args].join(' ').replaceAll(inventory.root, '.') : target.url,
        },
      }
    }),
    ...inventory.languageServers.map(({ id, name, declaration: { command, args, env, extensionToLanguage } }) => ({
      id, kind: 'lsp' as const, name, ...about(id),
      server: {
        transport: 'stdio' as const, keys: Object.keys(env), extensions: Object.keys(extensionToLanguage),
        target: [command, ...args].join(' ').replaceAll(inventory.root, '.'), ...missing.has(id) && { missing: command.replaceAll(inventory.root, '.') },
      },
    })),
    ...inventory.hooks.map(hook => ({
      id: hook.id, kind: 'hook' as const, name: hook.event, ...about(hook.id), hook: hookPreview(hook),
    })),
    ...inventory.capabilities.flatMap((item) => {
      // A server the scanner refused has no declaration to show, only a reason.
      const server = item.kind === 'mcp' || item.kind === 'lsp'
      if (item.kind !== 'component' && (!server || item.status === 'supported')) return []
      return [{ id: item.id, kind: server ? item.kind : 'other' as const, name: item.id.replace(/^[a-z]+:/, ''), ...about(item.id) }]
    }),
  ]
  const fields = {
    title: string(shown.displayName) ?? string(manifest.displayName),
    description: string(shown.longDescription) ?? string(manifest.description),
    version: string(manifest.version),
    publisher: string(shown.developerName) ?? string(record(manifest.author).name) ?? string(manifest.author),
    homepage: httpsLink(string(shown.websiteURL)) ?? httpsLink(string(manifest.homepage)),
    license: string(manifest.license),
  }
  return {
    name: string(manifest.name) ?? basename(inventory.root),
    ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
    starters: [shown.defaultPrompt].flat().flatMap(value => string(value) ?? []),
    items,
    problems: [...new Set(inventory.diagnostics.flatMap(item => item.severity === 'error' ? [item.message] : []))],
    fingerprint: reviewedFingerprint(inventory),
  }
}

/**
 * Identify every file that installing the plugin can activate.
 * @param inventory - scan of the plugin directory.
 * @returns one value that changes with any of them.
 */
export function reviewedFingerprint(
  inventory: Pick<PluginInventory, 'fingerprint' | 'documentsFingerprint' | 'languageServersFingerprint'>,
): string {
  return [inventory.fingerprint, inventory.documentsFingerprint, inventory.languageServersFingerprint].filter(Boolean).join('.')
}

/**
 * Accept only links the page may open.
 * @param value - address written by the publisher.
 * @returns the address when it uses HTTPS.
 */
export function httpsLink(value: string | undefined): string | undefined {
  return value !== undefined && URL.canParse(value) && new URL(value).protocol === 'https:' ? value : undefined
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
