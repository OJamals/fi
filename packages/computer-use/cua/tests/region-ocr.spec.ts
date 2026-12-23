/** Bounds, privacy and stale image handling for text-only window crops. */
import { expect, it } from 'vitest'
import { CuaCoordinates } from '../src/coordinates.ts'
import { Request, SystemInputRequest } from '../src/protocol.ts'
import { readRegion } from '../src/region-ocr.ts'
import type { CuaAppHandle } from '../src/types.ts'

const region = { x: 100, y: 200, width: 250, height: 400 }
const params = { appHandle: 'app' as CuaAppHandle, windowId: '7', region, maxLines: 1 }
const line = { text: 'Apply', confidence: 0.97, x: 115, y: 230, width: 185, height: 60 }
const result = { lines: [line], truncated: false, coordinateSpace: 'window-thousandths',
  windowId: '7', bounds: { x: 30, y: 40, width: 1024, height: 768 } }

it('requires explicit windows, valid crop coordinates and bounded line counts on both routes', () => {
  for (const schema of [Request, SystemInputRequest]) {
    expect(schema.parse({ method: 'readText', params })).toEqual({ method: 'readText', params })
    for (const changes of [{ windowId: '' }, { region: {} }, { region: { ...region, x: -1 } },
      { region: { ...region, width: 901 } }, { region: { ...region, height: 801 } }, { region: { ...region, height: 0 } },
      { region: { ...region, y: 1.5 } }, { maxLines: 0 }, { maxLines: 101 }, { useSystemInput: true }]) {
      expect(schema.safeParse({ method: 'readText', params: { ...params, ...changes } }).success).toBe(false)
    }
    expect(schema.safeParse({ method: 'screenshot', params: { appHandle: 'app', windowId: '7', ocr: region } }).success).toBe(false)
  }
})

it('accepts local text without a confidence score, preserving only current screenshot mappings', () => {
  const coordinates = new CuaCoordinates()
  const { appHandle, windowId } = params
  coordinates.screenshot(appHandle, windowId, result.bounds, { width: 512, height: 384 }, 'image')
  expect(readRegion(params, result, coordinates)).toEqual(result)
  expect(coordinates.unchanged(appHandle, windowId, 'image')).toEqual({ width: 512, height: 384 })
  const changed = { ...result, lines: [{ ...line, confidence: null }], bounds: { ...result.bounds, width: 1600 } }
  expect(readRegion(params, changed, coordinates)).toEqual(changed)
  expect(coordinates.unchanged(appHandle, windowId, 'image')).toBeUndefined()
  expect(coordinates.parameters(Request.parse({ method: 'click', params: { appHandle, windowId, relative: true, x: 500, y: 500 } })))
    .toEqual({ appHandle, windowId, x: 800, y: 384 })
})

it('rejects additional image data, foreign windows and invalid text observations', () => {
  const coordinates = new CuaCoordinates()
  for (const changes of [{ data: 'raw' }, { windowId: '8' }, { lines: [line, line] },
    ...[{ text: 'x'.repeat(513) }, { confidence: 1.1 }, { x: 99 }, { y: 199 }, { width: 236 }, { height: 371 }]
      .map(change => ({ lines: [{ ...line, ...change }] }))]) {
    expect(() => readRegion(params, { ...result, ...changes }, coordinates)).toThrow('NATIVE_PROTOCOL')
  }
})
