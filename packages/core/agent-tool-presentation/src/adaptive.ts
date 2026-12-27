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
import type { Relations } from './relations.ts'
import { headingBytes, hintLine, memoryMessages, recallMessage, retireRecall } from './recall.ts'
import { avoidsTools, discovery, question, recallMemoryTool, rulesOutTools, selectBindings } from './selection.ts'
import { optOut } from './semantic.ts'
import type { ProjectMemoryMode } from './index.ts'

const resume = /^(?:please )?(?:continue|keep going|go on|go ahead|proceed|try again|retry|do that|yes|ok|okay)(?:,? please)?[.!?]*$/iu
const resumeZh = /^(?:请)?(?:继续|接着来|再试一次|好的)[。！？，.!?]*$/u

/** Direct requests that the model still receives, oldest first, including input claimed for this step. */
function requests(ctx: Context, agent: Agent) {
  const { session } = agent
  const pending = ctx.sessionProjections.stateOf(session, 'inbox')?.claim.pending ?? []
  return [...session.deriveMessages(), ...pending].filter(message => message.role === 'user' && message.source.kind === 'user')
}

function typed(message: ReturnType<typeof requests>[number]): string {
  return question(message.content.map(block => block.type === 'text' ? block.text : '').join(' '))
}

/** Only a continuation can inherit a prior task. */
function currentTask(messages: ReturnType<typeof requests>, limit: number): string {
  for (const message of messages.slice(-limit).reverse()) {
    const text = typed(message)
    if (!resume.test(text) && !resumeZh.test(text)) return text
  }
  return ''
}

