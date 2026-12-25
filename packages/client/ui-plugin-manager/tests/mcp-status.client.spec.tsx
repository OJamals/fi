// @vitest-environment jsdom
/** One MCP server row: what it shows for saved and profile servers, and the actions it sends. */
import type { IntegrationSettings, McpConnectionView } from '@deepseek-ai/dsh-plugin-compat/types'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { en, type PluginManagerLocaleKey } from '../src/client/locales.ts'
import { ServerRow } from '../src/client/McpStatus.tsx'

afterEach(cleanup)

type Props = ComponentProps<typeof ServerRow>
type Saved = NonNullable<Props['entry']>
type ProfileServer = NonNullable<Props['profile']>['server']

const t = ((key: PluginManagerLocaleKey, params?: Record<string, string | number>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])) as Props['t']

const stdio = { serverName: 'notes', toolLoading: 'on-demand', toolCallTimeoutMs: 1000, transport: 'stdio', command: 'fixture', args: ['--x'], cwd: '' } as const
const http = { serverName: 'notes', toolLoading: 'eager', toolCallTimeoutMs: 1000, transport: 'streamable-http', url: 'https://example.com/mcp' } as const
const saved = (extra: Partial<Saved> = {}): Saved => ({ server: stdio, keys: [], enabled: true, ...extra })
const row: McpConnectionView = { profile: true, serverName: 'notes', transport: 'stdio', toolLoading: 'eager', state: 'connected', tools: ['list'] }

function common() {
  return {
    t, request: vi.fn<Props['request']>(), revision: 1, auto: false, busy: false, open: true,
    run: vi.fn<Props['run']>(async () => null), toggle: vi.fn(), change: vi.fn(), edit: vi.fn(),
  }
}
const click = (name: string): void => { fireEvent.click(screen.getByRole('button', { name })) }
const status = (): string => screen.getAllByRole('status')[0]?.textContent ?? ''
const settingsWith = (test?: NonNullable<IntegrationSettings['test']>): IntegrationSettings =>
  ({ revision: 1, plugins: [], servers: [], ...test && { test } })

describe('saved server', () => {
  it('shows the command and loading policy and opens the editor', () => {
    const props = common()
    const entry = saved()
    render(<ServerRow {...props} entry={entry} rows={[]} />)
    expect(screen.getByText('fixture --x')).toBeTruthy()
    expect(screen.getByText(`${en.localProcess} · ${en.onDemand}`)).toBeTruthy()
    click(en.edit)
    expect(props.edit).toHaveBeenCalledExactlyOnceWith(entry)
  })

  it('names the parent plugin and locks the switch while that plugin is off', () => {
    const plugin = { name: 'calendar-plugin', item: 'Calendar', enabled: false }
    render(<ServerRow {...common()} entry={saved({ plugin: plugin as NonNullable<Saved['plugin']> })} rows={[]} />)
    expect(screen.getByText('calendar-plugin')).toBeTruthy()
    expect(screen.getByText(en.pluginDisabled)).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Enable Calendar' })).toHaveProperty('disabled', true)
  })

  it('removes the server only after confirmation, without collapsing an open row', () => {
    const props = common()
    render(<ServerRow {...props} entry={saved()} rows={[]} />)
    click('Remove notes')
    expect(props.toggle).not.toHaveBeenCalled()
    expect(screen.getByText('Remove notes and its saved settings?')).toBeTruthy()
    expect(props.change).not.toHaveBeenCalled()
    click(en.confirmRemove)
    expect(props.change).toHaveBeenCalledExactlyOnceWith({ action: 'delete', serverName: 'notes' })
    expect(screen.queryByText('Remove notes and its saved settings?')).toBeNull()
  })

  it.each([
    [stdio, en.testLocal], [http, en.testRemote],
  ])('warns what testing $transport does and shows progress until the test ends', async (server, warning) => {
    const props = common()
    const running = Promise.withResolvers<null>()
    props.run.mockReturnValueOnce(running.promise)
    render(<ServerRow {...props} entry={saved({ server })} rows={[]} />)
    click(en.testConnection)
    expect(screen.getByText(warning)).toBeTruthy()
    click(en.cancel)
    expect(props.run).not.toHaveBeenCalled()
    click(en.testConnection)
    click(en.runTest)
    expect(props.run).toHaveBeenCalledExactlyOnceWith({ action: 'test', serverName: 'notes', revision: 1 })
    expect(screen.getByText(en.testing)).toBeTruthy()
    await act(async () => { running.resolve(null) })
    expect(screen.queryByText(en.testing)).toBeNull()
  })

  it.each([
    [1, en.connectedOne], [2, 'Connection successful · 2 tools found'],
  ])('reports a passed check that found %d tools', (count, message) => {
    render(<ServerRow {...common()} entry={saved()} rows={[]}
      test={{ serverName: 'notes', result: count, tools: ['a', 'b'].slice(0, count) }} />)
    expect(status()).toBe(en.mcpReachable)
    expect(screen.getByText(message)).toBeTruthy()
    expect(screen.getByRole('button', { name: count === 1 ? en.mcpOneTool : `${count} tools` })).toBeTruthy()
  })

  it('keeps disabled tools listed with their switch off', () => {
    render(<ServerRow {...common()} entry={saved({ server: { ...stdio, disabledTools: ['drop'] } })} rows={[]} />)
    click(en.mcpOneTool)
    expect(screen.getByRole('switch', { name: 'Enable drop' }).getAttribute('aria-checked')).toBe('false')
  })

  it.each([
    ['offers sign-in', saved({ server: http }), true, en.testSignIn],
    ['is signed in', saved({ server: http, oauth: 'connected' }), true, en.testAccess],
    ['uses headers only', saved({ server: http }), false, en.testAccess],
  ])('explains a refused test when the server %s', (_case, entry, oauth, message) => {
    render(<ServerRow {...common()} entry={entry} rows={[]} test={{ serverName: 'notes', result: 'access', oauth }} />)
    expect(screen.getByRole('alert').textContent).toBe(message)
  })

  it('stays on sign-in when the authorization reply has no link and omits a blank client id', async () => {
    const props = common()
    render(<ServerRow {...props} entry={saved({ server: http })} rows={[]} test={{ serverName: 'notes', result: 'access', oauth: true }} />)
    fireEvent.change(screen.getByLabelText(en.clientId), { target: { value: '   ' } })
    await act(async () => { click(en.signIn) })
    expect(props.run).toHaveBeenCalledExactlyOnceWith({ action: 'authorize', serverName: 'notes', revision: 1 })
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByRole('button', { name: en.signIn })).toBeTruthy()
  })
})

