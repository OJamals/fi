import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginCompatService } from '../src/index.ts'
import type { ManagedPluginId, ManagedPluginItemId, ServerChange } from '../src/types.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function workspaceId(value: string): WorkspaceId {
  return value as WorkspaceId
}

function pluginId(value: string): ManagedPluginId {
  return value as ManagedPluginId
}

function itemId(value: string): ManagedPluginItemId {
  return value as ManagedPluginItemId
}

async function fixture(): Promise<{
  ctx: Context
  handle: Fiber
  service: PluginCompatService
  home: string
  plugin: string
  a: string
  b: string
  resolve: (id: string) => Promise<string | undefined>
}> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-compat-'))
  roots.push(root)
  const home = join(root, 'home')
  const plugin = join(root, 'plugin')
  const a = join(root, 'a')
  const b = join(root, 'b')
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(join(plugin, '.claude-plugin'), { recursive: true }),
    mkdir(join(plugin, 'skills', 'one'), { recursive: true }),
    mkdir(a),
    mkdir(b),
  ])
  await writeFile(
    join(plugin, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'fixture', skills: ['./skills'] }),
  )
  await writeFile(
    join(plugin, 'skills', 'one', 'SKILL.md'),
    '---\nname: one\ndescription: one\n---\nbody\n',
  )
  const ctx = new Context()
  const handle = ctx.plugin(PluginCompatService, { home })
  await handle
  contexts.push(ctx)
  const service = ctx.pluginCompat
  const resolve = async (id: string): Promise<string | undefined> => {
    if (id === 'a') return a
    if (id === 'b') return b
    return undefined
  }
  return { ctx, handle, service, home, plugin, a, b, resolve }
}

