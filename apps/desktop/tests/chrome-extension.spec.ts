import { EventEmitter } from 'node:events'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { extensionBrowser, openChromeExtension } from '../src/chrome-extension.ts'

const system = vi.hoisted(() => ({
  spawn: vi.fn<(executable: string, args: string[], options: { env: NodeJS.ProcessEnv }) => EventEmitter>(),
  unref: vi.fn(),
  access: vi.fn(),
  stat: vi.fn(),
  readdir: vi.fn(),
}))
vi.mock('node:child_process', () => ({ spawn: system.spawn }))
vi.mock('node:fs/promises', () => ({ access: system.access, stat: system.stat, readdir: system.readdir }))

const folder = resolve('fi Desktop', 'fi-tabs')
const profile = resolve('user data', 'fi-chrome')

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  system.stat.mockResolvedValue({ isFile: () => true })
  system.readdir.mockResolvedValue([])
  system.spawn.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { unref: system.unref })
    queueMicrotask(() => child.emit('spawn'))
    return child
  })
})
afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllEnvs() })

it('opens only the extensions page in regular Chrome', async () => {
  await expect(openChromeExtension(folder)).resolves.toBe(true)
  expect(system.spawn).toHaveBeenCalledExactlyOnceWith(join('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    ['chrome://extensions/'], expect.objectContaining({ detached: true, stdio: 'ignore' }))
  expect(system.unref).toHaveBeenCalledOnce()
})

it('loads the bundled connector in an isolated profile without passing through fi secrets', async () => {
  vi.stubEnv('FI_SECRET', 'private')
  await expect(openChromeExtension(folder, profile)).resolves.toBe(true)
  expect(system.spawn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Google Chrome for Testing'),
    [`--user-data-dir=${profile}`, `--load-extension=${folder}`, '--no-first-run', '--no-default-browser-check', 'chrome://extensions/'],
    expect.objectContaining({ detached: true, stdio: 'ignore' }))
  expect(system.spawn.mock.calls[0]![2].env).not.toHaveProperty('FI_SECRET')
  expect(system.access).toHaveBeenCalledWith(join(folder, 'popup.html'), expect.any(Number))
})

it('uses the latest installed Playwright browser when no standard install is available', async () => {
  system.stat.mockImplementation(async (path: string) => ({ isFile: () => path.includes('ms-playwright') }))
  system.readdir.mockResolvedValue(['chromium-99', 'chromium-100', 'chromium-102-other'])
  expect(await extensionBrowser()).toContain(join('ms-playwright', 'chromium-100', `chrome-mac-${process.arch}`))
})

it('checks only known browser paths on Linux and Windows', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  expect(await extensionBrowser()).toBe('/opt/chrome-linux64/chrome')
  vi.stubEnv('ProgramFiles', resolve('Program Files'))
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  expect(await extensionBrowser()).toBe(resolve('Program Files', 'chrome-win64', 'chrome.exe'))
})

it('leaves setup manual when no local browser is available', async () => {
  system.stat.mockRejectedValue(new Error('missing'))
  system.readdir.mockRejectedValue(new Error('no cache'))
  await expect(openChromeExtension(folder, profile)).resolves.toBe(false)
  await expect(openChromeExtension(folder)).resolves.toBe(false)
  expect(system.spawn).not.toHaveBeenCalled()
})

it('rejects additional extension paths and reports spawn failures', async () => {
  await expect(openChromeExtension(`${folder},other`, profile)).rejects.toThrow('Invalid extension path')
  expect(system.spawn).not.toHaveBeenCalled()
  system.spawn.mockImplementationOnce(() => {
    const child = new EventEmitter()
    queueMicrotask(() => child.emit('error', new Error('launch failed')))
    return child
  })
  await expect(openChromeExtension(folder, profile)).rejects.toThrow('launch failed')
})
