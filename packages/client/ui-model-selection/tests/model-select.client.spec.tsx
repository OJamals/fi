// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { RemoteError } from '@deepseek-ai/dsh-client-test-runtime'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ModelSelection } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ComponentProps } from 'react'
import type { ModelDirectoryState } from '../src/client/directory.ts'
import { ModelSelect } from '../src/client/ModelSelect.tsx'
import { en, zh } from '../src/client/locales.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'

// The seat's key domain is model ∪ common; the stub mirrors the real lookup
// chain: package dictionary, then common vocabulary, then the key.
const t: ComponentProps<typeof ModelSelect>['t'] = (key, params) => {
  const template = (zh as Record<string, string>)[key]
    ?? (commonZh as Record<string, string>)[key]
    ?? key
  return params === undefined
    ? template
    : template.replace(/\{(\w+)\}/g, (match, name: string) => name in params ? String(params[name]) : match)
}

const reasoning = {
  efforts: [
    { id: 'off', name: 'Off' },
    { id: 'high', name: 'High' },
    { id: 'max', name: 'Max', description: 'Largest budget' },
  ],
  defaultEffort: 'high',
}

function state(overrides: Partial<ModelDirectoryState> = {}): ModelDirectoryState {
  return {
    current: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    routable: true,
    groups: [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [{
        id: 'deepseek-v4-flash',
        name: 'DeepSeek-V4-Flash',
        description: 'Fast catalog description',
        reasoning,
      }],
    }],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
    ...overrides,
  }
}

// jsdom does not implement native scrolling.
const scrollIntoView = vi.fn()
beforeAll(() => {
  Element.prototype.scrollIntoView = scrollIntoView
})
afterEach(cleanup)