describe('PluginCompatService persistence', () => {
  it('wraps invalid scanner bounds as configuration errors', () => {
    const ctx = new Context()
    contexts.push(ctx)
    expect(() => new PluginCompatService(ctx, { maxFiles: 0 })).toThrow('plugin compatibility configuration is invalid')
  })

  it('imports a removable global plugin and isolates workspace override reset', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    const a = { kind: 'workspace', workspaceId: workspaceId('a') } as const
    const b = { kind: 'workspace', workspaceId: workspaceId('b') } as const
    const imported = await h.service.importLocal(global, h.plugin, 0, h.resolve)
    const plugin = imported.snapshot.plugins[0]
    if (plugin === undefined) throw new Error('fixture plugin was not imported')
    expect(plugin.removable).toBe(true)
    const item = plugin.items[0]
    if (item === undefined) throw new Error('fixture skill was not discovered')
    const changed = await h.service.setEnabled(
      a,
      { kind: 'plugin', pluginId: plugin.id },
      false,
      1,
      h.resolve,
    )
    expect(changed.snapshot.plugins[0]?.enabled).toBe(false)
    expect((await h.service.list(b, h.resolve)).plugins[0]?.enabled).toBe(true)
    const itemChanged = await h.service.setEnabled(
      a,
      { kind: 'skill', pluginId: plugin.id, itemId: item.id },
      false,
      2,
      h.resolve,
    )
    expect(itemChanged.snapshot.plugins[0]?.items[0]?.enabled).toBe(false)
    const reset = await h.service.resetOverride(
      a,
      { kind: 'skill', pluginId: plugin.id, itemId: item.id },
      3,
      h.resolve,
    )
    expect(reset.snapshot.plugins[0]?.items[0]?.enabled).toBe(true)
    const resetPlugin = await h.service.resetOverride(
      a,
      { kind: 'plugin', pluginId: plugin.id },
      reset.snapshot.revision,
      h.resolve,
    )
    expect(resetPlugin.snapshot.plugins[0]).toMatchObject({ enabled: true })
    expect(resetPlugin.snapshot.plugins[0]).not.toHaveProperty('override')
  })

  it('permits one local source to be associated independently with two workspaces', async () => {
    const h = await fixture()
    const a = { kind: 'workspace', workspaceId: workspaceId('a') } as const
    const b = { kind: 'workspace', workspaceId: workspaceId('b') } as const

    await h.service.importLocal(a, h.plugin, 0, h.resolve)
    const imported = await h.service.importLocal(b, h.plugin, 1, h.resolve)

    expect(imported.snapshot.plugins).toHaveLength(1)
    expect((await h.service.list(a, h.resolve)).plugins).toHaveLength(1)
  })

  it('rejects a global association for a root already owned by a workspace', async () => {
    const h = await fixture()
    const a = { kind: 'workspace', workspaceId: workspaceId('a') } as const
    await h.service.importLocal(a, h.plugin, 0, h.resolve)

    await expect(h.service.importLocal({ kind: 'global' }, h.plugin, 1, h.resolve))
      .rejects.toThrow('already associated')

    expect((await h.service.list(a, h.resolve)).revision).toBe(1)
  })

  it('rejects stale revisions, unknown scope and forged targets, then recovers after failure', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    const a = { kind: 'workspace', workspaceId: workspaceId('a') } as const
    const imported = await h.service.importLocal(global, h.plugin, 0, h.resolve)
    const plugin = imported.snapshot.plugins[0]
    if (plugin === undefined) throw new Error('fixture plugin was not imported')
    const skill = plugin.items[0]
    if (skill === undefined) throw new Error('fixture skill was not imported')
    await expect(
      h.service.setEnabled(a, { kind: 'plugin', pluginId: pluginId('missing') }, false, 1, h.resolve),
    ).rejects.toThrow('unknown plugin')
    await expect(
      h.service.list({ kind: 'workspace', workspaceId: workspaceId('missing') }, h.resolve),
    ).rejects.toThrow('unknown workspace')
    await expect(
      h.service.setEnabled(
        global,
        { kind: 'skill', pluginId: plugin.id, itemId: itemId('missing') },
        false,
        1,
        h.resolve,
      ),
    ).rejects.toThrow('unknown item')
    await expect(
      h.service.setEnabled(
        global,
        { kind: 'mcp', pluginId: plugin.id, itemId: skill.id },
        false,
        1,
        h.resolve,
      ),
    ).rejects.toThrow('unknown item')
    await expect(
      h.service.setEnabled(global, { kind: 'plugin', pluginId: plugin.id }, false, 0, h.resolve),
    ).rejects.toThrow('revision conflict')
    await expect(
      h.service.setEnabled(global, { kind: 'plugin', pluginId: plugin.id }, false, 1, h.resolve),
    ).resolves.toBeDefined()
  })

  it('rejects malformed durable state, preserves sources on removal, and refuses changed config', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    await writeFile(join(h.home, 'plugin-compat.json'), JSON.stringify({ version: 2 }))
    await expect(h.service.list(global, h.resolve)).rejects.toThrow('unsupported schema')
    await rm(join(h.home, 'plugin-compat.json'))
    const added = await h.service.importLocal(global, h.plugin, 0, h.resolve)
    const plugin = added.snapshot.plugins[0]
    if (plugin === undefined) throw new Error('fixture plugin was not imported')
    await h.service.remove(global, plugin.id, 1, h.resolve)
    await expect(writeFile(join(h.plugin, 'kept.txt'), 'yes')).resolves.toBeUndefined()
    const readded = await h.service.importLocal(global, h.plugin, 2, h.resolve)
    await writeFile(join(h.plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'changed' }))
    await expect(h.service.resolveForWorkspace(undefined)).rejects.toThrow('changed or is invalid')
    expect(readded.snapshot.plugins).toHaveLength(1)
  })

  it('rejects unrecognized durable fields and dangling persisted references', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    const state = join(h.home, 'plugin-compat.json')

    await writeFile(state, JSON.stringify({ version: 1, revision: 0, global: [], workspaces: {}, extra: true }))
    await expect(h.service.list(global, h.resolve)).rejects.toThrow('unsupported schema')

    await writeFile(state, JSON.stringify({ version: 1, revision: 0, global: [], workspaces: {} }))
    await h.service.importLocal(global, h.plugin, 0, h.resolve)
    const persisted = JSON.parse(await readFile(state, 'utf8')) as { workspaces: Record<string, unknown> }
    persisted.workspaces[h.a] = {
      plugins: [],
      overrides: { '00000000-0000-4000-8000-000000000000': { enabled: false } },
    }
    await writeFile(state, JSON.stringify(persisted))
    await expect(h.service.list(global, h.resolve)).rejects.toThrow('dangling override')
  })

  it('uses the workspace resolver once before commit and returns its committed snapshot', async () => {
    const h = await fixture()
    const workspaceScope = { kind: 'workspace', workspaceId: workspaceId('a') } as const
    let calls = 0
    const resolver = async (): Promise<string | undefined> => {
      calls++
      return calls === 1 ? h.a : undefined
    }

    const result = await h.service.importLocal(workspaceScope, h.plugin, 0, resolver)

    expect(calls).toBe(1)
    expect(result.snapshot.revision).toBe(1)
    expect(result.snapshot.plugins).toHaveLength(1)
  })

  it('drains an active mutation while disposal rejects queued and later work', async () => {
    const h = await fixture()
    const workspaceScope = { kind: 'workspace', workspaceId: workspaceId('a') } as const
    const secondPlugin = join(h.plugin, '..', 'plugin-second')
    await mkdir(join(secondPlugin, '.claude-plugin'), { recursive: true })
    await writeFile(join(secondPlugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'second' }))
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let started!: () => void
    const startedPromise = new Promise<void>((resolve) => { started = resolve })
    const resolver = async (id: WorkspaceId): Promise<string | undefined> => {
      if (id !== workspaceId('a')) return undefined
      started()
      await held
      return h.a
    }

    const active = h.service.importLocal(workspaceScope, h.plugin, 0, resolver)
    await startedPromise
    const queued = h.service.importLocal(workspaceScope, secondPlugin, 1, h.resolve)
    const disposing = h.handle.dispose()
    release()

    await expect(active).resolves.toMatchObject({ snapshot: { revision: 1 } })
    await expect(queued).rejects.toThrow('disposed')
    await expect(disposing).resolves.toBeUndefined()
    await expect(h.service.list({ kind: 'global' }, h.resolve)).rejects.toThrow('disposed')
  })

  it('serializes revisions across two services sharing one durable document', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    const imported = await h.service.importLocal(global, h.plugin, 0, h.resolve)
    const managed = imported.snapshot.plugins[0]
    if (managed === undefined) throw new Error('fixture plugin was not imported')
    const secondContext = new Context()
    contexts.push(secondContext)
    await secondContext.plugin(PluginCompatService, { home: h.home })

    await secondContext.pluginCompat.setEnabled(
      global,
      { kind: 'plugin', pluginId: managed.id },
      false,
      1,
      h.resolve,
    )
    await expect(
      h.service.setEnabled(global, { kind: 'plugin', pluginId: managed.id }, true, 1, h.resolve),
    ).rejects.toThrow('revision conflict')
  })

  it('resolves selected MCP and hook records with a private data directory for a canonical workspace', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    await writeFile(join(h.plugin, 'mcp.json'), JSON.stringify({ mcpServers: { local: { command: 'echo' } } }))
    await writeFile(join(h.plugin, 'hooks.json'), JSON.stringify({ hooks: {
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo hook' }] }],
    } }))
    await writeFile(
      join(h.plugin, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'fixture', skills: ['./skills'], mcpServers: './mcp.json', hooks: './hooks.json' }),
    )

    const imported = await h.service.importLocal(global, h.plugin, 0, h.resolve)
    const plugin = imported.snapshot.plugins[0]
    if (plugin === undefined) throw new Error('fixture plugin was not imported')
    const mcp = plugin.items.find(item => item.kind === 'mcp')
    const hook = plugin.items.find(item => item.kind === 'hook')
    if (mcp === undefined || hook === undefined) throw new Error('fixture plugin components were not imported')
    const mcpEnabled = await h.service.setEnabled(global, { kind: 'mcp', pluginId: plugin.id, itemId: mcp.id }, true, 1, h.resolve)
    await h.service.setEnabled(global, { kind: 'hook', pluginId: plugin.id, itemId: hook.id }, true, mcpEnabled.snapshot.revision, h.resolve)

    const resolved = await h.service.resolveForWorkspace(h.a)
    expect(resolved).toHaveLength(1)
    expect(resolved[0]).toMatchObject({ root: plugin.path, enabled: true })
    expect([...resolved[0]!.enabledItemIds]).toEqual(expect.arrayContaining(['skill:one', mcp.id, hook.id]))
    await expect(readFile(join(h.home, 'plugin-data', plugin.id))).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('rejects invalid imports, inherited removal, and a global reset without changing the document', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    const workspace = { kind: 'workspace', workspaceId: workspaceId('a') } as const
    const invalid = join(h.plugin, '..', 'invalid')
    await mkdir(invalid)
    await expect(h.service.importLocal(global, invalid, 0, h.resolve)).rejects.toThrow('invalid manifest')

    const imported = await h.service.importLocal(global, h.plugin, 0, h.resolve)
    const plugin = imported.snapshot.plugins[0]
    if (plugin === undefined) throw new Error('fixture plugin was not imported')
    await expect(h.service.remove(workspace, plugin.id, 1, h.resolve)).rejects.toThrow('inherited plugin')
    await expect(h.service.setEnabled(global, { kind: 'plugin', pluginId: plugin.id }, null, 1, h.resolve))
      .rejects.toThrow('global has no inherited value')
    expect((await h.service.list(global, h.resolve)).revision).toBe(1)
  })

  it('rejects invalid JSON and duplicate or dangling durable records before exposing them', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    const state = join(h.home, 'plugin-compat.json')
    await writeFile(state, '{')
    await expect(h.service.list(global, h.resolve)).rejects.toThrow('invalid JSON')

    await writeFile(state, JSON.stringify({ version: 1, revision: 0, global: [], workspaces: {} }))
    await h.service.importLocal(global, h.plugin, 0, h.resolve)
    const document = JSON.parse(await readFile(state, 'utf8')) as {
      global: Array<{ id: string; items: Array<{ id: string }> }>
      workspaces: Record<string, { plugins: unknown[]; overrides: Record<string, unknown> }>
    }
    const plugin = document.global[0]
    if (plugin === undefined) throw new Error('fixture plugin was not persisted')

    document.global.push({ ...plugin })
    await writeFile(state, JSON.stringify(document))
    await expect(h.service.list(global, h.resolve)).rejects.toThrow('duplicate plugin id')

    document.global.pop()
    document.global.push({ ...plugin, id: '00000000-0000-4000-8000-000000000000' })
    await writeFile(state, JSON.stringify(document))
    await expect(h.service.list(global, h.resolve)).rejects.toThrow('duplicate plugin source')

    document.global.pop()
    plugin.items.push({ ...plugin.items[0]! })
    await writeFile(state, JSON.stringify(document))
    await expect(h.service.list(global, h.resolve)).rejects.toThrow('duplicate plugin item id')

    plugin.items.pop()
    document.workspaces[h.a] = { plugins: [], overrides: { [plugin.id]: { items: {} } } }
    await writeFile(state, JSON.stringify(document))
    await expect(h.service.list(global, h.resolve)).rejects.toThrow('empty override')

    document.workspaces[h.a] = { plugins: [], overrides: { [plugin.id]: { items: { missing: false } } } }
    await writeFile(state, JSON.stringify(document))
    await expect(h.service.list(global, h.resolve)).rejects.toThrow('dangling item override')
  })

  it('removes global selections without disturbing a distinct workspace-local plugin', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    const workspace = { kind: 'workspace', workspaceId: workspaceId('b') } as const
    const second = join(h.plugin, '..', 'plugin-local')
    await mkdir(join(second, '.claude-plugin'), { recursive: true })
    await writeFile(join(second, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'local' }))

    const importedGlobal = await h.service.importLocal(global, h.plugin, 0, h.resolve)
    const globalPlugin = importedGlobal.snapshot.plugins[0]
    if (globalPlugin === undefined) throw new Error('global fixture plugin was not imported')
    const importedLocal = await h.service.importLocal(workspace, second, importedGlobal.snapshot.revision, h.resolve)
    expect(importedLocal.snapshot.plugins).toHaveLength(2)

    const removed = await h.service.remove(global, globalPlugin.id, importedLocal.snapshot.revision, h.resolve)
    expect(removed.snapshot.plugins).toEqual([])
    expect((await h.service.list(workspace, h.resolve)).plugins).toMatchObject([{ name: 'local', removable: true }])
  })

  it('removes a workspace-local plugin and clears its private override', async () => {
    const h = await fixture()
    const workspace = { kind: 'workspace', workspaceId: workspaceId('a') } as const
    const imported = await h.service.importLocal(workspace, h.plugin, 0, h.resolve)
    const plugin = imported.snapshot.plugins[0]
    if (plugin === undefined) throw new Error('workspace fixture plugin was not imported')
    const disabled = await h.service.setEnabled(
      workspace,
      { kind: 'plugin', pluginId: plugin.id },
      false,
      imported.snapshot.revision,
      h.resolve,
    )

    const removed = await h.service.remove(workspace, plugin.id, disabled.snapshot.revision, h.resolve)
    expect(removed.snapshot.plugins).toEqual([])
  })

  it('uses configured scan bounds and ignores a non-canonical session directory', async () => {
    const h = await fixture()
    const configured = new Context()
    contexts.push(configured)
    await configured.plugin(PluginCompatService, {
      home: h.home,
      maxFiles: 8,
      maxFileBytes: 1_024,
      maxTotalBytes: 4_096,
      maxEntries: 16,
    })
    const global = { kind: 'global' } as const
    await configured.pluginCompat.importLocal(global, h.plugin, 0, h.resolve)

    await expect(configured.pluginCompat.resolveForWorkspace(join(h.a, 'missing'))).resolves.toHaveLength(1)
    const plugin = (await configured.pluginCompat.list(global, h.resolve)).plugins[0]
    if (plugin === undefined) throw new Error('configured fixture plugin was not imported')
    const disabled = await configured.pluginCompat.setEnabled(
      global,
      { kind: 'plugin', pluginId: plugin.id },
      false,
      1,
      h.resolve,
    )
    await expect(configured.pluginCompat.resolveForWorkspace(undefined)).resolves.toEqual([])
    expect(disabled.snapshot.plugins[0]).toMatchObject({ enabled: false })
  })

  it('clears sparse persisted workspace overrides after updating a selected skill', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    const workspace = { kind: 'workspace', workspaceId: workspaceId('a') } as const
    const imported = await h.service.importLocal(global, h.plugin, 0, h.resolve)
    const plugin = imported.snapshot.plugins[0]
    const skill = plugin?.items[0]
    if (plugin === undefined || skill === undefined) throw new Error('fixture plugin skill was not imported')
    const state = join(h.home, 'plugin-compat.json')
    const document = JSON.parse(await readFile(state, 'utf8')) as {
      workspaces: Record<string, { plugins: unknown[]; overrides: Record<string, unknown> }>
    }
    document.workspaces[await realpath(h.a)] = { plugins: [], overrides: { [plugin.id]: { enabled: false } } }
    await writeFile(state, JSON.stringify(document))

    const selected = await h.service.setEnabled(
      workspace,
      { kind: 'skill', pluginId: plugin.id, itemId: skill.id },
      true,
      1,
      h.resolve,
    )
    const reset = await h.service.resetOverride(
      workspace,
      { kind: 'plugin', pluginId: plugin.id },
      selected.snapshot.revision,
      h.resolve,
    )
    expect(reset.snapshot.plugins[0]).not.toHaveProperty('override')

    const sparse = JSON.parse(await readFile(state, 'utf8')) as {
      workspaces: Record<string, { plugins: unknown[]; overrides: Record<string, unknown> }>
    }
    sparse.workspaces[await realpath(h.a)] = { plugins: [], overrides: { [plugin.id]: { enabled: false } } }
    await writeFile(state, JSON.stringify(sparse))
    const directReset = await h.service.resetOverride(
      workspace,
      { kind: 'plugin', pluginId: plugin.id },
      reset.snapshot.revision,
      h.resolve,
    )
    expect(directReset.snapshot.plugins[0]).not.toHaveProperty('override')
  })

  it('records supported plugin metadata and non-fatal scanner diagnostics', async () => {
    const h = await fixture()
    const global = { kind: 'global' } as const
    const diagnosed = join(h.plugin, '..', 'diagnosed')
    await mkdir(join(diagnosed, '.claude-plugin'), { recursive: true })
    await mkdir(join(diagnosed, 'skills', 'named'), { recursive: true })
    await writeFile(join(diagnosed, '.claude-plugin', 'plugin.json'), JSON.stringify({
      name: 'diagnosed', skills: './skills', unsupportedMetadata: true,
    }))
    await writeFile(join(diagnosed, 'skills', 'named', 'SKILL.md'), '---\nname: named\ndescription: Named\n---\nbody\n')

    const imported = await h.service.importLocal(global, diagnosed, 0, h.resolve)
    expect(imported.snapshot.plugins[0]).toMatchObject({
      name: 'diagnosed',
      items: [{ kind: 'skill', name: 'named' }],
      diagnostics: [expect.objectContaining({ code: 'unsupported-component' })],
    })

    const inferred = join(h.plugin, '..', 'inferred')
    await mkdir(join(inferred, 'skills', 'named'), { recursive: true })
    await writeFile(join(inferred, 'skills', 'named', 'SKILL.md'), '---\nname: named\ndescription: Named\n---\nbody\n')
    const inferredImported = await h.service.importLocal(global, inferred, imported.snapshot.revision, h.resolve)
    expect(inferredImported.snapshot.plugins[1]).toMatchObject({ name: 'inferred' })

    const state = join(h.home, 'plugin-compat.json')
    const document = JSON.parse(await readFile(state, 'utf8')) as {
      workspaces: Record<string, { plugins: unknown[]; overrides: Record<string, unknown> }>
    }
    document.workspaces[await realpath(h.a)] = { plugins: [], overrides: { [imported.snapshot.plugins[0]!.id]: {} } }
    await writeFile(state, JSON.stringify(document))
    await expect(h.service.list({ kind: 'workspace', workspaceId: workspaceId('a') }, h.resolve)).rejects.toThrow('empty override')
  })

  it('projects a valid root-directory inventory with its stable fallback display name', async () => {
    const h = await fixture()
    vi.resetModules()
    vi.doMock('../src/manifest.ts', async (importOriginal) => {
      const actual = await importOriginal<typeof import('../src/manifest.ts')>()
      return {
        ...actual,
        inspectLocalPlugin: () => ({
          id: 'claude:root', dialect: 'claude', root: '/', skills: [], mcpServers: [], languageServers: [], hooks: [], documents: [], capabilities: [],
          diagnostics: [], sources: [], fingerprint: 'root-fixture', valid: true,
        }),
      }
    })
    try {
      const { PluginCompatService: FreshPluginCompatService } = await import('../src/index.ts')
      const ctx = new Context()
      contexts.push(ctx)
      await ctx.plugin(FreshPluginCompatService, { home: h.home })
      const imported = await ctx.pluginCompat.importLocal({ kind: 'global' }, '/', 0, h.resolve)
      const plugin = imported.snapshot.plugins[0]
      expect(plugin).toMatchObject({ name: 'plugin', path: '/', removable: true })
      if (plugin === undefined) throw new Error('root fixture plugin was not imported')
      const removed = await ctx.pluginCompat.remove({ kind: 'global' }, plugin.id, imported.snapshot.revision, h.resolve)
      expect(removed.snapshot.plugins).toEqual([])
    } finally {
      vi.doUnmock('../src/manifest.ts')
      vi.resetModules()
    }
  })
})