describe('values the publisher leaves open', () => {
  const variables = [
    { name: 'KEY', required: true, set: false }, { name: 'MODE', required: false, set: false },
  ]

  it('keeps the server off until the required value is saved and sends only what was entered', () => {
    const props = common()
    render(<ServerRow {...props} entry={saved({ enabled: false, variables })} rows={[]} />)
    expect(status()).toBe(en.valuesMissing)
    expect(screen.getByRole('switch', { name: 'Enable notes' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: en.testConnection })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: en.saveValues })).toHaveProperty('disabled', true)
    expect(screen.queryByRole('button', { name: en.clearValues })).toBeNull()
    fireEvent.change(screen.getByLabelText('MODE (optional)'), { target: { value: 'x' } })
    fireEvent.change(screen.getByLabelText('MODE (optional)'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('KEY'), { target: { value: 'secret' } })
    const form = screen.getByRole('button', { name: en.saveValues }).closest('form')
    if (!form) throw new Error('Missing values form')
    fireEvent.submit(form)
    expect(props.change).toHaveBeenCalledExactlyOnceWith({ action: 'inputs', serverName: 'notes', inputs: { KEY: 'secret' } })
  })

  it('marks saved values without showing them, clears them together and drops the draft once saved', () => {
    const props = common()
    const entry = saved({ enabled: false, variables: [{ ...variables[0]!, set: true }, variables[1]!] })
    const { rerender } = render(<ServerRow {...props} entry={entry} rows={[]} />)
    expect(status()).toBe(en.mcpDisabled)
    expect(screen.getByRole('switch', { name: 'Enable notes' })).toHaveProperty('disabled', false)
    const key = (): HTMLElement => screen.getByLabelText('KEY')
    expect(key().getAttribute('placeholder')).toBe(en.valueSaved)
    fireEvent.change(key(), { target: { value: 'next' } })
    rerender(<ServerRow {...props} revision={2} entry={entry} rows={[]} />)
    expect(key()).toHaveProperty('value', '')
    click(en.clearValues)
    expect(props.change).toHaveBeenCalledExactlyOnceWith({ action: 'inputs', serverName: 'notes', inputs: { KEY: '', MODE: '' } })
  })
})

