import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import { createRuntimeProjectMetadata } from '../src/project-manager.ts'
import {
  DESKTOP_PACKAGES_DIR,
  DESKTOP_PACKAGE_SET_FILE,
  desktopCorePackageOverrides,
  desktopDshPackageSpec,
  parseDesktopCorePackageSet,
  verifyDesktopCoreLockfile,
  verifyDesktopCorePackageSet,
  type DesktopCorePackageRecord,
} from '../src/core-package-set.ts'

const roots: string[] = []

function record(name: string, file: string, body: Buffer, version = '1.2.3'): DesktopCorePackageRecord {
  return {
    name,
    version,
    file,
    bytes: body.byteLength,
    integrity: `sha512-${createHash('sha512').update(body).digest('base64')}`,
  }
}

function packageSetProject(): {
  root: string
  dsh: DesktopCorePackageRecord
  base: DesktopCorePackageRecord
  host: DesktopCorePackageRecord
  authorization: DesktopCorePackageRecord
  runtime: DesktopCorePackageRecord
} {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-package-set-'))
  roots.push(root)
  const packageDir = join(root, DESKTOP_PACKAGES_DIR)
  mkdirSync(packageDir)
  const dshBody = Buffer.from('dsh')
  const baseBody = Buffer.from('base')
  const hostBody = Buffer.from('host')
  const authorizationBody = Buffer.from('authorization')
  const dsh = record('@deepseek-ai/dsh', 'dsh.tgz', dshBody)
  const base = record('@deepseek-ai/dsh-base', 'dsh-base.tgz', baseBody)
  const host = record('@deepseek-ai/dsh-desktop-host', 'dsh-desktop-host.tgz', hostBody)
  const authorization = record('@fi/authorization-bundle', 'fi-authorization-bundle.tgz', authorizationBody, '0.1.0-preview.1')
  const runtime = record('@fi/runtime-bundle', 'fi-runtime-bundle.tgz', Buffer.from('runtime'), '0.1.0-preview.1')
  writeFileSync(join(packageDir, dsh.file), dshBody)
  writeFileSync(join(packageDir, base.file), baseBody)
  writeFileSync(join(packageDir, host.file), hostBody)
  writeFileSync(join(packageDir, authorization.file), authorizationBody)
  writeFileSync(join(packageDir, runtime.file), Buffer.from('runtime'))
  writeFileSync(join(root, DESKTOP_PACKAGE_SET_FILE), `${JSON.stringify({
    schemaVersion: 1,
    packages: [dsh, base, host, authorization, runtime],
  })}\n`)
  return { root, dsh, base, host, authorization, runtime }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('desktop core package set', () => {
  it('pins the direct dsh dependency and every internal package to local tarballs', () => {
    const { root } = packageSetProject()
    const packageSet = verifyDesktopCorePackageSet(root, '1.2.3')
    expect(desktopDshPackageSpec(packageSet)).toBe('file:./desktop-packages/dsh.tgz')
    expect(desktopCorePackageOverrides(packageSet)).toEqual({
      '@deepseek-ai/dsh': 'file:./desktop-packages/dsh.tgz',
      '@deepseek-ai/dsh-base': 'file:./desktop-packages/dsh-base.tgz',
      '@deepseek-ai/dsh-desktop-host': 'file:./desktop-packages/dsh-desktop-host.tgz',
      '@fi/authorization-bundle': 'file:./desktop-packages/fi-authorization-bundle.tgz',
      '@fi/runtime-bundle': 'file:./desktop-packages/fi-runtime-bundle.tgz',
    })
  })

  it('keeps the bundled OpenTelemetry API within the SDK peer range without adding a core package', () => {
    const { root } = packageSetProject()
    createRuntimeProjectMetadata(root, {
      schemaVersion: 1, version: '1.2.3', hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION, nodeVersion: '24.0.0', pnpmVersion: '11.7.0',
    })
    expect(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')).toContain('"@opentelemetry/api": "1.9.1"')
    expect(readFileSync(join(root, 'package.json'), 'utf8')).not.toContain('@opentelemetry/api')
  })

  it('rejects version drift, descriptor disorder, corruption, and extra files', () => {
    const { root, dsh, base, host, authorization } = packageSetProject()
    expect(() => verifyDesktopCorePackageSet(root, '2.0.0')).toThrow(/does not match Desktop/u)
    expect(() => parseDesktopCorePackageSet({
      schemaVersion: 1,
      packages: [dsh, base, { ...host, version: '2.0.0' }, authorization],
    }, '1.2.3')).toThrow(/dsh-desktop-host@2\.0\.0 does not match Desktop 1\.2\.3/u)
    expect(() => parseDesktopCorePackageSet({ schemaVersion: 1, packages: [base, dsh, host, authorization] }))
      .toThrow(/sorted by name/u)
    writeFileSync(join(root, DESKTOP_PACKAGES_DIR, dsh.file), 'changed')
    expect(() => verifyDesktopCorePackageSet(root, '1.2.3')).toThrow(/integrity check failed/u)
    writeFileSync(join(root, DESKTOP_PACKAGES_DIR, 'extra.tgz'), '')
    expect(() => verifyDesktopCorePackageSet(root, '1.2.3')).toThrow(/does not match its descriptor/u)
  })

  it('requires the FI authorization bundle without binding its version to the Desktop release', () => {
    const dsh = record('@deepseek-ai/dsh', 'dsh.tgz', Buffer.from('dsh'))
    const host = record('@deepseek-ai/dsh-desktop-host', 'host.tgz', Buffer.from('host'))
    expect(() => parseDesktopCorePackageSet({ schemaVersion: 1, packages: [dsh, host] }))
      .toThrow(/missing @fi\/runtime-bundle/u)
    const authorization = record('@fi/authorization-bundle', 'authorization.tgz', Buffer.from('authorization'), '9.8.7')
    expect(() => parseDesktopCorePackageSet({ schemaVersion: 1, packages: [dsh, host, authorization] }))
      .toThrow(/missing @fi\/runtime-bundle/u)
    const runtime = record('@fi/runtime-bundle', 'runtime.tgz', Buffer.from('runtime'), '9.8.7')
    expect(() => parseDesktopCorePackageSet({ schemaVersion: 1, packages: [dsh, host, authorization, runtime] }, '1.2.3'))
      .not.toThrow()
  })

  it('rejects registry resolutions for names supplied by the local package set', () => {
    const dsh = record('@deepseek-ai/dsh', 'dsh.tgz', Buffer.from('dsh'))
    const host = record('@deepseek-ai/dsh-desktop-host', 'host.tgz', Buffer.from('host'))
    const authorization = record('@fi/authorization-bundle', 'authorization.tgz', Buffer.from('authorization'), '0.1.0')
    const runtime = record('@fi/runtime-bundle', 'runtime.tgz', Buffer.from('runtime'), '0.1.0')
    const packageSet = parseDesktopCorePackageSet({ schemaVersion: 1, packages: [dsh, host, authorization, runtime] })
    expect(() => {
      verifyDesktopCoreLockfile(
        "packages:\n  '@deepseek-ai/dsh@file:desktop-packages/dsh.tgz':\n    resolution: {}\n",
        packageSet,
      )
    }).not.toThrow()
    expect(() => {
      verifyDesktopCoreLockfile(
        "packages:\n  '@deepseek-ai/dsh@1.2.3':\n    resolution: {integrity: sha512-registry}\n",
        packageSet,
      )
    }).toThrow(/outside the local package set/u)
  })
})
