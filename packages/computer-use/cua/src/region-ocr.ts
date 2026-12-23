/** Text-only responses from the approved-window capture path. */
import { z } from 'zod'
import { NativeError } from './native-client.ts'
import type { CuaCoordinates } from './coordinates.ts'
import type { CuaAppHandle } from './types.ts'

const offset = z.int().min(0).max(999)
const extent = z.int().min(1).max(1000)
const rectangle = z.strictObject({ x: offset, y: offset, width: extent, height: extent })

/** Integer thousandths of the window, measured from its top left. */
export const Region = rectangle.refine(({ x, y, width, height }) => x + width <= 1000 && y + height <= 1000,
  'The entire region must lie inside the window')

const line = rectangle.extend({ text: z.string().min(1).max(512), confidence: z.number().min(0).max(1).nullable() })
const result = z.strictObject({
  windowId: z.string().min(1),
  coordinateSpace: z.literal('window-thousandths'),
  bounds: z.strictObject({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }),
  lines: z.array(line).max(100), truncated: z.boolean(),
})

/**
 * Accept only bounded text and boxes inside the selected region. Invalidate old screenshot pixels on resize.
 * @param request - approved window, requested region and result limit.
 * @param response - wire response from the local capture helper.
 * @param coordinates - current agent's observed window geometry.
 * @returns Text and window-relative boxes without an attachment or raw capture.
 */
export function readRegion(request: { appHandle: string; windowId: string; region: z.infer<typeof Region>; maxLines: number },
  response: unknown, coordinates: CuaCoordinates): z.output<typeof result> {
  const parsed = result.safeParse(response)
  const { region } = request
  if (!parsed.success || parsed.data.windowId !== request.windowId || parsed.data.lines.length > request.maxLines
    || parsed.data.lines.some(box => box.x < region.x || box.y < region.y
      || box.x + box.width > region.x + region.width || box.y + box.height > region.y + region.height)) {
    throw new NativeError('NATIVE_PROTOCOL', 'Invalid window text or region returned by the capture helper')
  }
  coordinates.observe(request.appHandle as CuaAppHandle, [parsed.data], request.windowId)
  return parsed.data
}
