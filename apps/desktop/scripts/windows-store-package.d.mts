/** Child-process switch that `package-target.ts --store` sets. */
export const WINDOWS_STORE_PACKAGE_ENV: 'DSH_DESKTOP_STORE_PACKAGE'

/** Manifest identity Partner Center assigned to fi Desktop. */
export const WINDOWS_STORE_IDENTITY: {
  readonly identityName: string
  readonly publisher: string
  readonly publisherDisplayName: string
  readonly displayName: string
}

/** Runtime files the Store package omits, as electron-builder filter patterns. */
export const WINDOWS_STORE_RUNTIME_EXCLUSIONS: readonly string[]

/**
 * Reject names that a Windows package reserves for its own relationship files.
 * @param root - Assembled application directory.
 * @returns Resolves when the package can contain every file.
 */
export function verifyWindowsStoreNames(root: string): Promise<void>

/** electron-builder `appx` settings owned by the Store package. */
export interface WindowsStoreAppx {
  readonly identityName: string
  readonly publisher: string
  readonly publisherDisplayName: string
  readonly displayName: string
  readonly applicationId: string
  readonly backgroundColor: string
  readonly languages: string[]
  readonly capabilities: string[]
  readonly minVersion: string
  readonly maxVersionTested: string
}

/**
 * Read whether the current electron-builder process creates the Microsoft Store package.
 * @param env - Packaging environment.
 * @returns Whether to create the Store package instead of the NSIS installer.
 */
export function packagesWindowsStore(env: NodeJS.ProcessEnv): boolean

/**
 * Create electron-builder's AppX settings for the reserved Store product.
 * @param version - Stable `major.minor.patch` version the package publishes.
 * @returns electron-builder `appx` configuration.
 */
export function createWindowsStoreAppx(version: string): WindowsStoreAppx
