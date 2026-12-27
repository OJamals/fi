/** Microsoft Store packaging mode and the identity Partner Center assigned to fi Desktop. */

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

/** Child-process switch that `package-target.ts --store` sets; a dotenv file or parent shell never selects it. */
export const WINDOWS_STORE_PACKAGE_ENV = 'DSH_DESKTOP_STORE_PACKAGE'

/**
 * Identity copied from the Partner Center "Product identity" page for product 9NDVW0M6CTLN.
 * The Store rejects an upload whose manifest differs in any of these values, and it publishes all of them.
 */
export const WINDOWS_STORE_IDENTITY = Object.freeze({
  identityName: 'omarjam.fiDesktop',
  publisher: 'CN=42F93F03-9CDC-4315-ACB9-691595BE61BB',
  publisherDisplayName: 'omarjam',
  displayName: 'fi Desktop',
})

/**
 * Runtime files the Store package omits. python-docx ships the unpacked source of its `default.docx` template,
 * which it never reads, and Windows packages cannot contain that source's `_rels` directories.
 */
export const WINDOWS_STORE_RUNTIME_EXCLUSIONS = Object.freeze([
  '!primary-runtime/dependencies/python/Lib/site-packages/docx/templates/default-docx-template{,/**/*}',
])

/**
 * Reject names that a Windows package reserves for its own relationship files. MakeAppx reports them only as
 * "The filename, directory name, or volume label syntax is incorrect", without a path.
 * @param {string} root - Assembled application directory.
 * @returns {Promise<void>} Resolves when the package can contain every file.
 */
export async function verifyWindowsStoreNames(root) {
  const reserved = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isDirectory() && entry.name.toLowerCase() === '_rels')
    .map(entry => join(entry.parentPath, entry.name))
  if (reserved.length > 0) {
    throw new Error(`desktop package: a Microsoft Store package cannot contain _rels directories: ${reserved.join(', ')}`)
  }
}

/**
 * Read whether the current electron-builder process creates the Microsoft Store package.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @returns {boolean} Whether to create the Store package instead of the NSIS installer.
 */
export function packagesWindowsStore(env) {
  const value = env[WINDOWS_STORE_PACKAGE_ENV]
  if (value !== undefined && !['0', '1'].includes(value)) {
    throw new Error(`desktop package: ${WINDOWS_STORE_PACKAGE_ENV} must be 0 or 1`)
  }
  return value === '1'
}

/**
 * Create electron-builder's AppX settings for the reserved Store product.
 * @param {string} version - Version the package publishes. The Store owns the fourth manifest number, so only
 * three plain numbers are accepted; the first cannot be zero and none can exceed 65535.
 * @returns {object} electron-builder `appx` configuration.
 */
export function createWindowsStoreAppx(version) {
  const numbers = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version)?.slice(1).map(Number)
  if (numbers === undefined || numbers[0] === 0 || numbers.some(number => number > 65_535)) {
    throw new Error(`desktop package: the Microsoft Store cannot accept version ${version}; use a stable major.minor.patch release`)
  }
  return {
    ...WINDOWS_STORE_IDENTITY,
    applicationId: 'fi',
    backgroundColor: 'transparent',
    languages: ['en-US', 'zh-CN'],
    // electron-builder adds runFullTrust. Voice input needs its own declaration.
    capabilities: ['microphone'],
    // node-pty needs the pseudoconsole introduced in Windows 10 version 1809.
    minVersion: '10.0.17763.0',
    maxVersionTested: '10.0.26100.0',
  }
}
