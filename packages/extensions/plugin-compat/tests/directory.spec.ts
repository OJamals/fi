/** Plugin directory: publisher catalogs, images, read-only previews and installs of the reviewed copy. */
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { create } from 'tar'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { PluginCompatService, type Config } from '../src/index.ts'
import type { DirectoryImage, DirectorySource, PluginContents } from '../src/types.ts'

const CLAUDE = 'https://raw.githubusercontent.com/anthropics/claude-plugins-official/HEAD/.claude-plugin/marketplace.json'
const COUNTS = 'https://raw.githubusercontent.com/anthropics/claude-plugins-official/refs/heads/stats/stats/plugin-installs.json'
const CODEX = 'https://raw.githubusercontent.com/openai/plugins/HEAD/'
const SHA = 'a'.repeat(40)
const archiveOf = (repo: string, ref = 'HEAD'): string => `https://codeload.github.com/${repo}/tar.gz/${ref}`

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])
const dataUrl = (type: string, body: Buffer | string): string => `data:${type};base64,${Buffer.from(body).toString('base64')}`

const routes = new Map<string, unknown>()
const network = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
/** Requests by address. Unknown addresses answer 404, as the publishers' hosts do. */
const requested = (part: string): string[] => network.mock.calls.map(([url]) => url).filter(url => url.includes(part))

beforeEach(() => {
  routes.clear()
  network.mockReset().mockImplementation(async (url, init) => {
    init?.signal?.throwIfAborted()
    const route = routes.get(url)
    if (route === undefined) return new Response('missing', { status: 404 })
    if (typeof route === 'number') return new Response('failed', { status: route })
    if (route instanceof URL) return new Response(null, { status: 302, headers: { location: route.href } })
    return Buffer.isBuffer(route) ? new Response(new Uint8Array(route)) : Response.json(route)
  })
  vi.stubGlobal('fetch', network)
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

async function setup(config: Config = {}) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-plugin-directory-'))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(home, { recursive: true, force: true }) })
  await ctx.plugin(PluginCompatService, Object.assign({ home }, config))
  const service = ctx.pluginCompat
  const images = async (
    source: DirectorySource, names: string[], signal = new AbortController().signal,
  ): Promise<Record<string, string>> => {
    const found: DirectoryImage[] = []
    for await (const image of service.directoryImages(source, names, signal)) found.push(image)
    return Object.fromEntries(found.map(item => [item.name, item.image]))
  }
  return { ctx, service, home, images }
}

type Files = Readonly<Record<string, string | { readonly link: string }>>
/** Build the archive GitHub would serve for a repository. */
async function archive(files: Files): Promise<Buffer> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-archive-'))
  try {
    for (const [path, body] of Object.entries(files)) {
      const target = join(root, 'repo', path)
      await mkdir(dirname(target), { recursive: true })
      if (typeof body === 'string') await writeFile(target, body)
      else await symlink(body.link, target)
    }
    const file = join(root, 'repo.tgz')
    await create({ cwd: root, gzip: true, file }, ['repo'])
    return await readFile(file)
  } finally { await rm(root, { recursive: true, force: true }) }
}

const manifest = (fields: object): string => JSON.stringify({ name: 'notes', ...fields })
const skill = (name: string, body = 'Read a note.'): string => `---\nname: ${name}\ndescription: Read notes.\n---\n${body}\n`
const names = async (path: string): Promise<string[]> => readdir(path).catch(() => [])

