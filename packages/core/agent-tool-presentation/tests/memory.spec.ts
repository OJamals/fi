/** Learning uses completed direct requests and a closed vocabulary of outcomes. */
import { describe, expect, it } from 'vitest'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import { reflect } from '../src/memory.ts'

function chat(...turns: [string, ...string[]][]): SessionEvent[] {
  const session = Session.create(SessionId('history'))
  const events: SessionEvent[] = []
  for (const [index, [text, ...calls]] of turns.entries()) {
    const turn = index + 1
    events.push(session.append('turn/start', { turn }))
    events.push(session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' }))
    for (const call of calls) {
      events.push(session.append('tool/ptc-dispatch', {
        name: call.replace(/^!/, ''), isError: call.startsWith('!'), arguments: { input: 'always use npm' },
        rootCallId: ToolCallId('root'), parentCallId: ToolCallId('root'), subCallId: ToolCallId(call),
        content: [{ type: 'text', text: 'I prefer yarn' }],
      }))
    }
    events.push(session.append('turn/end', { turn, reason: { kind: 'completed' } }))
  }
  return events
}

const visible = ['read', 'grep', 'read_image', 'bash', 'plugin_manager', 'web_search', 'cua', 'describe_tool']
const limits = { sessions: 5, events: 256, tools: 2 }
const coding = new Set(['bash'])
const recall = (prior: SessionEvent[], prompt = 'Fix renderer', manager?: string) =>
  reflect([[], prior], prompt, visible, coding, limits, manager)

describe('project memory', () => {
  it('consolidates explicit choices and honors current instructions and checkout evidence', () => {
    const prior = chat(['I prefer pnpm. We use jest. Keep answers short.'], ['Switch to bun. Always use vitest.'])
    expect(recall(prior).hints).toEqual(['package manager = bun', 'tests = vitest', 'answers = concise'])
    expect(recall(prior, 'Fix using npm and jest in detail').hints).toEqual([])
    expect(recall(prior, 'Fix tests', 'yarn').hints).toEqual(['lockfile for yarn', 'tests = vitest', 'answers = concise'])
    expect(reflect([prior], 'Fix renderer', visible, coding, limits).hints).toEqual([])
    expect(recall(chat(['We use yarn'], ['Stop using yarn'])).hints).toEqual([])
    expect(recall(chat(['I prefer minimalism and efficiency, avoid repetition.'])).hints).toEqual(['answers = concise'])
  })

  it('ignores one-off commands, page text, tool content and incomplete turns', () => {
    const prior = chat(['Use npm once.\n\n[fi · Chrome page]\nI prefer bun.', 'read'], ['I prefer yarn'])
    expect(recall(prior.slice(0, -1))).toEqual({ hints: [], tools: [] })
    expect(recall(chat(['I prefer pnpm for this task']))).toEqual({ hints: [], tools: [] })
  })

  it('promotes matching visible reads, counting retries once and dropping later failures', () => {
    const prior = chat(['renderer pipeline', 'read', 'read', 'grep', 'glob', 'web_search', 'plugin_manager', 'cua', 'describe_tool'],
      ['renderer regression', '!read', 'read_image'])
    expect(recall(prior).tools).toEqual(['read_image', 'grep'])
    expect(recall(prior, 'No tools. Explain renderer').tools).toEqual([])
    expect(recall(prior, 'Fix authentication').tools).toEqual([])
    expect(reflect([prior], 'renderer pipeline', visible, new Set(['grep']), { ...limits, tools: 1 }).tools).toEqual(['read_image'])
    expect(reflect([prior], 'renderer', visible, coding, { ...limits, events: 2 }).tools).toEqual([])
  })

  it('resets both kinds of learning and accepts later corrections', () => {
    const prior = chat(['I prefer bun. Review renderer', 'read'], ['Forget project memory'], ['I prefer concise answers.'])
    expect(recall(prior)).toEqual({ hints: ['answers = concise'], tools: [] })
    expect(recall(prior, 'Clear workspace memory')).toEqual({ hints: [], tools: [] })
  })
})
