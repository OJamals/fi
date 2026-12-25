/** Native window lists and state replies update the coordinate cache and hide cache-only windows. */
import { expect, it } from 'vitest'
import { CuaCoordinates } from '../src/coordinates.ts'
import { observeNativeState, observeNativeWindows } from '../src/native-observation.ts'
import type { CuaAppHandle } from '../src/types.ts'

const handle = 'app' as CuaAppHandle
const record = {
  appName: 'Fixture', title: 'Form', bounds: { x: 0, y: 0, width: 800, height: 600 }, isOnScreen: true, onCurrentSpace: true,
}
const visible = { ...record, windowId: '1' }
const hidden = { ...record, windowId: '2', cacheOnly: true }

function scroll(coordinates: CuaCoordinates, windowId: string) {
  return coordinates.parameters({ method: 'scroll', params: {
    appHandle: handle, windowId, x: 500, y: 500, relative: true, deltaLinesX: 0, deltaLinesY: 1,
  } })
}

it('keeps cache-only windows out of the list while retaining their geometry', () => {
  const coordinates = new CuaCoordinates()
  expect(observeNativeWindows(handle, [visible, hidden], coordinates)).toEqual([visible])
  expect(scroll(coordinates, '2')).toMatchObject({ x: 400, y: 300 })
})

it('returns a cache-only window when the state read selected it', () => {
  const coordinates = new CuaCoordinates()
  const state = observeNativeState({ method: 'getState', params: { appHandle: handle, windowId: '2' } }, {
    appHandle: handle, windowId: '2', snapshotId: 's', tree: '', truncated: false, windows: [visible, hidden],
  }, coordinates)
  const { cacheOnly: _cacheOnly, ...selected } = hidden
  expect(state.windows).toEqual([visible, selected])
})

it.each([
  ['application', { appHandle: 'other', windowId: '1' }],
  ['window', { appHandle: handle, windowId: '2' }],
  ['missing window', { appHandle: handle, windowId: null }],
])('rejects state from another %s without caching its geometry', (_name, target) => {
  const coordinates = new CuaCoordinates()
  expect(() => observeNativeState({ method: 'getState', params: { appHandle: handle, windowId: '1' } }, {
    ...target, snapshotId: 's', tree: '', truncated: false, windows: [visible],
  }, coordinates)).toThrow(expect.objectContaining({ code: 'NATIVE_PROTOCOL' }))
  expect(() => scroll(coordinates, '1')).toThrow(expect.objectContaining({ code: 'STALE_SNAPSHOT' }))
})