describe('global integration settings', () => {
  const server = {
    serverName: 'notes', transport: 'streamable-http', url: 'http://127.0.0.1:8080/mcp',
    toolLoading: 'on-demand', toolCallTimeoutMs: 60_000,
  } as const

  it('rechecks the same local plugin and drops workspace grants only when the files change', async () => {
    const { service, plugin, resolve, a } = await fixture()
    const remote = join(plugin, '.mcp.json')
    await writeFile(remote, JSON.stringify({ mcpServers: { notes: { command: 'node' } } }))
    const added = await service.integrations({ action: 'import', revision: 0, path: plugin })
    const { id, items } = added.plugins[0]!
    const target = { kind: 'mcp', pluginId: id, itemId: items.find(item => item.kind === 'mcp')!.id } as const
    const workspace = { kind: 'workspace', workspaceId: workspaceId('a') } as const
    await service.setEnabled(workspace, target, true, 1, resolve)
    await service.setEnabled(workspace, { kind: 'plugin', pluginId: id }, true, 2, resolve)
    const update = { action: 'rescan', id, revision: 3 } as const
    expect((await service.integrations(update)).revision).toBe(3)
    expect((await service.resolveForWorkspace(a))[0]!.enabledItemIds.has(target.itemId)).toBe(true)
    await writeFile(remote, JSON.stringify({ mcpServers: { notes: { command: 'new-command' } } }))
    await expect(service.resolveForWorkspace(a)).rejects.toThrow('changed')
    const updated = await service.integrations(update)
    expect(updated.revision).toBe(4)
    expect(updated.plugins[0]?.id).toBe(id)
    expect(updated.plugins[0]?.items.map(item => item.enabled)).toEqual([false, false])
    expect((await service.list(workspace, resolve)).plugins[0]?.override).toBe(true)
    expect(await service.resolveForWorkspace(a)).toEqual([])
    await expect(service.integrations(update)).rejects.toThrow('revision conflict')
    await writeFile(join(plugin, '.claude-plugin', 'plugin.json'), '{"name":"other"}')
    await expect(service.integrations({ ...update, revision: 4 })).rejects.toThrow('identity changed')
    expect(await service.integrations({ action: 'list' })).toEqual(updated)
  })

  it('shares a pending MCP check and invalidates it when the reviewed server is deleted', async () => {
    const { service } = await fixture()
    const received = Promise.withResolvers<ServerResponse>()
    const requests = vi.fn()
    const host = createServer((_request, response) => {
      requests()
      received.resolve(response)
    })
    await new Promise<void>((resolve) => { host.listen(0, '127.0.0.1', resolve) })
    try {
      const address = host.address()
      if (!address || typeof address === 'string') throw new Error('Expected an HTTP port')
      const url = 'http://127.0.0.1:' + String(address.port) + '/mcp'
      await service.integrations({ action: 'server', revision: 0, change: { action: 'save', server: { ...server, url }, replace: false } })
      const test = { action: 'test', revision: 1, serverName: 'notes' } as const
      const checks = Promise.allSettled([service.integrations(test), service.integrations(test)])
      const response = await received.promise
      await service.integrations({ action: 'server', revision: 1, change: { action: 'delete', serverName: 'notes' } })
      response.writeHead(403).end()
      expect((await checks).map(item => item.status)).toEqual(['rejected', 'rejected'])
      expect(requests).toHaveBeenCalledOnce()
    } finally {
      host.closeAllConnections()
      await new Promise<void>((resolve) => { host.close(() => { resolve() }) })
    }
  })

  it('keeps header values write-only, fences stale clients and requires fresh consent after an edit', async () => {
    const { service, home, plugin } = await fixture()
    const save = { action: 'save', server, replace: false, values: { Authorization: 'Bearer private-test-value' } } as const
    const added = await service.integrations({ action: 'server', revision: 0, change: save })
    expect(added.servers).toEqual([{ server, enabled: false, keys: ['Authorization'] }])
    await expect(service.integrations({ action: 'server', revision: 0, change: save })).rejects.toThrow('revision conflict')
    await expect(service.integrations({ action: 'server', revision: 1, change: save })).rejects.toThrow('name conflict')
    const enabled = await service.integrations({ action: 'server', revision: 1, change: { action: 'toggle', serverName: 'notes', enabled: true } })
    expect(enabled.servers[0]?.enabled).toBe(true)
    const edit = { action: 'save', replace: true, server: { ...server, toolCallTimeoutMs: 2000 } } as const
    await expect(service.integrations({ action: 'server', revision: 2, change: {
      ...edit, server: { ...server, url: 'https://other.example.org/mcp' },
    } })).rejects.toThrow('Replace credentials')
    const modified = await service.integrations({ action: 'server', revision: 2, change: edit })
    expect(modified.servers).toEqual([{ server: edit.server, enabled: false, keys: ['Authorization'] }])
    expect(await readFile(join(home, 'plugin-compat.json'), 'utf8')).toContain('Bearer private-test-value')
    const imported = await service.integrations({ action: 'import', revision: 3, path: plugin })
    const id = imported.plugins[0]!.id
    const disabled = await service.integrations({ action: 'enable', revision: 4, target: { kind: 'plugin', pluginId: id }, enabled: false })
    expect(disabled.plugins[0]?.enabled).toBe(false)
    const removed = await service.integrations({ action: 'remove', revision: 5, id })
    expect(removed.plugins).toEqual([])
    const empty = await service.integrations({ action: 'server', revision: 6, change: { action: 'delete', serverName: 'notes' } })
    expect(empty.servers).toEqual([])
    expect(await service.integrations({ action: 'list' })).toEqual(empty)
    expect(await readFile(join(home, 'plugin-compat.json'), 'utf8')).not.toContain('Bearer private-test-value')
  })

  it('rejects unsafe endpoints, malformed command settings and invalid header values before writing', async () => {
    const { service } = await fixture()
    for (const entry of [
      { ...server, url: 'file:///etc/hosts' }, { ...server, url: 'https://key@host/mcp' },
      { ...server, url: 'https://host/mcp?key=secret' }, { ...server, serverName: 'bad / name' },
      { ...server, toolCallTimeoutMs: 0 },
      { serverName: 'local', transport: 'stdio', toolLoading: 'eager', toolCallTimeoutMs: 1000, args: [], command: '  ', cwd: '' } as const,
    ]) {
      await expect(service.integrations({ action: 'server', revision: 0, change: { action: 'save', server: entry, replace: false } })).rejects.toThrow('Invalid MCP')
    }
    await expect(service.integrations({ action: 'server', revision: 0, change: {
      action: 'save', server, replace: false, values: { Authorization: 'x\r\nBad: value' },
    } })).rejects.toThrow('Invalid MCP')
    expect((await service.integrations({ action: 'list' })).revision).toBe(0)
  })
})

