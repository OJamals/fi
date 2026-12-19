/** Host-only decoding of native window observations before tool results reach a caller. */
import { z } from 'zod'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { CuaCoordinates } from './coordinates.ts'
import { NativeError } from './native-client.ts'
import { StateResult, WindowsResult } from './protocol.ts'
import type { CuaAppHandle, CuaOperation } from './types.ts'

const NativeWindows = WindowsResult.element.extend({ cacheOnly: z.literal(true).optional() }).array()
const NativeState = StateResult.extend({ windows: NativeWindows })

function observe(coordinates: CuaCoordinates, appHandle: CuaAppHandle, windows: z.output<typeof NativeWindows>, selected?: string) {
  coordinates.observe(appHandle, windows, selected)
  return windows.flatMap(({ cacheOnly, ...window }) => !cacheOnly || window.windowId === selected ? [window] : [])
}

/**
 * Refresh geometry for all live windows, including private cache records.
 * @param appHandle Approved application.
 * @param result Native window list.
 * @param coordinates Agent-owned coordinate cache.
 * @returns Public window records.
 */
export function observeNativeWindows(
  appHandle: CuaAppHandle, result: JsonValue, coordinates: CuaCoordinates,
): z.output<typeof WindowsResult> {
  return observe(coordinates, appHandle, NativeWindows.parse(result))
}

/**
 * Verify the target before updating the coordinate cache.
 * @param request Approved state request.
 * @param result Native accessibility state and window records.
 * @param coordinates Agent-owned coordinate cache.
 * @returns Public observation including any explicitly selected window.
 */
export function observeNativeState(
  request: Extract<CuaOperation, { method: 'getState' }>, result: JsonValue, coordinates: CuaCoordinates,
): z.output<typeof StateResult> {
  const appHandle = request.params.appHandle as CuaAppHandle
  const state = NativeState.parse(result)
  if (state.appHandle !== appHandle || state.windowId !== (request.params.windowId ?? null)) {
    throw new NativeError('NATIVE_PROTOCOL', 'Native observation belongs to another application or window')
  }
  return { ...state, windows: observe(coordinates, appHandle, state.windows, request.params.windowId) }
}
