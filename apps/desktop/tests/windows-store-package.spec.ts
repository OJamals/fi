import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Arch } from 'electron-builder'
import AppXTarget from 'app-builder-lib/out/targets/AppxTarget.js'
import { AppInfo } from 'app-builder-lib/out/appInfo.js'
import { FileMatcher } from 'app-builder-lib/out/fileMatcher.js'
import * as yaml from 'js-yaml'
import sharp from 'sharp'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import desktopPackage from '../package.json' with { type: 'json' }
import { renderStoreTile, STORE_TILE_PATHS, STORE_TILES } from '../scripts/render-store-tiles.ts'
import { createWindowsStoreAppx, packagesWindowsStore, verifyWindowsStoreNames, WINDOWS_STORE_IDENTITY } from '../scripts/windows-store-package.mjs'
import { isWindowsStorePackage, windowsStoreDirectories } from '../src/windows-store.ts'

// electron-builder exports this JavaScript function without a declaration.
const { copyFiles } = createRequire(import.meta.url)('app-builder-lib/out/fileMatcher.js') as {
  copyFiles: (matchers: FileMatcher[]) => Promise<void>
}

const storeEnvironment = {
  DSH_DESKTOP_APP_ID: 'com.example.installer',
  DSH_DESKTOP_AUTO_UPDATE_ENV: 'production',
  DSH_DESKTOP_TARGET_PLATFORM: 'win32',
  DSH_DESKTOP_TARGET_ARCH: 'x64',
  DSH_DESKTOP_UNSIGNED: '1',
  DSH_DESKTOP_STORE_PACKAGE: '1',
}
const packageFamily = 'omarjam.fiDesktop_g74mb38dnawtt'

// Importing the module evaluates its default configuration from the process environment.
for (const [name, value] of Object.entries(storeEnvironment)) vi.stubEnv(name, value)
const { createElectronBuilderConfig } = await import('../electron-builder.config.mjs')
afterAll(() => { vi.unstubAllEnvs() })

let scratch: string | undefined
afterEach(async () => { if (scratch !== undefined) await rm(scratch, { recursive: true, force: true }); scratch = undefined })

/** Windows derives the family suffix from the first 64 bits of the publisher's UTF-16 SHA-256. */
function publisherId(publisher: string): string {
  const digest = createHash('sha256').update(Buffer.from(publisher, 'utf16le')).digest().subarray(0, 8)
  const bits = [...digest].map(byte => byte.toString(2).padStart(8, '0')).join('').padEnd(65, '0')
  return (bits.match(/.{5}/gu) ?? []).map(group => '0123456789abcdefghjkmnpqrstvwxyz'[Number.parseInt(group, 2)]).join('')
}