it('installs a catalog plugin without executing its servers and keeps the rest of the plugin after removing one', async () => {
  const { service, home } = await fixture()
  const { create } = await import('tar')
  const source = join(home, 'repo-HEAD', 'plugins', 'notes')
  await mkdir(join(source, '.codex-plugin'), { recursive: true })
  await mkdir(join(source, 'skills', 'notes'), { recursive: true })
  await writeFile(join(source, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'notes', apps: './.app.json' }))
  await writeFile(join(source, '.app.json'), '{}')
  await writeFile(join(source, 'skills', 'notes', 'SKILL.md'), '---\nname: notes\ndescription: Read notes.\n---\nRead a note.')
  await writeFile(join(source, '.mcp.json'), JSON.stringify({ mcpServers: {
    notes: { type: 'http', url: 'https://notes.example/mcp?client=private-client', oauth_resource: 'https://notes.example/mcp?client=private-client' },
  } }))
  const file = join(home, 'fixture.tgz')
  await create({ cwd: home, gzip: true, file }, ['repo-HEAD'])
  const archive = await readFile(file)
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const address = url instanceof Request ? url.url : url.toString()
    if (address.includes('codeload.github.com')) return new Response(new Uint8Array(archive))
    if (address.includes('.claude-plugin')) return new Response(null, { status: 404 })
    return Response.json({ plugins: [
      { name: 'notes', source: { source: 'local', path: './plugins/notes' } },
      { name: 'bad', source: '../other' }, { name: 'remote', source: { source: 'url', url: 'https://example.invalid' } },
    ] })
  })
  try {
    const baseline = await service.integrations({ action: 'list' })
    expect(baseline.repositories?.map(item => item.origin)).toEqual(['claude', 'codex'])
    const repo = 'team/catalog'
    const add = { action: 'repository', operation: 'add', repo, revision: 0 } as const
    await expect(service.integrations({ ...add, repo: 'http://localhost/x' })).rejects.toThrow('owner/name')
    expect(network).not.toHaveBeenCalled()
    const added = await service.integrations({ ...add, repo: 'https://github.com/Team/Catalog.git' })
    expect(added.repositories?.at(-1)?.plugins).toEqual([{ name: 'notes', path: 'plugins/notes' }])
    const installed = await service.integrations({ action: 'install', repo, name: 'notes', revision: 1 })
    expect(installed.plugins[0]?.items.map(item => [item.kind, item.enabled])).toEqual([['skill', true], ['mcp', false]])
    expect(installed.servers[0]?.oauth).toBe('available')
    expect(JSON.stringify(installed)).not.toContain('private-client')
    expect(await service.integrations({ action: 'list' })).toEqual(installed)
    const serverName = installed.servers[0]!.server.serverName
    const changed = await service.integrations({ action: 'server', revision: 2, change: { action: 'tool', serverName, tool: 'admin.reset', enabled: false } })
    expect(changed.servers[0]?.server.disabledTools).toEqual(['admin.reset'])
    const enabled = await service.integrations({ action: 'server', revision: 3, change: { action: 'toggle', serverName, enabled: true } })
    expect(enabled.plugins[0]?.items[1]?.enabled).toBe(true)
    const removed = await service.integrations({ action: 'server', revision: 4, change: { action: 'delete', serverName } })
    expect(removed.servers).toEqual([])
    expect(removed.plugins[0]?.items.map(item => item.kind)).toEqual(['skill'])
    const final = await service.integrations({ ...add, operation: 'remove', revision: 5 })
    expect(final.repositories).toEqual(baseline.repositories)
    expect(await service.integrations({ action: 'list' })).toEqual(final)
  } finally {
    network.mockRestore()
  }
})

