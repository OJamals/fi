/** fi-cli frontend serving one Computer Use MCP connection over stdio. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-app-boot'
import { exitOnStdinEnd, internals, parseCmdline } from '@deepseek-ai/dsh-cmdline'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { Command } from 'commander'
import { createServer } from './server.ts'

/** Cordis registration name. */
export const name = 'cua-mcp'
/** The launcher owns the process and the profile supplies the Agent services. */
export const inject = ['cmdlineArgs', 'appReady', 'appExit', 'profileContext', 'agents', 'agentLoop', 'tools',
  'systemPrompt', 'userQuestions', 'attachments']

/**
 * Serve one client after launcher readiness and drain pending operations on stdin EOF or disposal.
 * @param ctx - The fi-cli profile's Cordis context.
 */
export function apply(ctx: Context): void {
  const appReady = ctx.get('appReady')
  const appExit = ctx.get('appExit')
  const profileContext = ctx.get('profileContext')
  if (!appReady || !appExit || !profileContext) throw new Error('Computer Use MCP requires fi-cli')
  const program = new Command('fi-cli --profile ' + profileContext.name)
    .description('Serve Computer Use over stdio. Application access requires an MCP client with form elicitation.')
  let accepted: true | undefined
  program.action(() => { accepted = true })
  parseCmdline(ctx, program)
  if (accepted === undefined) return
  exitOnStdinEnd(ctx, 'cua-mcp: stdin')
  ctx.effect(() => {
    const lifetime = new AbortController()
    let connection: Awaited<ReturnType<typeof createServer>> | undefined
    let opening: Promise<void> | undefined
    const unsubscribe = appReady.onReady(() => {
      opening = createServer(ctx, lifetime.signal).then(async (created) => {
        connection = created
        lifetime.signal.throwIfAborted()
        await created.server.connect(new StdioServerTransport())
      }).catch((error: unknown) => {
        if (lifetime.signal.aborted) return
        internals.stderr.write('fi-cli: MCP startup failed. ' + String(error) + '\n')
        appExit(1)
      })
    })
    return async () => {
      unsubscribe()
      lifetime.abort()
      await opening
      await connection?.dispose()
    }
  }, 'cua-mcp: connection')
}
