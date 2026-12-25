/** Application consent decisions against the process-local permission store, with scripted agents, questions and helpers. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { UserQuestionError, type AskUserQuestionAnswer } from '@deepseek-ai/dsh-user-questions'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ApplicationAccess, ApplicationAuthorizationResult } from '../src/application-access.ts'
import type { CuaApplicationId } from '../src/application-types.ts'
import type { NativeClient } from '../src/native-client.ts'
import { CuaPermissionStore, type ApplicationPermission, type PermissionState } from '../src/permission-store.ts'
import type { CuaAppHandle } from '../src/types.ts'

const id = (letter: string) => letter.repeat(64) as CuaApplicationId
const handle = 'app-1' as CuaAppHandle
const second = 'app-2' as CuaAppHandle
const app = (letter = 'a', bundle?: string) => ({
  id: id(letter), name: 'Example', ...bundle ? { attributes: { bundle: [bundle] } } : {},
})
const grant = (letter = 'a') => ({ id: id(letter), name: 'Example' })
const session = (decision: 'allow' | 'deny' | 'ask', letter = 'a', revision = 1) =>
  ({ identity: grant(letter), decision, revision })
const record = (extra: Partial<ApplicationPermission> = {}): ApplicationPermission =>
  ({ revoked: 0, sessions: {}, ...extra })

function setup(options: { questions?: boolean; presets?: boolean } = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const live = new Map<string, Agent>()
  const owned = vi.fn((_child: string, _parent: Agent) => true)
  const agents: Partial<Context['agents']> = { get: key => live.get(key), isOwnedBy: owned }
  ctx.provide('agents', agents as Context['agents'])
  const answers: (string | AskUserQuestionAnswer | Error)[] = []
  const ask = vi.fn<Context['userQuestions']['ask']>(async () => {
    const next = answers.shift() ?? 'Deny'
    if (next instanceof Error) throw next
    return typeof next === 'string' ? { answers: [{ id: 'cua-app-access', selected: [next] }] } : next
  })
  const questions: Partial<Context['userQuestions']> = { ask }
  if (options.questions !== false) ctx.provide('userQuestions', questions as Context['userQuestions'])
  const full = new Set<string>()
  const presets: Partial<Context['permissionPresets']> = {
    current: target => full.has(target.header.id) ? 'danger-full-access' : 'auto',
  }
  if (options.presets) ctx.provide('permissionPresets', presets as Context['permissionPresets'])
  const store = new CuaPermissionStore(ctx, 1000)
  const persistent = vi.spyOn(store, 'persistent', 'get').mockReturnValue(false)
  const access = new ApplicationAccess(ctx, { store })
  const signal = new AbortController().signal

  const agent = (name: string, parent?: string, subagent = parent !== undefined): Agent => {
    const created = { id: SessionId(name), session: { header: {
      id: SessionId(name), ...subagent ? { origin: 'subagent' as const } : {},
      ...parent ? { parentSession: SessionId(parent) } : {},
    } } } as Agent
    live.set(name, created)
    return created
  }
  const client = () => {
    const fake = { disposed: false, invalidate: vi.fn(), dispose: vi.fn(async () => {}) }
    return fake as typeof fake & NativeClient
  }
  const read = () => store.withState(signal, ({ state }) => state.applications)
  const write = (applications: PermissionState['applications']) =>
    store.withState(signal, transaction => transaction.save({ applications }))
  return { ctx, access, store, persistent, signal, ask, answers, owned, full, agent, client, read, write }
}

it('rejects native identities that assign the Host-owned cua.id attribute', () => {
  expect(ApplicationAuthorizationResult.safeParse(app('a', 'com.example')).success).toBe(true)
  const forged = { ...grant(), attributes: { 'cua.id': [id('b')] } }
  expect(ApplicationAuthorizationResult.safeParse(forged).error?.issues[0]?.message).toBe('cua.id is assigned by the Host')
})

it('projects one entry per application group, preferring denial over saved grants and session refusals', async () => {
  const f = setup()
  await f.write({
    [id('a')]: record({ attributes: { bundle: ['one'] }, always: grant('a') }),
    [id('b')]: record({ attributes: { bundle: ['one'] }, alwaysDeny: grant('b') }),
    [id('c')]: record({ always: grant('c') }),
    [id('d')]: record({ sessions: { s: session('deny', 'd') } }),
    [id('e')]: record({ sessions: { s: session('allow', 'e') } }),
  })
  expect(await f.access.status()).toEqual({
    allowedApps: [grant('c')], blockedApps: [grant('b'), grant('d')], persistentAvailable: false,
  })
})

it('forgets saved grants only in a persistent composition', async () => {
  const f = setup()
  await f.write({ [id('a')]: record({ always: grant() }), [id('b')]: record() })
  await expect(f.access.revoke(id('a'))).rejects.toMatchObject({ code: 'APP_PERMISSION_NOT_PERSISTENT' })
  await f.access.revoke(id('b'))
  expect((await f.read())[id('a')]?.always).toEqual(grant())
  f.persistent.mockReturnValue(true)
  await f.access.revoke(id('a'))
  expect((await f.read())[id('a')]).toEqual(record())
})

it('turns refusals back into questions without granting access', async () => {
  const f = setup()
  const sessions = { no: session('deny'), yes: session('allow') }
  await f.write({ [id('a')]: record({ sessions }), [id('b')]: record({ sessions: { yes: session('allow', 'b') } }) })
  await f.access.retryApproval(id('b'))
  expect((await f.read())[id('b')]?.sessions.yes).toEqual(session('allow', 'b'))
  await f.access.retryApproval(id('a'))
  expect((await f.read())[id('a')]?.sessions).toEqual({ no: session('ask', 'a', 2), yes: session('allow') })
})

it('clears a persistent denial only when it can be saved', async () => {
  const f = setup()
  await f.write({ [id('a')]: record({ alwaysDeny: grant(), sessions: { yes: session('allow') } }) })
  await expect(f.access.retryApproval(id('a'))).rejects.toMatchObject({ code: 'APP_PERMISSION_NOT_PERSISTENT' })
  f.persistent.mockReturnValue(true)
  await f.access.retryApproval(id('a'))
  expect((await f.read())[id('a')]).toEqual(record({ sessions: { yes: session('allow') } }))
})

it('asks once, records a session grant and dispatches through the selected handle', async () => {
  const f = setup()
  const agent = f.agent('one'), client = f.client()
  f.answers.push('Allow for this session')
  await f.access.select(agent, client, handle, { ...app(), executablePath: '/Apps/Example' }, f.signal)
  await f.access.select(agent, client, handle, app(), f.signal)
  await f.access.select(agent, client, second, app(), f.signal)
  expect(f.ask).toHaveBeenCalledTimes(1)
  expect(f.ask.mock.calls[0]?.[0].questions[0]).toMatchObject({
    question: 'Allow computer use to launch if needed, read, capture, and control Example?',
    detail: '/Apps/Example\nApproval applies to this chat and its delegated tasks.',
    options: [{ label: 'Allow for this session' }, { label: 'Deny' }],
  })
  expect((await f.read())[id('a')]?.sessions.one).toMatchObject({ decision: 'allow', revision: 1 })
  for (const selected of [handle, second]) {
    await expect(f.access.run(client, selected, f.signal, async () => selected)).resolves.toBe(selected)
  }
})

it('saves an Always allow choice and reuses it for another session without asking', async () => {
  const f = setup()
  f.persistent.mockReturnValue(true)
  f.answers.push('Always allow')
  await f.access.select(f.agent('one'), f.client(), handle, app(), f.signal)
  await f.access.select(f.agent('two'), f.client(), handle, app(), f.signal)
  expect(f.ask).toHaveBeenCalledTimes(1)
  expect(f.ask.mock.calls[0]?.[0].questions[0]?.options).toHaveLength(4)
  expect((await f.read())[id('a')]).toMatchObject({
    always: grant(), sessions: { one: { decision: 'allow', revision: 1 }, two: { decision: 'allow', revision: 1 } },
  })
})

it('excludes saved grants for helpers that cannot persist them', async () => {
  const f = setup()
  f.persistent.mockReturnValue(true)
  await f.write({ [id('a')]: record({ always: grant() }) })
  await expect(f.access.select(f.agent('one'), f.client(), handle, app(), f.signal, false))
    .rejects.toMatchObject({ code: 'APP_ACCESS_DENIED' })
  expect(f.ask.mock.calls[0]?.[0].questions[0]?.options).toHaveLength(2)
})

it.each<[string, string | AskUserQuestionAnswer | Error]>([
  ['Deny', 'Deny'],
  ['an unoffered Always allow', 'Always allow'],
  ['an unoffered Always deny', 'Always deny'],
  ['free text', { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'], custom: 'yes' }] }],
  ['two choices', { answers: [{ id: 'cua-app-access', selected: ['Deny', 'Allow for this session'] }] }],
  ['no answer', { answers: [] }],
  ['cancellation', new UserQuestionError('cancelled', 'ASK_CANCELLED')],
])('grants nothing after %s', async (_name, answer) => {
  const f = setup()
  const client = f.client()
  f.answers.push(answer)
  await expect(f.access.select(f.agent('one'), client, handle, app(), f.signal))
    .rejects.toMatchObject({ code: 'APP_ACCESS_DENIED' })
  expect(await f.read()).toEqual({})
  await expect(f.access.run(client, handle, f.signal, async () => 1)).rejects.toMatchObject({ code: 'APP_ACCESS_REQUIRED' })
})

it('explains unavailable approval and passes other question failures through', async () => {
  const f = setup()
  const agent = f.agent('one')
  f.answers.push(new UserQuestionError('delegated', 'DELEGATED_CALLER'))
  await expect(f.access.select(agent, f.client(), handle, app(), f.signal))
    .rejects.toMatchObject({ code: 'APP_APPROVAL_UNAVAILABLE', message: expect.stringContaining('send_message') as string })
  for (const failure of [new UserQuestionError('aborted', 'ASK_ABORTED'), new Error('broken answerer')]) {
    f.answers.push(failure)
    await expect(f.access.select(agent, f.client(), handle, app(), f.signal)).rejects.toBe(failure)
  }
  const silent = setup({ questions: false })
  await expect(silent.access.select(silent.agent('one'), silent.client(), handle, app(), silent.signal))
    .rejects.toMatchObject({ code: 'APP_APPROVAL_UNAVAILABLE' })
})

it('keeps a session refusal without asking again', async () => {
  const f = setup()
  await f.write({ [id('a')]: record({ sessions: { one: session('deny') } }) })
  await expect(f.access.select(f.agent('one'), f.client(), handle, app(), f.signal))
    .rejects.toMatchObject({ code: 'APP_ACCESS_DENIED' })
  expect(f.ask).not.toHaveBeenCalled()
})

it('invalidates the helper when a selected handle reports another application', async () => {
  const f = setup()
  const agent = f.agent('one'), client = f.client()
  f.answers.push('Allow for this session')
  await f.access.select(agent, client, handle, app(), f.signal)
  await expect(f.access.select(agent, client, handle, app('b'), f.signal)).rejects.toMatchObject({ code: 'NATIVE_PROTOCOL' })
  expect(client.invalidate).toHaveBeenCalledOnce()
})

it.each<[string, ApplicationPermission | undefined]>([
  ['removed', undefined],
  ['always denied', record({ alwaysDeny: grant(), sessions: { one: session('allow') } })],
  ['revoked', record({ revoked: 1, sessions: { one: session('allow') } })],
  ['re-granted at a new revision', record({ sessions: { one: session('allow', 'a', 2) } })],
  ['reset to ask', record({ sessions: { one: session('ask') } })],
])('refuses a handle whose decision was %s', async (_name, next) => {
  const f = setup()
  const agent = f.agent('one'), client = f.client()
  f.answers.push('Allow for this session')
  await f.access.select(agent, client, handle, app(), f.signal)
  await f.write(next ? { [id('a')]: next } : {})
  const dispatch = vi.fn(async () => 1)
  await expect(f.access.run(client, handle, f.signal, dispatch)).rejects.toMatchObject({ code: 'APP_ACCESS_REVOKED' })
  expect(client.invalidate).toHaveBeenCalledOnce()
  await expect(f.access.run(client, handle, f.signal, dispatch)).rejects.toMatchObject({ code: 'APP_ACCESS_REVOKED' })
  await expect(f.access.select(agent, client, handle, app(), f.signal)).rejects.toMatchObject({ code: 'APP_ACCESS_REVOKED' })
  expect(dispatch).not.toHaveBeenCalled()
})

it('cancels only the revoked agent\'s in-flight operations on that application', async () => {
  const f = setup()
  const one = f.agent('one'), two = f.agent('two'), first = f.client(), other = f.client()
  f.answers.push('Allow for this session', 'Allow for this session', 'Allow for this session')
  await f.access.select(one, first, handle, app(), f.signal)
  await f.access.select(one, first, second, app('b'), f.signal)
  await f.access.select(two, other, handle, app(), f.signal)
  const finish = Promise.withResolvers<string>()
  const started: AbortSignal[] = []
  const hold = (client: NativeClient, selected: CuaAppHandle) => f.access.run(client, selected, f.signal, async (signal) => {
    started.push(signal)
    return finish.promise
  })
  const revoked = hold(first, handle), unrelatedApp = hold(first, second), otherAgent = hold(other, handle)
  await vi.waitFor(() => { expect(started).toHaveLength(3) })
  const applications = await f.read()
  await f.write({ ...applications, [id('a')]: { ...applications[id('a')]!, sessions: {
    ...applications[id('a')]!.sessions, one: session('ask', 'a', 2),
  } } })
  const failed = expect(revoked).rejects.toMatchObject({ code: 'APP_ACCESS_DENIED' })
  await expect(f.access.run(first, handle, f.signal, async () => 1)).rejects.toMatchObject({ code: 'APP_ACCESS_REVOKED' })
  finish.resolve('done')
  await failed
  await expect(unrelatedApp).resolves.toBe('done')
  await expect(otherAgent).resolves.toBe('done')
})

it('rejects work on a closed helper', async () => {
  const f = setup()
  const agent = f.agent('one'), client = f.client()
  f.answers.push('Allow for this session')
  await f.access.select(agent, client, handle, app(), f.signal)
  client.disposed = true
  await expect(f.access.run(client, handle, f.signal, async () => 1)).rejects.toMatchObject({ code: 'NATIVE_CLOSED' })
  await expect(f.access.select(agent, client, handle, app(), f.signal)).rejects.toMatchObject({ code: 'NATIVE_CLOSED' })
  await f.write({})
  await expect(f.access.select(agent, client, handle, app(), f.signal)).rejects.toMatchObject({ code: 'NATIVE_CLOSED' })
  expect(f.ask).toHaveBeenCalledTimes(1)
})

it('rechecks access after preparation and stops when preparation is cancelled', async () => {
  const f = setup()
  const client = f.client()
  f.answers.push('Allow for this session')
  await f.access.select(f.agent('one'), client, handle, app(), f.signal)
  const dispatch = vi.fn(async () => 'sent')
  await expect(f.access.run(client, handle, f.signal, dispatch, async () => {})).resolves.toBe('sent')
  const cancel = new AbortController()
  await expect(f.access.run(client, handle, cancel.signal, dispatch, async () => { cancel.abort(new Error('stopped')) }))
    .rejects.toThrow('stopped')
  await expect(f.access.run(client, handle, f.signal, dispatch, () => f.write({})))
    .rejects.toMatchObject({ code: 'APP_ACCESS_REVOKED' })
  expect(dispatch).toHaveBeenCalledTimes(1)
})

it('retires the same agent\'s earlier helper and releases handles when the agent is forgotten', async () => {
  const f = setup()
  const one = f.agent('one'), two = f.agent('two'), old = f.client(), next = f.client(), other = f.client()
  f.answers.push('Allow for this session', 'Allow for this session')
  await f.access.select(two, other, handle, app(), f.signal)
  await f.access.select(one, old, handle, app(), f.signal)
  await f.access.select(one, next, handle, app(), f.signal)
  await expect(f.access.run(old, handle, f.signal, async () => 1)).rejects.toMatchObject({ code: 'APP_ACCESS_REQUIRED' })
  f.access.forget(one)
  await expect(f.access.run(next, handle, f.signal, async () => 1)).rejects.toMatchObject({ code: 'APP_ACCESS_REQUIRED' })
  await expect(f.access.run(other, handle, f.signal, async () => 1)).resolves.toBe(1)
  expect((await f.read())[id('a')]?.sessions.one?.decision).toBe('allow')
})

it('shares a decision only with a live, owned delegation tree', () => {
  const f = setup()
  const root = f.agent('root')
  const child = f.agent('child', 'root'), grandchild = f.agent('grandchild', 'child')
  expect(f.access.consentSession(grandchild)).toBe(root.id)
  expect(f.access.consentSession(f.agent('fork', 'root', false))).toBe('fork')
  expect(f.access.consentSession(f.agent('orphan', 'gone'))).toBe('orphan')
  expect(f.access.consentSession(f.agent('parentless', undefined, true))).toBe('parentless')
  f.owned.mockReturnValue(false)
  expect(f.access.consentSession(child)).toBe('child')
})

it.each([
  ['root', ['root', 'child'], true],
  ['root', ['child'], false],
  ['child', ['child', 'root'], true],
  ['root', ['root'], false],
])('applies Full Access to %s with %j granted: %s', async (parent, granted, allowed) => {
  const f = setup({ presets: true })
  f.agent('root')
  const caller = parent === 'root' ? f.agent('child', 'root') : f.agent('child', undefined, true)
  for (const name of granted) f.full.add(name)
  // A delegated agent without a live root has no root Session to confirm Full Access.
  const expected = allowed && parent === 'root'
  const selected = f.access.select(caller, f.client(), handle, app(), f.signal)
  if (expected) await selected
  else await expect(selected).rejects.toMatchObject({ code: 'APP_ACCESS_DENIED' })
  expect(f.ask).toHaveBeenCalledTimes(expected ? 0 : 1)
})

it.each<[string, (f: ReturnType<typeof setup>) => Promise<void> | void]>([
  ['the chat leaves Full Access', (f) => { f.full.clear() }],
  ['the session refuses the application', f => f.write({ [id('a')]: record({ sessions: { one: session('deny') } }) })],
])('ends a Full Access handle without recording a grant when %s', async (_name, change) => {
  const f = setup({ presets: true })
  const client = f.client()
  f.full.add('one')
  await f.access.select(f.agent('one'), client, handle, app(), f.signal)
  expect((await f.read())[id('a')]?.sessions).toEqual({})
  await expect(f.access.run(client, handle, f.signal, async () => 1)).resolves.toBe(1)
  await change(f)
  await expect(f.access.run(client, handle, f.signal, async () => 1)).rejects.toMatchObject({ code: 'APP_ACCESS_REVOKED' })
})

it.each<[string, ApplicationPermission]>([
  ['denied', record({ alwaysDeny: grant() })],
  ['revoked', record({ revoked: 1 })],
  ['decided elsewhere', record({ sessions: { one: session('deny') } })],
])('discards an approval when the application was %s during the question', async (_name, changed) => {
  const f = setup()
  f.ask.mockImplementationOnce(async () => {
    await f.write({ [id('a')]: changed })
    return { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }
  })
  await expect(f.access.select(f.agent('one'), f.client(), handle, app(), f.signal))
    .rejects.toMatchObject({ code: 'APP_ACCESS_REVOKED' })
  expect((await f.read())[id('a')]).toEqual(changed)
})

it('keeps an approval when an equivalent undecided record appears during the question', async () => {
  const f = setup()
  f.ask.mockImplementationOnce(async () => {
    await f.write({ [id('b')]: record({ attributes: { bundle: ['one'] } }) })
    return { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }
  })
  await f.access.select(f.agent('one'), f.client(), handle, app('a', 'one'), f.signal)
  expect((await f.read())[id('a')]?.sessions.one?.decision).toBe('allow')
})

it.each([
  ['Always allow', 1],
  ['Always allow', 2],
  ['Always deny', 2],
])('saves nothing when persistence is lost after %s is offered (check %i)', async (choice, available) => {
  const f = setup()
  for (let check = 0; check < available; check++) f.persistent.mockReturnValueOnce(true)
  f.answers.push(choice)
  await expect(f.access.select(f.agent('one'), f.client(), handle, app(), f.signal))
    .rejects.toMatchObject({ code: 'APP_ACCESS_DENIED' })
  expect(await f.read()).toEqual({})
})

it('records Always deny for an application with no earlier record', async () => {
  const f = setup()
  f.persistent.mockReturnValue(true)
  f.answers.push('Always deny')
  await expect(f.access.select(f.agent('one'), f.client(), handle, app(), f.signal))
    .rejects.toMatchObject({ code: 'APP_ACCESS_DENIED', message: expect.stringContaining('all future access') as string })
  expect((await f.read())[id('a')]).toMatchObject({ revoked: 1, alwaysDeny: grant() })
})

it('revokes every equivalent grant, stops running work and closes helpers on Always deny', async () => {
  const f = setup()
  f.persistent.mockReturnValue(true)
  const user = f.client()
  const failure = new Error('helper stuck')
  user.dispose.mockRejectedValue(failure)
  f.answers.push('Allow for this session')
  await f.access.select(f.agent('one'), user, handle, app('a', 'one'), f.signal)
  const running = f.access.run(user, handle, f.signal, signal => new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => { resolve() })
  }))
  const stopped = expect(running).rejects.toMatchObject({
    code: 'APP_ACCESS_DENIED', message: expect.stringContaining('all future access') as string,
  })
  const logger = vi.spyOn(f.ctx.logger, 'error')
  f.ask.mockImplementationOnce(async () => {
    const applications = await f.read()
    await f.write({ ...applications, [id('c')]: record({ attributes: { bundle: ['one'] } }) })
    return { answers: [{ id: 'cua-app-access', selected: ['Always deny'] }] }
  })
  // A record that joins the group after the locks are chosen forces another locking pass.
  const lock = f.store.withApplication.bind(f.store)
  let joined = false
  const locks = vi.spyOn(f.store, 'withApplication').mockImplementation(async (member, signal, operation) => {
    if (!joined && member === id('a') && f.ask.mock.calls.length === 2) {
      joined = true
      const applications = await f.read()
      await f.write({ ...applications, [id('d')]: record({
        attributes: { bundle: ['one'] }, sessions: { old: session('allow', 'd'), no: session('deny', 'd') },
      }) })
    }
    return lock(member, signal, operation)
  })
  await expect(f.access.select(f.agent('two'), f.client(), handle, app('b', 'one'), f.signal))
    .rejects.toMatchObject({ code: 'APP_ACCESS_DENIED' })
  await stopped
  expect(locks.mock.calls.map(call => call[0])).toContain(id('d'))
  const applications = await f.read()
  expect(applications[id('a')]).toMatchObject({
    revoked: 1, alwaysDeny: grant(), sessions: { one: { decision: 'ask', revision: 2 } },
  })
  expect(applications[id('d')]?.sessions).toMatchObject({
    old: { decision: 'ask', revision: 2 }, no: { decision: 'deny', revision: 1 },
  })
  expect(user.dispose).toHaveBeenCalled()
  expect(logger).toHaveBeenCalledWith('dsh-cua helper cleanup failed after persistent denial: %s', failure)
})

it('propagates a saved denial to equivalent grants before refusing', async () => {
  const f = setup()
  await f.write({
    [id('a')]: record({ attributes: { bundle: ['one'] }, alwaysDeny: grant() }),
    [id('b')]: record({ attributes: { bundle: ['one'] }, sessions: { old: session('allow', 'b') } }),
    [id('c')]: record({ attributes: { bundle: ['one'] } }),
  })
  const agent = f.agent('one')
  await expect(f.access.select(agent, f.client(), handle, app('b', 'one'), f.signal))
    .rejects.toMatchObject({ code: 'APP_ACCESS_DENIED' })
  const synced = await f.read()
  expect(synced[id('b')]).toMatchObject({ revoked: 1, sessions: { old: { decision: 'ask', revision: 2 } } })
  expect(synced[id('c')]?.revoked).toBe(0)
  await expect(f.access.select(agent, f.client(), handle, app('b', 'one'), f.signal))
    .rejects.toMatchObject({ code: 'APP_ACCESS_DENIED' })
  expect(await f.read()).toEqual(synced)
  expect(f.ask).not.toHaveBeenCalled()
})

it('serializes one agent\'s selections of the same application and lets others proceed', async () => {
  const f = setup()
  const agent = f.agent('one'), client = f.client()
  const reply = Promise.withResolvers<AskUserQuestionAnswer>()
  f.ask.mockReturnValueOnce(reply.promise)
  f.answers.push('Allow for this session')
  const first = f.access.select(agent, client, handle, app('a', 'one'), f.signal)
  const same = f.access.select(agent, client, second, app('b', 'one'), f.signal)
  await f.access.select(agent, client, 'app-3' as CuaAppHandle, app('c'), f.signal)
  reply.resolve({ answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  await Promise.all([first, same])
  expect(f.ask).toHaveBeenCalledTimes(2)
  expect((await f.read())[id('a')]?.sessions.one?.revision).toBe(1)
})

it('cancels pending consent and waits for running operations on disposal', async () => {
  const f = setup()
  const client = f.client()
  f.answers.push('Allow for this session')
  await f.access.select(f.agent('one'), client, handle, app(), f.signal)
  const finish = Promise.withResolvers<undefined>()
  const started = Promise.withResolvers<AbortSignal>()
  const running = f.access.run(client, handle, f.signal, async (signal) => {
    started.resolve(signal)
    await finish.promise
  })
  const failed = expect(running).rejects.toMatchObject({ name: 'AbortError' })
  const signal = await started.promise
  let disposed = false
  const disposal = f.access.dispose().then(() => { disposed = true })
  expect(signal.aborted).toBe(true)
  await f.read()
  expect(disposed).toBe(false)
  finish.resolve(undefined)
  await Promise.all([failed, disposal])
  await expect(f.access.run(client, handle, f.signal, async () => 1)).rejects.toMatchObject({ code: 'APP_ACCESS_REQUIRED' })
  await expect(f.access.revoke(id('a'))).rejects.toMatchObject({ name: 'AbortError' })
})
