// @vitest-environment jsdom
/** Computer Use card, settings page and conversation activity: requests sent to the Host and what the user sees. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate, sessionSnapshot, TestRemote } from '@deepseek-ai/dsh-client-test-runtime'
import type { ComputerUseSettings, CuaActivity, CuaApplicationId, CuaPreviewId } from '@deepseek-ai/dsh-cua/access-types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { activityFace, ComputerActivity } from '../src/client/ComputerActivity.tsx'
import { ComputerUseCard, type ComputerUseProps } from '../src/client/ComputerUseCard.tsx'
import { ComputerUsePage } from '../src/client/ComputerUsePage.tsx'
import { en } from '../src/client/locales.ts'

const t: ComputerUseProps['t'] = makeTranslate(en, en)

afterEach(cleanup)

const settings = (overrides: Partial<ComputerUseSettings> = {}): ComputerUseSettings =>
  ({ enabled: true, systemInput: false, ...overrides })

function props(request: ComputerUseProps['request'], view: 'summary' | 'page' = 'page'): ComputerUseProps {
  return { view, t, request, language: () => 'zh-CN' } as ComputerUseProps
}

/** Render the page against a Host that answers every request with `state`. */
async function open(state: ComputerUseSettings | null) {
  const request = vi.fn<ComputerUseProps['request']>().mockResolvedValue(state)
  await act(async () => { render(<ComputerUsePage {...props(request)} />) })
  return request
}

const button = (name: string): HTMLElement => screen.getByRole('button', { name })
const toggle = (name: string): HTMLElement => screen.getByRole('switch', { name })
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { fireEvent.click(element) }) }

describe('ComputerUseCard', () => {
  it('shows only the summary, without asking the Host, until the page is opened', () => {
    const request = vi.fn<ComputerUseProps['request']>()
    const { container } = render(<ComputerUseCard {...props(request, 'summary')} />)
    expect(container.textContent).toBe(en.computerSummary)
    expect(request).not.toHaveBeenCalled()
  })

  it('shows a loading message and then the settings page', async () => {
    const request = vi.fn<ComputerUseProps['request']>().mockResolvedValue(settings({ enabled: false }))
    render(<ComputerUseCard {...props(request)} />)
    expect(screen.getByText(en.loading)).toBeTruthy()
    expect(await screen.findByText(en.computerSetup)).toBeTruthy()
    expect(request).toHaveBeenCalledExactlyOnceWith({ action: 'status' })
  })
})

