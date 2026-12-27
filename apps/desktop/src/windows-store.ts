/** Behavior that Windows package identity changes for the Microsoft Store installation of fi Desktop. */

import { join } from 'node:path'

/** Electron's process field read here; Electron omits it outside an installed package. */
export interface WindowsStoreHost {
  readonly windowsStore?: boolean
}

/**
 * Report whether Windows launched this process from an installed AppX or MSIX package.
 * @param host - Electron main process.
 * @returns Whether the Microsoft Store owns this installation and its updates.
 */
export function isWindowsStorePackage(host: WindowsStoreHost = process): boolean {
  return host.windowsStore === true
}

/** Electron path names that a Store installation overrides. */
export interface WindowsStoreDirectories {
  /** Conversations, settings, credentials and logs; uninstalling the package leaves them in place. */
  readonly userData: string
  /** Browser storage and caches; Windows removes them with the package. */
  readonly sessionData: string
}

/**
 * Resolve the data directories of the Store installation.
 * Windows redirects new AppData files of a packaged application to a directory other programs do not see, and
 * that directory's package permissions stop commands confined by `dsh-sandbox-windows-acl` from reading it. The
 * home directory has neither restriction, so it holds everything an agent command or the user may open. Both
 * names differ from the installer's, so the two installations never share files.
 * @param home - Electron's `home` directory.
 * @param appData - Electron's `appData` directory.
 * @returns Absolute directories keyed by Electron path name.
 */
export function windowsStoreDirectories(home: string, appData: string): WindowsStoreDirectories {
  return { userData: join(home, '.fi-store'), sessionData: join(appData, 'fi-store') }
}
