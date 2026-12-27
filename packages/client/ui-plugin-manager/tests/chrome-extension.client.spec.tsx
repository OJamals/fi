// @vitest-environment jsdom
/** Chrome connector setup in Desktop: pending actions, refused launches and superseded browser detection. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { ChromeExtension } from '../src/client/ChromeExtension.tsx'
import type { ComputerUseProps } from '../src/client/ComputerUseCard.tsx'
import { en } from '../src/client/locales.ts'

const t: ComputerUseProps['t'] = makeTranslate(en, en)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ChromeExtension in Desktop', () => {
  it('disables both actions until the pending one settles and reports a refused launch', async () => {
    const launch = Promise.withResolvers<boolean>()
    const chromeExtension = vi.fn((action: string) => action === 'available' ? Promise.resolve(true) : launch.promise)
    vi.stubGlobal('dshDesktop', { chromeExtension })
    render(<ChromeExtension t={t} />)
    const open = await screen.findByRole('button', { name: en.chromeLaunch })
    const install = screen.getByRole('button', { name: en.chromeInstall })
    fireEvent.click(open)
    expect(open).toHaveProperty('disabled', true)
    expect(install).toHaveProperty('disabled', true)
    fireEvent.click(install)
    expect(chromeExtension).toHaveBeenCalledTimes(2)
    await act(async () => { launch.resolve(false) })
    expect(screen.getByRole('alert').textContent).toBe(en.chromeError)
    expect(install).toHaveProperty('disabled', false)
  })

  it('offers no setup or download when the installation cannot connect to Chrome', () => {
    vi.stubGlobal('dshDesktop', { chromeUnavailable: true })
    const { container } = render(<ChromeExtension t={t} />)
    expect(screen.getByText(en.chromeUnavailable)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
  })

  it('ignores a late detection result from a bridge that has been replaced', async () => {
    const first = Promise.withResolvers<boolean>()
    vi.stubGlobal('dshDesktop', { chromeExtension: vi.fn(() => first.promise) })
    const view = render(<ChromeExtension t={t} />)
    const chromeExtension = vi.fn(() => Promise.resolve(false))
    vi.stubGlobal('dshDesktop', { chromeExtension })
    await act(async () => { view.rerender(<ChromeExtension t={t} />) })
    expect(chromeExtension).toHaveBeenCalledExactlyOnceWith('available')
    await act(async () => { first.resolve(true) })
    expect(screen.queryByRole('button', { name: en.chromeLaunch })).toBeNull()
  })
})
