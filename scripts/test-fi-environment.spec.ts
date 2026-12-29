import { readFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { expect, it } from 'vitest'
import { replaceFiEnvironment } from './test-fi-environment.ts'
import { vitestConfigFiles } from './test-proxy-environment.ts'

it('keeps inherited settings under their DSH_ names only', () => {
  const env: NodeJS.ProcessEnv = { FI_HOME: '/fi', DSH_HOME: '/dsh', FI_MODEL: 'model', FI_OTHER: 'kept', PATH: '/bin' }
  replaceFiEnvironment(env)
  expect(env).toEqual({ DSH_HOME: '/fi', DSH_MODEL: 'model', FI_OTHER: 'kept', PATH: '/bin' })
})

// Importing the module above already changed this process, so only the wiring can regress unnoticed.
const SHARED = normalize('scripts/testing/vitest.shared.ts')

/** Whether `file` imports the shared module, directly or through another Vitest configuration. */
function reachesShared(file: string): boolean {
  if (file === SHARED) return true
  return [...readFileSync(file, 'utf8').matchAll(/from '(\.[^']*vitest[^']*\.ts)'/g)]
    .some(match => reachesShared(normalize(join(dirname(file), match[1]!))))
}

it('runs from the shared Vitest module', () => {
  expect(readFileSync(SHARED, 'utf8')).toContain("import '../test-fi-environment.ts'")
})

it.each(vitestConfigFiles())('%s loads the shared Vitest module', (config) => {
  expect(reachesShared(normalize(config))).toBe(true)
})
