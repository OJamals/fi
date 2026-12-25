/** Language servers from Claude plugins: reading declarations, saved plugins and what a session receives. */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import Lsp, { LspProviderId } from '@deepseek-ai/dsh-lsp'
import { SessionId } from '@deepseek-ai/dsh-session'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as LspTool from '@deepseek-ai/dsh-tool-lsp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { PluginCompatService } from '../src/index.ts'
import { readLanguageServer } from '../src/language-server-manifest.ts'
import { inspectLocalPlugin } from '../src/manifest.ts'
import type { ManagedPlugin, ManagedPluginItemId } from '../src/types.ts'

const SERVER = fileURLToPath(new URL('./fixtures/language-server.mjs', import.meta.url))
const MISSING = 'fi-test-language-server-that-does-not-exist'
/** A server that answers with `line`, so a result names the server it came from. */
const answering = (line: number, ...extensions: string[]) => ({
  command: process.execPath, args: [SERVER, String(line)],
  extensionToLanguage: Object.fromEntries((extensions.length ? extensions : ['.ts']).map(extension => [extension, 'typescript'])),
})

async function folder(files: Readonly<Record<string, unknown>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-language-servers-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await write(root, files)
  return root
}

async function write(root: string, files: Readonly<Record<string, unknown>>): Promise<void> {
  for (const [path, body] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), typeof body === 'string' ? body : JSON.stringify(body))
  }
}

const plugin = (name: string, lspServers?: unknown, files: Readonly<Record<string, unknown>> = {}) =>
  folder({ '.claude-plugin/plugin.json': { name, lspServers }, ...files })

describe('reading a declaration', () => {
  const base = { command: 'server', extensionToLanguage: { '.ts': 'typescript' } }

  it('keeps launch settings and names the ones without an effect', () => {
    expect(readLanguageServer({
      ...base, args: ['--stdio'], env: { LEVEL: 'info' }, transport: 'socket', initializationOptions: { a: 1 },
      startupTimeout: 120_000, shutdownTimeout: 3_000_000_000, settings: {}, restartOnCrash: false,
    })).toEqual({
      ...base, args: ['--stdio'], env: { LEVEL: 'info' }, initializationOptions: { a: 1 },
      startupTimeoutMs: 120_000, shutdownTimeoutMs: 2_147_483_647, ignored: ['settings', 'restartOnCrash'],
    })
    expect(readLanguageServer({ ...base, startupTimeout: 1.5, shutdownTimeout: 0 }))
      .toEqual({ ...base, args: [], env: {}, ignored: ['startupTimeout', 'shutdownTimeout'] })
  })

  it('matches extensions without case, preferring the lowercase spelling', () => {
    expect(readLanguageServer({ command: 'clangd', extensionToLanguage: { '.C': 'cpp', '.c': 'c', '.h': 'c', '.H': 'c', '.d.ts': 'typescript', cpp: 'cpp' } }))
      .toMatchObject({ extensionToLanguage: { '.c': 'c', '.h': 'c' }, ignored: ['.d.ts', 'cpp', '.C'] })
  })

  it.each([
    ['no command', { extensionToLanguage: base.extensionToLanguage }, 'must define a command'],
    ['a relative command', { ...base, command: './bin/server' }, 'program name or an absolute path'],
    ['an unknown transport', { ...base, transport: 'pipe' }, 'does not support its transport "pipe"'],
    ['malformed arguments', { ...base, args: '--stdio' }, 'list of text'],
    ['a malformed environment', { ...base, env: { PORT: 1 } }, 'must map valid names to text'],
    ['an invalid variable name', { ...base, env: { 'A=B': 'x' } }, 'must map valid names to text'],
    ['a value only the Host has', { ...base, env: { TOKEN: '${HOME}' }, args: ['${SECRET}'] }, 'needs a value for SECRET, HOME'],
    ['no extensions', { command: 'server' }, 'names no file extension'],
    ['only extensions fi cannot match', { ...base, extensionToLanguage: { '.d.ts': 'typescript' } }, 'names no file extension'],
    ['a blank language', { ...base, extensionToLanguage: { '.ts': ' ' } }, 'map file extensions to language names'],
    ['malformed extensions', { ...base, extensionToLanguage: ['.ts'] }, 'map file extensions to language names'],
  ])('refuses %s', (_case, entry, problem) => {
    expect(readLanguageServer(entry)).toEqual({ problem: expect.stringContaining(problem) as string })
  })

  it('accepts a program in a directory that is known only when a session starts', () => {
    expect(readLanguageServer({ ...base, command: '${CLAUDE_PLUGIN_DATA}/server' })).toMatchObject({ command: '${CLAUDE_PLUGIN_DATA}/server' })
  })
})