describe('ModelSelect reasoning effort', () => {
  it('renders effort names without descriptions and submits the effort as part of the session selection', async () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    const select = vi.fn(async (selection: ModelSelection) => {
      directory.set(state({ current: selection }))
      return { ok: true as const, value: undefined }
    })
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', {
      name: '选择模型，当前 DeepSeek-V4-Flash，推理等级 High',
    })
    fireEvent.click(trigger)
    expect(screen.queryByRole('menuitemradio')).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: /^推理等级/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Off', 'High', 'Max'])
    expect(screen.queryByText('Largest budget')).toBeNull()

    fireEvent.click(screen.getByRole('menuitemradio', { name: /Max/ }))
    await waitFor(() => {
      expect(select).toHaveBeenCalledWith({
        provider: 'deepseek-official',
        model: 'deepseek-v4-flash',
        reasoningEffort: 'max',
      })
      expect(trigger.getAttribute('aria-label')).toBe('选择模型，当前 DeepSeek-V4-Flash，推理等级 Max')
      expect(document.activeElement).toBe(trigger)
    })
  })

  it('offers provider default only when the adapter does not configure a model default', () => {
    const directory = createSnapshotStore(state({
      groups: [{
        id: 'provider',
        name: 'Provider',
        models: [{
          id: 'model',
          name: 'Model',
          reasoning: { efforts: [{ id: 'standard', name: 'Standard' }] },
        }],
      }],
      current: { provider: 'provider', model: 'model' },
    }))
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', {
      name: '选择模型，当前 Model，推理等级 Default',
    }))
    expect(screen.queryByRole('menuitemradio')).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: /^推理等级/ }))
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Default', 'Standard'])
  })

  it('clears an explicit effort on Default and hides the controls for a model with no reasoning', async () => {
    const current = { provider: 'provider', model: 'model' }
    const directory = createSnapshotStore(state({
      current: { ...current, reasoningEffort: 'ultra' },
      groups: [{ id: current.provider, name: 'Provider', models: [{
        id: current.model, name: 'Model', reasoning: { efforts: [{ id: 'ultra', name: 'Ultra' }] },
      }] }],
    }))
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /^推理等级/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Default' }))
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
    expect(select).toHaveBeenCalledWith(current)
    act(() => {
      directory.set(state({
        current, groups: [{ id: current.provider, name: 'Provider', models: [{ id: current.model, name: 'Model' }] }],
      }))
    })
    fireEvent.click(trigger)
    expect(screen.getByRole('menuitem', { name: /模型/ })).toBeTruthy()
    expect(screen.queryByRole('group', { name: '推理等级' })).toBeNull()
  })

  it('moves between native levels without selecting, wraps, and restores focus on Escape', async () => {
    const select = vi.fn()
    render(<ModelSelect locked={false} available directory={createSnapshotStore(state())} load={vi.fn()} select={select} t={t} />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    const row = screen.getByRole('menuitem', { name: /^推理等级\s*High$/ })
    fireEvent.keyDown(row, { key: 'ArrowRight' })
    const levels = screen.getAllByRole('menuitemradio')
    expect(document.activeElement).toBe(levels[1])
    for (const [key, index] of [['ArrowDown', 2], ['ArrowDown', 0], ['ArrowUp', 2]] as const) {
      fireEvent.keyDown(document.activeElement!, { key })
      expect(document.activeElement).toBe(levels[index])
    }
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    const restored = screen.getByRole('menuitem', { name: /^推理等级\s*High$/ })
    expect(document.activeElement).toBe(restored)
    fireEvent.click(restored)
    fireEvent.click(screen.getByRole('menuitem', { name: '返回模型菜单' }))
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /^推理等级\s*High$/ }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => { expect(document.activeElement).toBe(trigger) })
    expect(select).not.toHaveBeenCalled()
  })

  it('disables levels while saving and keeps Escape available', async () => {
    render(<ModelSelect
      locked={false}
      available
      directory={createSnapshotStore(state({
        status: 'selecting',
        pending: { provider: 'deepseek-official', model: 'deepseek-v4-flash' },
      }))}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^推理等级/ }))
    expect(screen.getAllByRole('menuitemradio').every(item => item.hasAttribute('disabled'))).toBe(true)
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
  })

  it('opens model choices without exposing a saved route absent from the catalog', () => {
    const directory = createSnapshotStore(state({
      current: { provider: 'deepseek-official', model: 'removed-model' },
    }))
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', { name: '请选择模型' })
    expect(trigger.textContent).toBe('请选择模型')
    fireEvent.click(trigger)
    expect(screen.queryByRole('group', { name: '推理等级' })).toBeNull()
    expect(screen.queryByRole('menuitemradio', { name: 'removed-model' })).toBeNull()
    expect(screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })).toBeTruthy()
    expect(screen.queryByText('Fast catalog description')).toBeNull()
  })

  it.each(['model', 'provider'])('hides the saved id and effort when the selected %s disappears', (removed) => {
    const directory = createSnapshotStore(state({ retainedEffort: 'High' }))
    render(<ModelSelect locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
    expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toContain('DeepSeek-V4-Flash')
    act(() => { directory.update((snapshot) => {
      snapshot.groups = removed === 'provider' ? [] : snapshot.groups.map(group => ({ ...group, models: [] }))
      snapshot.routable = false
    }) })
    const trigger = screen.getByRole('button', { name: '请选择模型' })
    expect(trigger.textContent).toBe('请选择模型')
    expect(directory.getSnapshot().current).toEqual(state().current)
    fireEvent.click(trigger)
    expect(screen.getByText(zh['empty.models'])).toBeTruthy()
    fireEvent.keyDown(trigger, { key: 'Tab', shiftKey: true })
    expect(screen.queryByRole('group', { name: '模型与推理等级' })).toBeNull()
  })

  it.each([null, state().current])('shows loading until the catalog and Session projection are both ready (%j)', async (current) => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      current,
      routable: null,
      groups: [],
      status: 'loading',
    }))
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)

    expect(screen.getByRole('button', { name: '正在加载模型…' }).textContent)
      .toContain('正在加载模型…')
    directory.set(state())
    await waitFor(() => {
      expect(screen.getByRole('button', {
        name: '选择模型，当前 DeepSeek-V4-Flash，推理等级 High',
      })).toBeTruthy()
    })
  })

  it.each([false, true])('announces rejected selections with ownership guidance only for held writers (%s)', async (sessionInUse) => {
    const groups = [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ],
    }]
    const directory = createSnapshotStore<ModelDirectoryState>(state({ groups }))
    const select = vi.fn(async () => {
      const error = sessionInUse
        ? new RemoteError('session/writer-held', 'writer held', { sessionId: SessionId('owned') })
        : new RemoteError('session/model-unavailable', 'session already contains images', { provider: 'deepseek-official', model: 'deepseek-v4-pro' })
      directory.set(state({ groups, status: 'error', error: 'unrelated catalog refresh' }))
      return { ok: false as const, error }
    })
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={vi.fn()}
      select={select}
      t={t}
    />)

    const trigger = screen.getByRole('button', { name: /选择模型|当前/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /DeepSeek-V4-Pro/ }))
    const toast = await screen.findByRole('alert')
    expect(document.activeElement).toBe(trigger)
    expect(toast.textContent).toBe(sessionInUse
      ? zh['error.sessionInUse']
      : '模型操作失败：session/model-unavailable: session already contains images')
    // The selection failure does not render the in-menu load strip (no Retry).
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it('spins on the trigger and the chosen model row until the selection settles, across pane changes', async () => {
    const groups = [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', reasoning },
        { id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro' },
      ],
    }]
    const directory = createSnapshotStore<ModelDirectoryState>(state({ groups }))
    let settle!: () => void
    const select = vi.fn((selection: ModelSelection) => {
      directory.set(state({ groups, status: 'selecting', pending: selection }))
      return new Promise<{ ok: true; value: undefined }>((resolve) => {
        settle = () => {
          directory.set(state({ groups, current: selection }))
          resolve({ ok: true, value: undefined })
        }
      })
    })
    render(<ModelSelect locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)
    const spinners = () => document.querySelectorAll('[data-state="ongoing"]')

    const trigger = screen.getByRole('button', { name: /选择模型|当前/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /DeepSeek-V4-Pro/ }))
    expect(spinners()).toHaveLength(2)
    expect(screen.getByRole('menuitemradio', { name: /DeepSeek-V4-Pro/ }).querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(trigger.querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(trigger.getAttribute('aria-busy')).toBe('true')

    // Leaving the pane unmounts the row; the trigger keeps the feedback.
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('menuitemradio', { name: /DeepSeek-V4-Pro/ })).toBeNull()
    expect(spinners()).toHaveLength(1)
    expect(trigger.querySelector('[data-state="ongoing"]')).not.toBeNull()

    await act(async () => { settle() })
    expect(spinners()).toHaveLength(0)
    expect(trigger.getAttribute('aria-busy')).toBe('false')
  })

  it('spins on the chosen effort row only', () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state())
    const select = vi.fn((selection: ModelSelection) => {
      directory.set(state({ status: 'selecting', pending: selection }))
      return new Promise<undefined>(() => {})
    })
    render(<ModelSelect locked={false} available directory={directory} load={vi.fn()} select={select} t={t} />)

    fireEvent.click(screen.getByRole('button', { name: /选择模型|当前/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /^推理等级/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Max/ }))
    expect(screen.getAllByRole('menuitemradio')
      .filter(row => row.querySelector('[data-state="ongoing"]') !== null)
      .map(row => row.textContent)).toEqual(['Max'])
  })

  it('portals the placed menu card to body and closes only on truly-outside mousedown', () => {
    const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!
    const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 200 })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 300 })
    try {
      const { container } = render(<ModelSelect
        locked={false}
        available
        directory={createSnapshotStore(state())}
        load={vi.fn()}
        select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
        t={t}
      />)
      const trigger = screen.getByRole('button', { name: /选择模型/ })
      fireEvent.click(trigger)
      const menu = screen.getByRole('menu')
      // Outside the composer subtree — column overflow clips cannot crop it.
      expect(container.contains(menu)).toBe(false)
      expect(menu.parentElement).toBe(document.body)
      // jsdom anchor rects are all zero, so the measured 200x300 card clamps
      // to the 12px viewport margin on both axes.
      expect(menu.style.left).toBe('12px')
      expect(menu.style.top).toBe('12px')
      // Interactions inside the trigger subtree or the portaled card stay open.
      expect(fireEvent.mouseDown(menu)).toBe(true)
      expect(fireEvent.mouseDown(trigger)).toBe(false)
      fireEvent.blur(trigger, { relatedTarget: menu })
      expect(screen.getByRole('menu')).toBeTruthy()
      fireEvent.mouseDown(document.body)
      expect(screen.queryByRole('menu')).toBeNull()
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetWidth)
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offsetHeight)
    }
  })

  it('renders no Agent-bound control for an addressed subagent session', () => {
    const load = vi.fn()
    render(<ModelSelect
      locked={false}
      available={false}
      directory={createSnapshotStore(state())}
      load={load}
      select={vi.fn().mockResolvedValue(undefined)}
      t={t}
    />)

    expect(screen.queryByRole('button')).toBeNull()
    expect(load).not.toHaveBeenCalled()
  })
})


