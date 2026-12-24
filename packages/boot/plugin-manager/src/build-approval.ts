/** Approve pnpm's pending dependency scripts in the current profile's workspace settings. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isAlias, isMap, isNode, isScalar, parseDocument, visit } from 'yaml'
import { ManagementFailure } from './failure.ts'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

const undecided = 'set this to true or false'

async function readPolicy(dir: string) {
  let text: string
  try { text = await readFile(join(dir, 'pnpm-workspace.yaml'), 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    text = '{}\n'
  }
  const document = parseDocument(text)
  if (document.errors[0] !== undefined) throw document.errors[0]
  if (!isMap(document.contents)) throw new Error('pnpm-workspace.yaml must be a YAML mapping')
  const builds = document.get('allowBuilds')
  if (builds !== undefined && !isMap(builds)) throw new Error('allowBuilds must be a YAML mapping')
  visit(builds ?? null, (_key, node) => {
    if (isAlias(node) || (isNode(node) && 'anchor' in node && node.anchor)) {
      throw new Error('allowBuilds must not contain YAML anchors or aliases')
    }
  })
  const pending = isMap(builds) ? builds.items.flatMap(({ key, value }) =>
    isScalar(key) && typeof key.value === 'string' && !/[*?]/.test(key.value)
      && isScalar(value) && value.value === undecided ? [key.value] : []) : []
  return { document, pending }
}

/** Non-interactive pnpm reports blocked scripts without writing its usual placeholders.
 * @param dir Current profile directory, under the caller's manifest lock.
 * @param output Captured output from a blocked build, or empty when only reading existing entries.
 * @returns Exact package selectors awaiting a decision, including earlier attempts.
 */
export async function recordPendingBuilds(dir: string, output = ''): Promise<string[]> {
  const { document, pending } = await readPolicy(dir)
  const report = /^\[ERR_PNPM_IGNORED_BUILDS\] Ignored build scripts: (.+)$/m.exec(output)?.[1]
  if (report === undefined) return pending
  const original = pending.length
  for (const selector of report.split(', ')) {
    // Only persist exact registry versions and file selectors. Remote URLs can contain credentials.
    const name = /^((?:@[\w.-]+\/)?[\w.-]+)@(?:\d+\.\d+\.\d+[\w.+-]*|file:[^*?]+)$/.exec(selector)?.[1]
    if (!name || document.hasIn(['allowBuilds', name]) || document.hasIn(['allowBuilds', selector])) continue
    document.setIn(['allowBuilds', selector], undecided)
    pending.push(selector)
  }
  if (pending.length > original) await writeFileAtomic(join(dir, 'pnpm-workspace.yaml'), String(document), { mode: 0o600 })
  return pending
}

/** Persist approval without running scripts; the caller holds the profile manifest lock.
 * @param dir Current profile directory.
 * @param names Explicit package names from the pending build list.
 * @throws If a name is no longer pending or allowBuilds contains YAML anchors or aliases; no approvals are written.
 */
export async function approveBuilds(dir: string, names: readonly string[]): Promise<void> {
  const { document, pending } = await readPolicy(dir)
  if (names.some(name => !pending.includes(name))) throw new ManagementFailure('stale-approval')
  if (names.length === 0) return
  for (const name of names) document.setIn(['allowBuilds', name], true)
  await writeFileAtomic(join(dir, 'pnpm-workspace.yaml'), String(document), { mode: 0o600 })
}