it('detects OAuth, exchanges a matching callback and forgets the private bearer token on disconnect', async () => {
  const { service, home } = await fixture()
  let origin = ''
  let endpoint = ''
  let verifier = ''
  const auth = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/mcp') {
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource/mcp"' }).end('{}')
    } else if (req.url?.startsWith('/.well-known/oauth-protected-resource')) {
      res.end(JSON.stringify({ resource: endpoint, authorization_servers: [origin] }))
    } else if (req.url?.startsWith('/.well-known/oauth-authorization-server')) {
      res.end(JSON.stringify({
        issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
        grant_types_supported: ['authorization_code'], token_endpoint_auth_methods_supported: ['none'],
      }))
    } else if (req.url === '/token') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => { body += chunk })
      req.on('end', () => {
        verifier = new URLSearchParams(body).get('code_verifier') ?? ''
        res.end(JSON.stringify({ access_token: 'fixture-private-token', token_type: 'Bearer' }))
      })
    } else res.writeHead(404).end('{}')
  })
  await new Promise<void>((resolve) => { auth.listen(0, '127.0.0.1', resolve) })
  try {
    const address = auth.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    origin = 'http://127.0.0.1:' + String(address.port)
    endpoint = origin + '/mcp'
    const serverName = 'notes'
    const server = { serverName, url: endpoint, toolLoading: 'eager', transport: 'streamable-http', toolCallTimeoutMs: 1000 } as const
    await service.integrations({ action: 'server', revision: 0, change: { action: 'save', replace: false, server } })
    const tested = await service.integrations({ action: 'test', revision: 1, serverName })
    expect(tested.test?.oauth).toBe(true)
    const login = await service.integrations({ action: 'authorize', clientId: 'fixture', revision: 1, serverName })
    const link = new URL(login.authorizationUrl!)
    expect(link.searchParams.get('code_challenge_method')).toBe('S256')
    const callback = new URL(link.searchParams.get('redirect_uri')!)
    callback.searchParams.set('code', 'test-code')
    expect((await fetch(callback)).status).toBe(400)
    callback.searchParams.set('state', link.searchParams.get('state')!)
    callback.searchParams.set('iss', origin)
    expect((await fetch(callback)).status).toBe(200)
    const connected = await service.integrations({ action: 'finish', revision: 1, serverName })
    expect(verifier.length).toBeGreaterThan(40)
    expect(connected.servers[0]?.oauth).toBe('connected')
    expect(JSON.stringify(connected)).not.toContain('fixture-private-token')
    const path = join(home, 'plugin-compat.json')
    expect(await readFile(path, 'utf8')).toContain('Bearer fixture-private-token')
    const disconnected = await service.integrations({ action: 'server', revision: 2, change: { action: 'disconnect', serverName } })
    expect(disconnected.servers[0]?.oauth).toBe('available')
    expect(await readFile(path, 'utf8')).not.toContain('fixture-private-token')
  } finally {
    auth.closeAllConnections()
    await new Promise<void>((resolve) => { auth.close(() => { resolve() }) })
  }
})