describe('ModelSelect keyboard walk', () => {
  function mountOpen() {
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()}
      select={select}
      t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    return select
  }

  it.each(['model', 'effort'])('prevents button mousedown defaults in the %s pane without selecting it', (pane) => {
    const select = mountOpen()
    const cell = screen.getByRole('menuitem', { name: /^模型/ })
    expect(fireEvent.mouseDown(cell.firstElementChild!)).toBe(false)
    if (pane === 'model') {
      fireEvent.click(cell)
    } else fireEvent.click(screen.getByRole('menuitem', { name: /^推理等级/ }))
    const rows = screen.getAllByRole('menuitemradio')
    const focused = document.activeElement
    expect(fireEvent.mouseDown(rows[0]!.firstElementChild!)).toBe(false)
    fireEvent.mouseUp(screen.getByRole('menu'))
    expect(select).not.toHaveBeenCalled()
    fireEvent.keyDown(focused!, { key: 'Escape' })
    if (pane === 'model') expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /^模型/ }))
    else expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /^推理等级/ }))
  })

  it('↑↓ walk the rows of the shown pane, wrapping, and stay open', () => {
    mountOpen()
    // The trigger holds focus while the menu opens: the first forward step
    // enters at the first cell instead of skipping it. false = preventDefault ran.
    const cells = screen.getAllByRole('menuitem')
    expect(fireEvent.keyDown(cells[0]!, { key: 'ArrowDown' })).toBe(false)
    expect(document.activeElement).toBe(cells[0])

    fireEvent.keyDown(cells[0]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(cells[1])
    fireEvent.keyDown(cells[1]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(cells[0])
    fireEvent.click(cells[1]!)
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows.map(row => row.textContent)).toEqual(['Off', 'High', 'Max'])
    fireEvent.keyDown(rows[1]!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /^推理等级/ }))
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('Tab settles the focused row like Enter and closes the menu', async () => {
    const select = mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /^推理等级/ }))
    const rows = screen.getAllByRole('menuitemradio')
    rows[1]!.focus()
    fireEvent.keyDown(rows[1]!, { key: 'ArrowDown' })
    expect(fireEvent.keyDown(rows[2]!, { key: 'Tab' })).toBe(false)
    expect(select).toHaveBeenCalledWith({
      provider: 'deepseek-official', model: 'deepseek-v4-flash', reasoningEffort: 'max',
    })
    await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull() })
  })

  it('Shift+Tab leaves the model list and then closes, like Escape', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    const row = screen.getAllByRole('menuitemradio')[0]!
    expect(fireEvent.keyDown(row, { key: 'Tab', shiftKey: true })).toBe(false)
    const cell = screen.getByRole('menuitem', { name: /^模型/ })
    expect(document.activeElement).toBe(cell)
    fireEvent.keyDown(cell, { key: 'Tab', shiftKey: true })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Tab with the keyboard still on the trigger enters the menu at the value in use', () => {
    render(<ModelSelect
      locked={false}
      available
      directory={createSnapshotStore(state())}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    expect(fireEvent.keyDown(trigger, { key: 'Tab' })).toBe(false)
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { checked: true }))
    expect(screen.getByRole('menu')).toBeTruthy()
  })

  it('a backward step from outside the list enters at the last row, and a closed menu leaves Tab native', () => {
    mountOpen()
    const modelRow = screen.getByRole('menuitem', { name: /^模型/ })
    const effortRow = screen.getByRole('menuitem', { name: /^推理等级/ })
    expect(fireEvent.keyDown(modelRow, { key: 'ArrowUp' })).toBe(false)
    expect(document.activeElement).toBe(effortRow)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(fireEvent.keyDown(trigger, { key: 'Tab' })).toBe(true)
  })

  it('keeps the card navigable when a pane has no rows, and leaves a retry its Tab', () => {
    const load = vi.fn()
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      groups: [], failures: [], status: 'error', error: 'catalog down',
    }))
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={load}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    // The search field is the only row in an empty pane, so it keeps the
    // keyboard instead of the trigger.
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: '搜索模型' }))

    const retry = screen.getByRole('button', { name: '重试' })
    expect(fireEvent.mouseDown(retry)).toBe(false)
    fireEvent.click(retry)
    expect(load).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('menu')).toBeTruthy()
    retry.focus()
    // A control that is not a row keeps the browser's traversal.
    expect(fireEvent.keyDown(retry, { key: 'Tab' })).toBe(true)
    fireEvent.keyDown(retry, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: '模型与推理等级' })).toBeNull()
  })

  it('drills into the model list on the selected model', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    expect(screen.getByRole('menuitem', { name: 'DeepSeek' }).getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: '搜索模型' }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows[0]!.getAttribute('aria-checked')).toBe('true')
  })

  it('Escape from the model list lands back on the model cell', () => {
    mountOpen()
    fireEvent.click(screen.getByRole('menuitem', { name: /^模型/ }))
    fireEvent.keyDown(screen.getAllByRole('menuitemradio')[0]!, { key: 'Escape' })
    const cells = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(cells[0])
  })

  it('a pane whose rows mark no current value opens on the search field', () => {
    // The session runs a model the catalog no longer lists: no row is checked.
    render(<ModelSelect
      locked={false}
      available
      directory={createSnapshotStore(state({ current: { provider: 'gone', model: 'gone' } }))}
      load={vi.fn()}
      select={vi.fn().mockResolvedValue({ ok: true, value: undefined })}
      t={t}
    />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: '搜索模型' }))
    const rows = screen.getAllByRole('menuitemradio')
    expect(rows.every(row => row.getAttribute('aria-checked') === 'false')).toBe(true)
  })
})

