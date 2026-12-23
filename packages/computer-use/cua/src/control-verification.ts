/** Verify native actions by reading fresh control state without replaying any input. */
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ToolArgsError, type ObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import { ControlSearch } from './control-search.ts'
import { NativeError } from './native-client.ts'
import type { CuaOperation } from './types.ts'

const properties = ['selected', 'focused', 'expanded', 'enabled'] as const
const timeoutMs = z.int().min(1).max(5000)
const condition = z.union([
  ControlSearch.extend({ timeoutMs }),
  z.strictObject({ property: z.enum(properties), equals: z.boolean(), timeoutMs }),
])
const reference = z.object({
  appHandle: z.string(), windowId: z.string(), snapshotId: z.string(), elementId: z.string(),
})
const state = reference.extend({
  role: z.string().min(1), enabled: z.boolean().nullable(), focused: z.boolean().nullable(),
  selected: z.boolean().nullable(), expanded: z.boolean().nullable(),
}).strict()

/** Optional condition for a single operation with a known window. */
export const expectationSchema: ObjectJsonSchema = {
  type: 'object', additionalProperties: false, required: ['timeoutMs'],
  properties: {
    name: { type: 'string' }, role: { type: 'string' }, property: { type: 'string', enum: [...properties] },
    equals: { type: 'boolean' }, timeoutMs: { type: 'integer', description: '1–5000 milliseconds' },
  },
  description: 'After one window action, verify one exact control with {name,role?,timeoutMs} or the same element with {property,equals,timeoutMs}. Omit observe and find. Timeout or unavailable evidence never authorizes repeating the action.',
}

/**
 * Match the native answer to the requested window and existing snapshot reference.
 * @param result Helper response.
 * @param target Target of this read.
 * @returns Live state flags without field values.
 */
export function controlState(result: JsonValue, target: z.output<typeof reference>): JsonValue {
  const decoded = state.safeParse(result)
  if (!decoded.success) throw new NativeError('NATIVE_PROTOCOL', 'Invalid control observation')
  const observed = decoded.data
  if (observed.appHandle !== target.appHandle || observed.windowId !== target.windowId
      || observed.snapshotId !== target.snapshotId || observed.elementId !== target.elementId) {
    throw new NativeError('NATIVE_PROTOCOL', 'Control observation belongs to another target')
  }
  return observed
}

interface VerificationPlan {
  budget: number
  read: CuaOperation
  find: ControlSearch | undefined
  matches(result: unknown): boolean | null
}

type VerificationResult<T> =
  | { verification: 'matched'; observation: T }
  | { verification: 'timeout'; observation: T | null }
  | { verification: 'unknown'; observationError: string; observation?: T }

/**
 * Validate before dispatch, including the existing window and element required by the condition.
 * @param value User-supplied condition.
 * @param params Original operation parameters.
 * @returns The read to repeat and evidence to check within the caller's budget.
 */
export function verificationPlan(value: unknown, params: unknown): VerificationPlan {
  const parsed = condition.safeParse(value)
  const window = reference.pick({ appHandle: true, windowId: true }).safeParse(params)
  if (!parsed.success || !window.success) throw new ToolArgsError(['expect requires a window, a name or property condition and timeoutMs (1–5000)'])
  const expected = parsed.data
  const budget = expected.timeoutMs
  if ('name' in expected) {
    const read: CuaOperation = { method: 'getState', params: window.data }
    return { budget, read, find: ControlSearch.parse({ name: expected.name, role: expected.role }),
      matches: (result: unknown) => z.object({ target: reference }).safeParse(result).success }
  }
  const selected = reference.safeParse(params)
  if (!selected.success) throw new ToolArgsError(['A property condition requires a snapshot element target'])
  const read: CuaOperation = { method: 'readControl', params: selected.data }
  return { budget, read, find: undefined, matches: (result: unknown) => {
    const current = state.parse(result)[expected.property]
    return current === null ? null : current === expected.equals
  } }
}

/**
 * Read immediately, then poll only the admitted read. Await cancellation cleanup for any in-flight query.
 * @param plan Prevalidated read and equality test.
 * @param intervalMs Minimum spacing between successive reads.
 * @param signal Operation owner and current permission grant.
 * @param read Submit an observation with its own deadline.
 * @returns Evidence or an explicit failure independent of the original dispatch result.
 */
export async function verifyControl<T>(plan: VerificationPlan, intervalMs: number,
  signal: AbortSignal, read: (signal: AbortSignal) => Promise<T>): Promise<VerificationResult<T>> {
  const deadline = AbortSignal.timeout(plan.budget)
  const checking = AbortSignal.any([signal, deadline])
  const end = performance.now() + plan.budget
  let observation: T | null = null
  try {
    while (performance.now() < end) {
      checking.throwIfAborted()
      observation = await read(checking)
      checking.throwIfAborted()
      if (performance.now() >= end) break
      const matches = plan.matches(observation)
      if (matches === null) return { verification: 'unknown', observation, observationError: 'PROPERTY_UNAVAILABLE' }
      if (matches) return { verification: 'matched', observation }
      await delay(Math.min(intervalMs, Math.max(0, end - performance.now())), undefined, { signal: checking })
    }
  } catch (error) {
    signal.throwIfAborted()
    if (!deadline.aborted) return { verification: 'unknown', observationError: error instanceof NativeError ? error.code : 'OBSERVATION_FAILED' }
  }
  return { verification: 'timeout', observation }
}