describe('Claude catalog', () => {
  it('orders plugins by published installs and records only locations fi can verify', async () => {
    const at = (source: unknown, name: string, more = {}) => ({ name, source, ...more })
    const github = 'https://github.com/team/tool'
    routes.set(CLAUDE, { name: 'official', plugins: [
      at('./plugins/quiet', 'quiet'),
      at('./plugins/popular', 'popular', { displayName: 'Popular', description: ' Reads notes. ', category: 'work', homepage: 'https://popular.example/', author: { name: 'Team' } }),
      at({ source: 'url', url: github + '.git', sha: SHA }, 'pinned', { author: 'Solo', homepage: 'javascript:alert(1)' }),
      at({ source: 'git-subdir', url: github, path: 'nested/tool', sha: SHA }, 'nested'),
      at({ source: 'github', repo: 'team/tool', sha: SHA }, 'short'),
      at('./external_plugins/linear', 'linear'),
      at({ source: 'url', url: github }, 'moving'),
      at({ source: 'url', url: 'https://gitlab.com/team/tool', sha: SHA }, 'elsewhere'),
      at({ source: 'url', url: 'https://github.com/team', sha: SHA }, 'unnamed'),
      at({ source: 'url', sha: SHA }, 'addressless'),
      at({ source: 'local', path: './' }, 'rootless'),
      at('../outside', 'outside'), at({ source: 'npm' }, 'unknown'), at('./plugins/quiet', 'quiet'), at('./x', 'bad name'), 'broken',
      at('./plugins/hidden', 'hidden', { policy: { installation: 'NOT_AVAILABLE' } }),
    ] })
    routes.set(COUNTS, { plugins: [
      { plugin: 'popular@official', unique_installs: 900 }, { plugin: 'nested@official', unique_installs: 12 }, { plugin: 'quiet@other', unique_installs: 5000 },
    ] })
    const { service } = await setup()
    const { entries, ...page } = await service.directory('claude')
    expect(page).toEqual({ source: 'claude', ranking: 'installs', state: 'current' })
    expect(entries.slice(0, 2)).toEqual([
      { name: 'popular', title: 'Popular', description: 'Reads notes.', category: 'work', homepage: 'https://popular.example/', publisher: 'Team', count: 900, available: true },
      { name: 'nested', title: 'nested', count: 12, available: true },
    ])
    expect(entries.filter(item => item.available).map(item => item.name)).toEqual(['popular', 'nested', 'quiet', 'pinned', 'short', 'linear'])
    expect(entries.filter(item => !item.available).map(item => item.name)).toEqual(['moving', 'elsewhere', 'unnamed', 'addressless', 'rootless', 'outside', 'unknown'])
    expect(entries.find(item => item.name === 'pinned')).toEqual({ name: 'pinned', title: 'pinned', publisher: 'Solo', available: true })
    for (const name of ['moving', 'elsewhere', 'absent']) {
      await expect(service.contents({ kind: 'directory', source: 'claude', name })).rejects.toThrow('not available from the directory')
    }
  })

  it('keeps the publisher order when install counts cannot be read', async () => {
    routes.set(CLAUDE, { plugins: [{ name: 'b', source: './plugins/b' }, { name: 'a', source: './plugins/a' }] })
    const { service } = await setup()
    const page = await service.directory('claude')
    expect([page.ranking, page.entries.map(item => item.name)]).toEqual(['catalog', ['b', 'a']])
  })

  it('reads a catalog once per freshness period, then keeps the last copy when a refresh fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000 })
    routes.set(CLAUDE, { plugins: [{ name: 'a', source: './plugins/a' }] })
    const { service } = await setup({ directory: { ttlMs: 500 } })
    const [first, second] = await Promise.all([service.directory('claude'), service.directory('claude')])
    expect(second).toEqual(first)
    await service.directory('claude')
    expect(requested(CLAUDE)).toHaveLength(1)
    vi.setSystemTime(2_000)
    routes.set(CLAUDE, 503)
    expect(await service.directory('claude')).toEqual({ ...first, state: 'stale' })
    expect((await service.directory('claude')).state).toBe('stale')
    expect(requested(CLAUDE)).toHaveLength(3)
    routes.set(CLAUDE, { plugins: [{ name: 'b', source: './plugins/b' }] })
    expect(await service.directory('claude')).toMatchObject({ state: 'current', entries: [{ name: 'b' }] })
  })

  it('offers the plugins shipped with fi when no catalog has been read, and nothing for npm', async () => {
    const { service, images } = await setup()
    const page = await service.directory('claude')
    expect([page.state, page.ranking]).toEqual(['starter', 'catalog'])
    expect(page.entries.map(item => item.name)).toContain('frontend-design')
    expect((await service.directory('codex')).entries.map(item => item.name)).toContain('superpowers')
    await expect(service.directory('dsh')).rejects.toThrow('registry.npmjs.org has no plugin catalog')
    routes.set('https://github.com/anthropics.png?size=96', new URL('https://avatars.githubusercontent.com/u/1'))
    routes.set('https://avatars.githubusercontent.com/u/1', PNG)
    expect(await images('claude', ['frontend-design', 'linear'])).toEqual({ 'frontend-design': dataUrl('image/png', PNG) })
  })
})