describe('scanning a plugin', () => {
  const server = (command: string) => ({ command, extensionToLanguage: { '.ts': 'typescript' } })
  const commands = (root: string) => inspectLocalPlugin(root).languageServers.map(item => [item.id, item.declaration.command])

  it('combines .lsp.json with the manifest, which wins for a repeated name', async () => {
    const root = await plugin('both', ['./more.json', { second: server('manifest') }], {
      '.lsp.json': { first: server('file'), second: server('file') }, 'more.json': { third: server('${CLAUDE_PLUGIN_ROOT}/bin/third') },
    })
    const inventory = inspectLocalPlugin(root)
    expect(inventory.valid).toBe(true)
    expect(commands(root)).toEqual([['lsp:first', 'file'], ['lsp:second', 'manifest'], ['lsp:third', join(inventory.root, 'bin/third')]])
    expect(inventory.capabilities.map(item => [item.id, item.status])).toEqual([
      ['lsp:first', 'supported'], ['lsp:second', 'supported'], ['lsp:third', 'supported'],
    ])
  })

  it('covers separate files with their own digest and leaves the fingerprint of saved plugins alone', async () => {
    const root = await plugin('digest')
    const before = inspectLocalPlugin(root)
    expect(before.languageServersFingerprint).toBeUndefined()
    await write(root, { '.lsp.json': { a: server('a') } })
    const added = inspectLocalPlugin(root)
    await write(root, { '.lsp.json': { a: server('b') } })
    const changed = inspectLocalPlugin(root)
    expect([added.fingerprint, changed.fingerprint]).toEqual([before.fingerprint, before.fingerprint])
    expect(added.languageServersFingerprint).toMatch(/^[0-9a-f]{64}$/)
    expect(changed.languageServersFingerprint).not.toBe(added.languageServersFingerprint)
  })

  it('recognizes a plugin that holds nothing but .lsp.json', async () => {
    const root = await folder({ '.lsp.json': { liquid: server('shopify') } })
    expect(inspectLocalPlugin(root)).toMatchObject({ dialect: 'claude', valid: true })
    expect(commands(root)).toEqual([['lsp:liquid', 'shopify']])
  })

  it('lists an unusable server with its reason and keeps the rest of the plugin', async () => {
    const root = await plugin('partial', ['../outside.json', './broken.json', 7, { good: server('good'), bad: { command: 'bad' }, text: 'x' }], { 'broken.json': '{' })
    const inventory = inspectLocalPlugin(root)
    expect(inventory.valid).toBe(true)
    expect(commands(root)).toEqual([['lsp:good', 'good']])
    expect(inventory.capabilities.map(item => [item.id, item.kind, item.status, item.reason])).toEqual([
      ['lsp:good', 'lsp', 'supported', undefined],
      ['lsp:bad', 'lsp', 'unsupported', 'it names no file extension fi can match'],
      ['lsp:text', 'lsp', 'unsupported', 'its settings must be an object'],
      ['component:lspServers', 'component', 'unsupported', expect.stringMatching(/must start with \.\/.*invalid JSON.*declared by name/)],
    ])
  })

  it('leaves Codex plugins as they were', async () => {
    const root = await folder({ '.codex-plugin/plugin.json': { name: 'codex' }, '.lsp.json': { a: server('a') } })
    const inventory = inspectLocalPlugin(root)
    expect(inventory.languageServers).toEqual([])
    expect(inventory.capabilities).toMatchObject([{ id: 'component:lspServers', status: 'unsupported', reason: 'fi does not use .lsp.json' }])
  })
})

