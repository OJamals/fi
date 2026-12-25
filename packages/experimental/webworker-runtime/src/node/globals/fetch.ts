/**
 * Serve `file:` URLs from the mounted filesystem. Packages in the image see
 * `file:` module URLs, and the browser builds of some fetch their data files
 * relative to `import.meta.url`; the platform `fetch` rejects that scheme.
 */
import { requireActiveVfs } from '../../storage/active.ts'
import { fileUrlToPath } from '../../module-system/posix-path.ts'

/** Install a `fetch` that reads `file:` URLs from the VFS and passes every other request to the platform. */
export function installFileFetch(): void {
  const platformFetch = globalThis.fetch.bind(globalThis)
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith('file://')) return platformFetch(input, init)
    init?.signal?.throwIfAborted()
    const bytes = await requireActiveVfs().promises.readFile(fileUrlToPath(url))
    return new Response(bytes as Uint8Array<ArrayBuffer>)
  }
}