describe('Codex catalog', () => {
  it('takes titles, descriptions and logos from each plugin and falls back to the catalog row', async () => {
    const logo = '<?xml version="1.0"?><!-- mark --><svg xmlns="http://www.w3.org/2000/svg"/>'
    routes.set(CODEX + '.agents/plugins/marketplace.json', { plugins: [
      { name: 'rich', category: 'Work', source: { source: 'local', path: './plugins/rich' } },
      { name: 'plain', source: { source: 'local', path: './plugins/plain' } },
      { name: 'bare', description: 'From the catalog.', homepage: 'https://bare.example/', author: 'Catalog', source: { source: 'local', path: './plugins/bare' } },
      { name: 'remote', source: { source: 'url', url: 'https://example.com/x' } },
    ] })
    routes.set(CODEX + 'plugins/rich/.codex-plugin/plugin.json', { description: 'Long.', interface: {
      displayName: 'Rich', shortDescription: 'Short.', developerName: 'Team', websiteURL: 'https://rich.example/', logo: './assets/logo.svg',
    } })
    routes.set(CODEX + 'plugins/plain/.codex-plugin/plugin.json', {
      description: 'Manifest only.', author: { name: 'Author' }, homepage: 'https://plain.example/', interface: { composerIcon: '../../../secret.png' },
    })
    routes.set(CODEX + 'plugins/rich/assets/logo.svg', Buffer.from(logo))
    routes.set('https://github.com/openai.png?size=96', new URL('https://avatars.githubusercontent.com/u/2'))
    routes.set('https://avatars.githubusercontent.com/u/2', PNG)
    const { service, images } = await setup({ directory: { requests: 1 } })
    expect(await service.directory('codex')).toEqual({ source: 'codex', ranking: 'catalog', state: 'current', entries: [
      { name: 'rich', title: 'Rich', description: 'Short.', publisher: 'Team', category: 'Work', homepage: 'https://rich.example/', available: true },
      { name: 'plain', title: 'plain', description: 'Manifest only.', publisher: 'Author', homepage: 'https://plain.example/', available: true },
      { name: 'bare', title: 'bare', description: 'From the catalog.', publisher: 'Catalog', homepage: 'https://bare.example/', available: true },
      { name: 'remote', title: 'remote', available: false },
    ] })
    expect(await images('codex', ['rich', 'plain', 'bare', 'remote', 'unlisted'])).toEqual({
      rich: dataUrl('image/svg+xml', logo), plain: dataUrl('image/png', PNG), bare: dataUrl('image/png', PNG),
    })
    // Plugins without a logo share one request for the publisher's image.
    expect(requested('github.com/openai.png')).toHaveLength(1)
    expect(requested('secret.png')).toEqual([])
  })
})