it('hides the inherited effort until a listed model is selected', async () => {
  const directory = createSnapshotStore<ModelDirectoryState>(state({ current: null, routable: false, retainedEffort: 'High' }))
  render(<ModelSelect locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
  const trigger = screen.getByRole('button', { name: '请选择模型' })
  expect(trigger.hasAttribute('disabled')).toBe(false)
  await expect(`${trigger.textContent}\n`).toMatchFileSnapshot('./expected/unselected-model.txt')
  expect(trigger.textContent).not.toContain('High')
  fireEvent.click(trigger)
  expect(screen.queryByRole('menuitem', { name: /模型/ })).toBeNull()
  // No current selection: the model pane opens directly, with its groups
  // pre-expanded so there is something to browse, and the keyboard on search.
  expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: '搜索模型' }))
  const model = screen.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash' })
  fireEvent.keyDown(model, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
})


it('orders unselected providers by route id without preferring DeepSeek', async () => {
  const groups = ['custom', 'deepseek-official', 'deepseek-account', 'another'].map(id => ({
    id, name: id, models: [1, 2].map(index => ({ id: `${id}-${index}`, name: `${id}-${index}` })),
  }))
  const directory = createSnapshotStore<ModelDirectoryState>(state({ current: null, groups }))
  render(<ModelSelect locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
  fireEvent.click(screen.getByRole('button', { name: '请选择模型' }))
  const names = screen.getAllByRole('menuitemradio').map(row => row.textContent)
  expect(names).toEqual([
    'another-1', 'another-2', 'custom-1', 'custom-2',
    'deepseek-account-1', 'deepseek-account-2', 'deepseek-official-1', 'deepseek-official-2',
  ])
  expect(groups.map(group => group.id)).toEqual(['custom', 'deepseek-official', 'deepseek-account', 'another'])
  await expect(`${names.join('\n')}\n`).toMatchFileSnapshot('./expected/account-first.txt')
})

it.each([en, zh])('localizes the account group while preserving external names', (copy) => {
  const groups = ['deepseek-account', 'custom'].map(id => ({
    id, name: id === 'deepseek-account' ? 'DeepSeek Account' : 'My Gateway',
    models: [{ id: 'model', name: 'Model' }],
  }))
  render(<ModelSelect locked={false} available
    directory={createSnapshotStore(state({ current: null, groups }))}
    load={vi.fn()} select={vi.fn()} t={key => key in copy ? copy[key as keyof typeof copy] : key} />)
  fireEvent.click(screen.getByRole('button', { name: copy['trigger.selectAria'] }))
  expect(screen.getByRole('group', { name: copy['provider.account'] })).toBeTruthy()
  expect(screen.getByRole('group', { name: 'My Gateway' })).toBeTruthy()
})

it('restores the account model name after login without changing the saved route', () => {
  const groups = [{ id: 'deepseek-account', name: 'DeepSeek Account', models: [
    { id: 'deepseek-flash', name: 'DeepSeek Flash', reasoning },
  ] }]
  const selected = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' }
  const directory = createSnapshotStore(state({ current: selected, groups, retainedEffort: 'High' }))
  render(<ModelSelect locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
  expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toBe('DeepSeek FlashHigh')
  act(() => { directory.update((snapshot) => { snapshot.groups = []; snapshot.routable = false }) })
  expect(screen.getByRole('button', { name: '请选择模型' }).textContent).toBe('请选择模型')
  act(() => { directory.update((snapshot) => { snapshot.groups = groups; snapshot.routable = true }) })
  expect(screen.getByRole('button', { name: /选择模型，当前/ }).textContent).toBe('DeepSeek FlashHigh')
  expect(directory.getSnapshot().current).toEqual(selected)
})

describe('ModelSelect provider disclosure and search', () => {
  const groups = [
    {
      id: 'openrouter',
      name: 'Open Router',
      models: [
        { id: 'anthropic/claude-sonnet', name: 'Claude Sonnet' },
        { id: 'shared-model', name: 'Shared from Open Router' },
      ],
    },
    {
      id: 'kilo-code',
      name: 'Kilo Code',
      models: [
        { id: 'deepseek/v4', name: 'DeepSeek V4' },
        { id: 'shared-model', name: 'Shared from Kilo' },
      ],
    },
  ]

  function renderDirectory(overrides: Partial<ModelDirectoryState> = {}, subscriptionProviders: readonly string[] = []) {
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      groups,
      current: { provider: 'openrouter', model: 'anthropic/claude-sonnet' },
      ...overrides,
    }))
    const load = vi.fn()
    const select = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    render(<ModelSelect
      locked={false}
      available
      directory={directory}
      load={load}
      select={select}
      subscriptionProviders={createSnapshotStore<readonly string[]>(subscriptionProviders)}
      t={t}
    />)
    const trigger = screen.getByRole('button', { name: /选择模型/ })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    return { directory, load, select, trigger }
  }

  it('opens the selected provider and allows collapsing it without changing the selection', () => {
    const { select } = renderDirectory()

    const dialog = screen.getByRole('dialog')
    expect(dialog.querySelector('[role="menu"]')).not.toBeNull()
    const openRouter = screen.getByRole('menuitem', { name: 'Open Router' })
    const kilo = screen.getByRole('menuitem', { name: 'Kilo Code' })
    expect(kilo.getAttribute('aria-expanded')).toBe('false')
    expect(openRouter.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Claude Sonnet', 'Shared from Open Router'])
    expect(select).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.click(openRouter)
    expect(openRouter.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryAllByRole('menuitemradio')).toHaveLength(0)
    expect(document.activeElement).toBe(openRouter)
  })

  it('switches to a neighboring model without a provider click or search', async () => {
    const { select } = renderDirectory()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Shared from Open Router' }))
    await waitFor(() => {
      expect(select).toHaveBeenCalledWith({ provider: 'openrouter', model: 'shared-model' })
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('shows the active provider for identical model names and ids, including subscriptions', () => {
    const models = [{ id: 'shared', name: 'Shared model' }]
    const { trigger } = renderDirectory({
      groups: groups.map(group => ({ ...group, models })),
      current: { provider: 'kilo-code', model: 'shared' },
    }, ['kilo-code'])
    expect(screen.getByRole('menuitem', { expanded: true }).textContent).toBe('Kilo Code')
    expect(scrollIntoView.mock.instances.at(-1)).toBe(screen.getByRole('menuitemradio', { checked: true }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'shared' } })
    const checked = screen.getByRole('menuitemradio', { checked: true })
    expect(screen.getAllByRole('menuitemradio', { name: 'Shared model' })).toHaveLength(2)
    expect(screen.getByRole('group', { name: 'Kilo Code' }).contains(checked)).toBe(true)
    fireEvent.keyDown(checked, { key: 'Escape' })
    const modelRow = screen.getByRole('menuitem', { name: /^模型\s*Shared model$/ })
    fireEvent.click(modelRow)
    expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('')
    expect(screen.getByRole('menuitem', { expanded: true }).textContent).toBe('Kilo Code')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })

  it('places configured subscription providers after regular providers without changing provider identity', () => {
    renderDirectory({
      groups: [
        { id: 'anthropic', name: 'anthropic', models: [{ id: 'claude', name: 'Claude' }] },
        groups[0]!,
        { id: 'antigravity', name: 'antigravity', models: [{ id: 'gemini', name: 'Gemini' }] },
        groups[1]!,
        { id: 'openai-codex', name: 'openai-codex', models: [{ id: 'codex', name: 'Codex' }] },
        { id: 'xai', name: 'xai', models: [{ id: 'grok', name: 'Grok' }] },
      ],
    }, ['anthropic', 'openai-codex', 'xai', 'antigravity'])

    expect(screen.getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['Kilo Code', 'Open Router', 'anthropic', 'antigravity', 'openai-codex', 'xai'])
    expect(screen.getByRole('group', { name: '订阅服务' })).toBeTruthy()
    expect(screen.getByText('订阅服务')).toBeTruthy()
    expect(screen.getAllByRole('menuitem', { expanded: true }).map(item => item.textContent)).toEqual(['Open Router'])
  })

  it('searches provider and model names and ids without case or whitespace sensitivity, then restores browse expansion', () => {
    renderDirectory()
    const openRouter = screen.getByRole('menuitem', { name: 'Open Router' })
    const kilo = screen.getByRole('menuitem', { name: 'Kilo Code' })
    const search = screen.getByRole('searchbox', { name: '搜索模型' })

    fireEvent.click(openRouter)
    fireEvent.click(kilo)
    expect(screen.getByRole('menuitemradio', { name: 'DeepSeek V4' })).toBeTruthy()

    fireEvent.change(search, { target: { value: '  OPEN   ROUTER ' } })
    expect(screen.queryByRole('menuitem', { name: 'Kilo Code' })).toBeNull()
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Claude Sonnet', 'Shared from Open Router'])

    fireEvent.change(search, { target: { value: ' ANTHROPIC / CLAUDE ' } })
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Claude Sonnet'])

    fireEvent.change(search, { target: { value: 'missing model' } })
    expect(screen.getByRole('status').textContent).toBe('没有匹配的模型。')

    fireEvent.change(search, { target: { value: '' } })
    expect(screen.getByRole('menuitem', { name: 'Open Router' }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('menuitem', { name: 'Kilo Code' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['DeepSeek V4', 'Shared from Kilo'])
    expect(openRouter.isConnected).toBe(false)
  })

  it('ranks fuzzy model-name matches while retaining routable identity matches', () => {
    const directory = createSnapshotStore<ModelDirectoryState>(state({
      groups: [{
        id: 'provider',
        name: 'Provider',
        models: [
          { id: 'gemini-flash', name: 'Gemini Flash' },
          { id: 'gemflare', name: 'GemFlare' },
          { id: 'anthropic/claude-sonnet', name: 'Claude Sonnet' },
        ],
      }],
      current: { provider: 'provider', model: 'gemini-flash' },
    }))
    render(<ModelSelect locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: /选择模型/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))
    const search = screen.getByRole('searchbox', { name: '搜索模型' })

    fireEvent.change(search, { target: { value: 'GMFL' } })
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['GemFlare', 'Gemini Flash'])

    fireEvent.change(search, { target: { value: 'GM FL' } })
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Gemini Flash'])

    fireEvent.change(search, { target: { value: ' ANTHROPIC / CLAUDE ' } })
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Claude Sonnet'])
  })

  it('updates active search results from the live directory and selects duplicate ids with their provider', async () => {
    const { directory, select, trigger } = renderDirectory({ groups: groups.slice(0, 1) })
    const search = screen.getByRole('searchbox', { name: '搜索模型' })
    fireEvent.change(search, { target: { value: 'Shared from Kilo' } })
    expect(screen.getByRole('status').textContent).toBe('没有匹配的模型。')

    directory.set(state({
      groups,
      current: { provider: 'openrouter', model: 'anthropic/claude-sonnet' },
    }))
    const result = await screen.findByRole('menuitemradio', { name: 'Shared from Kilo' })
    fireEvent.click(result)

    await waitFor(() => {
      expect(select).toHaveBeenCalledWith({ provider: 'kilo-code', model: 'shared-model' })
      expect(document.activeElement).toBe(trigger)
    })
  })

  it('keeps typed Enter and Space in search inert while arrows navigate only visible provider and model rows', async () => {
    const { select, trigger } = renderDirectory()
    const search = screen.getByRole('searchbox', { name: '搜索模型' })
    expect(document.activeElement).toBe(search)

    fireEvent.change(search, { target: { value: 'shared' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    fireEvent.keyDown(search, { key: ' ' })
    expect(fireEvent.keyDown(search, { key: 'Home' })).toBe(true)
    expect(fireEvent.keyDown(search, { key: 'End' })).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(search)

    fireEvent.change(search, { target: { value: '' } })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    const kilo = screen.getByRole('menuitem', { name: 'Kilo Code' })
    expect(document.activeElement).toBe(kilo)
    fireEvent.keyDown(kilo, { key: 'ArrowDown' })
    const openRouter = screen.getByRole('menuitem', { name: 'Open Router' })
    expect(document.activeElement).toBe(openRouter)
    fireEvent.keyDown(openRouter, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Claude Sonnet' }))
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: 'Shared from Open Router' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(document.activeElement).toBe(kilo)

    fireEvent.keyDown(openRouter, { key: 'Escape' })
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /模型/ }))
    })
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.activeElement).toBe(trigger)
    })
  })

  it('leaves Escape to an active IME composition before handling normal Escape', async () => {
    renderDirectory()
    const search = screen.getByRole('searchbox', { name: '搜索模型' })
    expect(document.activeElement).toBe(search)

    expect(fireEvent.keyDown(search, { key: 'Escape', isComposing: true })).toBe(true)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(document.activeElement).toBe(search)

    fireEvent.keyDown(search, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /模型/ }))
    })
  })

  it('skips disabled model rows during pending selection keyboard navigation', () => {
    renderDirectory({
      status: 'selecting',
      pending: { provider: 'openrouter', model: 'anthropic/claude-sonnet' },
    })
    const search = screen.getByRole('searchbox', { name: '搜索模型' })
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    const openRouter = screen.getByRole('menuitem', { name: 'Open Router' })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(openRouter)
    expect(screen.getAllByRole('menuitemradio').every(row => (row as HTMLButtonElement).disabled)).toBe(true)

    fireEvent.keyDown(openRouter, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Kilo Code' }))
  })

  it('resets search and provider expansion after the menu closes and opens fresh', () => {
    const { trigger } = renderDirectory()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open Router' }))
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索模型' }), { target: { value: 'claude' } })
    fireEvent.click(trigger)
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem', { name: /模型/ }))

    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: '搜索模型' }).value).toBe('')
    expect(screen.getByRole('menuitem', { name: 'Open Router' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('menuitem', { name: 'Kilo Code' }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('menuitemradio', { checked: true }).textContent).toBe('Claude Sonnet')
  })

  it('does not mount a large provider model list until disclosure or search requires rows', () => {
    const models = Array.from({ length: 2_000 }, (_, index) => ({
      id: `openrouter/model-${String(index)}`,
      name: index === 1_999 ? 'Unique Last Model' : `OpenRouter Model ${String(index)}`,
    }))
    renderDirectory({
      groups: [{ id: 'openrouter', name: 'OpenRouter', models }, groups[1]!],
      current: { provider: 'kilo-code', model: 'shared-model' },
    })
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(2)

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索模型' }), { target: { value: 'Unique Last' } })
    expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
      .toEqual(['Unique Last Model'])
  })
})