it('asks for the values a publisher leaves open, keeps them private and starts the server only once they are complete', async () => {
  const { service, home, plugin, resolve } = await fixture()
  await writeFile(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: {
    notes: { url: '${NOTES_HOST}/mcp', headers: { Authorization: 'token ${NOTES_KEY}', 'X-Mode': '${NOTES_MODE:-read}' } },
  } }))
  const added = await service.integrations({ action: 'import', revision: 0, path: plugin })
  const { server: { serverName }, variables } = added.servers[0]!
  expect(variables).toEqual([
    { name: 'NOTES_HOST', required: true, set: false }, { name: 'NOTES_KEY', required: true, set: false }, { name: 'NOTES_MODE', required: false, set: false },
  ])
  const change = (revision: number, change: ServerChange) => service.integrations({ action: 'server', revision, change })
  const toggle = { action: 'toggle', serverName, enabled: true } as const
  await expect(change(1, toggle)).rejects.toThrow('Enter NOTES_HOST, NOTES_KEY')
  const { id, items } = added.plugins[0]!
  const target = { kind: 'mcp', pluginId: id, itemId: items.find(item => item.kind === 'mcp')!.id } as const
  await expect(service.integrations({ action: 'enable', revision: 1, target, enabled: true })).rejects.toThrow('Enter NOTES_HOST, NOTES_KEY')
  await expect(service.integrations({ action: 'test', revision: 1, serverName })).rejects.toThrow('Enter NOTES_HOST, NOTES_KEY')
  const inputs = (values: Record<string, string>) => ({ action: 'inputs', serverName, inputs: values }) as const
  await expect(change(1, inputs({ OTHER: 'x' }))).rejects.toThrow('Unknown MCP server value')
  await expect(change(1, inputs({ NOTES_KEY: 'a\nb' }))).rejects.toThrow('single line')
  await expect(change(1, inputs({ NOTES_KEY: 'private-key', NOTES_HOST: 'ftp://notes.example' }))).rejects.toThrow('must use http or https')
  const filled = await change(1, inputs({ NOTES_KEY: 'private-key', NOTES_HOST: 'https://notes.example' }))
  expect(filled.servers[0]?.variables?.map(item => item.set)).toEqual([true, true, false])
  expect(JSON.stringify(filled)).not.toContain('private-key')
  expect(await readFile(join(home, 'plugin-compat.json'), 'utf8')).toContain('private-key')
  expect((await change(2, toggle)).servers[0]?.enabled).toBe(true)
  // Removing a required value turns the server off again.
  const cleared = await change(3, inputs({ NOTES_KEY: '' }))
  expect(cleared.servers[0]).toMatchObject({ enabled: false, variables: [{ set: true }, { set: false }, { set: false }] })
  // A workspace approval cannot start a server that lacks a value either.
  expect((await service.resolveForWorkspace(undefined))[0]?.enabledItemIds.has(target.itemId) ?? false).toBe(false)
  await expect(service.setEnabled({ kind: 'workspace', workspaceId: workspaceId('a') }, target, true, 4, resolve)).rejects.toThrow('Enter NOTES_KEY')
})

