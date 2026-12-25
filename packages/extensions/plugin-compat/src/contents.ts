/** Read-only description of everything a plugin declares. */
import { basename, relative, sep } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { readPluginDocuments, splitFrontMatter, type PluginInventory, type ScanPluginOptions } from './manifest.ts'
import { hookPreview, pluginServer } from './runtime.ts'
import type { PluginContentItem, PluginContents } from './types.ts'

const DISPLAY_ONLY = { commands: 'prompt', agents: 'agent' } as const

/**
 * Describe a scanned plugin without running it. Values of environment variables and headers are left out.
 * @param inventory - scan of the plugin directory.
 * @param bounds - limits for the extra documents that activation does not read.
 * @param maxText - total Markdown characters in the result, divided equally between documents.
 * @returns the plugin's details and components.
 */
export function describePlugin(
  inventory: PluginInventory, bounds: Omit<ScanPluginOptions, 'root' | 'dialect'>, maxText: number,
): PluginContents {
  const manifest = inventory.manifest ?? {}
  const shown = record(manifest.interface)
  const supported = new Set(inventory.capabilities.flatMap(item => item.status === 'supported' ? [item.id] : []))
  const documents = inventory.dialect === 'codex' ? [] : Object.entries(DISPLAY_ONLY).flatMap(([key, kind]) => {
    const declared = manifest[key]
    const paths = [declared === undefined ? './' + key : declared].flat().filter(path => typeof path === 'string')
    return readPluginDocuments({ ...bounds, root: inventory.root, dialect: inventory.dialect }, paths).map((file) => {
      const { header, body } = splitFrontMatter(file.text)
      const path = relative(inventory.root, file.path).split(sep).join('/')
      const name = path.replace(/\.md$/, '').replace(new RegExp(`^${key}/`), '').replaceAll('/', ':')
      return { id: `${kind}:${path}`, kind, name, description: string(frontMatter(header).description), body }
    })
  })
  const skills = inventory.skills.map(skill => ({
    id: skill.id, kind: 'skill' as const, name: skill.name ?? basename(skill.id), description: skill.description,
    body: splitFrontMatter(skill.source.text).body,
  }))
  const limit = Math.floor(maxText / Math.max(1, skills.length + documents.length))
  const items: PluginContentItem[] = [
    ...[...skills, ...documents].map(({ body, description, ...item }) => ({
      ...item, supported: supported.has(item.id), text: body.slice(0, limit),
      ...description && { description }, ...body.length > limit && { truncated: true },
    })),
    ...inventory.mcpServers.map((server) => {
      const { server: target, values } = pluginServer(inventory, server)
      return {
        id: server.id, kind: 'mcp' as const, name: server.name, supported: supported.has(server.id),
        server: {
          transport: target.transport, keys: Object.keys(values),
          // The scanner expands the plugin root. Show it relative so a private directory name stays out of the page.
          target: target.transport === 'stdio' ? [target.command, ...target.args].join(' ').replaceAll(inventory.root, '.') : target.url,
        },
      }
    }),
    ...inventory.hooks.map(hook => ({
      id: hook.id, kind: 'hook' as const, name: hook.event, supported: supported.has(hook.id), hook: hookPreview(hook),
    })),
    ...inventory.capabilities.flatMap((item) => {
      const name = item.id.replace(/^component:/, '')
      return item.kind === 'component' && !(inventory.dialect === 'claude' && name in DISPLAY_ONLY)
        ? [{ id: item.id, kind: 'other' as const, name, supported: false }] : []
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
    fingerprint: inventory.fingerprint,
  }
}

/**
 * Accept only links the page may open.
 * @param value - address written by the publisher.
 * @returns the address when it uses HTTPS.
 */
export function httpsLink(value: string | undefined): string | undefined {
  return value !== undefined && URL.canParse(value) && new URL(value).protocol === 'https:' ? value : undefined
}

function frontMatter(header: string): Readonly<Record<string, unknown>> {
  // A document with an unreadable header still has a useful body.
  try { return record(parseYaml(header)) } catch (_error) { return {} }
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