async function host({ lsp = false, programs = true } = {}) {
  const home = await folder({})
  const workspace = await folder({ 'subject.ts': 'const subject = 1\n'.repeat(20), 'subject.go': 'package main\n'.repeat(20) })
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(LocalFileSystem)
  if (programs) await ctx.plugin(LocalSubprocessRuntime)
  if (lsp) await ctx.plugin(Lsp)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(PluginCompatService, { home })
  const service = ctx.pluginCompat
  const revision = async () => (await service.integrations({ action: 'list' })).revision
  const install = async (path: string): Promise<ManagedPlugin> =>
    (await service.integrations({ action: 'import', revision: await revision(), path })).plugins.at(-1)!
  const toggle = async (target: ManagedPlugin, name: string, enabled = true): Promise<void> => {
    await service.integrations({ action: 'enable', revision: await revision(), enabled,
      target: { kind: 'lsp', pluginId: target.id, itemId: `lsp:${name}` as ManagedPluginItemId } })
  }
  let sessions = 0
  const open = async () => {
    const handle = await ctx.agents.create({ sessionId: SessionId(`language-${++sessions}`), meta: { cwd: workspace } })
    return { agent: handle.agent, close: () => handle.dispose() }
  }
  const tool = (agent: Agent) => ctx.tools.schemas(agent).some(schema => schema.name === 'lsp')
  /** Line the server answered with, counted from one as the model sees it. */
  const ask = async (agent: Agent, filePath = 'subject.ts') => {
    const result = await ctx.tools.execute({
      callId: ToolCallId('ask'), name: 'lsp', agent, signal: new AbortController().signal,
      arguments: { operation: 'goToDefinition', file_path: filePath, line: 1, character: 7 },
    })
    const text = JSON.stringify(result.content)
    return result.isError ? text : Number(/subject\.\w+:(\d+)/.exec(text)?.[1])
  }
  return { ctx, home, workspace, service, install, toggle, open, tool, ask }
}

