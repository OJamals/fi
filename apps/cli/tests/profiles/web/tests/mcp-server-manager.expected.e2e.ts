/** The shipped Web preset manages standalone MCP servers through approved tool calls. */
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'
import { startHttpMcpFixture } from '../../../../../../packages/mcp/mcp-client/tests/http-fixture.ts'

const repo = fileURLToPath(new URL('../../../../../../', import.meta.url))

it('requires approval, persists reviewed changes, and loads enabled tools when a session opens', async (test) => {
  const home = await mkdtemp(join(tmpdir(), 'fi-mcp-manager-'))
  test.onTestFinished(() => rm(home, { recursive: true, force: true }))
  const mcp = await startHttpMcpFixture()
  test.onTestFinished(mcp.close)
  const patch = join(home, 'test.patch.yml')
  await writeFile(patch, JSON.stringify([{ insert: [{
    id: 'mcp-manager-observer',
    name: new URL('./fixtures/mcp-server-manager.mjs', import.meta.url).href,
    config: { url: mcp.url },
  }] }]))
  const launch = resolveExampleLaunch({
    srcBin: join(repo, 'apps/cli/src/bin.ts'),
    sourceImport: 'tsx/esm',
    tsconfigPath: join(repo, 'tsconfig.json'),
    configArgs: ['--profile', 'web', '--patch', patch, '--port', '0', '--no-open'],
    env: { DSH_HOME: home, DSH_AGENTS_HOME: join(home, 'agents'),
      DSH_TELEMETRY_DISABLED: '1', DEEPSEEK_API_KEY: 'keyless-no-model-calls' },
  })
  const child = spawn(launch.command, launch.args, { cwd: home,
    env: { ...process.env, ...launch.env },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let output = ''
  const closed = new Promise<void>((resolve, reject) => {
    child.once('close', () => { resolve() })
    child.once('error', reject)
  })
  test.onTestFinished(async () => { if (child.exitCode === null) child.kill('SIGTERM'); await closed })
  for (const stream of [child.stdout, child.stderr]) stream!.on('data', (part) => { output = (output + String(part)).slice(-30_000) })
  await expect.poll(() => {
    if (child.exitCode !== null) throw new Error(output)
    return output.includes('fi-cli web: http://')
  }, { timeout: 60_000 }).toBe(true)
  const report = await new Promise<{ result: object; error?: string }>((resolve, reject) => {
    child.once('message', resolve)
    child.once('close', () => { reject(new Error(output)) })
    child.send('exercise')
  })
  if (report.error !== undefined) throw new Error(report.error)
  expect(report.result).toMatchObject({
    empty: { revision: 0, servers: [] },
    afterDenied: { revision: 0, servers: [] },
    saved: { revision: 1, activation: 'new-session-required', servers: [{ serverName: 'demo', transport: 'streamable-http', enabled: false }] },
    denied: true,
    stale: true,
    oldHasLoader: false,
    afterRemove: { revision: 3, servers: [] },
    removedHasLoader: false,
    approvals: ['rejected', 'allowed-once', 'allowed-once', 'allowed-once'],
  })
  expect(JSON.stringify(report.result)).not.toContain(mcp.url)
  expect(mcp.calls).toEqual(['ping'])
  expect(JSON.parse(await readFile(join(home, 'plugin-compat.json'), 'utf8'))).toMatchObject({ revision: 3, servers: [] })
})
