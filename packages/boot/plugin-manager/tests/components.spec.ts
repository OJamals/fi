/** Component switches through a real profile: saved choices, live sessions, reloads and stale names. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { boot, initProfile, readProfilePatches, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import { createScope } from '@deepseek-ai/dsh-scope'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import PluginManager from '../src/index.ts'
import type { ComponentKind, ComponentRef, DisabledComponent, PluginEntryId } from '../src/types.ts'

const agent = { id: 'session' } as Agent
const entry = 'include:notes' as PluginEntryId

afterEach(() => { vi.restoreAllMocks() })

/** A bundle row that registers one component of each kind, the commands through a nested plugin. */
const notes = {
  name: 'notes',
  inject: ['tools', 'skills'],
  apply(ctx: Context) {
    for (const name of ['search', 'delete']) {
      ctx.tools.register({
        name, description: `${name} notes`, parameters: { type: 'object', properties: {} },
        output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: name }] },
        execute: () => Promise.resolve(name),
      })
    }
    ctx.skills.register({ name: 'review', description: 'Review notes', content: 'Review.', source: 'runtime' })
    ctx.inject(['commands'], (child) => {
      child.commands.register({ name: 'sync', description: 'Sync notes', handler: () => ({ kind: 'success', text: 'ok' }) })
    })
  },
}

async function profileFixture(options: { disabled?: DisabledComponent[]; without?: string[] } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'plugin-components-')))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  const dir = join(home, 'profiles', 'test')
  const bundle = join(dir, 'node_modules', 'test-bundle')
  initProfile(dir, ['test-bundle'])
  mkdirSync(bundle, { recursive: true })
  writeFileSync(join(home, 'package.json'), '{"name":"test-installation"}\n')
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({ name: 'test-bundle', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } } }))
  const rows = [
    { id: 'manager', name: 'cordis:manager', ...options.disabled && { config: { disabledComponents: options.disabled } } },
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'skills', name: 'cordis:skills' }, { id: 'commands', name: 'cordis:commands' }, { id: 'notes', name: 'cordis:notes' },
  ].filter(({ id }) => !options.without?.includes(id))
  writeFileSync(join(bundle, 'cordis.patch.yml'), JSON.stringify([{ insert: rows }]))
  writeFileSync(join(dir, 'cordis.yml'), '[]\n')
  const profile: ProfileContext = {
    name: 'test', startedBundles: ['test-bundle'], dir, patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, home, overlays: [], telemetryDisabledEnv: undefined,
  }
  const start = async (): Promise<Context> => {
    const ctx = await boot('test', join(dir, 'cordis.yml'), readProfilePatches('test', profile), (ctx) => {
      onTestFinished(async () => { await ctx.fiber.dispose() })
      ctx.provide('profileContext', profile)
      ctx.provide('appReady', { onReady: (listener: () => void) => { listener(); return () => {} } })
      Object.assign(ctx.loader.builtins, {
        manager: PluginManager, editor: ConfigEditor, prompt: SystemPrompt, tools: ToolRuntime,
        skills: SkillRegistry, commands: CommandRuntime, notes,
      })
    })
    return ctx
  }
  return { start, saved: () => readFileSync(profile.patchPath, 'utf8') }
}

const reach = async (ctx: Context) => ({
  tools: ctx.tools.schemas(agent).map(tool => tool.name),
  skills: (await ctx.skills.list()).map(skill => skill.name),
  commands: ctx.commands.list(agent).map(command => command.name),
})
const component = (kind: ComponentKind, name: string): ComponentRef => ({ entry, kind, name })