it('turns off a server saved before fi asked for its values, instead of sending the placeholder', async () => {
  const { service, home, plugin } = await fixture()
  await writeFile(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { notes: { url: 'https://notes.example/mcp', headers: { Authorization: '${NOTES_KEY}' } } } }))
  await service.integrations({ action: 'import', revision: 0, path: plugin })
  const path = join(home, 'plugin-compat.json')
  const doc = JSON.parse(await readFile(path, 'utf8')) as { global: { items: { enabled: boolean; mcp?: { variables?: unknown } }[] }[] }
  for (const item of doc.global[0]!.items) if (item.mcp) { item.enabled = true; delete item.mcp.variables }
  await writeFile(path, JSON.stringify(doc))
  expect((await service.integrations({ action: 'list' })).servers[0]).toMatchObject({ enabled: false, variables: [{ name: 'NOTES_KEY', required: true, set: false }] })
})

it('offers components a newer fi supports without approving them or resetting the reviewed ones', async () => {
  const { service, home, plugin } = await fixture()
  await mkdir(join(plugin, 'commands'))
  await writeFile(join(plugin, 'commands', 'ship.md'), 'Ship it.')
  const added = await service.integrations({ action: 'import', revision: 0, path: plugin })
  const id = added.plugins[0]!.id
  expect(added.plugins[0]!.items.map(item => [item.kind, item.enabled])).toContainEqual(['prompt', true])
  const path = join(home, 'plugin-compat.json')
  const doc = JSON.parse(await readFile(path, 'utf8')) as { global: { documentsFingerprint?: string; items: { kind: string }[] }[] }
  const [stored] = doc.global
  delete stored!.documentsFingerprint
  stored!.items = stored!.items.filter(item => item.kind !== 'prompt')
  await writeFile(path, JSON.stringify(doc))
  // The files are unchanged, so existing sessions and approvals keep working.
  expect((await service.resolveForWorkspace(undefined))).toHaveLength(1)
  expect((await service.contents({ kind: 'installed', id })).changed).toBeUndefined()
  const updated = await service.integrations({ action: 'rescan', revision: 1, id })
  expect(updated.plugins[0]!.items.map(item => [item.kind, item.enabled])).toEqual([['skill', true], ['prompt', false]])
  expect((await service.integrations({ action: 'rescan', revision: 2, id })).revision).toBe(2)
  await writeFile(join(plugin, 'commands', 'ship.md'), 'Ship something else.')
  await expect(service.resolveForWorkspace(undefined)).rejects.toThrow('changed')
  expect((await service.contents({ kind: 'installed', id })).changed).toBe(true)
  const reset = await service.integrations({ action: 'rescan', revision: 2, id })
  expect(reset.plugins[0]!.items.map(item => item.enabled)).toEqual([false, false])
})

