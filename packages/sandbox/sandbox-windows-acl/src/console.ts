/** Console that a confined child inherits when the application itself has none. */

import { throwLastError, throwWin32 } from './ffi.ts'
import type { Win32Bindings } from './ffi.ts'
import * as abi from './win32-abi.ts'

/**
 * Attach a console to this process unless it already has one.
 *
 * A console program that inherits no console creates its own while it loads. The workspace-write token
 * denies that creation, so the program exits with STATUS_DLL_INIT_FAILED before it runs. A windowed
 * executable such as Electron has no console, even when it runs as Node. The new console window follows
 * the initial window state this process was started with, which the subprocess launcher sets to hidden.
 * @param api - active binding table.
 */
export function ensureConsole(api: Win32Bindings): void {
  const selectors = [abi.STD_INPUT_HANDLE, abi.STD_OUTPUT_HANDLE, abi.STD_ERROR_HANDLE]
  const handles = selectors.map(selector => [selector, api.getStdHandle(selector)] as const)
  if (api.allocConsole() === 0) {
    const win32Code = api.getLastError()
    // Windows reports access denied when the process already has a console.
    if (win32Code === abi.ERROR_ACCESS_DENIED) return
    throwWin32(api, 'AllocConsole', win32Code)
  }
  // AllocConsole can point the standard handles at the new console; the child must keep the caller's streams.
  for (const [selector, handle] of handles) {
    if (api.setStdHandle(selector, handle) === 0) throwLastError(api, 'SetStdHandle', `selector ${selector}`)
  }
}
