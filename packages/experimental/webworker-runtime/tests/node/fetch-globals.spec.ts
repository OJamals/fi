/** The worker `fetch` reads image files and leaves every other request to the platform. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFileFetch } from '../../src/node/globals/fetch.ts'
import { setActiveVfs } from '../../src/storage/active.ts'
import { MemoryVfs } from '../../src/storage/memory.ts'

describe('installFileFetch', () => {
  const platform = vi.fn(() => Promise.resolve(new Response('platform')))

  beforeEach(() => {
    const vfs = new MemoryVfs()
    vfs.mkdirSync('/dsh/a model', { recursive: true })
    vfs.writeFileSync('/dsh/a model/table.bin', Uint8Array.of(0, 255, 7))
    setActiveVfs(vfs)
    platform.mockClear()
    vi.stubGlobal('fetch', platform)
    installFileFetch()
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('returns the bytes of a file: URL from the mounted filesystem', async () => {
    const response = await fetch(new URL('file:///dsh/a%20model/table.bin'))
    expect(response.ok).toBe(true)
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0, 255, 7])
    expect(platform).not.toHaveBeenCalled()
  })

  it('rejects when the file is missing or the request was aborted', async () => {
    await expect(fetch('file:///dsh/missing.bin')).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fetch('file:///dsh/a%20model/table.bin', { signal: AbortSignal.abort(new Error('stopped')) }))
      .rejects.toThrow('stopped')
  })

  it('passes other requests to the platform unchanged', async () => {
    const request = new Request('https://example.test/data', { method: 'POST' })
    expect(await (await fetch(request)).text()).toBe('platform')
    expect(platform).toHaveBeenCalledWith(request, undefined)
  })
})
