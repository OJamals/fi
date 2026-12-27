/**
 * Render the Microsoft Store tiles and taskbar icons from `resources/icon-windows.svg`.
 *
 * electron-builder reads the committed output from `build/appx` and substitutes its own sample artwork for a
 * missing required image. Rerun `pnpm run render:store-tiles` in `apps/desktop` after changing the vector source.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

/** Vector source and committed output directory of the Store images. */
export const STORE_TILE_PATHS = {
  source: fileURLToPath(new URL('../resources/icon-windows.svg', import.meta.url)),
  output: fileURLToPath(new URL('../build/appx', import.meta.url)),
} as const

/** Coordinate space of the vector source; sharp's SVG density is scaled against it. */
const SOURCE_EDGE = 1024
const SOURCE_DENSITY = 72

/** One Store image; `icon` is the edge of the fi icon centered on the transparent canvas. */
export interface StoreTile {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly icon: number
}

const LOGOS = [
  { name: 'StoreLogo', width: 50, height: 50, icon: 50 },
  { name: 'Square44x44Logo', width: 44, height: 44, icon: 44 },
  { name: 'Square150x150Logo', width: 150, height: 150, icon: 100 },
  { name: 'Wide310x150Logo', width: 310, height: 150, icon: 100 },
] as const

/** Taskbar and Start sizes. The unplated form keeps Windows from drawing a colored square behind the icon. */
const TASKBAR_SIZES = [16, 24, 32, 48, 256] as const

/** Every image in `build/appx`: each logo at 100 % and 200 % scale, then the taskbar sizes. */
export const STORE_TILES: readonly StoreTile[] = [
  ...LOGOS.flatMap(({ name, width, height, icon }) => [
    { name: `${name}.png`, width, height, icon },
    { name: `${name}.scale-200.png`, width: width * 2, height: height * 2, icon: icon * 2 },
  ]),
  ...TASKBAR_SIZES.map(size => ({
    name: `Square44x44Logo.targetsize-${String(size)}_altform-unplated.png`, width: size, height: size, icon: size,
  })),
]

/**
 * Rasterize one Store image from the vector source.
 * @param svg - SVG document with a 1024-unit square viewBox.
 * @param tile - Canvas and centered icon dimensions.
 * @returns PNG bytes with a transparent background.
 */
export async function renderStoreTile(svg: Buffer, tile: StoreTile): Promise<Buffer> {
  const icon = await sharp(svg, { density: SOURCE_DENSITY * tile.icon / SOURCE_EDGE }).resize(tile.icon, tile.icon).png().toBuffer()
  return sharp({ create: { width: tile.width, height: tile.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: icon, gravity: 'centre' }]).png().toBuffer()
}

async function main(): Promise<void> {
  const svg = await readFile(STORE_TILE_PATHS.source)
  await mkdir(STORE_TILE_PATHS.output, { recursive: true })
  for (const tile of STORE_TILES) await writeFile(join(STORE_TILE_PATHS.output, tile.name), await renderStoreTile(svg, tile))
  console.info(`store tiles: wrote ${String(STORE_TILES.length)} images to ${STORE_TILE_PATHS.output}`)
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) await main()
