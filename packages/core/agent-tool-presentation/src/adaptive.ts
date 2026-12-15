/** PTC documentation for the current workspace and the latest human requests. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-session-projection'
import { defineTool, RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import { discovery, selectBindings } from './selection.ts'

const resume = /^(?:please )?(?:continue|keep going|go on|go ahead|proceed|try again|retry|do that|yes|ok|okay)(?:,? please)?[.!?]*$/iu
const resumeZh = /^(?:请)?(?:继续|接着来|再试一次|好的)[。！？，.!?]*$/u

/** Only a continuation can inherit a prior task. Stop before reading committed history when the new input suffices. */
function currentTask(ctx: Context, agent: Agent, limit: number): string {
  const session = agent.session
  let remaining = limit
  function scan(messages: Readonly<ReturnType<typeof session.deriveMessages>>): string | undefined {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]
      if (message?.role !== 'user' || message.source.kind !== 'user') continue
      const text = message.content.map(block => block.type === 'text' ? block.text : '').join(' ').trim()
      if (!resume.test(text) && !resumeZh.test(text)) return text
      if (--remaining === 0) return ''
    }
    return undefined
  }
  const pending = ctx.sessionProjections.stateOf(session, 'inbox')?.claim.pending ?? []
  return scan(pending) ?? scan(session.deriveMessages()) ?? ''
}

/**
 * Present only run_code. The scoped SDK keeps every authorized binding callable, including
 * plugin tools whose names and documentation become available after startup.
 * @param ctx - the preset scope with a runtime and session projections.
 * @param markers - project filenames to check in the agent's own filesystem.
 * @param limit - maximum number of current and recent human messages.
 */
export function installAdaptiveSdk(ctx: Context, markers: readonly string[], limit: number): void {
  const projects = new WeakSet<Agent>()
  ctx.on('agent/created', async ({ agent, signal }) => {
    const fs = ctx.get('fs')
    const cwd = agent.session.header.cwd
    if (!fs || !cwd) return
    for (const marker of markers) {
      try {
        const entry = await fs.lstat(marker, { cwd }, signal)
        if (entry?.type === 'file' || entry?.type === 'directory') {
          projects.add(agent)
          return
        }
      } catch (error) {
        signal?.throwIfAborted()
        ctx.logger.debug('Project marker unavailable: %s', String(error))
      }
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

  ctx.tools.presentAs('ptc', (agent, names) => {
    if (!agent || !names.includes(discovery)) return new Set(names)
    return selectBindings(currentTask(ctx, agent, limit), projects.has(agent), names)
  })
}