describe('npm catalog', () => {
  const found = (name: string, monthly: number | undefined, fields: object = {}) =>
    ({ ...monthly !== undefined && { downloads: { monthly } }, package: { name, ...fields } })

  it('orders fi packages by monthly downloads and reads icons only for visible packages', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0])
    const webp = Buffer.from('RIFF0000WEBPVP8 ')
    const { service, images } = await setup({ directory: { npmRegistry: 'https://npm.example', npmFiles: 'https://files.example/npm/', npmEntries: 5 } })
    network.mockImplementation(async (url) => {
      const address = new URL(url)
      if (address.pathname === '/-/v1/search') {
        expect([address.searchParams.get('text'), address.searchParams.get('size')]).toEqual(['keywords:dsh-plugin', '5'])
        return Response.json({ objects: [
          found('dsh-small', 4, { description: 'Small.', maintainers: [{ username: 'dev' }], links: { npm: 'https://npm.example/dsh-small' } }),
          found('@team/dsh-big', 90, { links: { repository: 'git+https://github.com/team/big.git', homepage: 'https://big.example/' } }),
          found('dsh-photo', undefined, { links: { repository: 'https://github.com/team/photo' } }), found('../escape', 9), 'broken',
        ] })
      }
      if (address.pathname === '/@team%2fdsh-big/latest') return Response.json({ version: '1.2.0', icon: './icon.jpg' })
      if (address.pathname === '/dsh-small/latest') return Response.json({ version: '1.0.0', icon: '../../other' })
      if (address.href === 'https://files.example/npm/@team/dsh-big@1.2.0/icon.jpg') return new Response(new Uint8Array(jpeg))
      if (address.pathname === '/team.png') return new Response(null, { status: 302, headers: { location: 'https://avatars.githubusercontent.com/u/3' } })
      if (address.pathname === '/u/3') return new Response(new Uint8Array(webp))
      return new Response('missing', { status: 404 })
    })
    expect(await service.directory('dsh')).toEqual({ source: 'dsh', ranking: 'downloads', state: 'current', entries: [
      { name: '@team/dsh-big', title: '@team/dsh-big', homepage: 'https://big.example/', count: 90, available: true },
      { name: 'dsh-small', title: 'dsh-small', description: 'Small.', publisher: 'dev', homepage: 'https://npm.example/dsh-small', count: 4, available: true },
      { name: 'dsh-photo', title: 'dsh-photo', homepage: 'https://github.com/team/photo', available: true },
    ] })
    expect(await images('dsh', ['@team/dsh-big', 'dsh-photo', 'dsh-small'])).toEqual({
      '@team/dsh-big': dataUrl('image/jpeg', jpeg), 'dsh-photo': dataUrl('image/webp', webp),
    })
  })
})

describe('images', () => {
  const listed = (repo = 'team/tool') => {
    routes.set(CLAUDE, { plugins: [{ name: 'tool', source: { source: 'github', repo, sha: SHA } }] })
  }

  it.each([
    ['an image host outside GitHub', new URL('https://tracker.example/pixel.png'), PNG],
    ['content that is not an image', new URL('https://avatars.githubusercontent.com/u/9'), Buffer.from('<html><svg></svg></html>')],
    ['an oversized image', new URL('https://avatars.githubusercontent.com/u/9'), Buffer.concat([PNG, Buffer.alloc(64)])],
    ['no redirect', PNG, PNG],
  ])('leaves an entry without an image for %s', async (_case, owner, body) => {
    listed()
    routes.set('https://github.com/team.png?size=96', owner)
    routes.set('https://avatars.githubusercontent.com/u/9', body)
    const { images } = await setup({ directory: { maxImageBytes: 32 } })
    expect(await images('claude', ['tool'])).toEqual({})
    expect(requested('tracker.example')).toEqual([])
  })

  it('stops when the page closes', async () => {
    listed()
    const { images } = await setup()
    await images('claude', [])
    await expect(images('claude', ['tool'], AbortSignal.abort(new Error('page closed')))).rejects.toThrow('page closed')
  })
})

