/** Configuration resolution for deterministic tool-result pruning. */

import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import type { ResolvedConfig, ToolResultPruneConfig } from './types.ts'

/** Fixed marker substituted for every removed middle span. */
export const PRUNE_MARKER = '\n\n[... tool result middle pruned ...]\n\n'

/** Low-friction defaults for coding-agent tool output. */
export const DEFAULTS: ResolvedConfig = deepFreeze({
  thresholdChars: 8192,
  headChars: 4096,
  tailChars: 1024,
})

const CONFIG_KEYS: ReadonlySet<string> = new Set([
  'thresholdChars',
  'headChars',
  'tailChars',
])

function isSurrogatePairAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  if (code < 0xD800 || code > 0xDBFF || index + 1 >= text.length) return false
  const next = text.charCodeAt(index + 1)
  return next >= 0xDC00 && next <= 0xDFFF
}

/**
 * Count Unicode code points without splitting surrogate pairs.
 * @param text - text to measure.
 * @returns the Unicode code-point count.
 */
export function codePointLength(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i += isSurrogatePairAt(text, i) ? 2 : 1) {
    count += 1
  }
  return count
}

/**
 * Measure a text block in Unicode code points and resolve UTF-16 slice offsets
 * for its retained head (`[0, headEnd)`) and tail (`[tailStart, end)`).
 * @param text - text block to scan.
 * @param headEnd - code-point end index of the retained head (may be negative or past end).
 * @param tailStart - code-point start index of the retained tail (may be negative or past end).
 * @returns code-point length and UTF-16 cut indices for `.slice()`.
 */
export function scanTextBlock(
  text: string,
  headEnd: number,
  tailStart: number,
): { length: number; utf16HeadEnd: number; utf16TailStart: number } {
  let length = 0
  let utf16HeadEnd = headEnd <= 0 ? 0 : text.length
  let utf16TailStart = tailStart <= 0 ? 0 : text.length
  for (let i = 0; i < text.length; i += isSurrogatePairAt(text, i) ? 2 : 1) {
    if (length === headEnd) utf16HeadEnd = i
    if (length === tailStart) utf16TailStart = i
    length += 1
  }
  return { length, utf16HeadEnd, utf16TailStart }
}

/**
 * Resolve and validate pruning budgets.
 * @param config - raw plugin configuration.
 * @returns a detached deeply immutable configuration.
 */
export function resolveConfig(config: ToolResultPruneConfig = {}): ResolvedConfig {
  for (const key of Object.keys(config)) {
    if (!CONFIG_KEYS.has(key)) {
      throw new Error(
        `ToolResultPruneConfig: unknown key "${key}" `
        + '(allowed: thresholdChars, headChars, tailChars)',
      )
    }
  }

  const resolved: ResolvedConfig = {
    thresholdChars: config.thresholdChars ?? DEFAULTS.thresholdChars,
    headChars: config.headChars ?? DEFAULTS.headChars,
    tailChars: config.tailChars ?? DEFAULTS.tailChars,
  }
  assertPositiveInteger('thresholdChars', resolved.thresholdChars)
  assertNonNegativeInteger('headChars', resolved.headChars)
  assertNonNegativeInteger('tailChars', resolved.tailChars)

  const emittedChars = resolved.headChars
    + codePointLength(PRUNE_MARKER)
    + resolved.tailChars
  if (emittedChars > resolved.thresholdChars) {
    throw new Error(
      `ToolResultPruneConfig: headChars + marker + tailChars (${emittedChars}) `
      + `must be at most thresholdChars (${resolved.thresholdChars})`,
    )
  }
  return deepFreeze(structuredClone(resolved))
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`ToolResultPruneConfig: ${name} (${value}) must be a positive integer`)
  }
}

function assertNonNegativeInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`ToolResultPruneConfig: ${name} (${value}) must be a non-negative integer`)
  }
}
