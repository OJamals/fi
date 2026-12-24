/** Agent-facing management of standalone MCP servers in the Host registry. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from './index.ts'
import type { IntegrationSettings, ServerChange } from './types.ts'
import { updateServers } from './servers.ts'

const toolName = 'mcp_server_manager'

/** Services required for registry access and per-change approval. */
export const inject = ['tools', 'pluginCompat', 'approval']

function overview({ revision, servers }: IntegrationSettings) {
  return {
    revision,
    servers: servers.filter(row => row.plugin === undefined).map(({ server, enabled }) => ({
      serverName: server.serverName, transport: server.transport, enabled,
    })),
  }
}

/** Register standalone MCP management in the current agent's tool scope.
 * @param ctx Agent-scoped registration context.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: toolName,
    description: 'List, add, enable, disable, or remove standalone MCP servers. List first for the revision required by every change. Adding saves a disabled server. Each change requires user approval and applies when a session is opened. Enabling can start a local executable or connect to a remote service for other sessions. Use Settings → MCP servers for credentials, OAuth, and connection tests. Keep secrets out of tool arguments.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'add_http', 'add_stdio', 'enable', 'disable', 'remove'], description: 'Management operation.' },
      revision: { type: 'number', description: 'Registry revision from the latest list or change response.' },
      serverName: { type: 'string', description: 'Server name for changes. Use 1–32 letters, digits, hyphens or underscores.' },
      url: { type: 'string', description: 'For add_http, the Streamable HTTP endpoint without credentials, query or fragment.' },
      command: { type: 'string', description: 'For add_stdio, the executable to launch.' },
      args: { type: 'array', items: { type: 'string' }, description: 'For add_stdio, arguments passed directly to the executable.' },
      cwd: { type: 'string', description: 'For add_stdio, optional absolute working directory.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          revision: { type: 'number', required: true },
          servers: { type: 'array', required: true, items: {
            type: 'object', additionalProperties: false,
            properties: {
              serverName: { type: 'string', required: true },
              transport: { type: 'string', required: true, enum: ['stdio', 'streamable-http'] },
              enabled: { type: 'boolean', required: true },
            },
          } },
          activation: { type: 'string', enum: ['new-session-required'] },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const current = await ctx.pluginCompat.integrations({ action: 'list' })
      if (args.action === 'list') return overview(current)
      const { serverName, revision } = args
      if (serverName === undefined || !/^[A-Za-z0-9_-]{1,32}$/.test(serverName)) throw new Error('Invalid MCP server name.')
      if (revision !== current.revision) throw new Error('MCP settings changed. List servers and retry with the current revision.')
      const existing = current.servers.find(row => row.server.serverName === serverName)
      const adding = args.action === 'add_http' || args.action === 'add_stdio'
      let change: ServerChange
      let reason: string
      if (adding) {
        if (existing) throw new Error('An MCP server already uses this name.')
        const { Config } = await import('@deepseek-ai/dsh-mcp-client')
        const server = args.action === 'add_http'
          ? Config({ serverName, transport: 'streamable-http', url: args.url ?? '' })
          : Config({ serverName, transport: 'stdio', command: args.command ?? '', args: args.args ?? [], cwd: args.cwd ?? '' })
        const { toolCallTimeoutMs } = server
        const target = server.transport === 'stdio'
          ? { transport: server.transport, command: server.command, args: server.args, cwd: server.cwd }
          : { transport: server.transport, url: server.url }
        change = { action: 'save', replace: false, server: { ...target, serverName, toolCallTimeoutMs, toolLoading: 'on-demand' } }
        updateServers([], change)
        reason = `Save disabled MCP server ${serverName} with settings ${JSON.stringify(target)}.`
      } else {
        if (!existing || existing.plugin) throw new Error('Unknown standalone MCP server.')
        change = args.action === 'remove' ? { action: 'delete', serverName }
          : { action: 'toggle', serverName, enabled: args.action === 'enable' }
        reason = args.action === 'enable'
          ? `Enable MCP server ${serverName} for sessions opened after approval. fi may start its executable or connect to its configured endpoint.`
          : `${args.action === 'disable' ? 'Disable' : 'Remove'} MCP server ${serverName} for sessions opened after approval.`
      }
      if (!exec.agent) throw new Error('MCP changes require a session that can ask for approval.')
      exec.signal.throwIfAborted()
      const outcome = await ctx.approval.request({ agent: exec.agent, callId: exec.callId, toolName, reason, signal: exec.signal })
      if (outcome !== 'allowed-once') throw new Error(`MCP change approval was ${outcome}.`)
      exec.signal.throwIfAborted()
      const committed = await ctx.pluginCompat.integrations({ action: 'server', revision, change })
      return { ...overview(committed), activation: 'new-session-required' as const }
    },
    presentCall: args => ({
      card: 'generic', title: 'Manage MCP servers', kind: args.action === 'list' ? 'read' : 'other', rawInput: args,
    }),
  }))
}
