/** Review and apply a reverse Git patch from consecutive private turn snapshots. */
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { GitRunner, GitWorkspace } from './git.ts'
import type { WorkspaceRewind } from './types.ts'

/** A complete Git interval from a turn with tool results. */
export interface TurnTrees {
  before: string
  after: string
  head: string
}

/**
 * Read the commit checked out at the end of a turn. An unborn branch has no commit.
 * @param git - bounded Host runner.
 * @param workspace - recorded repository.
 * @param signal - recorder lifetime.
 * @returns the full object id, or the empty string on an unborn branch.
 */
export async function readHead(git: GitRunner, workspace: GitWorkspace, signal: AbortSignal): Promise<string> {
  const result = await git.run(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: workspace.root, signal })
  if (result.exitCode === 1) return ''
  if (result.exitCode !== 0 || result.truncated) throw new Error('Cannot read Git HEAD')
  return result.stdout.trim()
}

/**
 * Preview the exact affected paths or apply a previously reviewed interval.
 * @param git - bounded Host runner.
 * @param workspace - private snapshot store and checkout.
 * @param trees - continuous interval selected by the Host.
 * @param limit - maximum files that may be reviewed together.
 * @param signal - cancellation before applying the patch.
 * @param expected - reviewed snapshot identity, omitted for a read-only preview.
 * @returns the plan, or undefined if the checkout no longer matches.
 */
export async function rewindTrees(
  git: GitRunner, workspace: GitWorkspace, trees: TurnTrees, limit: number, signal: AbortSignal, expected?: string,
): Promise<WorkspaceRewind | undefined> {
  const { before, after, head } = trees
  const token = [before, after, head].join(':')
  if (before === after || (expected !== undefined && expected !== token)) return undefined
  const { root: cwd, env } = workspace
  const run = async (args: string[], stdin?: string) => {
    const result = await git.run(['-c', 'core.fsmonitor=false', ...args], { cwd, env, signal, stdin })
    if (result.exitCode !== 0 || result.truncated || result.stdout.includes('\uFFFD')) {
      throw new Error('Git could not verify the complete workspace change')
    }
    return result.stdout
  }
  if (await realpath(cwd) !== cwd || (await run(['rev-parse', '--absolute-git-dir'])).trim() !== workspace.gitDir
    || await readHead(git, workspace, signal) !== head) return undefined

  const diff = ['diff-tree', '-r', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color']
  const entries = (await run([...diff, '--raw', '--no-abbrev', '-z', after, before])).split('\0')
  const paths: string[] = []
  const present: string[] = []
  const hashes: string[] = []
  for (let i = 0; i < entries.length - 1; i += 2) {
    const fields = /^:(000000|100644|100755) (?:000000|100644|100755) ([a-f0-9]+) [a-f0-9]+ [AMD]$/.exec(entries[i] ?? '')
    const path = entries[i + 1]
    if (!fields || !path || paths.length >= limit || /[\r\n"\\]/.test(path)
      || path.split('/').some(part => !part || part === '..' || part === '.' || part.toLowerCase() === '.git')) return undefined
    const target = join(cwd, path)
    // Refuse symlink parents, directory replacements and missing parent directories.
    if (await realpath(dirname(target)) !== dirname(target)) return undefined
    const file = await lstat(target).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      return undefined
    })
    if (fields[1] === '000000') {
      if (file !== undefined) return undefined
    } else {
      if (!file?.isFile() || (process.platform !== 'win32' && Boolean(file.mode & 0o100) !== (fields[1] === '100755'))) return undefined
      present.push(path)
      hashes.push(fields[2] as string)
    }
    paths.push(path)
  }
  if (!paths.length) return undefined
  // Whole-file equality protects unrelated edits even outside Git's patch context.
  if (present.length > 0) {
    const live = await run(['hash-object', '--no-filters', '--stdin-paths'], present.join('\n') + '\n')
    if (live.trim() !== hashes.join('\n')) return undefined
  }
  const patch = await run([...diff, '--binary', '--full-index', '--src-prefix=a/', '--dst-prefix=b/', after, before])
  const apply = ['apply', '--whitespace=nowarn', '--binary']
  await run([...apply, '--check', '-'], patch)
  if (expected !== undefined) await run([...apply, '-'], patch)
  return { paths, token, head }
}