describe('ComputerUsePage', () => {
  it('explains an unsupported profile and offers no native controls', async () => {
    await open(null)
    expect(screen.getByText(en.computerUnavailable)).toBeTruthy()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: en.refresh })).toBeNull()
    expect(screen.getByRole('link', { name: en.chromeDownload })).toBeTruthy()
  })

  it('locks the controls while a change is pending and applies the reply', async () => {
    const request = await open(settings({ enabled: false }))
    const reply = Promise.withResolvers<ComputerUseSettings>()
    request.mockReturnValueOnce(reply.promise)
    await click(toggle(en.computerUse))
    expect(request).toHaveBeenLastCalledWith({ action: 'enable', enabled: true })
    expect(screen.getByRole('status').textContent).toBe(en.computerBusy)
    expect(toggle(en.computerUse)).toHaveProperty('disabled', true)
    expect(button(en.refresh)).toHaveProperty('disabled', true)
    await act(async () => { reply.resolve(settings()) })
    expect(toggle(en.computerUse)).toHaveProperty('disabled', false)
    expect(screen.getByRole('status').textContent).toBe(en.computerStarting)
    expect(screen.queryByText(en.computerSetup)).toBeNull()
  })

  it('requests a missing macOS permission in the current language and toggles system input', async () => {
    const request = await open(settings({ permissions: { accessibility: true, screenRecording: false } }))
    expect(screen.getByText(en.permissionGranted)).toBeTruthy()
    expect(screen.queryByRole('button', { name: `Grant ${en.accessibility}` })).toBeNull()
    await click(button(`Grant ${en.screenRecording}`))
    expect(request).toHaveBeenLastCalledWith({ action: 'request', permission: 'screenRecording', locale: 'zh-CN' })
    await click(toggle(en.systemInput))
    expect(request).toHaveBeenLastCalledWith({ action: 'systemInput', enabled: true })
    await click(button(en.refresh))
    expect(request).toHaveBeenLastCalledWith({ action: 'status' })
  })

  it.each([
    [true, en.captureReady],
    [false, en.captureBlocked],
  ])('reports Windows window capture (available: %s)', async (captureAvailable, message) => {
    await open(settings({ permissions: { captureAvailable } }))
    expect(screen.getByText(message)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Grant/ })).toBeNull()
  })

  it.each([
    [true, en.decisionNote],
    [false, en.sessionOnly],
  ])('forgets saved application decisions (persistent: %s)', async (persistentAvailable, note) => {
    const request = await open(settings({ applications: {
      persistentAvailable,
      allowedApps: [{ id: 'editor' as CuaApplicationId, name: 'Editor', executablePath: '/apps/editor' }],
      blockedApps: [{ id: 'mail' as CuaApplicationId, name: 'Mail' }],
    } }))
    expect(screen.getByText(note)).toBeTruthy()
    expect(screen.getByText('/apps/editor')).toBeTruthy()
    const [allowed, blocked] = screen.getAllByRole('button', { name: en.forgetDecision })
    expect(allowed?.parentElement?.textContent).toContain(`Editor · ${en.allowedApps}`)
    expect(blocked?.parentElement?.textContent).toContain(`Mail · ${en.blockedApps}`)
    await click(allowed!)
    expect(request).toHaveBeenLastCalledWith({ action: 'revoke', id: 'editor' })
    await click(screen.getAllByRole('button', { name: en.forgetDecision })[1]!)
    expect(request).toHaveBeenLastCalledWith({ action: 'askAgain', id: 'mail' })
  })

  it('shows the failure reported by the Host instead of a starting notice', async () => {
    await open(settings({ failure: 'helper stopped' }))
    expect(screen.getByRole('alert').textContent).toBe('helper stopped')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each([
    ['an error', new Error('Host refused'), 'Host refused'],
    ['a non-error value', 'refused', en.unknownError],
  ])('reports a request rejected with %s and clears it on the next attempt', async (_case, reason, message) => {
    const request = await open(settings())
    request.mockRejectedValueOnce(reason)
    await click(button(en.refresh))
    expect(screen.getByRole('alert').textContent).toBe(message)
    expect(button(en.refresh)).toHaveProperty('disabled', false)
    await click(button(en.refresh))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    ['reply', (pending: PromiseWithResolvers<ComputerUseSettings>) => { pending.resolve(settings({ failure: 'stale' })) }],
    ['rejection', (pending: PromiseWithResolvers<ComputerUseSettings>) => { pending.reject(new Error('stale')) }],
  ])('ignores a late %s from a replaced Host connection', async (_case, settle) => {
    const stale = Promise.withResolvers<ComputerUseSettings>()
    const current = Promise.withResolvers<ComputerUseSettings>()
    const view = render(<ComputerUsePage {...props(() => stale.promise)} />)
    view.rerender(<ComputerUsePage {...props(() => current.promise)} />)
    await act(async () => { settle(stale) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe(en.computerBusy)
    await act(async () => { current.resolve(settings({ enabled: false })) })
    expect(screen.getByText(en.computerSetup)).toBeTruthy()
  })
})

describe('ComputerActivity', () => {
  it('watches only while the turn runs and forgets the preview when the session changes', () => {
    const preview = 'window' as CuaPreviewId
    const stop = vi.fn()
    const watch = vi.fn((selected: CuaPreviewId | null, show: (value: CuaActivity | null) => void) => {
      show({ application: 'Editor', action: 'typing', preview, ...selected ? { png: 'frame' } : {} })
      return stop
    })
    const first = 'first' as SessionId
    const session = createSnapshotStore({ ...sessionSnapshot(first), running: false })
    const useSession = bindSnapshotSelector(session)
    const dock = (sessionId: SessionId) => {
      const input = { useSession, sessionId, watch, t }
      return <ComputerActivity {...input as Parameters<typeof ComputerActivity>[0]} />
    }
    const view = render(dock(first))
    expect(watch).not.toHaveBeenCalled()
    expect(screen.queryByRole('region')).toBeNull()
    act(() => { session.set({ ...sessionSnapshot(first), running: true }) })
    fireEvent.click(button(en.previewOpen))
    expect(screen.getByRole('img', { name: 'Editor' })).toBeTruthy()
    view.rerender(dock('second' as SessionId))
    expect(screen.queryByRole('img')).toBeNull()
    expect(watch.mock.calls.at(-1)?.[0]).toBeNull()
    act(() => { session.set({ ...sessionSnapshot(first), running: false }) })
    expect(screen.queryByRole('region')).toBeNull()
    expect(stop).toHaveBeenCalledTimes(watch.mock.calls.length)
  })

  it('keeps the last preview image across status frames that carry none', () => {
    const preview = 'window' as CuaPreviewId
    let show: (value: CuaActivity | null) => void = () => { throw new Error('not watching') }
    const session = createSnapshotStore({ ...sessionSnapshot('first' as SessionId), running: true })
    const input = {
      useSession: bindSnapshotSelector(session), sessionId: 'first' as SessionId, t,
      watch: (_selected: CuaPreviewId | null, next: typeof show) => {
        show = next
        next({ application: 'Editor', action: 'reading', preview })
        return () => {}
      },
    }
    render(<ComputerActivity {...input as Parameters<typeof ComputerActivity>[0]} />)
    fireEvent.click(button(en.previewOpen))
    expect(screen.getAllByRole('status').map(node => node.textContent)).toContain(en.previewWaiting)
    act(() => { show({ application: 'Editor', action: 'reading', preview, png: 'frame' }) })
    act(() => { show({ application: 'Editor', action: 'scrolling', preview }) })
    expect(screen.getByRole('status').textContent).toBe(`${en.activityScrolling} Editor`)
    expect(screen.getByRole('img').getAttribute('src')).toBe('data:image/png;base64,frame')
  })
})

/** A Remote whose activity stream the test drives frame by frame. */
function activityRemote() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const frames: PromiseWithResolvers<CuaActivity | null | 'end'>[] = [Promise.withResolvers()]
  let delivered = 0
  const accept = vi.fn()
  const dispose = vi.fn(async () => {})
  const watchComputerUse = vi.fn()
  let options!: Parameters<typeof ctx.remote.$stream<CuaActivity | null>>[0]
  new TestRemote(ctx, {
    pluginRegistryProbe: { watchComputerUse },
    $stream: (received: typeof options) => {
      options = received
      return {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            const value = await frames[delivered]!.promise
            delivered++
            if (value === 'end') throw options.ended(true)
            yield { value, accept }
          }
        },
        dispose,
      }
    },
  })
  const push = async (value: CuaActivity | null | 'end'): Promise<void> => {
    const next = frames.at(-1)!
    frames.push(Promise.withResolvers())
    await act(async () => { next.resolve(value) })
  }
  return { ctx, push, accept, dispose, watchComputerUse, options: () => options }
}

