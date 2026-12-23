/** MCP projection of a single Agent's native Computer Use registration. */
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-attachment'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition, ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-questions'
import { McpServer, specTypeSchemas, type CallToolResult, type Tool } from '@modelcontextprotocol/server'

const reference: Tool = {
  name: 'cua_get_api_reference',
  description: 'Read fi’s available app and window operations and their parameters before using cua_execute.',
  inputSchema: { type: 'object', additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
}
const reset: Tool = {
  name: 'cua_reset',
  description: 'Cancel pending operations, release the connection’s handles and start a new session with fresh consent.',
  inputSchema: { type: 'object', additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
}
const execute = 'cua_execute'
const unavailable = 'Computer Use requires an enabled fi native provider on macOS or Windows.'
const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] })
const failure = (message: string): CallToolResult => ({ ...text(message), isError: true })

function operation(tool: ToolDefinition): Tool {
  const projected = specTypeSchemas.Tool['~standard'].validate({
    name: execute, description: tool.description, inputSchema: tool.parameters,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  })
  if (projected.issues) throw new Error('The native Computer Use tool has an incompatible MCP schema')
  return projected.value
}

async function render(ctx: Context, result: ToolExecutionResult, signal: AbortSignal): Promise<CallToolResult> {
  const content: CallToolResult['content'] = []
  const deferred = result.additionalContexts?.flatMap(message => message.content) ?? []
  for (const block of [...result.content, ...deferred]) {
    if (block.type === 'text') content.push({ type: 'text', text: block.text })
    else if (block.type === 'image') {
      const image = await ctx.attachments.readImage(block.attachment, signal)
      content.push({ type: 'image', mimeType: image.ref.mediaType, data: Buffer.from(image.data).toString('base64') })
    } else content.push({ type: 'text', text: '[' + block.type + ' omitted]' })
  }
  return result.isError ? { isError: true, content } : { content }
}

/**
 * Create one isolated Agent and MCP connection. Reset interrupts active and queued calls before replacing the Agent.
 * @param ctx - Profile context with the native tool registry and its Agent factory.
 * @param signal - Cancels startup and every queued or active request on shutdown.
 * @returns The server and an asynchronous disposer that drains native work and releases the Agent.
 */
export async function createServer(ctx: Context, signal: AbortSignal): Promise<{ server: Pick<McpServer, 'connect'>; dispose(): Promise<void> }> {
  const manifest = createRequire(import.meta.url)('../package.json') as { version: string }
  const { server } = new McpServer({ name: 'fi-cua', version: manifest.version }, {
    capabilities: { tools: { listChanged: false } },
    instructions: 'Start with cua_get_api_reference. Use cua_execute for one operation. Respect denials and verify actions.',
  })
  const open = () => ctx.agents.create({
    sessionId: SessionId('cua-mcp-' + randomUUID()), signal,
    setup(scope) { scope.tools.restrict({ allow: ctx.tools.get('cua') ? ['cua'] : [] }) },
  })
  let handle: AgentHandle | undefined = await open()
  const stopAnswering = ctx.on('user-questions/request', async (request, next) => {
    if (!handle || request.agent !== handle.agent) return next()
    const [question] = request.questions
    if (request.questions.length !== 1 || !question || !['cua-app-access', 'cua-system-input'].includes(question.id)) return next()
    const choices = question.options?.map(option => option.label).filter(label => label === 'Allow for this session' || label === 'Deny')
    if (!choices?.includes('Deny') || !choices.includes('Allow for this session')) throw new Error('Unsupported Computer Use consent form')
    // The SDK's form elicitation is a server-to-client request on initialized stdio connections.
    // oxlint-disable-next-line typescript/no-deprecated -- 2025-era MCP clients declare this capability during initialize.
    if (!server.getClientCapabilities()?.elicitation) throw new Error('This client cannot request consent. Enable MCP form elicitation.')
    const detail = question.id === 'cua-system-input' ? question.detail : question.detail?.split('\n').slice(0, -1).join('\n')
    const message = [question.question, detail,
      'Approval expires at reset or disconnect.'].filter(Boolean).join('\n')
    // oxlint-disable-next-line typescript/no-deprecated -- Push elicitation is available on the initialized MCP transport.
    const reply = await server.elicitInput({
      mode: 'form', message, requestedSchema: {
        type: 'object', properties: { decision: { type: 'string', title: 'Decision', enum: choices } }, required: ['decision'],
      },
    }, request.signal ? { signal: request.signal } : {})
    request.signal?.throwIfAborted()
    const accepted = reply.action === 'accept' && reply.content?.decision === 'Allow for this session'
    return { answers: [{ id: question.id, selected: [accepted ? 'Allow for this session' : 'Deny'] }] }
  })

  let queue = Promise.resolve()
  let generation = new AbortController()
  const enqueue = (task: () => Promise<CallToolResult>) => {
    const result = queue.then(task).catch((error: unknown) => failure(error instanceof Error ? error.message : 'Computer Use failed'))
    queue = result.then(() => undefined)
    return result
  }
  server.setRequestHandler('tools/list', () => {
    const tool = handle && ctx.tools.get('cua', handle.agent)
    return { tools: [reference, ...tool ? [operation(tool)] : [], reset] }
  })
  server.setRequestHandler('tools/call', (request, extra) => {
    const { name, arguments: args = {} } = request.params
    if (name !== execute && name !== reference.name && name !== reset.name) return failure('Unknown Computer Use tool')
    if (name !== execute && Object.keys(args).length) return failure('This tool takes no arguments')
    const call = AbortSignal.any([signal, extra.mcpReq.signal])
    call.throwIfAborted()
    if (name === reset.name) {
      generation.abort()
      generation = new AbortController()
      return enqueue(async () => {
        const previous = handle
        handle = undefined
        await previous?.dispose()
        signal.throwIfAborted()
        handle = await open()
        return text('Session reset. Select the application again with getApp.')
      })
    }
    const lifetime = AbortSignal.any([generation.signal, call])
    return enqueue(async () => {
      lifetime.throwIfAborted()
      const agent = handle?.agent
      const tool = agent && ctx.tools.get('cua', agent)
      if (!agent || !tool) return failure(unavailable)
      if (name === reference.name) {
        const prompt = await ctx.systemPrompt.assemble({ agent, scope: agent, signal: lifetime })
        const guidance = prompt.sections.find(section => section.name === 'computer-use:cua')?.text
        return text([guidance, 'Pass these arguments to cua_execute.', JSON.stringify(tool.parameters)].filter(Boolean).join('\n\n'))
      }
      return agent.runMaintenance(async (maintenance) => {
        const active = AbortSignal.any([lifetime, maintenance])
        active.throwIfAborted()
        const result = await ctx.agents.withInitiator(agent, () => ctx.tools.execute({
          agent, name: 'cua', arguments: args, signal: active, callId: ToolCallId('cua-mcp-' + randomUUID()),
        }))
        active.throwIfAborted()
        return render(ctx, result, active)
      })
    })
  })
  return {
    server,
    async dispose() {
      generation.abort()
      stopAnswering()
      try { await server.close() } finally {
        await queue
        await handle?.dispose()
      }
    },
  }
}