it('lists what a row registered and applies each switch at once, without restarting any plugin', async () => {
  const { start, saved } = await profileFixture()
  const ctx = await start()
  const manager = ctx.pluginManager
  const { tools, skills } = ctx
  expect(await manager.listComponents([entry])).toEqual([
    { ...component('tool', 'search'), description: 'search notes', enabled: true },
    { ...component('tool', 'delete'), description: 'delete notes', enabled: true },
    { ...component('skill', 'review'), description: 'Review notes', enabled: true },
    { ...component('command', 'sync'), description: 'Sync notes', enabled: true },
  ])
  expect(await manager.listComponents(['include:skills' as PluginEntryId])).toEqual([])

  for (const [kind, name] of [['tool', 'delete'], ['skill', 'review'], ['command', 'sync']] as const) {
    await manager.setComponentEnabled(component(kind, name), false)
  }
  expect(await reach(ctx)).toEqual({ tools: ['search'], skills: [], commands: [] })
  expect((await manager.listComponents([entry])).map(item => item.enabled)).toEqual([true, false, false, false])
  expect([ctx.pluginManager === manager, ctx.tools === tools, ctx.skills === skills]).toEqual([true, true, true])

  await manager.setComponentEnabled(component('skill', 'review'), true)
  await manager.setComponentEnabled(component('command', 'sync'), true)
  // Switching off twice saves one record.
  await manager.setComponentEnabled(component('tool', 'delete'), false)
  expect(await reach(ctx)).toEqual({ tools: ['search'], skills: ['review'], commands: ['sync'] })
  expect(saved().match(/name: delete/g)).toHaveLength(1)
  await ctx.fiber.dispose()

  const restarted = await start()
  expect((await reach(restarted)).tools).toEqual(['search'])
  await restarted.pluginManager.setComponentEnabled(component('tool', 'delete'), true)
  expect((await reach(restarted)).tools).toEqual(['search', 'delete'])
  expect(saved()).not.toContain('disabledComponents')
})

it('keeps saved names that nothing registers listed until they are switched on, and refuses unknown ones', async () => {
  const { start } = await profileFixture({ disabled: [component('tool', 'gone'), { entry: 'include:other', kind: 'tool', name: 'search' }] })
  const ctx = await start()
  expect((await reach(ctx)).tools).toEqual(['search', 'delete'])
  expect((await ctx.pluginManager.listComponents([entry])).filter(item => !item.enabled)).toEqual([
    { ...component('tool', 'gone'), description: '', enabled: false },
  ])
  await expect(ctx.pluginManager.setComponentEnabled(component('tool', 'unknown'), false)).rejects.toThrow('Nothing registers')
  await ctx.pluginManager.setComponentEnabled(component('tool', 'gone'), true)
  expect((await ctx.pluginManager.listComponents([entry])).every(item => item.enabled)).toBe(true)
})

it('lists a tool once when its plugin registers it for several sessions, and switches it off in all of them', async () => {
  const { start } = await profileFixture()
  const ctx = await start()
  const { owner } = ctx.tools.contributions().find(({ name }) => name === 'search') ?? {}
  const agents = ['one', 'two'].map(id => ({ id }) as Agent)
  await ctx.plugin(Object.assign((inner: Context) => {
    for (const key of agents) {
      createScope(inner, key).ctx.tools.register({
        name: 'claim', description: 'Claim a note', parameters: { type: 'object', properties: {} },
        output: { schema: { type: 'string' }, render: () => [{ type: 'text', text: 'claimed' }] },
        execute: () => Promise.resolve('claimed'),
      }, owner)
    }
  }, { inject: ['tools'] }))
  const offered = () => agents.map(key => ctx.tools.schemas(key).some(tool => tool.name === 'claim'))
  expect((await ctx.pluginManager.listComponents([entry])).filter(({ name }) => name === 'claim')).toEqual([
    { ...component('tool', 'claim'), description: 'Claim a note', enabled: true },
  ])
  expect(offered()).toEqual([true, true])
  await ctx.pluginManager.setComponentEnabled(component('tool', 'claim'), false)
  expect(offered()).toEqual([false, false])
})

it('lists the kinds a profile has registries for and reports a profile that cannot save choices', async () => {
  const { start } = await profileFixture({ without: ['commands', 'config-editor'] })
  const ctx = await start()
  expect((await ctx.pluginManager.listComponents([entry])).map(item => item.kind)).toEqual(['tool', 'tool', 'skill'])
  await expect(ctx.pluginManager.setComponentEnabled(component('tool', 'delete'), false)).rejects.toThrow('cannot save component settings')
})

it('keeps switching components after their registry restarts, without using the stopped registry', async () => {
  const { start } = await profileFixture()
  const ctx = await start()
  const stopped = vi.spyOn(CommandRuntime.prototype, 'withhold')
  await ctx.loader.resolve(entry.replace('notes', 'commands')).fiber?.restart()
  stopped.mockClear()
  await ctx.pluginManager.setComponentEnabled(component('command', 'sync'), false)
  expect((await reach(ctx)).commands).toEqual([])
  await ctx.pluginManager.setComponentEnabled(component('command', 'sync'), true)
  expect((await reach(ctx)).commands).toEqual(['sync'])
  expect(stopped).toHaveBeenCalledTimes(2)
})
