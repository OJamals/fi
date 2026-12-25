// @vitest-environment jsdom
/** Hook settings: custom hook editing, imported plugin hooks, and the Host requests each control sends. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  HookSettings, IntegrationRequest, IntegrationSettings, ManagedPlugin, ManagedPluginItem, ManualHookId,
} from '@deepseek-ai/dsh-plugin-compat/types'
import type { ManagedPluginId, ManagedPluginItemId } from '@deepseek-ai/dsh-plugin-compat/types'
import { HookDetails, HookSettingsPage } from '../src/client/HookSettingsPage.tsx'
import { en, type PluginManagerLocaleKey } from '../src/client/locales.ts'
import type { Translate } from '../src/client/presentation.ts'

afterEach(cleanup)

const t = ((key: PluginManagerLocaleKey, params?: Record<string, string | number>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])) as Translate

type Saved = HookSettings['commands'][number]

const saved: Saved = {
  id: 'one' as ManualHookId, dialect: 'claude', event: 'PreToolUse', command: 'check.sh', matcher: 'Bash', timeoutSec: 5, enabled: false,
}
const CUSTOM = `PreToolUse · ${en.hookClaude}`

function item(overrides: Partial<ManagedPluginItem> = {}): ManagedPluginItem {
  return {
    id: 'item' as ManagedPluginItemId, kind: 'hook', name: 'Guard', enabled: false,
    hook: { command: 'guard.sh' }, diagnostics: [], ...overrides,
  }
}

function plugin(overrides: Partial<ManagedPlugin> = {}): ManagedPlugin {
  return {
    id: 'plug' as ManagedPluginId, name: 'Safety', origin: 'codex', path: '/plugins/safety', removable: true, enabled: true,
    items: [item()], diagnostics: [], ...overrides,
  }
}

function settings(commands: Saved[] = [], plugins: ManagedPlugin[] = [], paused = false): IntegrationSettings {
  return { hooks: { paused, commands }, plugins, servers: [], revision: 7 }
}

function mount(value: IntegrationSettings, { busy = false, result = value }: { busy?: boolean; result?: IntegrationSettings | null } = {}) {
  const run = vi.fn<(action: IntegrationRequest) => Promise<IntegrationSettings | null>>().mockResolvedValue(result)
  const view = render(<HookSettingsPage t={t} settings={value} busy={busy} run={run} message={<p>status notice</p>} />)
  const update = (next: boolean): void => {
    view.rerender(<HookSettingsPage t={t} settings={value} busy={next} run={run} message={null} />)
  }
  return { run, update }
}

const button = (name: string): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name })
const press = async (name: string): Promise<void> => { await act(async () => { fireEvent.click(button(name)) }) }
const toggle = (name: string): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('switch', { name })
const flip = async (name: string): Promise<void> => { await act(async () => { fireEvent.click(toggle(name)) }) }
const field = (label: string): HTMLInputElement => screen.getByLabelText<HTMLInputElement>(text => text.startsWith(label))
const eventField = (): HTMLSelectElement => screen.getByLabelText<HTMLSelectElement>(text => text.startsWith(en.hookEvent))
const fill = (label: string, value: string): void => { fireEvent.change(field(label), { target: { value } }) }
const submit = (): void => { fireEvent.submit(field(en.hookCommand).closest('form') as HTMLFormElement) }
const events = (): string[] => within(eventField()).getAllByRole('option').map(option => option.textContent)
const request = (change: Extract<IntegrationRequest, { action: 'hook' }>['change']): IntegrationRequest =>
  ({ action: 'hook', revision: 7, change })

describe('HookDetails', () => {
  it.each([
    ['a missing preview', undefined, en.noHookPreview],
    ['the default timeout', { command: 'a.sh' }, `a.sh${en.hookDefault}`],
    ['a matcher and timeout', { command: 'a.sh', matcher: 'Edit', timeoutSec: 3 }, `a.shEdit · ${t('hookDuration', { seconds: 3 })}`],
  ])('shows %s', (_name, hook, text) => {
    const view = render(<HookDetails t={t} hook={hook} />)
    expect(view.container.textContent).toBe(text)
  })
})

describe('custom hooks', () => {
  it('shows empty lists, the status notice, and refreshes on request', async () => {
    const { run } = mount({ plugins: [], servers: [], revision: 7 })
    expect(screen.getByText(en.noHooks)).toBeTruthy()
    expect(screen.getByText(en.noPluginHooks)).toBeTruthy()
    expect(screen.getByText('status notice')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
    await press(en.refresh)
    expect(run).toHaveBeenCalledExactlyOnceWith({ action: 'list' })
  })

  it.each([[false, true], [true, false]])('sends the global switch when paused is %s', async (paused, next) => {
    const { run } = mount(settings([], [], paused))
    expect(toggle(en.hooksEnabled).getAttribute('aria-checked')).toBe(String(!paused))
    expect(screen.queryByText(en.hooksPaused) !== null).toBe(paused)
    await flip(en.hooksEnabled)
    expect(run).toHaveBeenCalledExactlyOnceWith(request({ action: 'pause', paused: next }))
  })

  it('switches a saved command on and deletes it only after confirmation', async () => {
    const { run } = mount(settings([saved]))
    await flip(t('enableServer', { name: CUSTOM }))
    expect(run).toHaveBeenLastCalledWith(request({ action: 'toggle', id: saved.id, enabled: true }))
    await press(en.remove)
    await press(en.cancel)
    expect(screen.queryByRole('button', { name: en.confirmRemove })).toBeNull()
    await press(en.remove)
    await press(en.confirmRemove)
    expect(run).toHaveBeenLastCalledWith(request({ action: 'delete', id: saved.id }))
    expect(screen.queryByRole('button', { name: en.confirmRemove })).toBeNull()
  })

  it('drops a pending removal when the editor opens, and locks the list while editing', async () => {
    const { run } = mount(settings([saved]))
    await press(en.remove)
    await press(en.addHook)
    expect(screen.queryByRole('button', { name: en.confirmRemove })).toBeNull()
    for (const control of [button(en.addHook), button(en.edit), button(en.remove), toggle(en.hooksEnabled), toggle(t('enableServer', { name: CUSTOM }))]) {
      expect(control.disabled).toBe(true)
    }
    await press(en.cancel)
    expect(screen.queryByLabelText(text => text.startsWith(en.hookCommand))).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it('saves a new command with its trimmed matcher and timeout, then closes the editor', async () => {
    const { run } = mount(settings())
    await press(en.addHook)
    expect(screen.queryByText(en.noHooks)).toBeNull()
    expect(button(en.saveHook).disabled).toBe(true)
    fill(en.hookCommand, 'lint.sh')
    fill(en.hookMatcher, '  startup ')
    fill(en.hookTimeout, '30')
    await act(async () => { submit() })
    expect(run).toHaveBeenCalledExactlyOnceWith(request({
      action: 'save', hook: { dialect: 'claude', event: 'SessionStart', command: 'lint.sh', matcher: 'startup', timeoutSec: 30 },
    }))
    expect(screen.queryByRole('button', { name: en.saveHook })).toBeNull()
  })

  it('edits a saved command under its id and keeps the draft when the Host refuses', async () => {
    const { run } = mount(settings([saved]), { result: null })
    await press(en.edit)
    expect(field(en.hookCommand).value).toBe('check.sh')
    expect(field(en.hookMatcher).value).toBe('Bash')
    expect(field(en.hookTimeout).value).toBe('5')
    fill(en.hookMatcher, '')
    fill(en.hookTimeout, '')
    await act(async () => { submit() })
    expect(run).toHaveBeenCalledExactlyOnceWith(request({
      action: 'save', id: saved.id, hook: { dialect: 'claude', event: 'PreToolUse', command: 'check.sh' },
    }))
    expect(button(en.saveHook)).toBeTruthy()
  })

  it('opens a command without matcher or timeout with empty fields', async () => {
    mount(settings([{ id: saved.id, dialect: 'codex', event: 'PostToolUse', command: 'x', enabled: true }]))
    await press(en.edit)
    expect(field(en.hookMatcher).value).toBe('')
    expect(field(en.hookTimeout).value).toBe('')
  })

  it('sends nothing for a blank command, an invalid matcher, or while busy', async () => {
    const { run, update } = mount(settings())
    await press(en.addHook)
    fill(en.hookCommand, '   ')
    submit()
    fill(en.hookCommand, 'run.sh')
    fill(en.hookMatcher, '(')
    expect(screen.getByRole('alert').textContent).toBe(en.hookPatternError)
    expect(field(en.hookMatcher).getAttribute('aria-invalid')).toBe('true')
    expect(button(en.saveHook).disabled).toBe(true)
    submit()
    fill(en.hookMatcher, '*')
    expect(screen.queryByRole('alert')).toBeNull()
    update(true)
    submit()
    expect(run).not.toHaveBeenCalled()
  })

  it.each([
    ['SessionStart', en.hookStartHint],
    ['PreToolUse', en.hookToolHint],
    ['SubagentStop', en.hookAgentHint],
  ])('explains what a %s matcher matches', async (event, hint) => {
    mount(settings())
    await press(en.addHook)
    fill(en.hookEvent, event)
    expect(screen.getByText(hint)).toBeTruthy()
  })

  it.each(['Stop', 'UserPromptSubmit'] as const)('omits the matcher for %s and clears one typed earlier', async (event) => {
    const { run } = mount(settings())
    await press(en.addHook)
    fill(en.hookCommand, 'done.sh')
    fill(en.hookMatcher, '(')
    fill(en.hookEvent, event)
    expect(screen.queryByLabelText(text => text.startsWith(en.hookMatcher))).toBeNull()
    await act(async () => { submit() })
    expect(run).toHaveBeenCalledExactlyOnceWith(request({
      action: 'save', hook: { dialect: 'claude', event, command: 'done.sh' },
    }))
  })

  it('offers subagent events to Claude Code only, resetting one when the format changes', async () => {
    mount(settings())
    await press(en.addHook)
    fill(en.hookEvent, 'SubagentStart')
    fill(en.hookMatcher, 'general-purpose')
    fill(en.hookDialect, 'codex')
    expect(eventField().value).toBe('SessionStart')
    expect(field(en.hookMatcher).value).toBe('')
    expect(events()).not.toContain('SubagentStart')
    fill(en.hookEvent, 'PreToolUse')
    fill(en.hookMatcher, 'Bash')
    fill(en.hookDialect, 'claude')
    expect(eventField().value).toBe('PreToolUse')
    expect(field(en.hookMatcher).value).toBe('Bash')
    expect(events()).toContain('SubagentStop')
  })

  it('disables every control while a request is pending', () => {
    mount(settings([saved], [plugin()]), { busy: true })
    for (const control of [...screen.getAllByRole<HTMLButtonElement>('button'), ...screen.getAllByRole<HTMLButtonElement>('switch')]) {
      expect(control.disabled).toBe(true)
    }
  })
})

describe('plugin hooks', () => {
  const NAME = 'Safety · Guard'
  const unpreviewed: ManagedPluginItem = {
    id: 'item' as ManagedPluginItemId, kind: 'hook', name: 'Guard', enabled: false, diagnostics: [],
  }

  it('lists plugins with hooks or unsupported hooks, with only hook items and hook diagnostics', () => {
    mount(settings([], [
      plugin({ items: [item(), item({ id: 'skill' as ManagedPluginItemId, kind: 'skill', name: 'Writer' })] }),
      plugin({
        id: 'odd' as ManagedPluginId, name: 'Odd', origin: 'claude', enabled: false, items: [],
        diagnostics: [{ code: 'unsupported-hook', message: 'prompt hooks are unsupported' }, { code: 'invalid-configuration', message: 'other problem' }],
      }),
      plugin({ id: 'plain' as ManagedPluginId, name: 'Plain', items: [] }),
    ]))
    expect(screen.getByText(`Safety · ${en.hookCodex}`)).toBeTruthy()
    expect(screen.getByText(`Odd · ${en.hookClaude}`)).toBeTruthy()
    expect(screen.getByText('prompt hooks are unsupported')).toBeTruthy()
    expect(screen.getByText(en.pluginDisabled)).toBeTruthy()
    for (const hidden of ['Writer', 'other problem', en.noPluginHooks]) expect(screen.queryByText(hidden)).toBeNull()
    expect(screen.queryByText(`Plain · ${en.hookCodex}`)).toBeNull()
  })

  it.each([
    ['an approved plugin hook can be switched on', true, item(), false],
    ['a disabled plugin blocks switching on', false, item(), true],
    ['a hook without a preview blocks switching on', true, unpreviewed, true],
    ['an enabled hook can always be switched off', false, item({ enabled: true }), false],
  ])('%s', (_name, enabled, hook, disabled) => {
    mount(settings([], [plugin({ enabled, items: [hook] })]))
    expect(toggle(t('enableServer', { name: NAME })).disabled).toBe(disabled)
  })

  it('sends the approval for one imported hook', async () => {
    const { run } = mount(settings([], [plugin()]))
    await flip(t('enableServer', { name: NAME }))
    expect(run).toHaveBeenCalledExactlyOnceWith({
      action: 'enable', revision: 7, enabled: true, target: { kind: 'hook', pluginId: 'plug', itemId: 'item' },
    })
  })

  it('removes an imported hook only after confirmation', async () => {
    const { run } = mount(settings([], [plugin()]))
    await press(t('removeNamed', { name: NAME }))
    expect(screen.getByText(en.removeHookHint)).toBeTruthy()
    await press(en.cancel)
    expect(screen.queryByText(en.removeHookHint)).toBeNull()
    expect(run).not.toHaveBeenCalled()
    await press(t('removeNamed', { name: NAME }))
    await press(en.confirmRemove)
    expect(run).toHaveBeenCalledExactlyOnceWith(request({
      action: 'remove-imported', pluginId: 'plug' as ManagedPluginId, itemId: 'item' as ManagedPluginItemId,
    }))
    expect(screen.queryByText(en.removeHookHint)).toBeNull()
  })
})