describe('saved plugins', () => {
  it('installs a plugin with only a language server and keeps it off until a person turns it on', async () => {
    const { install, toggle, open, tool, ask } = await host()
    const installed = await install(await plugin('only', { ts: answering(4) }))
    expect(installed.items).toMatchObject([{ id: 'lsp:ts', kind: 'lsp', name: 'ts', enabled: false }])
    const before = await open()
    expect(tool(before.agent)).toBe(false)
    await toggle(installed, 'ts')
    const after = await open()
    expect([tool(before.agent), tool(after.agent), await ask(after.agent)]).toEqual([false, true, 5])
  })

  it('loads a plugin saved by an earlier version and offers its servers after an update from disk', async () => {
    const { home, service, install } = await host()
    const root = await plugin('earlier', { inline: answering(1) }, {
      '.lsp.json': { file: answering(2, '.go') }, 'skills/read/SKILL.md': '---\nname: read\ndescription: Read.\n---\nRead.\n',
    })
    const { id } = await install(root)
    const path = join(home, 'plugin-compat.json')
    const document = JSON.parse(await readFile(path, 'utf8')) as { global: [{ languageServersFingerprint?: string; items: { kind: string }[] }] }
    const [stored] = document.global
    expect(stored.languageServersFingerprint).toMatch(/^[0-9a-f]{64}$/)
    delete stored.languageServersFingerprint
    stored.items = stored.items.filter(item => item.kind !== 'lsp')
    await writeFile(path, JSON.stringify(document))

    expect(await service.resolveForWorkspace(undefined)).toHaveLength(1)
    expect((await service.contents({ kind: 'installed', id })).changed).toBeUndefined()
    const updated = await service.integrations({ action: 'rescan', revision: 1, id })
    expect(updated.plugins[0]!.items.map(item => [item.id, item.enabled])).toEqual([['skill:read', true], ['lsp:file', false], ['lsp:inline', false]])

    // A different program in the reviewed file needs a new approval.
    await write(root, { '.lsp.json': { file: { ...answering(2, '.go'), command: 'other' } } })
    expect((await service.contents({ kind: 'installed', id })).changed).toBe(true)
    await expect(service.resolveForWorkspace(undefined)).rejects.toThrow('changed')
    const reset = await service.integrations({ action: 'rescan', revision: 2, id })
    expect(reset.plugins[0]!.items.map(item => item.enabled)).toEqual([false, false, false])
  })

  it('names a program that is not installed each time the page reads the plugin', async () => {
    const { ctx, service, install } = await host()
    const { id } = await install(await plugin('probe', {
      present: answering(1), absent: { command: MISSING, args: ['--stdio'], env: { LEVEL: 'info' }, extensionToLanguage: { '.go': 'go' } },
      bad: {},
    }))
    const servers = async () => (await service.contents({ kind: 'installed', id })).items.map(item => [item.kind, item.name, item.server?.missing])
    expect((await service.contents({ kind: 'installed', id })).items[1]).toEqual({
      id: 'lsp:absent', kind: 'lsp', name: 'absent', supported: true,
      server: { transport: 'stdio', target: `${MISSING} --stdio`, keys: ['LEVEL'], extensions: ['.go'], missing: MISSING },
    })
    expect(await servers()).toEqual([['lsp', 'present', undefined], ['lsp', 'absent', MISSING], ['lsp', 'bad', undefined]])
    const lookup = vi.spyOn(ctx.subprocess, 'resolveExecutable').mockRejectedValue(new Error('connection lost'))
    expect((await servers()).map(([, , missing]) => missing)).toEqual([undefined, undefined, undefined])
    lookup.mockResolvedValue('/usr/bin/found')
    expect((await servers()).map(([, , missing]) => missing)).toEqual([undefined, undefined, undefined])
  })

  it('describes a plugin without a process service to look for programs', async () => {
    const { service, install } = await host({ programs: false })
    const { id } = await install(await plugin('unknown', { absent: { command: MISSING, extensionToLanguage: { '.go': 'go' } } }))
    expect((await service.contents({ kind: 'installed', id })).items[0]?.server?.missing).toBeUndefined()
  })
})

/** Collect what a session says about its language servers, leaving out notices from other services. */
function warnings(ctx: Context): () => string[] {
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  return () => warn.mock.calls.map(([message]) => String(message)).filter(message => message.startsWith('language server '))
}