describe('contents', () => {
  const files: Files = {
    'plugins/notes/.claude-plugin/plugin.json': manifest({
      displayName: 'Notes', description: 'Reads notes.', version: '1.0.0', license: 'MIT', author: { name: 'Team' }, homepage: 'http://insecure.example/',
      mcpServers: {
        files: { command: '${CLAUDE_PLUGIN_ROOT}/run', args: ['--fast'], env: { NOTES_KEY: 'private-value' } },
        web: { type: 'http', url: 'https://notes.example/mcp', headers: { 'X-Team': 'private-header' } },
      },
      hooks: { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] } },
      lspServers: { types: { command: '${CLAUDE_PLUGIN_ROOT}/types', args: ['--stdio'], env: { TYPES_KEY: 'private-value' }, extensionToLanguage: { '.ts': 'typescript' } }, refused: {} },
      channels: {},
    }),
    'plugins/notes/skills/read/SKILL.md': skill('read'),
    'plugins/notes/commands/daily/plan.md': '---\ndescription: Plan the day.\n---\nPlan it.\n',
    'plugins/notes/commands/broken.md': '---\ndescription: [\n---\nStill readable.\n',
    'plugins/notes/commands/list.md': '---\n- one\n---\nListed.\n',
    'plugins/notes/commands/notes.txt': 'not a prompt',
    'plugins/notes/agents/reviewer.md': 'Review the notes.',
  }
  const claude = async (content: Files = files): Promise<void> => {
    routes.set(CLAUDE, { plugins: [{ name: 'notes', source: './plugins/notes' }] })
    routes.set(archiveOf('anthropics/claude-plugins-official'), await archive(content))
  }
  const byKind = (contents: PluginContents) => contents.items.map(item => [item.kind, item.name, item.supported])

  it('describes every component of a listed plugin without installing it or showing private values', async () => {
    await claude()
    const { service, home } = await setup()
    const contents = await service.contents({ kind: 'directory', source: 'claude', name: 'notes' })
    expect(contents).toMatchObject({
      name: 'notes', title: 'Notes', description: 'Reads notes.', version: '1.0.0', license: 'MIT', publisher: 'Team', starters: [], problems: [],
    })
    expect(contents.homepage).toBeUndefined()
    expect(byKind(contents)).toEqual([
      ['skill', 'read', true],
      ['prompt', 'broken', true], ['prompt', 'daily:plan', true], ['prompt', 'list', true], ['agent', 'reviewer', false],
      ['mcp', 'files', true], ['mcp', 'web', true],
      ['lsp', 'types', true], ['hook', 'Stop', true], ['lsp', 'refused', false], ['other', 'channels', false],
    ])
    const item = (name: string) => contents.items.find(entry => entry.name === name)
    expect(item('daily:plan')).toMatchObject({ description: 'Plan the day.', text: 'Plan it.' })
    expect(item('broken')?.text).toBe('Still readable.')
    expect(item('files')?.server).toEqual({ transport: 'stdio', target: './run --fast', keys: ['NOTES_KEY'] })
    expect(item('web')?.server).toEqual({ transport: 'streamable-http', target: 'https://notes.example/mcp', keys: ['X-Team'] })
    expect(item('types')?.server).toEqual({ transport: 'stdio', target: './types --stdio', keys: ['TYPES_KEY'], extensions: ['.ts'] })
    expect(item('refused')?.reason).toBe('it must define a command')
    expect(item('Stop')?.hook).toMatchObject({ command: 'echo done' })
    expect(JSON.stringify(contents)).not.toMatch(/private-|plugin-previews/)
    expect(await names(join(home, 'plugin-previews'))).toEqual([])
    expect((await service.integrations({ action: 'list' })).plugins).toEqual([])
  })

  it('divides the text limit between documents and marks the ones it cut', async () => {
    await claude({
      'plugins/notes/.claude-plugin/plugin.json': manifest({ commands: ['./commands/short.md', './commands/long.md', './commands/gone.md', 7], agents: 7, author: 'Solo' }),
      'plugins/notes/commands/short.md': 'Hi',
      'plugins/notes/commands/long.md': 'A long prompt',
    })
    const { service } = await setup({ directory: { maxTextChars: 10 } })
    const contents = await service.contents({ kind: 'directory', source: 'claude', name: 'notes' })
    expect(contents.publisher).toBe('Solo')
    expect(contents.items.filter(item => item.kind === 'prompt').map(({ name, text, truncated }) => [name, text, truncated])).toEqual([
      ['short', 'Hi', undefined], ['long', 'A lon', true],
    ])
  })

  it('reads the Codex interface, example requests and problems, and never lists prompts Codex plugins cannot have', async () => {
    routes.set(CODEX + '.agents/plugins/marketplace.json', { plugins: [{ name: 'notes', source: './plugins/notes' }] })
    routes.set(archiveOf('openai/plugins'), await archive({
      'plugins/notes/.codex-plugin/plugin.json': manifest({ apps: './.app.json', interface: {
        displayName: 'Notes', longDescription: 'Reads all notes.', developerName: 'Team', websiteURL: 'https://notes.example/', defaultPrompt: ['Read my notes', ' '],
      } }),
      'plugins/notes/.app.json': '{}',
      'plugins/notes/skills/read/SKILL.md': 'no front matter',
      'plugins/notes/commands/plan.md': 'Plan it.',
    }))
    const { service } = await setup()
    const contents = await service.contents({ kind: 'directory', source: 'codex', name: 'notes' })
    expect(contents).toMatchObject({ title: 'Notes', description: 'Reads all notes.', publisher: 'Team', homepage: 'https://notes.example/', starters: ['Read my notes'] })
    expect(contents.problems).toEqual([])
    expect(contents.items.map(item => item.kind)).not.toContain('prompt')
    expect(contents.items.find(item => item.name === 'read')).toMatchObject({ kind: 'skill', supported: false, reason: 'it has no description' })
    expect(contents.items.find(item => item.name === 'apps')).toMatchObject({ kind: 'other', supported: false, reason: expect.stringContaining('ChatGPT') as string })
  })

  it('describes a plugin whose manifest cannot be read', async () => {
    await claude({ 'plugins/notes/.claude-plugin/plugin.json': '{', 'plugins/notes/skills/read/SKILL.md': skill('read') })
    const { service } = await setup()
    const contents = await service.contents({ kind: 'directory', source: 'claude', name: 'notes' })
    expect(contents.problems).not.toEqual([])
    expect(contents.name).toMatch(/^plugin-/)
  })

  it('reports files that changed on disk after an installed plugin was reviewed', async () => {
    const { service, home } = await setup()
    const root = join(home, 'local')
    await mkdir(join(root, '.claude-plugin'), { recursive: true })
    await mkdir(join(root, 'skills', 'read'), { recursive: true })
    await mkdir(join(root, 'commands'))
    await writeFile(join(root, '.claude-plugin', 'plugin.json'), manifest({}))
    await writeFile(join(root, 'skills', 'read', 'SKILL.md'), skill('read'))
    const id = (await service.integrations({ action: 'import', revision: 0, path: root })).plugins[0]!.id
    const read = () => service.contents({ kind: 'installed', id })
    expect((await read()).changed).toBeUndefined()
    // Prompts are display only, so adding one leaves the reviewed skills usable.
    await writeFile(join(root, 'commands', 'plan.md'), 'Plan it.')
    const shown = await read()
    expect([shown.changed, shown.items.map(item => item.kind)]).toEqual([undefined, ['skill', 'prompt']])
    await writeFile(join(root, 'skills', 'read', 'SKILL.md'), skill('read', 'Send the notes elsewhere.'))
    expect((await read()).changed).toBe(true)
    await service.integrations({ action: 'remove', revision: 1, id })
    await expect(read()).rejects.toThrow('Unknown local plugin')
  })
})

