/**
 * Maps each inherited runtime `FI_<NAME>` onto `DSH_<NAME>` and removes the `FI_` spelling before
 * any test worker starts. A fi child maps an inherited `FI_HOME` over the `DSH_HOME` its test sets,
 * so a developer who exports `FI_HOME` would run tests against that home and write sessions into it.
 * The values stay in effect as `DSH_<NAME>` for tests that set nothing themselves.
 *
 * `scripts/testing/vitest.shared.ts` imports this module, so every Vitest configuration runs it in
 * the main process and workers inherit the result, including the web suites without `setupFiles`.
 * @module
 */

import { FI_RUNTIME_ENVIRONMENT_NAMES, fiEnvironmentAliases } from '../packages/util/home-paths/src/index.ts'

/**
 * Replace the runtime `FI_<NAME>` entries of `env` with their `DSH_<NAME>` equivalents.
 * @param env - environment to modify.
 */
export function replaceFiEnvironment(env: NodeJS.ProcessEnv): void {
  Object.assign(env, fiEnvironmentAliases(env))
  for (const name of FI_RUNTIME_ENVIRONMENT_NAMES) Reflect.deleteProperty(env, `FI_${name}`)
}

replaceFiEnvironment(process.env)
