/** Translate one language server declaration from a Claude plugin into settings fi can review and run. */
import { isAbsolute } from 'node:path'
import { filled, isStrings, MAX_TIMEOUT_MS, references, textMap, usableValues } from './server-manifest.ts'

/** Translated declaration. The plugin names the program but does not ship it. */
export interface LanguageServerDeclaration {
  /** Program name to find on PATH, or an absolute path. */
  readonly command: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  /** Lowercase extensions with their leading dot, mapped to language ids. Never empty. */
  readonly extensionToLanguage: Readonly<Record<string, string>>
  readonly initializationOptions?: unknown
  /** Time the publisher allows the server to answer its first request. */
  readonly startupTimeoutMs?: number
  readonly shutdownTimeoutMs?: number
  /** Declared settings and extensions that have no effect in fi. */
  readonly ignored: readonly string[]
}

/** Claude Code accepts `socket` but also runs those servers over standard input and output. */
const TRANSPORTS: readonly unknown[] = [undefined, 'stdio', 'socket']
const KNOWN = new Set([
  'command', 'args', 'env', 'transport', 'extensionToLanguage', 'initializationOptions', 'startupTimeout', 'shutdownTimeout',
])
/** One extension. fi selects a server by the last one, so `.d.ts` can never match. */
const EXTENSION = /^\.[^./\\]+$/

/**
 * Translate a declaration. One unusable server does not affect the rest of its plugin.
 * @param entry - declared object with the plugin's own directories already substituted.
 * @returns the translated declaration, or the reason fi cannot run it.
 */
export function readLanguageServer(entry: Readonly<Record<string, unknown>>): LanguageServerDeclaration | { readonly problem: string } {
  const command = filled(entry.command)
  if (command === undefined) return { problem: 'it must define a command' }
  if (!TRANSPORTS.includes(entry.transport)) return { problem: `fi does not support its transport ${JSON.stringify(entry.transport)}` }
  const args = entry.args ?? []
  if (!isStrings(args)) return { problem: 'its arguments must be a list of text' }
  const env = textMap(entry.env)
  if (!env || !usableValues('stdio', env)) return { problem: 'its environment must map valid names to text' }
  // Reading the Host's environment instead would let a plugin pass any secret there to its server.
  const unknown = references([command, ...args, ...Object.values(env)]).map(item => item.name)
  if (unknown.length > 0) return { problem: `it needs a value for ${unknown.join(', ')}, which fi cannot ask for` }
  // Only a plugin directory that is not known yet can still be a reference here, and it stands for an absolute path.
  if (!isAbsolute(command) && !command.startsWith('${') && /[\\/]/.test(command)) {
    return { problem: 'its command must be a program name or an absolute path' }
  }

  const languages = textMap(entry.extensionToLanguage)
  if (!languages || Object.values(languages).some(language => language.trim() === '')) {
    return { problem: 'it must map file extensions to language names' }
  }
  const ignored = Object.keys(entry).filter(key => !KNOWN.has(key))
  const extensionToLanguage: Record<string, string> = {}
  // fi matches extensions without regard to case, so `.C` cannot differ from `.c`. The lowercase spelling wins.
  const lowercaseFirst = Object.entries(languages).sort(([a], [b]) => Number(a !== a.toLowerCase()) - Number(b !== b.toLowerCase()))
  for (const [written, language] of lowercaseFirst) {
    const extension = written.toLowerCase()
    if (!EXTENSION.test(extension)) ignored.push(written)
    else if (extensionToLanguage[extension] === undefined) extensionToLanguage[extension] = language
    else if (extensionToLanguage[extension] !== language) ignored.push(written)
  }
  if (Object.keys(extensionToLanguage).length === 0) return { problem: 'it names no file extension fi can match' }

  const timeout = (key: 'startupTimeout' | 'shutdownTimeout'): number | undefined => {
    const value = entry[key]
    if (typeof value === 'number' && Number.isInteger(value) && value > 0) return Math.min(value, MAX_TIMEOUT_MS)
    if (value !== undefined) ignored.push(key)
    return undefined
  }
  const startupTimeoutMs = timeout('startupTimeout')
  const shutdownTimeoutMs = timeout('shutdownTimeout')
  return {
    command, args, env, extensionToLanguage,
    ...entry.initializationOptions !== undefined && { initializationOptions: entry.initializationOptions },
    ...startupTimeoutMs !== undefined && { startupTimeoutMs }, ...shutdownTimeoutMs !== undefined && { shutdownTimeoutMs },
    ignored,
  }
}