describe('Microsoft Store package', () => {
  it('replaces the installer and its update feed without changing the ordinary Windows build', () => {
    const store = createElectronBuilderConfig(storeEnvironment, 'win32', 'x64')
    expect(store.win.target).toEqual(['appx'])
    expect(store.publish).toBeNull()
    expect(store.artifactName).toBe('fi-${version}-${os}-${arch}-store.${ext}')
    expect(store.directories.output).toMatch(/store-artifacts$/u)
    expect(store.win.forceCodeSigning).toBe(false)
    expect(store.appx).toMatchObject(WINDOWS_STORE_IDENTITY)
    const installer = createElectronBuilderConfig({ ...storeEnvironment, DSH_DESKTOP_STORE_PACKAGE: '0' }, 'win32', 'x64')
    expect(installer.win.target).toEqual(['nsis'])
    expect(installer.publish).toMatchObject([{ provider: 'github' }])
    expect(installer.directories.output).toMatch(/unsigned-artifacts$/u)
    expect(installer).not.toHaveProperty('appx')
  })

  it('rejects a signed, foreign-platform or misspelled Store build', () => {
    expect(() => createElectronBuilderConfig({ ...storeEnvironment, DSH_DESKTOP_UNSIGNED: '0' }, 'win32', 'x64')).toThrow(/unsigned Windows build/u)
    expect(() => createElectronBuilderConfig({ ...storeEnvironment, DSH_DESKTOP_TARGET_PLATFORM: 'linux' }, 'linux', 'x64'))
      .toThrow(/unsigned Windows build/u)
    expect(() => packagesWindowsStore({ DSH_DESKTOP_STORE_PACKAGE: 'true' })).toThrow(/must be 0 or 1/u)
  })

  it('accepts only versions the Store can publish', () => {
    expect(createWindowsStoreAppx('1.0.7').identityName).toBe('omarjam.fiDesktop')
    for (const version of ['1.0.7-alpha.1', '0.9.0', '1.0', '1.70000.0', '1.0.7+build']) {
      expect(() => createWindowsStoreAppx(version)).toThrow(/cannot accept version/u)
    }
  })

  it('omits the template source that a Windows package cannot contain and keeps the template', async () => {
    scratch = await mkdtemp(join(tmpdir(), 'fi-store-runtime-'))
    const source = join(scratch, 'source')
    const templates = 'primary-runtime/dependencies/python/Lib/site-packages/docx/templates'
    const reserved = `${templates}/default-docx-template/word/_rels/document.xml.rels`
    const kept = [`${templates}/default.docx`, `${templates}/default-header.xml`, 'primary-runtime/dependencies/python/python.exe']
    for (const path of [reserved, ...kept]) {
      await mkdir(dirname(join(source, path)), { recursive: true })
      await writeFile(join(source, path), path)
    }
    for (const store of ['1', '0']) {
      const output = join(scratch, store)
      const config = createElectronBuilderConfig({ ...storeEnvironment, DSH_DESKTOP_STORE_PACKAGE: store }, 'win32', 'x64')
      const filter = config.extraResources.find(entry => entry.to === 'runtime')?.filter
      if (filter === undefined) throw new Error('runtime resource filter missing')
      await copyFiles([new FileMatcher(source, output, value => value, filter)])
      for (const path of kept) expect(await readFile(join(output, path), 'utf8')).toBe(path)
    }
    await expect(verifyWindowsStoreNames(join(scratch, '1'))).resolves.toBeUndefined()
    await expect(verifyWindowsStoreNames(join(scratch, '0'))).rejects.toThrow(/cannot contain _rels directories: .*default-docx-template/u)
  })

  it('writes the reserved product identity into the Windows manifest', async () => {
    scratch = await mkdtemp(join(tmpdir(), 'fi-store-manifest-'))
    const config = createElectronBuilderConfig(storeEnvironment, 'win32', 'x64')
    const metadata = { ...desktopPackage, ...config.extraMetadata }
    const info = { metadata, config, devMetadata: metadata }
    const packager = { config, info, platformSpecificBuildOptions: config.win, getResource: () => Promise.resolve(null),
      appInfo: new AppInfo(info as never, null) }
    const manifestPath = join(scratch, 'AppxManifest.xml')
    // The packager is limited to the fields writeManifest reads; the real one resolves an application directory.
    const target = new AppXTarget(packager as never, scratch)
    // The published declaration omits the type of this private method.
    const writeManifest = Reflect.get(target, 'writeManifest') as
      (this: AppXTarget, file: string, arch: Arch, publisher: string, assets: string[]) => Promise<void>
    await writeManifest.call(target, manifestPath, Arch.x64, config.appx?.publisher ?? '', await readdir(STORE_TILE_PATHS.output))
    // The committed copy omits the version and the trailing spaces that electron-builder's empty placeholders leave.
    const manifest = (await readFile(manifestPath, 'utf8')).replace(`Version="${desktopPackage.version}.0"`, 'Version="<version>.0"')
      .replaceAll(/[ \t]+$/gmu, '').trimEnd()
    await expect(`${manifest}\n`).toMatchFileSnapshot('./expected/windows-store-manifest.xml')
    expect(`${WINDOWS_STORE_IDENTITY.identityName}_${publisherId(WINDOWS_STORE_IDENTITY.publisher)}`).toBe(packageFamily)
  })

  it('checks on Windows the identity that the build writes', async () => {
    const script = await readFile(new URL('../scripts/smoke-windows-store.ps1', import.meta.url), 'utf8')
    expect(script).toContain(`$identity = '${WINDOWS_STORE_IDENTITY.identityName}'`)
    expect(script).toContain(`$publisher = '${WINDOWS_STORE_IDENTITY.publisher}'`)
    expect(script).toContain(`$family = '${packageFamily}'`)
  })

  it('keeps the Store package out of the installer artifact', async () => {
    const workflow = yaml.load(await readFile(new URL('../../../.github/workflows/fi-desktop-build.yml', import.meta.url), 'utf8')) as {
      jobs: Record<'package' | 'store', { if: string; steps: { with?: { name?: string; path?: string } }[] }>
    }
    expect(workflow.jobs.package.if).toContain('inputs.store_package != true')
    expect(workflow.jobs.store.if).toContain('inputs.store_package == true')
    expect(workflow.jobs.package.steps.map(step => step.with?.path ?? '').join()).not.toMatch(/appx|store-artifacts/u)
    expect(workflow.jobs.store.steps.filter(step => step.with?.path?.includes('.appx')).map(step => step.with?.name)).toEqual(['fi-store-win-x64'])
  })

  it('ships every tile at its declared size with fi artwork', async () => {
    expect((await readdir(STORE_TILE_PATHS.output)).sort()).toEqual(STORE_TILES.map(tile => tile.name).sort())
    const svg = await readFile(STORE_TILE_PATHS.source)
    for (const tile of STORE_TILES) {
      const committed = await readFile(join(STORE_TILE_PATHS.output, tile.name))
      expect(await sharp(committed).metadata(), tile.name).toMatchObject({ width: tile.width, height: tile.height, hasAlpha: true })
      const [actual, expected] = await Promise.all([committed, await renderStoreTile(svg, tile)].map(png => sharp(png).raw().toBuffer()))
      const difference = expected!.reduce((total, value, index) => total + Math.abs(value - actual![index]!), 0)
      // Platform rasterizer builds may round an edge pixel differently.
      expect(difference / expected!.length, tile.name).toBeLessThan(1)
    }
  })
})

describe('Microsoft Store installation', () => {
  it('requires package identity and separates its data from the installer', () => {
    expect(isWindowsStorePackage({ windowsStore: true })).toBe(true)
    expect(isWindowsStorePackage({})).toBe(false)
    expect(windowsStoreDirectories('home', 'roaming')).toEqual({
      userData: join('home', '.fi-store'), sessionData: join('roaming', 'fi-store'),
    })
  })
})
