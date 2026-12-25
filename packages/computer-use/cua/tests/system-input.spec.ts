/** A scripted answerer exercises the per-Session approval that gates system keyboard and mouse input. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type UserQuestions from '@deepseek-ai/dsh-user-questions'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SystemInputControl } from '../src/system-input.ts'

type Answer = Awaited<ReturnType<UserQuestions['ask']>>
const allow = 'Allow for this session'
const granted: Answer = { answers: [{ id: 'cua-system-input', selected: [allow] }] }

function setup(answerer = true) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const ask = vi.fn<UserQuestions['ask']>().mockResolvedValue(granted)
  if (answerer) {
    const questions: Partial<Context['userQuestions']> = { ask }
    ctx.provide('userQuestions', questions as Context['userQuestions'])
  }
  return { control: new SystemInputControl(ctx), ask }
}

function agent(origin?: 'subagent'): Agent {
  return { session: { header: { ...origin ? { origin } : {} } } } as Agent
}

function prepare(control: SystemInputControl, owner: Agent, signal = new AbortController().signal) {
  const route = control.resolve(owner, true)
  if (!route.prepare) throw new Error('Expected an approval step')
  return route.prepare(signal)
}

it('keeps the app-directed route without asking when system input is not requested', () => {
  const { control, ask } = setup()
  expect(control.resolve(agent(), false)).toEqual({ useSystemInput: false })
  expect(control.resolve(agent('subagent'), false)).toEqual({ useSystemInput: false })
  expect(ask).not.toHaveBeenCalled()
})

it('refuses delegated tasks without asking', () => {
  const { control, ask } = setup()
  expect(() => control.resolve(agent('subagent'), true)).toThrow(expect.objectContaining({ code: 'SYSTEM_INPUT_UNAVAILABLE' }))
  expect(ask).not.toHaveBeenCalled()
})

it('asks once and remembers the grant for that Session only', async () => {
  const { control, ask } = setup()
  const first = agent()
  const signal = new AbortController().signal
  const stale = control.resolve(first, true)
  await prepare(control, first, signal)
  expect(ask).toHaveBeenCalledExactlyOnceWith({ agent: first, signal, questions: [expect.objectContaining({
    id: 'cua-system-input', options: [{ label: allow }, { label: 'Deny' }],
  })] })
  expect(control.resolve(first, true)).toEqual({ useSystemInput: true })
  await stale.prepare?.(signal)
  expect(ask).toHaveBeenCalledOnce()
  expect(control.resolve(agent(), true).prepare).toBeTypeOf('function')
})

it.each<[string, Answer['answers']]>([
  ['Deny', [{ id: 'cua-system-input', selected: ['Deny'] }]],
  ['no answer', []],
  ['another question', [{ id: 'other', selected: [allow] }]],
  ['two answers', [...granted.answers, ...granted.answers]],
  ['free text beside the choice', [{ id: 'cua-system-input', selected: [allow], custom: 'only once' }]],
  ['two choices', [{ id: 'cua-system-input', selected: [allow, 'Deny'] }]],
])('treats %s as a remembered refusal', async (_name, answers) => {
  const { control, ask } = setup()
  ask.mockResolvedValue({ answers })
  const owner = agent()
  await expect(prepare(control, owner)).rejects.toMatchObject({ code: 'SYSTEM_INPUT_DENIED' })
  await expect(prepare(control, owner)).rejects.toMatchObject({ code: 'SYSTEM_INPUT_DENIED' })
  expect(ask).toHaveBeenCalledOnce()
})

it('ignores blank free text beside the grant', async () => {
  const { control, ask } = setup()
  ask.mockResolvedValue({ answers: [{ id: 'cua-system-input', selected: [allow], custom: '  ' }] })
  await expect(prepare(control, agent())).resolves.toBeUndefined()
})

it('rejects a second request while the first is unanswered', async () => {
  const { control, ask } = setup()
  const answer = Promise.withResolvers<Answer>()
  ask.mockReturnValue(answer.promise)
  const owner = agent()
  const first = prepare(control, owner)
  await expect(prepare(control, owner)).rejects.toMatchObject({ code: 'SYSTEM_INPUT_PENDING' })
  answer.resolve(granted)
  await first
  expect(ask).toHaveBeenCalledOnce()
})

it('does not ask when already cancelled, and drops a grant that arrives after cancellation', async () => {
  const { control, ask } = setup()
  const owner = agent()
  await expect(prepare(control, owner, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(ask).not.toHaveBeenCalled()
  const cancel = new AbortController()
  ask.mockImplementationOnce(async () => { cancel.abort(); return granted })
  await expect(prepare(control, owner, cancel.signal)).rejects.toMatchObject({ name: 'AbortError' })
  await prepare(control, owner)
  expect(ask).toHaveBeenCalledTimes(2)
})

it('fails when nobody can answer', async () => {
  const { control } = setup(false)
  await expect(prepare(control, agent())).rejects.toMatchObject({ code: 'SYSTEM_INPUT_APPROVAL_UNAVAILABLE' })
})

it('reports a dismissed question and asks again next time', async () => {
  const { control, ask } = setup()
  const dismissed = new UserQuestionError('dismissed', 'ASK_CANCELLED')
  ask.mockRejectedValueOnce(dismissed)
  const owner = agent()
  await expect(prepare(control, owner)).rejects.toMatchObject({ code: 'SYSTEM_INPUT_APPROVAL_CANCELLED', cause: dismissed })
  await expect(prepare(control, owner)).resolves.toBeUndefined()
})

it.each([new UserQuestionError('aborted', 'ASK_ABORTED'), new Error('answerer crashed')])(
  'passes through %s and asks again next time', async (failure) => {
    const { control, ask } = setup()
    ask.mockRejectedValueOnce(failure)
    const owner = agent()
    await expect(prepare(control, owner)).rejects.toBe(failure)
    await expect(prepare(control, owner)).resolves.toBeUndefined()
  })
