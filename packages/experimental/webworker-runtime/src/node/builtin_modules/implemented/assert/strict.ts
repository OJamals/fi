/** Truth assertions used by Computer Use modules loaded by the Web preview. */

/**
 * Throw when a required condition is falsy.
 * @param value - Condition supplied by the caller.
 * @param message - Failure explanation or original error.
 * @returns Nothing when the condition holds.
 */
export default function assert(value: unknown, message?: string | Error): asserts value {
  if (value) return
  if (message instanceof Error) throw message
  throw Object.assign(new Error(message ?? 'Assertion failed'), { name: 'AssertionError', code: 'ERR_ASSERTION' })
}

/** The worker loader reads the callable default from the module namespace. */
export const __esModule = true