interface Task {
  chromeState: 'offline' | 'connected' | 'active'
  /** Bindings and optional prompt sections shown for this request. */
  selected: Set<string>
  /** Guidance kept for the rest of the chat. Unknown until a request allows tools. */
  documented: ReadonlySet<string> | undefined
  hints: readonly string[] | undefined
  context: string | undefined
  request: string
  messageId: MessageId | undefined
  /** Oldest visible request. Compaction changes it and rebuilds the prompt anyway, so unused guidance can go. */
  oldest: MessageId | undefined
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

const fileReference = 'context:file-reference'
const webSurface = 'app:web-surface'

/** Select bindings and the prompt sections that depend on wording. Section names contain a colon, so they cannot match a binding. */
function guidance(request: string, project: boolean, names: readonly string[], chromeActive = false): Set<string> {
  const selected = selectBindings(request, project, names, chromeActive)
  if (request.includes('@')) selected.add(fileReference)
  if (/\b(?:fi|this (?:app|page|window|gui))\b/iu.test(request)) selected.add(webSurface)
  return selected
}

function relevant(section: AssembledSection, { selected }: Task): boolean {
  if (section.name === fileReference) return selected.has(fileReference)
  if (section.name === webSurface) return selected.has('cua') || selected.has('read') || selected.has(webSurface)
  const group = instructionTools.get(section.name)
  if (group) return group.some(name => selected.has(name))
  if (/^tool:(?:read|edit|write|apply_patch|glob|grep|bash|pwsh|workflow|subagent|subagent_fork|web_fetch|web_search)$/u
    .test(section.name)) {
    return selected.has(section.name.slice(5))
  }
  return true
}

function blocksRecall(request: string): boolean {
  return reset.test(request) || optOut.test(request)
}

type AdaptiveConfig = Omit<MemoryLimits, 'semantic'> & {
  markers: readonly string[]
  window: number
  memoryMode?: ProjectMemoryMode
  semantic?: Omit<NonNullable<MemoryLimits['semantic']>, 'relations'> & { loadRelations: () => Promise<Relations> }
}

async function withRelations(
  request: string,
  semantic: AdaptiveConfig['semantic'],
  baseLimits: MemoryLimits,
  history: Awaited<ReturnType<typeof workspaceHistory>>,
  signal?: AbortSignal,
): Promise<MemoryLimits> {
  if (!semantic || optOut.test(request) || !history.some(chat => !chat.local && chat.conversations?.length)) {
    return baseLimits
  }
  const relations = await semantic.loadRelations()
  signal?.throwIfAborted()
  return { ...baseLimits, semantic: { ...semantic, relations } }
}

/**
 * Generate one scoped prompt from fresh workspace facts, direct requests and structured recall.
 * @param ctx - preset scope.
 * @param config - project markers and limits for current input and workspace history.
 */
export function installAdaptiveSdk(ctx: Context, config: AdaptiveConfig): void {
  if (config.workspacePreferences && config.sessions) ctx.sessionProjections.register(projectPreferences)
  if (config.semantic) ctx.sessionProjections.register(config.semantic.projection)
  ctx.sessionProjections.register(memoryMessages)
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

  if (config.sessions > 0 && (config.workspacePreferences || config.semantic)) {
    ctx.tools.register(defineTool({
      name: recallMemoryTool,
      description: 'Recall relevant preferences and past conversation excerpts from other chats in this project. '
        + 'Call await tools.recall_memory({query:"..."}) from run_code when prior project decisions or conventions may matter.',
      parameters: {
        query: { type: 'string', required: true, description: 'Topic or question to recall from prior project chats.' },
        max_items: { type: 'integer', description: 'Optional maximum conversation excerpts to return (1-6).' },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute({ query, max_items }, { agent, signal }) {
        if (!agent) return 'No active session.'
        const topic = query.trim()
        if (!topic || blocksRecall(topic) || blocksRecall(currentTask(requests(ctx, agent), config.window))) {
          return 'No matching project memory found.'
        }
        const semantic = config.semantic && {
          ...config.semantic,
          items: typeof max_items === 'number' && Number.isInteger(max_items)
            ? Math.min(6, Math.max(1, max_items))
            : config.semantic.items,
        }
        const baseLimits: MemoryLimits = { ...config, tools: 0, ...semantic && { semantic } }
        const [{ manager }, history] = await Promise.all([
          project(ctx, agent, config.markers, signal),
          workspaceHistory(ctx, agent, baseLimits, signal),
        ])
        signal.throwIfAborted()
        const effectiveLimits = await withRelations(topic, semantic, baseLimits, history, signal)
        const memory = reflect(history, topic, [], new Set(['bash']), effectiveLimits)
        // The lockfile in the current checkout outranks a package manager saved by another chat.
        const hints = memory.hints.filter(hint => !manager || !hint.startsWith('package manager = '))
        const parts: string[] = []
        if (memory.context) parts.push(memory.context)
        if (hints.length) parts.push(hintLine(hints))
        return parts.length ? parts.join('\n\n') : 'No matching project memory found.'
      },
      presentCall: args => ({ card: 'generic', title: 'Recall project memory', kind: 'read', rawInput: args.query }),
    }))
  }

  ctx.tools.presentAs('ptc', async (agent, names, context) => {
    if (!agent || !names.includes(discovery)) return new Set(names)
    const messages = requests(ctx, agent)
    const request = currentTask(messages, config.window)
    const messageId = messages.at(-1)?.id
    const oldest = messages[0]?.id
    const last = previous.get(agent)
    const chrome = names.includes('chrome') ? ctx.tools.get('chrome', agent) : undefined
    const chromeState = !chrome ? 'offline' : chromeActivity.get(agent)?.deref() === chrome ? 'active' : 'connected'
    if (last && last.chromeState === chromeState && last.request === request && last.messageId === messageId
      && last.names.length === names.length && names.every((name, index) => name === last.names[index])) {
      tasks.set(context, last)
      return last.selected
    }
    const blocked = blocksRecall(request)
    const minimal = rulesOutTools(request)
    // An exhausted continuation window leaves no request, so the project alone selects its working tools.
    const markers: ReturnType<typeof project> = minimal
      ? Promise.resolve({ found: false }) : project(ctx, agent, config.markers, context.signal)
    const recalls = config.memoryMode !== 'on-demand'
    const [state, shared] = await Promise.all([
      markers,
      recalls && request && !reset.test(request) && config.workspacePreferences
        ? workspaceHistory(ctx, agent, config, context.signal, markers) : undefined,
    ])
    const selected = guidance(request, state.found, names, chromeState === 'active')
    let documented = last?.oldest === oldest && !blocked ? last?.documented : undefined
    if (!minimal) {
      // Most providers reprocess the chat when the system prompt changes, so guidance only accumulates.
      documented ??= new Set(messages.flatMap(message => [...guidance(typed(message), state.found, names)])
        .filter(name => name !== 'chrome' && name !== 'cua'))
      for (const name of documented) {
        if (!name.includes(':') && !names.includes(name)) continue
        // Both tools can click. Keep the one in use, so "click Save" has one meaning.
        if (name === 'chrome' ? chromeState === 'active' : name !== 'cua' || !selected.has('chrome')) selected.add(name)
      }
    }
    if (!recalls && !minimal && names.includes(recallMemoryTool)) selected.add(recallMemoryTool)
    if (blocked) selected.delete(recallMemoryTool)
    const baseLimits: MemoryLimits = state.found ? config : { ...config, tools: 0 }
    const history = shared ?? (recalls && state.found && request
      ? await workspaceHistory(ctx, agent, baseLimits, context.signal) : [])
    context.signal?.throwIfAborted()
    const semantic = config.semantic && { ...config.semantic, bytes: config.semantic.bytes - headingBytes }
    const limits = await withRelations(request, semantic, baseLimits, history, context.signal)
    const memory = recalls ? reflect(history, request, names, selected, limits, state.manager) : { hints: [], tools: [] }
    for (const tool of memory.tools) selected.add(tool)
    const task: Task = {
      selected, documented: minimal ? documented : selected, context: memory.context,
      // Thanks, or a request without tools, says nothing about the project's current hints.
      hints: request && !avoidsTools(request) ? memory.hints : undefined,
      request, messageId, oldest, chromeState, names,
    }
    tasks.set(context, task)
    previous.set(agent, task)
    return selected
  })

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    const task = previous.get(agent)
    if (!task || decision.kind === 'reject' || signal.aborted) return decision
    retireRecall(ctx, agent.session, task.context, !reset.test(task.request))
    // The loop ends a turn on an empty step. A memory message alone must not extend it.
    const message = decision.messages.length ? recallMessage(agent.session, task) : undefined
    return message ? { ...decision, messages: [...decision.messages, message] } : decision
  }, { prepend: true })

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
    return blocksRecall(task.request) ? { ...assembly, sections, replaceSystemPrompt: true } : { ...assembly, sections }
  })
}