describe('activityFace', () => {
  const frame: CuaActivity = { application: 'Editor', action: 'working', preview: null }
  const session = 'session' as SessionId

  it('opens the session stream, delivers accepted frames and clears on a carrier failure or end', async () => {
    const remote = activityRemote()
    const show = vi.fn()
    const preview = 'window' as CuaPreviewId
    activityFace(remote.ctx, session).watch(preview, show)
    const { signal } = new AbortController()
    remote.options().open(signal)
    expect(remote.watchComputerUse).toHaveBeenCalledExactlyOnceWith(session, preview, signal)
    await remote.push(frame)
    expect(show).toHaveBeenLastCalledWith(frame)
    expect(remote.accept).toHaveBeenCalledOnce()
    remote.options().carrierFailed?.(new Error('offline'))
    expect(show).toHaveBeenLastCalledWith(null)
    await remote.push(frame)
    await remote.push('end')
    expect(show.mock.calls).toEqual([[frame], [null], [frame], [null]])
  })

  it('disposes the stream and ignores frames and failures that arrive afterwards', async () => {
    const remote = activityRemote()
    const show = vi.fn()
    const stop = activityFace(remote.ctx, session).watch(null, show)
    stop()
    expect(remote.dispose).toHaveBeenCalledOnce()
    remote.options().carrierFailed?.(new Error('offline'))
    await remote.push(frame)
    expect(show).not.toHaveBeenCalled()
    expect(remote.accept).not.toHaveBeenCalled()
  })
})
