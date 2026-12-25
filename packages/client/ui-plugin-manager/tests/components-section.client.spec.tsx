// @vitest-environment jsdom
/** Component switches on a plugin's page: what they list, save and show when the Host refuses. */
import type { ComponentInfo, PluginEntryId } from '@deepseek-ai/dsh-plugin-manager/types'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { Components } from '../src/client/Components.tsx'
import { en, type PluginManagerLocaleKey } from '../src/client/locales.ts'

afterEach(cleanup)

type Props = ComponentProps<typeof Components>
const t = ((key: PluginManagerLocaleKey, params?: Record<string, string | number>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), en[key])) as Props['t']

const notes = 'include:notes' as PluginEntryId
const row = { rowId: 'notes', moduleName: 'dsh-notes', enabled: true, entryId: notes }
const pkg = { name: 'dsh-notes', installed: true, enabled: true, rows: [row] }
const bundle: Props['subject'] = { kind: 'bundle', pkg }
const item = (kind: ComponentInfo['kind'], name: string, enabled = true): ComponentInfo =>
  ({ entry: notes, kind, name, description: `${name} notes`, enabled })
const all = [item('tool', 'search'), item('tool', 'delete', false), item('skill', 'review'), item('command', 'sync')]

function setup(list: Props['list'], subject = bundle) {
  const setEnabled = vi.fn<Props['setEnabled']>(async () => {})
  const props = { t, list, setEnabled }
  const view = render(<Components {...props} subject={subject} />)
  return { setEnabled, show: (next: Props['subject']) => { view.rerender(<Components {...props} subject={next} />) }, ...view }
}
const toggle = (name: string): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('switch', { name: t('enableServer', { name }) })
const isOn = (name: string): boolean => toggle(name).getAttribute('aria-checked') === 'true'

it('groups the components of every running row with their saved choices', async () => {
  const list = vi.fn<Props['list']>(async () => all)
  setup(list, { kind: 'bundle', pkg: { ...pkg, rows: [row, { ...row, rowId: 'off', entryId: 'include:off' as PluginEntryId, enabled: false },
    { rowId: 'absent', moduleName: 'absent', enabled: true }] } })
  const tools = await screen.findByRole('group', { name: en.contentTools })
  expect(list).toHaveBeenCalledExactlyOnceWith([notes])
  expect(within(tools).getAllByRole('listitem').map(entry => entry.dataset['pluginComponent'])).toEqual(['search', 'delete'])
  expect(within(screen.getByRole('group', { name: en.contentSkills })).getByText('review notes')).toBeTruthy()
  expect(screen.getByRole('group', { name: en.contentCommands })).toBeTruthy()
  expect([isOn('search'), isOn('delete')]).toEqual([true, false])
  expect(screen.getByText(t('activeParts', { enabled: 3, total: 4 }))).toBeTruthy()
  expect(screen.queryByRole('searchbox')).toBeNull()
})

it('saves a switch, then keeps the previous choice when the Host refuses the next one', async () => {
  const { setEnabled } = setup(async () => all)
  await screen.findByText('search')
  const saving = Promise.withResolvers<undefined>()
  setEnabled.mockImplementationOnce(() => saving.promise)
  fireEvent.click(toggle('search'))
  expect(setEnabled).toHaveBeenCalledExactlyOnceWith({ entry: notes, kind: 'tool', name: 'search' }, false)
  expect(toggle('review').disabled).toBe(true)
  await act(async () => { saving.resolve(undefined) })
  expect([isOn('search'), isOn('review'), toggle('review').disabled]).toEqual([false, true, false])

  setEnabled.mockRejectedValueOnce(new Error('stale'))
  await act(async () => { fireEvent.click(toggle('delete')) })
  expect(screen.getByRole('alert').textContent).toBe(en.componentSaveFailed)
  expect(isOn('delete')).toBe(false)
  await act(async () => { fireEvent.click(toggle('delete')) })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(isOn('delete')).toBe(true)
})

it('reports a failed read and reads again on request', async () => {
  const list = vi.fn<Props['list']>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(all)
  setup(list)
  expect((await screen.findByRole('alert')).textContent).toContain(en.componentsFailed)
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  expect(await screen.findByText('search')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('explains an empty list and names a switched-off component that nothing registers now', async () => {
  setup(async () => [])
  expect(await screen.findByText(en.componentsEmpty)).toBeTruthy()
  expect(screen.queryByText(en.componentsInfo)).toBeNull()
  cleanup()
  setup(async () => [{ ...item('tool', 'claim', false), description: '' }])
  expect((await screen.findByRole('listitem')).textContent).toBe('claim')
  expect(isOn('claim')).toBe(false)
})

it('filters a long list by name and description', async () => {
  setup(async () => Array.from({ length: 11 }, (_, index) => item('tool', `tool-${String(index)}`)))
  const search = await screen.findByRole('searchbox', { name: en.searchContents })
  fireEvent.change(search, { target: { value: ' TOOL-10 notes' } })
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  fireEvent.change(search, { target: { value: 'absent' } })
  expect(screen.getByText(en.noContentMatches)).toBeTruthy()
})

it('reads one row on its own page and adds nothing for an official plugin or a stopped row', async () => {
  const list = vi.fn<Props['list']>(async () => all)
  const { container, show } = setup(list, { kind: 'row', pkg, row })
  await screen.findByText('search')
  show({ kind: 'item', id: 'computerUse' })
  await waitFor(() => { expect(container.childElementCount).toBe(0) })
  show({ kind: 'row', pkg, row: { ...row, enabled: false } })
  expect(container.childElementCount).toBe(0)
  expect(list).toHaveBeenCalledExactlyOnceWith([notes])
})

it('drops answers that arrive after the page moved to another plugin', async () => {
  const answers: PromiseWithResolvers<ComponentInfo[]>[] = []
  const { container, show } = setup(() => {
    const answer = Promise.withResolvers<ComponentInfo[]>()
    answers.push(answer)
    return answer.promise
  })
  const other = { ...row, entryId: 'include:other' as PluginEntryId }
  show({ kind: 'row', pkg, row: other })
  show({ kind: 'item', id: 'computerUse' })
  await act(async () => { answers[0]?.resolve(all); answers[1]?.reject(new Error('gone')); await Promise.allSettled(answers.map(answer => answer.promise)) })
  expect(answers).toHaveLength(2)
  expect(container.childElementCount).toBe(0)
})