it('signs in with the person\'s own client, declared scopes and callback, then renews the token before a session needs it', async () => {
  const { service, home, plugin, ctx } = await fixture()
  let origin = ''
  const exchanges: Record<string, string>[] = []
  const replies = [
    { access_token: 'private-first', refresh_token: 'private-refresh', expires_in: 60 },
    { access_token: 'private-second', expires_in: 7200 },
  ]
  const auth = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url?.startsWith('/.well-known/oauth-protected-resource')) {
      res.end(JSON.stringify({ resource: origin + '/mcp', authorization_servers: [origin] }))
    } else if (req.url?.startsWith('/.well-known/oauth-authorization-server')) {
      res.end(JSON.stringify({
        issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
        grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['client_secret_post'],
      }))
    } else if (req.url === '/token') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => { body += chunk })
      req.on('end', () => {
        exchanges.push(Object.fromEntries(new URLSearchParams(body)))
        const reply = replies.shift()
        res.writeHead(reply ? 200 : 400).end(JSON.stringify(reply ? { ...reply, token_type: 'Bearer' } : { error: 'invalid_grant' }))
      })
    } else res.writeHead(404).end('{}')
  })
  const listen = async (host: ReturnType<typeof createServer>): Promise<number> => {
    await new Promise<void>((resolve) => { host.listen(0, '127.0.0.1', resolve) })
    const address = host.address()
    if (!address || typeof address === 'string') throw new Error('no address')
    return address.port
  }
  origin = 'http://127.0.0.1:' + String(await listen(auth))
  // Reserve a free port for the fixed callback, then release it.
  const probe = createServer()
  const callbackPort = await listen(probe)
  await new Promise<void>((resolve) => { probe.close(() => { resolve() }) })
  try {
    await writeFile(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { mail: {
      url: origin + '/mcp', scopes: ['mail.read', 'mail.send'], oauth: { callback_port: callbackPort, client_id: '<CLIENT_ID>', client_secret: '<CLIENT_SECRET>' },
    } } }))
    const added = await service.integrations({ action: 'import', revision: 0, path: plugin })
    const { server: { serverName }, signIn } = added.servers[0]!
    const callback = `http://localhost:${callbackPort}/callback`
    expect(signIn).toEqual({ needsClient: true, callback, scopes: ['mail.read', 'mail.send'] })
    await expect(service.integrations({ action: 'authorize', revision: 1, serverName })).rejects.toThrow('OAuth client you registered')
    const login = await service.integrations({ action: 'authorize', revision: 1, serverName, clientId: 'mine', clientSecret: 'private-secret' })
    const link = new URL(login.authorizationUrl!)
    expect(Object.fromEntries(link.searchParams)).toMatchObject({ client_id: 'mine', redirect_uri: callback, scope: 'mail.read mail.send' })
    const reply = new URL(callback.replace('localhost', '127.0.0.1'))
    reply.search = new URLSearchParams({ code: 'test-code', state: link.searchParams.get('state')!, iss: origin }).toString()
    expect((await fetch(reply)).status).toBe(200)
    const connected = await service.integrations({ action: 'finish', revision: 1, serverName })
    expect(connected.servers[0]).toMatchObject({ oauth: 'connected', signIn: { needsClient: false } })
    expect(JSON.stringify(connected)).not.toContain('private-')
    await service.integrations({ action: 'server', revision: 2, change: { action: 'toggle', serverName, enabled: true } })

    const path = join(home, 'plugin-compat.json')
    const start = () => service.integrations({ action: 'test', revision: 3, serverName })
    // Concurrent sessions share one renewal, and a rotating refresh token is used once.
    await Promise.all([start(), service.integrations({ action: 'test', revision: 3, serverName })])
    expect(exchanges.map(({ grant_type: grant, client_secret: secret }) => [grant, secret])).toEqual([
      ['authorization_code', 'private-secret'], ['refresh_token', 'private-secret'],
    ])
    expect(exchanges[1]).toMatchObject({ refresh_token: 'private-refresh', resource: origin + '/mcp' })
    const saved = await readFile(path, 'utf8')
    expect(saved).toContain('Bearer private-second')
    expect(saved).not.toContain('private-first')
    expect((await service.integrations({ action: 'list' })).revision).toBe(3)
    await start()
    expect(exchanges).toHaveLength(2)

    // A refused renewal keeps the old token, so the server itself reports the expired sign-in.
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    await writeFile(path, saved.replace(/"expiresAt": \d+/, '"expiresAt": 1'))
    await start()
    expect(exchanges).toHaveLength(3)
    expect(await readFile(path, 'utf8')).toContain('Bearer private-second')
    warn.mockRestore()
    const disconnected = await service.integrations({ action: 'server', revision: 3, change: { action: 'disconnect', serverName } })
    expect(disconnected.servers[0]).toMatchObject({ oauth: 'available', enabled: false, signIn: { needsClient: true } })
    expect(await readFile(path, 'utf8')).not.toContain('private-')
  } finally {
    auth.closeAllConnections()
    await new Promise<void>((resolve) => { auth.close(() => { resolve() }) })
  }
}, 15_000)
