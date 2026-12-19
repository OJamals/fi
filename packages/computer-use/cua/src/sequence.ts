/** One authorized, ordered edit on a provider's native keyboard target. */
import { Buffer } from 'node:buffer'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { NativeError } from './native-client.ts'
import { ActionResult } from './protocol.ts'
import type { CuaOperation, CuaStartupCapabilities } from './types.ts'

const modifiers = {
  macos: new Set(['command', 'cmd', 'shift', 'control', 'ctrl', 'option', 'alt', 'fn']),
  windows: new Set(['control', 'ctrl', 'shift', 'alt', 'win']),
}
const step = z.union([
  z.object({ key: z.string().min(1), modifiers: z.array(z.string().min(1)).optional() }).strict(),
  z.object({ text: z.string().min(1) }).strict(),
])
const sequence = z.object({
  method: z.literal('sequence'),
  params: z.object({
    appHandle: z.string().min(1),
    windowId: z.string().min(1).optional(),
    steps: z.array(step).min(2),
  }).strict(),
  observe: z.enum(['changes', 'state']).default('changes'),
}).strict()

type KeyboardAction = Extract<CuaOperation, { method: 'pressKey' | 'typeText' }>

/** Host-only operation. No step can change target, press and hold a key or opt into system input. */
export type KeyboardSequence = {
  method: 'sequence'
  params: { appHandle: string; windowId?: string | undefined }
  actions: KeyboardAction[]
}

/**
 * Validate the whole edit and its wire budget before admitting the first keystroke.
 * @param args Model-supplied operation.
 * @param capabilities Keyboard scopes and methods provided by the active helper.
 * @param limits Profile bounds for the complete edit.
 * @param callId Identifier on each serialized native request.
 * @returns Native keyboard actions and the final observation mode.
 */
export function parseSequence(args: unknown, capabilities: CuaStartupCapabilities,
  limits: { maxSequenceSteps: number; maxRequestBytes: number }, callId: string,
): { request: KeyboardSequence; observe: 'changes' | 'state' } {
  const parsed = sequence.safeParse(args)
  if (!parsed.success) throw new ToolArgsError(parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`))
  const { steps, ...target } = parsed.data.params
  if (steps.length > limits.maxSequenceSteps) throw new ToolArgsError([`At most ${limits.maxSequenceSteps} steps per sequence`])
  const scope = target.windowId === undefined ? 'app' : 'window'
  if (!capabilities.keyboard.includes(scope)) throw new ToolArgsError([`This provider does not support ${scope} keyboard input`])
  const allowed = capabilities.platform === 'macos' ? modifiers.macos : capabilities.platform === 'windows' ? modifiers.windows : undefined
  if (allowed && steps.some(input => 'key' in input && input.modifiers?.some(name => !allowed.has(name.toLowerCase())))) {
    throw new ToolArgsError(['Unsupported keyboard modifier in sequence'])
  }
  const actions: KeyboardAction[] = steps.map(input => 'key' in input
    ? { method: 'pressKey', params: { ...target, ...input } }
    : { method: 'typeText', params: { ...target, ...input } })
  if (actions.some(action => !capabilities.methods.includes(action.method)) || !capabilities.methods.includes('getState')) {
    throw new ToolArgsError(['This provider does not support the requested sequence'])
  }
  if (Buffer.byteLength(JSON.stringify({ id: callId, actions })) > limits.maxRequestBytes) {
    throw new ToolArgsError(['Sequence exceeds the request byte limit'])
  }
  const request: KeyboardSequence = { method: 'sequence', params: target, actions }
  return { request, observe: parsed.data.observe }
}

/**
 * Stop at the first unconfirmed input or reported foreground change. Never repeat a dispatched prefix.
 * @param request Validated edit scoped to one application or window.
 * @param signal Active application grant and calling agent lifetime.
 * @param dispatch Dispatch through the same native path as a single action.
 * @returns The acknowledged count and any stop reason, with one-based step numbers.
 */
export async function runSequence(request: KeyboardSequence, signal: AbortSignal,
  dispatch: (action: KeyboardAction) => Promise<unknown>): Promise<JsonValue> {
  let completed = 0
  for (const action of request.actions) {
    signal.throwIfAborted()
    try {
      const result = ActionResult.safeParse(await dispatch(action))
      signal.throwIfAborted()
      if (!result.success) return { completed, stoppedAt: completed + 1, error: 'NATIVE_PROTOCOL' }
      if (!result.data.dispatched) return { completed, stoppedAt: completed + 1, error: 'NOT_DISPATCHED' }
      completed++
      if (result.data.foregroundChanged) return { completed, stoppedAt: completed, foregroundChanged: true }
    } catch (error) {
      signal.throwIfAborted()
      return { completed, stoppedAt: completed + 1, error: error instanceof NativeError ? error.code : 'DISPATCH_FAILED' }
    }
  }
  return { completed }
}
