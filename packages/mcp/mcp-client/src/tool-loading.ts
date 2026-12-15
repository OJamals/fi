/**
 * On-demand tool loading for one MCP server: the server's tools stay out of the
 * tool registry, a system prompt section lists them, and the server's loader
 * tool registers the selected ones in the calling agent's own scope.
 *
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { truncateWithoutSplittingSurrogatePair } from '@deepseek-ai/dsh-output-retention'
import { createScope, type Scope, type ScopeKey } from '@deepseek-ai/dsh-scope'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { publicToolName } from './tools.ts'

/** Raw name of the loader tool inside the server's `mcp__<serverName>__` namespace. */
export const LOADER_RAW_NAME = 'load_tools'

/** One agent's loaded tools from this server. */
interface AgentLoads {
  readonly scope: Scope
  /** Raw names survive a reconnect. Each disposer belongs to the current generation only. */
  readonly registered: Map<string, (() => void) | undefined>
}

/**
 * Owns one on-demand server's loader tool, its prompt catalog, and each agent's
 * loaded tools. A published generation registers the loader and re-registers
 * every agent's loaded tools that the generation still offers.
 */
export class McpToolLoader {
  /** Model-facing name of this server's loader tool. */
  readonly name: string
  private readonly tool: ToolDefinition
  /** The published generation's tools by raw name; empty while none is published. */
  private offered: ReadonlyMap<string, ToolDefinition> = new Map()
  private catalogText = ''
  private readonly loads = new Map<Agent, AgentLoads>()

  /**
   * Define the loader and release each agent's loaded tools with the agent.
   * @param ctx - the server plugin's context; it owns the loader and the agents' scopes.
   * @param serverName - the server's tool namespace.
   * @param descriptionMaxLength - maximum characters of each tool's catalog summary.
   */
  constructor(private readonly ctx: Context, private readonly serverName: string, private readonly descriptionMaxLength: number) {
    this.name = publicToolName(serverName, LOADER_RAW_NAME)
    this.tool = defineTool({
      name: this.name,
      description: `Add tools from MCP server ${serverName} to your tool list. The system prompt lists them under "On-demand tools from MCP server ${serverName}".`,
      parameters: {
        tools: { type: 'array', required: true, items: { type: 'string' }, description: 'Tool names exactly as that list shows them.' },
      },
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      execute: (args, exec) => Promise.resolve(this.load(args.tools, exec.agent)),
    })
    ctx.on('agent/disposed', ({ agent }) => {
      const loads = this.loads.get(agent)
      this.loads.delete(agent)
      // Cordis contains disposal failures, and this plugin's unload awaits a disposal still in flight.
      void loads?.scope.dispose()
    })
  }

  /**
   * Publish one generation: register the loader, then re-register each agent's loaded tools the generation still offers.
   * @param tools - the generation's tool definitions by raw name, without a tool named like the loader.
   * @returns the withdrawal, which unregisters the loader and the loaded tools while keeping the loaded names for the next generation.
   * @throws when the loader name is already registered; nothing is published then.
   */
  publish(tools: ReadonlyMap<string, ToolDefinition>): () => void {
    const unregister = this.ctx.tools.register(this.tool)
    this.offered = tools
    this.catalogText = this.describeCatalog()
    for (const loads of this.loads.values()) {
      for (const name of loads.registered.keys()) {
        const definition = tools.get(name)
        if (definition === undefined) loads.registered.delete(name)
        else this.register(loads, name, definition)
      }
    }
    return () => {
      unregister()
      this.offered = new Map()
      this.catalogText = ''
      for (const loads of this.loads.values()) {
        for (const [name, dispose] of loads.registered) {
          dispose?.()
          loads.registered.set(name, undefined)
        }
      }
    }
  }

  /**
   * Render the system prompt catalog for one assembly.
   * @param scope - the assembling agent, or undefined for the global view.
   * @returns the catalog, or an empty string when no generation is published or the scope cannot see the loader.
   */
  catalog(scope: ScopeKey | undefined): string {
    if (this.offered.size === 0 || this.ctx.tools.get(this.name, scope) !== this.tool) return ''
    return this.catalogText
  }

  private describeCatalog(): string {
    const tools = [...this.offered].sort(([a], [b]) => a < b ? -1 : 1).map(([name, definition]) => {
      const summary = this.summary(definition.description)
      return summary === '' ? `- ${name}` : `- ${name}: ${summary}`
    })
    return [
      `### On-demand tools from MCP server ${this.serverName}`,
      `These tools are not in your tool list. Before calling one, load it with ${this.name}.`,
      tools.join('\n'),
    ].join('\n\n')
  }

  /** First description line with whitespace collapsed, capped at the configured length. */
  private summary(description: string): string {
    const [first = ''] = description.trim().split('\n', 1)
    const line = first.replaceAll(/\s+/g, ' ').trim()
    if (line.length <= this.descriptionMaxLength) return line
    return truncateWithoutSplittingSurrogatePair(line, this.descriptionMaxLength - 3) + '...'
  }

  /** Validate every requested name before registering any in the agent's own scope. */
  private load(requested: readonly string[], agent: Agent | undefined): string {
    if (agent === undefined) throw new Error(`${this.name} requires an agent`)
    if (requested.length === 0) throw new Error(`${this.name} requires at least one tool name`)
    const unknown = requested.filter(name => !this.offered.has(name))
    if (unknown.length > 0) {
      throw new Error(`MCP server ${this.serverName} does not offer ${unknown.map(name => `"${name}"`).join(', ')}; use names from its on-demand tool list`)
    }
    let loads = this.loads.get(agent)
    if (loads === undefined) {
      loads = { scope: createScope(this.ctx, agent), registered: new Map() }
      this.loads.set(agent, loads)
    }
    const loaded: string[] = []
    const present: string[] = []
    const additions = new Map<string, () => void>()
    try {
      for (const name of new Set(requested)) {
        // oxlint-disable-next-line typescript/no-non-null-assertion -- every requested name is offered
        const definition = this.offered.get(name)!
        if (loads.registered.has(name)) {
          present.push(definition.name)
          continue
        }
        additions.set(name, loads.scope.ctx.tools.register(definition))
        loaded.push(definition.name)
      }
    } catch (error) {
      for (const dispose of additions.values()) dispose()
      throw error
    }
    for (const [name, dispose] of additions) loads.registered.set(name, dispose)
    return [
      ...loaded.length > 0 ? [`Loaded: ${loaded.join(', ')}.`] : [],
      ...present.length > 0 ? [`Already loaded: ${present.join(', ')}.`] : [],
    ].join('\n')
  }

  /** Register one loaded tool for one agent; a failure drops only that tool for that agent. */
  private register(loads: AgentLoads, name: string, definition: ToolDefinition): void {
    try {
      loads.registered.set(name, loads.scope.ctx.tools.register(definition))
    } catch (error) {
      loads.registered.delete(name)
      this.ctx.logger.error(`mcp-client(${this.serverName}): could not restore loaded tool "${name}" for an agent: ${String(error)}`)
    }
  }
}
