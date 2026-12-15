/** Real scoped MCP clients and the global registry share the Host's connection inventory. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as mcp from '@deepseek-ai/dsh-mcp-client'
import { expect, it } from 'vitest'
import { PluginCompatService } from '../src/index.ts'

it('tracks profile and session tools and excludes sessions still using an edited server', async () => {
  const home = await mkdtemp(join(tmpdir(), 'fi-mcp-status-'))
  const ctx = new Context()
  try {
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(PluginCompatService, { home })
    const service = ctx.pluginCompat
    const server = {
      serverName: 'fixture', transport: 'stdio', command: process.execPath, cwd: '',
      args: ['--import', import.meta.resolve('tsx/esm'), fileURLToPath(new URL('../../../mcp/mcp-client/tests/fixture-server.ts', import.meta.url))],
      toolLoading: 'on-demand', toolCallTimeoutMs: 10_000,
    } as const
    const save = { action: 'save', server, replace: false, values: { TOKEN: 'private-value' } } as const
    const enable = { action: 'toggle', serverName: 'fixture', enabled: true } as const
    await service.integrations({ action: 'server', revision: 0, change: save })
    await service.integrations({ action: 'server', revision: 1, change: enable })
    const lifetime = new AbortController()
    const observer = service.watchMcp(2, lifetime.signal)[Symbol.asyncIterator]()
    expect((await observer.next()).value).toEqual([])
    const profile = ctx.plugin(mcp, mcp.Config({ ...server, serverName: 'profile', args: [...server.args], toolLoading: 'eager' }))
    await profile.await()
    const tools = ['add', 'admin.reset', 'crash', 'fail', 'greet', 'image']
    const row = { profile: true, serverName: 'profile', transport: 'stdio', toolLoading: 'eager', state: 'connected', tools }
    expect((await observer.next()).value).toEqual([row])
    const session = await ctx.agents.create({ sessionId: SessionId('after') })
    expect((await observer.next()).value).toEqual([row, {
      profile: false, serverName: 'fixture', transport: 'stdio', toolLoading: 'on-demand', state: 'connected', tools,
    }])
    await profile.dispose()
    expect((await observer.next()).value).toHaveLength(1)
    const updated = { ...save, replace: true, values: { TOKEN: 'other-value' } }
    await service.integrations({ action: 'server', revision: 2, change: updated })
    expect((await observer.next()).done).toBe(true)
    await service.integrations({ action: 'server', revision: 3, change: enable })
    await expect(service.watchMcp(2, lifetime.signal)[Symbol.asyncIterator]().next()).rejects.toThrow('revision conflict')
    const fresh = service.watchMcp(4, lifetime.signal)[Symbol.asyncIterator]()
    expect((await fresh.next()).value).toEqual([])
    lifetime.abort()
    expect((await fresh.next()).done).toBe(true)
    await session.dispose()
  } finally {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
}, 15_000)