it('saves zero temperature, preserves literal instructions and resets the chat to provider defaults', async () => {
  const directory = createSnapshotStore(state({ options: { maxTokens: 2048 } }))
  const save = vi.fn().mockResolvedValue({ ok: true, value: undefined })
  render(<ModelSelect locked={false} available directory={directory} load={vi.fn()} select={vi.fn()} setChatOptions={save} t={t} />)
  const open = (): void => {
    fireEvent.click(screen.getByRole('button', { name: /DeepSeek-V4-Flash/ }))
    fireEvent.click(screen.getByText(zh['chat.title']))
  }
  open()
  expect(screen.getByLabelText<HTMLInputElement>(zh['chat.output']).value).toBe('2048')
  fireEvent.change(screen.getByLabelText(zh['chat.instructions']), { target: { value: '  Use {{text}}  ' } })
  fireEvent.change(screen.getByLabelText(zh['chat.temperature']), { target: { value: '0' } })
  fireEvent.click(screen.getByText(zh['chat.save']))
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  expect(save).toHaveBeenCalledWith({ instructions: 'Use {{text}}', maxTokens: 2048, temperature: 0 })
  open()
  fireEvent.click(screen.getByText(zh['chat.reset']))
  fireEvent.click(screen.getByText(zh['chat.save']))
  await waitFor(() => { expect(save).toHaveBeenLastCalledWith({}) })
})
