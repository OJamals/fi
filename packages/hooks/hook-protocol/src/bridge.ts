/**
 * Config loading, prompt selection and hook-point runs that both dialect bridges apply identically.
 * @module @deepseek-ai/dsh-hook-protocol/bridge
 */

import { readFileSync } from 'node:fs'
import type { Context, Events } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type { Session, UserMessage } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-shell'
import { appendHookInvoked, appendHookResult, DEFAULT_STDERR_SUMMARY_MAX_CHARS } from './events.ts'
import { matchesMatcher, matchHookTool } from './matcher.ts'
import { mergeHookOutputs, type MergedHookOutcome } from './merge.ts'
import { DEFAULT_HOOK_TIMEOUT_MS, runHook } from './runner.ts'
import type { HookDialect, HookOutput, MatcherGroup } from './types.ts'

/** Creation event of one agent and the plugin environment for hooks enabled on that agent. */
export type HookActivation = Parameters<Events['agent/created']>[0] & {
  /** Trusted plugin paths exported to the hook processes. */
  env?: Record<string, string>
}

/** Execution limits applied to every hook run. */
export interface HookLimits {
  /** Timeout in ms for a hook that sets none. */
  defaultTimeoutMs: number
  /** Character cap for the persisted stderr summary. */
  stderrSummaryMaxChars: number
}

/** Settings both bridges accept; an absent limit selects the shared default. */
export interface HookBridgeConfig extends Partial<HookLimits> {
  /** JSON file holding the hook config; a relative path resolves against the process launch directory. */
  configPath: string
}

/** Hook config accepted by a bridge. */
export interface LoadedHookConfig {
  /** Matcher groups by hook point. */
  points: Readonly<Record<string, MatcherGroup[]>>
  /** Limits for every hook run of the bridge. */
  limits: HookLimits
}

/**
 * Check a bridge's limits, then read and parse its hook config once.
 * @param ctx - bridge scope that logs a load failure.
 * @param dialect - bridge being loaded; its plugin name prefixes diagnostics.
 * @param config - bridge settings.
 * @param parse - dialect parser for the decoded JSON.
 * @param required - whether a config that cannot be loaded rejects instead of disabling the bridge.
 * @returns the config, or undefined after a logged failure.
 * @throws {Error} for an invalid summary cap, or for a load failure when `required`.
 */
export function loadHookConfig(
  ctx: Context, dialect: HookDialect, config: HookBridgeConfig,
  parse: (raw: unknown) => LoadedHookConfig['points'], required: boolean,
): LoadedHookConfig | undefined {
  const {
    configPath, defaultTimeoutMs = DEFAULT_HOOK_TIMEOUT_MS, stderrSummaryMaxChars = DEFAULT_STDERR_SUMMARY_MAX_CHARS,
  } = config
  if (!Number.isInteger(stderrSummaryMaxChars) || stderrSummaryMaxChars < 1) {
    throw new Error(`hooks-${dialect}: stderrSummaryMaxChars must be a positive integer`)
  }
  try {
    const points = parse(JSON.parse(readFileSync(configPath, 'utf8')))
    return { points, limits: { defaultTimeoutMs, stderrSummaryMaxChars } }
  } catch (error: unknown) {
    if (required) throw error
    ctx.logger.warn(`hooks-${dialect}: could not load hook config "${configPath}": ${String(error)} — no hooks registered`)
    return undefined
  }
}

/**
 * Read the prompt text that a UserPromptSubmit hook receives.
 * @param messages - messages entering the step.
 * @param managed - whether a plugin's hooks run; they see only messages typed by the user.
 * @returns the joined text blocks, or undefined when no message applies and the hooks must not run.
 */
export function submittedPrompt(messages: readonly UserMessage[], managed: boolean): string | undefined {
  const prompts = managed ? messages.filter(message => message.source.kind === 'user') : messages
  if (prompts.length === 0) return undefined
  return prompts.flatMap(message => message.content).flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

/** One firing of a hook point. */
export interface HookPointRun {
  /** Bridge that runs the hooks; selects matcher rules and stdin framing. */
  dialect: HookDialect
  /** Hook point being run. */
  point: string
  /** Matcher subject, such as fi's tool ID or the session source; empty for points without one. */
  query: string
  /** Whether a plugin's hooks run; they match and receive the plugin's own tool names. */
  managed: boolean
  /** JSON fields written to each hook's stdin. */
  payload: Record<string, unknown>
  /** Session whose workspace and permission level apply, and which records the runs. */
  session: Session | undefined
  /** Open turn that records the runs; undefined for a point outside a turn, which records nothing. */
  turn: number | undefined
  /** Extra environment for the hook processes. */
  env: Record<string, string> | undefined
  /** Cancellation for the runs. */
  signal: AbortSignal
}

const handlerCounters: Record<HookDialect, number> = { 'claude-code': 0, codex: 0 }

/**
 * Run every matching command hook of one point in config order. Plain stdout from a successful SessionStart
 * or UserPromptSubmit hook becomes context when the hook returns no structured context.
 * @param ctx - bridge scope providing the shell.
 * @param config - loaded hook config.
 * @param run - the firing to run.
 * @param inspect - optional dialect diagnostics for each outcome, before merging.
 * @returns the most restrictive outcome with accumulated context.
 */
export async function runHookPoint(
  ctx: Context, config: LoadedHookConfig, run: HookPointRun, inspect?: (output: HookOutput) => void,
): Promise<MergedHookOutcome> {
  const { dialect, point, query, managed, payload, session, turn, env, signal } = run
  const { defaultTimeoutMs, stderrSummaryMaxChars } = config.limits
  const log = session !== undefined && turn !== undefined ? { session, turn } : undefined
  const isManagedTool = managed && (point === 'PreToolUse' || point === 'PostToolUse')
  const acceptsPlainContext = point === 'SessionStart' || point === 'UserPromptSubmit'
  const outputs: HookOutput[] = []
  for (const { matcher, hooks } of config.points[point] ?? []) {
    const name = isManagedTool
      ? matchHookTool(matcher, query, dialect)
      : matchesMatcher(matcher, query, dialect) ? query : undefined
    if (name === undefined) continue
    for (const hook of hooks) {
      const handlerId = `${dialect}:${point}:${++handlerCounters[dialect]}`
      if (log) {
        appendHookInvoked(log.session, { turn: log.turn, point, dialect, handlerId, ...matcher !== undefined ? { matcher } : {} })
      }
      const { output, durationMs } = await runHook(ctx.shell, hook, {
        payload: isManagedTool ? { ...payload, tool_name: name } : payload,
        // Hooks run in the session workspace, so relative paths address the user's project.
        ...session && { scope: { ctx, session }, ...session.header.cwd !== undefined ? { cwd: session.header.cwd } : {} },
        ...env && { env },
        defaultTimeoutMs,
        signal,
        trailingNewline: dialect === 'claude-code',
        expectedEventName: point,
      }, () => performance.now())
      if (acceptsPlainContext && output.exitCode === 0 && output.additionalContext === undefined
        && output.stdout && !output.stdout.startsWith('{')) {
        output.additionalContext = output.stdout
      }
      inspect?.(output)
      if (output.systemMessage !== undefined) {
        ctx.logger.warn(`hooks-${dialect}: ${point} hook emitted a systemMessage, which is not yet surfaced (ignored)`)
      }
      outputs.push(output)
      if (log) appendHookResult(log.session, { turn: log.turn, point, handlerId, output, stderrSummaryMaxChars, durationMs })
    }
  }
  return mergeHookOutputs(outputs)
}
