/** PTC documentation for the current workspace and the latest human requests. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-fs'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session-projection'
import { defineTool, RUN_CODE_NAME, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { AssembleContext, AssembledSection } from '@deepseek-ai/dsh-system-prompt'
import { reflect, workspaceHistory, type MemoryLimits } from './memory.ts'
import { projectPreferences, reset } from './preferences.ts'
import { avoidsTools, discovery, question, selectBindings } from './selection.ts'

const resume = /^(?:please )?(?:continue|keep going|go on|go ahead|proceed|try again|retry|do that|yes|ok|okay)(?:,? please)?[.!?]*$/iu
const resumeZh = /^(?:请)?(?:继续|接着来|再试一次|好的)[。！？，.!?]*$/u

/** Only a continuation can inherit a prior task. Stop before reading committed history when the new input suffices. */
function currentTask(ctx: Context, agent: Agent, limit: number) {
  const session = agent.session
  let remaining = limit
  let messageId: MessageId | undefined
  function scan(messages: Readonly<ReturnType<typeof session.deriveMessages>>): string | undefined {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]
      if (message?.role !== 'user' || message.source.kind !== 'user') continue
      messageId ??= message.id
      const text = question(message.content.map(block => block.type === 'text' ? block.text : '').join(' '))
      if (!resume.test(text) && !resumeZh.test(text)) return text
      if (--remaining === 0) return ''
    }
    return undefined
  }
  const pending = ctx.sessionProjections.stateOf(session, 'inbox')?.claim.pending ?? []
  const request = scan(pending) ?? scan(session.deriveMessages()) ?? ''
  return { request, messageId }
}

interface Task {
  chromeState: 'offline' | 'connected' | 'active'
  selected: Set<string>
  hints: string[]
  context: string | undefined
  request: string
  messageId: MessageId | undefined
  names: readonly string[]
}

const locks = new Map([
  ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['package-lock.json', 'npm'], ['bun.lock', 'bun'],
])

async function project(ctx: Context, agent: Agent, markers: readonly string[], signal?: AbortSignal) {
  const fs = ctx.get('fs')
  const cwd = agent.session.header.cwd
  if (!fs || !cwd || !markers.length) return { found: false }
  const present = await Promise.all([...new Set([...markers, ...locks.keys()])].map(async (marker) => {
    try {
      const entry = await fs.lstat(marker, { cwd }, signal)
      return entry?.type === 'file' || entry?.type === 'directory' ? marker : ''
    } catch (error) {
      signal?.throwIfAborted()
      ctx.logger.debug('Project marker unavailable: %s', String(error))
      return ''
    }
  }))
  const managers = present.map(name => locks.get(name)).filter(Boolean)
  return { found: present.some(name => markers.includes(name)), manager: managers.length === 1 ? managers[0] : undefined }
}

const instructionTools = new Map([
  ['tool:jobs', ['job_list', 'job_output', 'job_kill', 'bash', 'pwsh']],
  ['tool:goal', ['get_goal', 'update_goal', 'create_goal']],
  ['computer-use:cua', ['cua']],
  ['browser-use:chrome', ['chrome']],
  ['ui:deliverable-file-references', ['present', 'write', 'apply_patch', 'edit']],
  ['harness:source', ['cordis_inspect_query']],
])

function relevant(section: AssembledSection, task: Task): boolean {
  const { selected, request } = task
  if (section.name === 'context:file-reference') return request.includes('@')
  if (section.name === 'app:web-surface') return selected.has('cua') || selected.has('read') || /\b(?:fi|this (?:app|page|window|gui))\b/iu.test(request)
  const group = instructionTools.get(section.name)
  if (group) return group.some(name => selected.has(name))
  if (/^tool:(?:read|edit|write|apply_patch|glob|grep|bash|pwsh|workflow|subagent|subagent_fork|web_fetch|web_search)$/u
    .test(section.name)) {
    return selected.has(section.name.slice(5))
  }
  return true
}

/**
 * Generate one scoped prompt from fresh workspace facts, direct requests and structured recall.
 * @param ctx - preset scope.
 * @param config - project markers and limits for current input and workspace history.
 */
