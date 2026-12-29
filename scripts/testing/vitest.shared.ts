import '../test-fi-environment.ts'
import { lowerDecorators } from '../../packages/typert/generator/src/decorators.ts'

/**
 * Read a test worker or concurrency limit and reject invalid overrides.
 * @param name - environment variable for the limit.
 * @param fallback - lane default when unset.
 * @returns the selected positive integer.
 */
export function positiveIntFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return fallback

  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${JSON.stringify(raw)}`)
  }
  return value
}

/**
 * Worker arguments that keep process-wide Web Storage from shadowing jsdom storage.
 * Node lists the positive spelling in `allowedNodeEnvironmentFlags` for this negatable flag.
 */
export const vitestExecArgv = process.allowedNodeEnvironmentFlags.has('--webstorage') ? ['--no-webstorage'] : []

/**
 * Transform standard TypeScript decorators before Vite's default parser sees source files.
 * @returns a pre-transform Vite plugin shared by source-mode test configurations.
 */
export function standardDecoratorPlugin() {
  return {
    name: 'dsh-standard-decorators',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      const result = lowerDecorators(code, id)
      if (!result) return
      return {
        code: result.code.replace(
          /^(\s*)(__esDecorate\()/gmu,
          '$1/* v8 ignore next -- compiler-synthetic decorator accessors have no source behavior */ $2',
        ),
        map: result.map,
      }
    },
  }
}
