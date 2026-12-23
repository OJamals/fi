/** Native launch targets for the bundled connector extension. Only the dedicated profile loads code at startup. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { access, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

function browserLocations(testing: boolean): string[] {
  if (process.platform === 'darwin') {
    const name = testing ? 'Google Chrome for Testing' : 'Google Chrome'
    const roots = ['/Applications', join(homedir(), 'Applications')]
    return roots.flatMap(root => (testing ? [name, 'Chromium'] : [name])
      .map(app => join(root, `${app}.app`, 'Contents', 'MacOS', app)))
  }
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    return roots.flatMap(root => root && isAbsolute(root) ? testing
      ? [join(root, 'chrome-win64', 'chrome.exe'), join(root, 'Chromium', 'Application', 'chrome.exe')]
      : [join(root, 'Google', 'Chrome', 'Application', 'chrome.exe')] : [])
  }
  return testing ? ['/opt/chrome-linux64/chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
    : ['/usr/bin/google-chrome-stable', '/usr/bin/google-chrome']
}

async function playwrightBrowsers(): Promise<string[]> {
  const cache = process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches')
    : process.platform === 'win32' ? process.env.LOCALAPPDATA : process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache')
  if (!cache || !isAbsolute(cache)) return []
  const root = join(cache, 'ms-playwright')
  const chrome = process.platform === 'darwin'
    ? `chrome-mac-${process.arch}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`
    : process.platform === 'win32' ? 'chrome-win64/chrome.exe' : 'chrome-linux64/chrome'
  const revisions = await readdir(root).catch(() => [])
  return revisions.filter(name => /^chromium-\d+$/u.test(name))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map(name => join(root, name, chrome))
}

async function executable(paths: string[]): Promise<string | undefined> {
  for (const path of paths) {
    try {
      if (!(await stat(path)).isFile()) continue
      await access(path, constants.X_OK)
      return path
    } catch {
      // Missing and inaccessible installations are both unavailable.
    }
  }
}

/**
 * Find a local browser that supports --load-extension without touching the regular Chrome profile.
 * @returns A main-process-only executable path, if installed.
 */
export async function extensionBrowser(): Promise<string | undefined> {
  return await executable(browserLocations(true)) ?? executable(await playwrightBrowsers())
}

/**
 * Open the extensions manager. A separate browser profile opts into automatic loading.
 * @param folder Desktop's unpacked fi for Chrome resources.
 * @param profile Dedicated user data directory for automatic loading. Omit to guide setup in regular Chrome.
 * @returns Whether the browser started. Regular Chrome may need to be opened manually.
 */
export async function openChromeExtension(folder: string, profile?: string): Promise<boolean> {
  await Promise.all([
    'manifest.json', 'fi.png', 'popup.html', 'panel.css', 'popup.js', 'tabs.js', 'connection.js', 'page.js', 'scheduler.js', 'worker.js',
    '_locales/en/messages.json', '_locales/zh_CN/messages.json',
  ].map(file => access(join(folder, file), constants.R_OK)))
  const browser = profile ? await extensionBrowser() : await executable(browserLocations(false))
  if (!browser) return false
  const args = ['chrome://extensions/']
  if (profile) {
    // Chromium treats commas as separators between extensions.
    if (folder.includes(',') || !isAbsolute(folder) || !isAbsolute(profile)) throw new Error('Invalid extension path')
    args.unshift(`--user-data-dir=${profile}`, `--load-extension=${folder}`, '--no-first-run', '--no-default-browser-check')
  }
  // Browser processes outlive Desktop and do not need its provider credentials.
  const env: NodeJS.ProcessEnv = {}
  for (const key of ['HOME', 'USER', 'PATH', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'SystemRoot', 'WINDIR',
    'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'DISPLAY', 'WAYLAND_DISPLAY',
    'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS']) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  const child = spawn(browser, args, { detached: true, stdio: 'ignore', env })
  await once(child, 'spawn')
  child.unref()
  return true
}
