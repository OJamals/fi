/** Real SDK recovery after a Streamable HTTP server stops accepting the session it issued. */

import { expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as McpClient from '../src/index.ts'
import { startHttpMcpFixture } from './http-fixture.ts'

it('sends the call that meets an expired session again after reconnecting', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const fixture = await startHttpMcpFixture({ sessions: true })
  onTestFinished(fixture.close)
  await ctx.plugin(McpClient, McpClient.Config({
    transport: 'streamable-http', serverName: 'demo', url: fixture.url,
    failOnStartupError: true, reconnect: { initialDelayMs: 5, maxDelayMs: 40, maxAttempts: 5 },
  }))
  const ping = (id: string) => ctx.tools.execute({
    name: 'mcp__demo__ping', arguments: {}, callId: ToolCallId(id), signal: new AbortController().signal,
  })
  expect(await ping('before')).toMatchObject({ isError: false })

  fixture.expireSessions()
  // The server refuses the request before the tool runs, so the tool runs once for this call.
  expect(await ping('expired')).toMatchObject({ isError: false })
  expect(fixture.calls).toEqual(['ping', 'ping'])

  expect(await ping('after')).toMatchObject({ isError: false })
  fixture.failAfterCall()
  expect(await ping('ambiguous')).toMatchObject({ isError: true })
  expect(fixture.calls).toHaveLength(4)
})

it('lets the caller cancel during recovery without cancelling the shared connection', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const connecting: PromiseWithResolvers<void> = Promise.withResolvers()
  const resume: PromiseWithResolvers<void> = Promise.withResolvers()
  let attempts = 0
  const fixture = await startHttpMcpFixture({
    sessions: true,
    async onInitialize() {
      if (++attempts === 2) {
        connecting.resolve()
        await resume.promise
      }
    },
  })
  onTestFinished(fixture.close)
  await ctx.plugin(McpClient, McpClient.Config({
    transport: 'streamable-http', serverName: 'demo', url: fixture.url, failOnStartupError: true,
  }))
  const initial = ctx.tools.get('mcp__demo__ping')
  const controller = new AbortController()
  fixture.expireSessions()
  const pending = ctx.tools.execute({
    name: 'mcp__demo__ping', arguments: {}, callId: ToolCallId('cancelled'), signal: controller.signal,
  })
  try {
    await connecting.promise
    controller.abort()
    expect(await pending).toMatchObject({ isError: true })
    expect(fixture.calls).toEqual([])
  } finally {
    resume.resolve()
  }
  await expect.poll(() => ctx.tools.get('mcp__demo__ping')).not.toBe(initial)
  expect(await ctx.tools.execute({
    name: 'mcp__demo__ping', arguments: {}, callId: ToolCallId('next'), signal: new AbortController().signal,
  })).toMatchObject({ isError: false })
  expect(fixture.calls).toEqual(['ping'])
  expect(attempts).toBe(2)
})
