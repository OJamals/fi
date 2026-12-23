/** Chrome native messaging delivers the current loopback endpoint only to the bundled extension. */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { endianness, homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const host = 'com.fi.connector'
/** Stable origin derived from the public key in the extension manifest. */
export const chromeOrigin = 'chrome-extension://gggdgndjiboillekhfhcmllojhbmpndm'

async function publish(file: string, data: string | Buffer, mode: number): Promise<void> {
  const temporary = file + '.' + randomUUID()
  await writeFile(temporary, data, { flag: 'wx', mode })
  try { await rename(temporary, file) }
  finally { await rm(temporary, { force: true }) }
}

/**
 * macOS can prevent Chrome's reader from opening a development project under Documents.
 * @param home Desktop profile root, also used to isolate simultaneous development builds.
 * @returns The profile's private native host directory.
 */
export function chromeConnectorRoot(home: string): string {
  if (process.platform !== 'darwin') return join(home, 'chrome-connector')
  const profile = createHash('sha256').update(home).digest('hex').slice(0, 16)
  return join(homedir(), 'Library', 'Application Support', 'fi', 'chrome-connector', profile)
}

function browserRoots(): string[] {
  const dedicated = process.env.DSH_DESKTOP_CHROME_PROFILE
  const profiles = dedicated ? [dedicated] : []
  if (process.platform === 'darwin') {
    return profiles.concat(['Google/Chrome', 'Google/ChromeForTesting', 'Chromium'].map(name => join(homedir(), 'Library/Application Support', name)))
  }
  if (process.platform === 'win32') return []
  return profiles.concat(['google-chrome', 'google-chrome-for-testing', 'chromium'].map(name =>
    join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), name)))
}

/**
 * Publish a single native response for this Host lifetime. Chrome invokes the reader on demand.
 * @param root Private Desktop directory for the native response and reader.
 * @param endpoint Current ephemeral credential and actual listening port.
 * @param profiles Per-user Chrome data directories that discover native hosts by manifest.
 * @returns Cleanup for the live credential. Installed readers cannot restart Desktop.
 */
export async function publishChromeEndpoint(root: string, endpoint: { port: number; key: string }, profiles = browserRoots()) {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const windows = process.platform === 'win32'
  const reader = join(root, windows ? 'connect.cmd' : 'connect')
  // Chrome supplies the extension origin as argv[1]. Never interpolate arguments into the reader.
  await publish(reader, windows ? '@type "%~dp0endpoint.bin"\r\n' : '#!/bin/sh\nexec /bin/cat "${0%/*}/endpoint.bin"\n', 0o700)
  const manifest = JSON.stringify({ name: host, description: 'fi Desktop', path: reader, type: 'stdio',
    allowed_origins: [chromeOrigin + '/'] })
  const filename = host + '.json'
  if (windows) {
    const path = join(root, filename)
    await publish(path, manifest, 0o600)
    await promisify(execFile)(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'),
      ['add', 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\' + host, '/ve', '/t', 'REG_SZ', '/d', path, '/f'],
      { windowsHide: true, timeout: 5000, env: { SystemRoot: process.env.SystemRoot } })
  } else {
    const installed = await Promise.allSettled(profiles.map(async (profile) => {
      const directory = join(profile, 'NativeMessagingHosts')
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await publish(join(directory, filename), manifest, 0o600)
    }))
    const failures = installed.filter(entry => entry.status === 'rejected')
    if (failures.length === installed.length) throw new AggregateError(failures.map(entry => String(entry.reason)), 'Cannot install Chrome native host')
    for (const failure of failures) console.warn('Cannot install fi for one browser profile', failure.reason)
  }
  const path = join(root, 'endpoint.bin')
  const payload = Buffer.from(JSON.stringify(endpoint))
  const header = Buffer.alloc(4)
  if (endianness() === 'LE') header.writeUInt32LE(payload.length)
  else header.writeUInt32BE(payload.length)
  await publish(path, Buffer.concat([header, payload]), 0o600)
  return () => rm(path, { force: true })
}
