/** Contributions to one registry stay independent while its snapshot has no duplicates. */
import { expect, it, vi } from 'vitest'
import { createLabelledIds } from '../src/index.ts'

const plain = (_id: string, name: string) => name

it('publishes shared ids until their last contributor leaves', () => {
  const ids = createLabelledIds('fixture: ids')
  const changed = vi.fn()
  ids.store.subscribe(changed)
  const first = ids.register(['a', 'b'], plain)
  const second = ids.register(['b', 'c'], plain)
  expect(ids.store.getSnapshot()).toEqual(['a', 'b', 'c'])
  first()
  expect(ids.store.getSnapshot()).toEqual(['b', 'c'])
  second()
  second()
  expect(ids.store.getSnapshot()).toEqual([])
  expect(changed).toHaveBeenCalled()
})

it('labels an id through its first contributor and returns other names unchanged', () => {
  const ids = createLabelledIds('fixture: ids')
  const dispose = ids.register(['a'], (id, name) => `${id}:${name}`)
  ids.register(['a'], (_id, name) => name.toUpperCase())
  expect(ids.label('a', 'name')).toBe('a:name')
  dispose()
  expect(ids.label('a', 'name')).toBe('NAME')
  expect(ids.label('unknown', 'name')).toBe('name')
})

it.each([[['']], [[' ']], [['a', 'a']]])('rejects %j without publishing', (invalid) => {
  const ids = createLabelledIds('fixture: ids')
  expect(() => ids.register(invalid, plain)).toThrow('fixture: ids must be non-empty and unique')
  expect(ids.store.getSnapshot()).toEqual([])
})