describe('sign-in with a registered client', () => {
  it('asks for the client the publisher requires and shows how to register it', async () => {
    const props = common()
    const signIn = { needsClient: true, callback: 'http://localhost:3118/callback', scopes: ['mail.read', 'mail.send'] }
    render(<ServerRow {...props} entry={saved({ server: http, oauth: 'available', signIn })} rows={[]} />)
    expect(screen.getByText(signIn.callback)).toBeTruthy()
    expect(screen.getByText('mail.read mail.send')).toBeTruthy()
    expect(screen.getByRole('button', { name: en.signIn })).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByLabelText(en.ownClientId), { target: { value: ' mine ' } })
    fireEvent.change(screen.getByLabelText(en.clientSecret), { target: { value: 'secret' } })
    await act(async () => { click(en.signIn) })
    expect(props.run).toHaveBeenCalledExactlyOnceWith({ action: 'authorize', serverName: 'notes', revision: 1, clientId: 'mine', clientSecret: 'secret' })
  })

  it('offers a secret only once an optional client is named, and omits a blank one', async () => {
    const props = common()
    render(<ServerRow {...props} entry={saved({ server: http, oauth: 'available', signIn: { needsClient: false } })} rows={[]} />)
    expect(screen.queryByLabelText(en.clientSecret)).toBeNull()
    expect(screen.queryByText(en.ownClientInfo)).toBeNull()
    fireEvent.change(screen.getByLabelText(en.clientId), { target: { value: 'public' } })
    expect(screen.getByLabelText(en.clientSecret)).toBeTruthy()
    await act(async () => { click(en.signIn) })
    expect(props.run).toHaveBeenCalledExactlyOnceWith({ action: 'authorize', serverName: 'notes', revision: 1, clientId: 'public' })
  })

  it('explains a required client even when the publisher fixes neither address nor permissions', () => {
    render(<ServerRow {...common()} entry={saved({ server: http, oauth: 'available', signIn: { needsClient: true } })} rows={[]} />)
    expect(screen.getByText(en.ownClientInfo)).toBeTruthy()
    expect(screen.queryByText(en.ownClientCallback, { exact: false })).toBeNull()
  })
})

describe('automatic check', () => {
  it('shows a requested test result beside live sessions but not an earlier automatic one', async () => {
    const props = common()
    props.request.mockResolvedValue(settingsWith({ serverName: 'notes', result: 2 }))
    const { rerender } = render(<ServerRow {...props} auto entry={saved()} rows={[]} />)
    await screen.findByText(en.mcpLastCheck)
    rerender(<ServerRow {...props} auto entry={saved()} rows={[row]} />)
    expect(screen.queryByText(en.mcpLastCheck)).toBeNull()
    rerender(<ServerRow {...props} auto entry={saved()} rows={[row]} test={{ serverName: 'notes', result: 'timeout' }} />)
    expect(screen.getByRole('alert').textContent).toBe(en.testTimeout)
  })

  it('reports failure when the reply carries no check result', async () => {
    const props = common()
    props.request.mockResolvedValue(settingsWith())
    render(<ServerRow {...props} auto entry={saved()} rows={[]} />)
    expect((await screen.findByRole('alert')).textContent).toBe(en.testFailed)
  })

  it('ignores the failure of a superseded check and shows the current one', async () => {
    const props = common()
    const first = Promise.withResolvers<IntegrationSettings>()
    const second = Promise.withResolvers<IntegrationSettings>()
    props.request.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { rerender } = render(<ServerRow {...props} auto entry={saved()} rows={[]} />)
    rerender(<ServerRow {...props} auto revision={2} entry={saved()} rows={[]} />)
    await act(async () => { first.reject(new Error('old')) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(status()).toBe(en.testing)
    await act(async () => { second.resolve(settingsWith({ serverName: 'notes', result: 1 })) })
    expect(status()).toBe(en.mcpReachable)
    expect(props.request.mock.calls.map(call => call[0])).toEqual([1, 2].map(revision => ({ action: 'test', serverName: 'notes', revision })))
  })
})

describe('profile server', () => {
  const server = (extra: Partial<ProfileServer> = {}): ProfileServer =>
    ({ key: 'k', serverName: 'notes', transport: 'stdio', toolLoading: 'eager', enabled: true, removable: true, ...extra }) as ProfileServer

  it.each([
    [true, 'disable'], [false, 'enable'],
  ] as const)('sends %s -> %s from the switch', (enabled, action) => {
    const change = vi.fn()
    render(<ServerRow {...common()} rows={[row]} profile={{ server: server({ enabled }), change }} />)
    fireEvent.click(screen.getByRole('switch', { name: 'Enable notes' }))
    expect(change).toHaveBeenCalledExactlyOnceWith(action)
  })

  it('removes a removable server after confirmation and offers no editing or testing', () => {
    const change = vi.fn()
    render(<ServerRow {...common()} rows={[row]} profile={{ server: server(), change }} />)
    expect(screen.queryByRole('button', { name: en.testConnection })).toBeNull()
    expect(screen.queryByRole('button', { name: en.edit })).toBeNull()
    click('Remove notes')
    click(en.confirmRemove)
    expect(change).toHaveBeenCalledExactlyOnceWith('remove')
  })

  it('offers no removal for a fixed server and no switch for a row without settings', () => {
    const { rerender } = render(<ServerRow {...common()} rows={[row]}
      profile={{ server: server({ removable: false }), change: vi.fn() }} />)
    expect(screen.queryByRole('button', { name: 'Remove notes' })).toBeNull()
    rerender(<ServerRow {...common()} rows={[row]} />)
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove notes' })).toBeNull()
    expect(status()).toBe(en.mcpConnected)
  })
})
