/** Match actionable macOS accessibility records without parsing the formatted tree or retaining snapshots. */
import { z } from 'zod'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { StateResult } from './protocol.ts'

/** A name narrows visible labels. A role disambiguates controls such as a row and its containing group. */
export const ControlSearch = z.object({ name: z.string().trim().min(1), role: z.string().trim().min(1).optional() }).strict()
/** Validated filter for one fresh accessibility read. */
export type ControlSearch = z.output<typeof ControlSearch>

const control = z.object({
  elementId: z.string().min(1), role: z.string().min(1), enabled: z.boolean().nullish(),
  title: z.string().nullish(), description: z.string().nullish(),
})
const records = z.object({ elements: z.array(control) })

/**
 * Return a reusable action target only for one exact match in a complete window. Substrings are discovery hints.
 * @param result Raw native response with the current action records.
 * @param state Verified application, window and snapshot for those records.
 * @param search Literal name and optional role requested by the caller.
 * @param limit Maximum number of matching records to return.
 * @returns Compact matches with the current snapshot and any unique exact target.
 */
export function findControls(result: JsonValue, state: z.output<typeof StateResult>, search: ControlSearch, limit: number): JsonValue {
  const { appHandle, windowId, snapshotId, truncated, hasUnreadableElements } = state
  const wanted = search.name.toLowerCase()
  const exact = [], partial = []
  for (const item of records.parse(result).elements) {
    if (item.enabled === false || (search.role && item.role !== search.role)) continue
    const name = item.title?.trim() || item.description?.trim()
    if (!name) continue
    const normalized = name.toLowerCase()
    if (!normalized.includes(wanted)) continue
    const match = { elementId: item.elementId, role: item.role, name }
    if (normalized === wanted) exact.push(match)
    else partial.push(match)
  }
  const matches = exact.length ? exact : partial
  const complete = !truncated && !hasUnreadableElements
  const [first] = exact
  const target = complete && windowId && first && exact.length === 1
    ? { appHandle, windowId, snapshotId, elementId: first.elementId } : null
  return { appHandle, windowId, snapshotId, complete, target, count: matches.length, matches: matches.slice(0, limit) }
}