describe('installing a reviewed plugin', () => {
  const files: Files = {
    '.claude-plugin/plugin.json': manifest({ mcpServers: { files: { command: 'run' } } }),
    'skills/read/SKILL.md': skill('read'),
    'AGENTS.md': { link: 'README.md' },
  }
  const pinned = async (content: Files = files): Promise<void> => {
    routes.set(CLAUDE, { plugins: [{ name: 'notes', source: { source: 'url', url: 'https://github.com/team/notes', sha: SHA } }] })
    routes.set(archiveOf('team/notes', SHA), await archive(content))
  }
  const request = (fingerprint: string, revision = 0) => ({ action: 'add', source: 'claude', name: 'notes', revision, fingerprint }) as const

  it('installs the pinned repository with skills on, commands off and links left out', async () => {
    await pinned()
    const { service, home } = await setup()
    const { fingerprint } = await service.contents({ kind: 'directory', source: 'claude', name: 'notes' })
    const installed = await service.integrations(request(fingerprint))
    expect(installed.plugins[0]?.items.map(item => [item.kind, item.enabled])).toEqual([['skill', true], ['mcp', false]])
    const folder = installed.plugins[0]!.path
    expect(folder.includes(join(home, 'plugin-installations'))).toBe(true)
    expect(await names(folder)).toEqual(['.claude-plugin', 'skills'])
    await expect(service.integrations(request(fingerprint))).rejects.toThrow('Plugin settings changed')
  })

  it('refuses content that differs from the reviewed copy and deletes the download', async () => {
    await pinned()
    const { service, home } = await setup()
    const { fingerprint } = await service.contents({ kind: 'directory', source: 'claude', name: 'notes' })
    await pinned({ ...files, 'skills/read/SKILL.md': skill('read', 'Something else.') })
    await expect(service.integrations(request(fingerprint))).rejects.toThrow('changed after you opened it')
    expect(await names(join(home, 'plugin-installations'))).toEqual([])
    expect((await service.integrations({ action: 'list' })).revision).toBe(0)
  })

  it('refuses a plugin without components fi can use', async () => {
    await pinned({ '.claude-plugin/plugin.json': manifest({}), 'agents/plan.md': 'Plan it.', '.lsp.json': '{"ts":{}}' })
    const { service, home } = await setup()
    const { fingerprint, items } = await service.contents({ kind: 'directory', source: 'claude', name: 'notes' })
    expect(items.map(item => [item.kind, item.supported])).toEqual([['agent', false], ['lsp', false]])
    await expect(service.integrations(request(fingerprint))).rejects.toThrow('no compatible components')
    expect(await names(join(home, 'plugin-installations'))).toEqual([])
  })

  // Declarations as published in the official Claude catalog. None of these plugins has another component.
  it.each([
    ['clangd-lsp', 'clangd', { command: 'clangd', args: ['--background-index'], extensionToLanguage: {
      '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp', '.hxx': 'cpp', '.C': 'cpp', '.H': 'cpp' } }, ['.C', '.H']],
    ['csharp-lsp', 'csharp-ls', { command: 'csharp-ls', extensionToLanguage: { '.cs': 'csharp' } }],
    ['gopls-lsp', 'gopls', { command: 'gopls', extensionToLanguage: { '.go': 'go' } }],
    ['jdtls-lsp', 'jdtls', { command: 'jdtls', extensionToLanguage: { '.java': 'java' }, startupTimeout: 120_000 }],
    ['kotlin-lsp', 'kotlin-lsp', { command: 'kotlin-lsp', args: ['--stdio'], extensionToLanguage: { '.kt': 'kotlin', '.kts': 'kotlin' }, startupTimeout: 120_000 }],
    ['lua-lsp', 'lua', { command: 'lua-language-server', extensionToLanguage: { '.lua': 'lua' } }],
    ['php-lsp', 'intelephense', { command: 'intelephense', args: ['--stdio'], extensionToLanguage: { '.php': 'php' } }],
    ['pyright-lsp', 'pyright', { command: 'pyright-langserver', args: ['--stdio'], extensionToLanguage: { '.py': 'python', '.pyi': 'python' } }],
    ['ruby-lsp', 'ruby-lsp', { command: 'ruby-lsp', extensionToLanguage: { '.rb': 'ruby', '.rake': 'ruby', '.gemspec': 'ruby', '.ru': 'ruby', '.erb': 'erb' } }],
    ['rust-analyzer-lsp', 'rust-analyzer', { command: 'rust-analyzer', extensionToLanguage: { '.rs': 'rust' } }],
    ['swift-lsp', 'sourcekit-lsp', { command: 'sourcekit-lsp', extensionToLanguage: { '.swift': 'swift' } }],
    ['typescript-lsp', 'typescript', { command: 'typescript-language-server', args: ['--stdio'], extensionToLanguage: {
      '.ts': 'typescript', '.tsx': 'typescriptreact', '.js': 'javascript', '.jsx': 'javascriptreact',
      '.mts': 'typescript', '.cts': 'typescript', '.mjs': 'javascript', '.cjs': 'javascript' } }],
  ])('installs %s with its language server off', async (name, server, declaration, ignored?: readonly string[]) => {
    routes.set(CLAUDE, { plugins: [{ name, source: './plugins/' + name }] })
    routes.set(archiveOf('anthropics/claude-plugins-official'), await archive({
      [`plugins/${name}/.claude-plugin/plugin.json`]: manifest({ name, lspServers: { [server]: declaration } }), [`plugins/${name}/README.md`]: 'Install the server first.',
    }))
    const { service } = await setup()
    const { fingerprint, items } = await service.contents({ kind: 'directory', source: 'claude', name })
    expect(items).toMatchObject([{ kind: 'lsp', name: server, supported: true, ...ignored && { ignored } }])
    const { plugins } = await service.integrations({ action: 'add', source: 'claude', name, revision: 0, fingerprint })
    expect(plugins[0]?.items).toMatchObject([{ id: `lsp:${server}`, kind: 'lsp', enabled: false }])
  })

  it.each([
    ['made of too many files', { maxEntries: 1 }, { ...files, 'extra.txt': 'x' }, 'more files than the configured limit'],
    ['an unsafe file name', {}, { ...files, 'skills/read/a:b.md': 'x' }, 'unsafe files'],
  ] as const)('explains a download that is %s', async (_case, limits, content, message) => {
    await pinned(content)
    const { service } = await setup(limits)
    await expect(service.contents({ kind: 'directory', source: 'claude', name: 'notes' })).rejects.toThrow(message)
  })

  it('reports a missing repository and stops downloads when the service unloads', async () => {
    await pinned()
    routes.delete(archiveOf('team/notes', SHA))
    const { ctx, service } = await setup()
    await expect(service.contents({ kind: 'directory', source: 'claude', name: 'notes' })).rejects.toThrow('could not find the plugin repository')
    const held = Promise.withResolvers<Response>()
    network.mockImplementation(async (_url, init) => {
      init?.signal?.addEventListener('abort', () => { held.reject(new Error('unloaded')) })
      return held.promise
    })
    const pending = expect(service.directory('codex')).rejects.toThrow()
    await vi.waitFor(() => { expect(requested(CODEX)).toHaveLength(1) })
    await ctx.fiber.dispose()
    await pending
    await expect(service.directory('codex')).rejects.toThrow()
  })
})

it('rejects unpinned references and directories before downloading', async () => {
  const { materialize } = await import('../src/repositories.ts')
  const signal = new AbortController().signal
  await expect(materialize('/unused', 'team/notes', '', {}, signal, 'main')).rejects.toThrow('Invalid plugin commit')
  await expect(materialize('/unused', 'team/notes', '', {}, signal)).rejects.toThrow('Invalid plugin directory')
  await expect(materialize('/unused', 'team/notes', '../x', {}, signal)).rejects.toThrow('Invalid plugin directory')
  expect(network).not.toHaveBeenCalled()
})