describe('sessions', () => {
  it('gives each session its own servers and stops them with the session', async () => {
    const { install, toggle, open, tool, ask, ctx } = await host()
    await toggle(await install(await plugin('own', { ts: answering(4) })), 'ts')
    const [first, second] = [await open(), await open()]
    expect(await Promise.all([ask(first.agent), ask(second.agent)])).toEqual([5, 5])
    await first.close()
    expect([tool(first.agent), await ask(second.agent)]).toEqual([false, 5])
    // The profile loads no language service, so none remains visible outside the sessions.
    expect(ctx.get('lsp')).toBeUndefined()
  })

  it('starts without a server whose program is missing or cannot be looked up', async () => {
    const { ctx, install, toggle, open, tool, ask } = await host()
    const warned = warnings(ctx)
    const mixed = await install(await plugin('mixed', {
      ts: answering(4), go: { command: MISSING, extensionToLanguage: { '.go': 'go' } },
      later: { command: '${CLAUDE_PROJECT_DIR}/missing', extensionToLanguage: { '.py': 'python' } },
    }))
    await toggle(mixed, 'go')
    expect(tool((await open()).agent)).toBe(false)
    await toggle(mixed, 'ts')
    await toggle(mixed, 'later')
    const { agent } = await open()
    expect([await ask(agent), await ask(agent, 'subject.go')]).toEqual([5, expect.stringContaining('no LSP provider handles')])
    expect(warned()).toContain(`language server "go" is not available in this session: ${MISSING} is not installed`)
  })

  it('gives an extension to the first of two servers and keeps the rest of the second', async () => {
    const { ctx, install, toggle, open, ask } = await host()
    const warned = warnings(ctx)
    await toggle(await install(await plugin('first', { a: answering(1) })), 'a')
    const second = await install(await plugin('second', { b: answering(2, '.ts', '.go'), c: answering(3) }))
    await toggle(second, 'b')
    await toggle(second, 'c')
    const { agent } = await open()
    expect([await ask(agent), await ask(agent, 'subject.go')]).toEqual([2, 3])
    expect(warned()).toEqual([
      'language server "b" does not handle .ts in this session because another one already does',
      'language server "c" does not handle .ts in this session because another one already does',
    ])
  })

  it('adds to the servers a profile configures and wins for the same extension', async () => {
    const { ctx, install, toggle, open, ask } = await host({ lsp: true })
    ctx.lsp.registerProvider({
      id: LspProviderId('profile'), extensionToLanguage: { '.ts': 'typescript', '.go': 'go' },
      query: ({ filePath, workspaceRoot }) => Promise.resolve({
        kind: 'locations', resolvedWorkspaceUri: `file://${workspaceRoot}`,
        locations: [{ uri: `file://${workspaceRoot}/${filePath}`, range: { start: { line: 8, character: 0 }, end: { line: 8, character: 1 } } }],
      }),
    })
    await ctx.plugin(LspTool, {})
    const extra = await install(await plugin('extra', { ts: answering(4) }))
    const before = await open()
    await toggle(extra, 'ts')
    const { agent } = await open()
    expect([await ask(agent), await ask(agent, 'subject.go')]).toEqual([5, 9])
    expect([await ask(before.agent), await ask(before.agent, 'subject.go')]).toEqual([9, 9])
    // The profile already offers the tool, and the model must not see it or its guidance twice.
    expect(ctx.tools.schemas(agent).filter(schema => schema.name === 'lsp')).toHaveLength(1)
    const { sections } = await agent.ctx.systemPrompt.assemble()
    expect(sections.filter(section => section.name === 'tool:lsp')).toHaveLength(1)
  })

  it('fills in the directories of the plugin and the session before starting a server', async () => {
    const { home, workspace, install, toggle, open, ask } = await host()
    const root = await plugin('directories', { ts: {
      ...answering(4), args: [SERVER, '4', '${CLAUDE_PLUGIN_DATA}', '${CLAUDE_PLUGIN_ROOT}/settings.json', '--root=${CLAUDE_PROJECT_DIR}'],
      env: { PROJECT: '${CLAUDE_PROJECT_DIR}' },
    } })
    const installed = await install(root)
    await toggle(installed, 'ts')
    expect(await ask((await open()).agent)).toBe(5)
    const data = (await readdir(home, { recursive: true })).filter(path => path.endsWith('launch.json'))
    expect(data).toHaveLength(1)
    expect(JSON.parse(await readFile(join(home, data[0]!), 'utf8'))).toEqual({
      rest: [join(installed.path, 'settings.json'), `--root=${workspace}`], project: workspace,
    })
  })

  it('allows a slow server its declared time to start and passes on its other settings', async () => {
    const { ctx, install, toggle, open } = await host()
    const root = await plugin('slow', { ts: { ...answering(4), startupTimeout: 120_000, shutdownTimeout: 900, initializationOptions: { mode: 'x' } } })
    await toggle(await install(root), 'ts')
    const { agent } = await open()
    expect(ctx.tools.get('lsp', agent)?.timeoutMs).toBe(180_000)
  })

  it('refuses a session that cannot give the server files to read', async () => {
    const { install, toggle, open } = await host({ programs: false })
    await toggle(await install(await plugin('bare', { ts: answering(4) })), 'ts')
    await expect(open()).rejects.toThrow(/language server "ts".*missing required services subprocess/)
  })
})
