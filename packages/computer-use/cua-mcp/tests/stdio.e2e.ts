/** Load the shipped profile through fi-cli with a synthetic desktop and no user data or native permissions. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveExampleLaunch } from '@deepseek-ai/dsh-loader-smoke'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { expect, it } from 'vitest'

it('launches the standalone MCP profile and requires a separate decision after reset', async () => {
  const root = resolve(import.meta.dirname, '../../../..')
  const home = await mkdtemp(join(tmpdir(), 'fi-cua-mcp-'))
  const client = new Client({ name: 'desktop-test', version: '1' }, { capabilities: { elicitation: { form: {} } } })
  let questions = 0
  client.setRequestHandler('elicitation/create', async () => {
    questions++
    return questions === 1 ? { action: 'decline' } : { action: 'accept', content: { decision: 'Allow for this session' } }
  })
  try {
    const patch = join(home, 'fixture.yml')
    const fixture = pathToFileURL(join(import.meta.dirname, 'fixture.mjs')).href
    await writeFile(patch, '- id: cua\n  disabled: true\n- insert:\n    - id: fixture\n      name: ' + fixture + '\n')
    const launch = resolveExampleLaunch({
      srcBin: join(root, 'apps/cli/src/bin.ts'), tsconfigPath: join(root, 'tsconfig.json'), sourceImport: 'tsx/esm',
      configArgs: ['--profile', 'cua-mcp', '--patch', patch],
    })
    const env = { HOME: home, FI_HOME: home, DSH_HOME: home,
      ...launch.env.TSX_TSCONFIG_PATH ? { TSX_TSCONFIG_PATH: launch.env.TSX_TSCONFIG_PATH } : {} }
    await client.connect(new StdioClientTransport({ command: launch.command, args: launch.args, env, cwd: home }))
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['cua_get_api_reference', 'cua_execute', 'cua_reset'])
    const execute = (method: string) => client.callTool({ name: 'cua_execute', arguments: { method } })
    expect((await execute('getApp')).isError).toBe(true)
    expect((await execute('getApp')).isError).toBeFalsy()
    expect((await execute('listWindows')).content).toEqual([{ type: 'text', text: 'Fixture window' }])
    expect((await client.callTool({ name: 'cua_reset' })).isError).toBeFalsy()
    expect((await execute('listWindows')).isError).toBe(true)
    expect((await execute('getApp')).isError).toBeFalsy()
    expect(questions).toBe(3)
  } finally {
    await client.close()
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)
