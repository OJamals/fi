/** The readback phase is cancellable and treats unavailable state as inconclusive. */
import { expect, it, vi } from 'vitest'
import { controlState, verificationPlan, verifyControl } from '../src/control-verification.ts'

const target = { appHandle: 'fixture', windowId: '7', snapshotId: 'fresh', elementId: '262' }
const observed = { ...target, role: 'AXButton', focused: false, enabled: true, expanded: null, selected: false }
const plan = verificationPlan({ property: 'expanded', equals: true, timeoutMs: 1000 }, target)

it('does not infer false or keep polling when a control does not expose a flag', async () => {
  const read = vi.fn(async () => observed)
  expect(await verifyControl(plan, 50, new AbortController().signal, read)).toMatchObject({
    verification: 'unknown', observation: observed, observationError: 'PROPERTY_UNAVAILABLE',
  })
  expect(read).toHaveBeenCalledOnce()
})

it('propagates owner cancellation during readback', async () => {
  const owner = new AbortController()
  const reason = new Error('owner closed')
  const read = vi.fn(async (signal: AbortSignal) => {
    owner.abort(reason)
    signal.throwIfAborted()
  })
  await expect(verifyControl(plan, 50, owner.signal, read)).rejects.toBe(reason)
  expect(read).toHaveBeenCalledOnce()
})

it('rejects unexpected response fields or changed references', () => {
  for (const change of [{ value: 'private' }, { appHandle: 'other' }, { snapshotId: 'other' }, { elementId: '42' }]) {
    expect(() => controlState({ ...observed, ...change }, target)).toThrow(expect.objectContaining({ code: 'NATIVE_PROTOCOL' }))
  }
})

it('keeps a native or transport failure independent of an earlier action', async () => {
  const read = vi.fn(async () => { throw new Error('offline') })
  expect(await verifyControl(plan, 50, new AbortController().signal, read)).toEqual({
    verification: 'unknown', observationError: 'OBSERVATION_FAILED',
  })
  expect(read).toHaveBeenCalledOnce()
})