export function installAdaptiveSdk(ctx: Context, config: MemoryLimits & { markers: readonly string[]; window: number }): void {
  if (config.workspacePreferences && config.sessions) ctx.sessionProjections.register(projectPreferences)
  if (config.semantic) ctx.sessionProjections.register(config.semantic.projection)
  const tasks = new WeakMap<AssembleContext, Task>()
  const previous = new WeakMap<Agent, Task>()
  // A previous tab action informs documentation only. Never keep the connector or its captures alive.
  const chromeActivity = new WeakMap<Agent, WeakRef<ToolDefinition>>()
  ctx.on('tools/result', (execution, result) => {
    const { agent, arguments: input } = execution
    if (!agent) return
    if (execution.name === 'cua') chromeActivity.delete(agent)
    if (execution.name !== 'chrome') return
    const chrome = ctx.tools.get('chrome', agent)
    if (result.isError || !chrome || !input || typeof input !== 'object' || !('op' in input) || input.op === 'release') {
      chromeActivity.delete(agent)
    } else if (input.op !== 'list') {
      chromeActivity.set(agent, new WeakRef(chrome))
    }
  })
  ctx.tools.register(defineTool({
    name: discovery,
    description: 'Look up an additional SDK binding before using it. Return the result of await tools.describe_tool({name:"..."}) from run_code to see its instructions and input and output schemas.',
    parameters: { name: { type: 'string', required: true, description: 'Exact SDK binding name.' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute({ name }, { agent }) {
      const tool = ctx.tools.get(name, agent)
      if (name === RUN_CODE_NAME || !tool) throw new Error('Unknown SDK binding: ' + name)
      return Promise.resolve(JSON.stringify({
        name, description: tool.description, parameters: tool.parameters, output: tool.output.schema,
      }))
    },
    presentCall: args => ({ card: 'generic', title: 'Inspect tool documentation', kind: 'read', rawInput: args.name }),
  }))

  ctx.tools.presentAs('ptc', async (agent, names, context) => {
    if (!agent || !names.includes(discovery)) return new Set(names)
    const { request, messageId } = currentTask(ctx, agent, config.window)
    const last = previous.get(agent)
    const chrome = names.includes('chrome') ? ctx.tools.get('chrome', agent) : undefined
    const chromeState = !chrome ? 'offline' : chromeActivity.get(agent)?.deref() === chrome ? 'active' : 'connected'
    if (last && last.chromeState === chromeState && last.request === request && last.messageId === messageId
      && last.names.length === names.length && names.every((name, index) => name === last.names[index])) {
      tasks.set(context, last)
      return last.selected
    }
    const recall = request && !reset.test(request)
    const skipTools = !recall || avoidsTools(request)
    const markers = skipTools ? Promise.resolve({ found: false, manager: undefined }) : project(ctx, agent, config.markers, context.signal)
    const [state, shared] = await Promise.all([
      markers,
      recall && config.workspacePreferences ? workspaceHistory(ctx, agent, config, context.signal, markers) : undefined,
    ])
    const selected = selectBindings(request, state.found, names, chromeState === 'active')
    const limits = state.found ? config : { ...config, tools: 0 }
    const history = shared ?? (state.found ? await workspaceHistory(ctx, agent, limits, context.signal) : [])
    context.signal?.throwIfAborted()
    const memory = reflect(history, request, names, selected, limits, state.manager)
    for (const tool of memory.tools) selected.add(tool)
    const task: Task = { selected, hints: memory.hints, context: memory.context, request, messageId, chromeState, names }
    tasks.set(context, task)
    previous.set(agent, task)
    return selected
  })

  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const task = tasks.get(context)
    const assembly = await next()
    if (!task) return assembly
    const sections = assembly.sections.filter(section => relevant(section, task))
    if (ctx.ptcRuntime.language === 'typescript') {
      const example = sections.some(section => section.name === 'browser-use:chrome' && section.text)
        ? 'return await tools.chrome({op:"list",query:"tab title"})'
        : sections.some(section => section.name === 'computer-use:cua' && section.text)
          ? 'return await tools.cua({method:"getApp",params:{selector:"App name"},observe:"state"})'
          : undefined
      if (example) sections.push({
        name: 'tools:interaction-example', interpolate: false,
        text: 'In run_code supply code and description. Write the body directly. An uncalled async function does nothing. '
          + 'Substitute the requested name in this example. ' + example,
      })
    }
    if (task.context) sections.push({ name: 'project:conversations', interpolate: false, text: task.context })
    if (task.hints.length) sections.push({
      name: 'project:observations', interpolate: false,
      text: 'Project hints (current instructions take priority): ' + task.hints.join(', ') + '.',
    })
    return { ...assembly, sections, replaceSystemPrompt: true }
  })
}
