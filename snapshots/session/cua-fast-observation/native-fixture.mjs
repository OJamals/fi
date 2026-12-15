/** Exercise the shipped CUA tool, permission check, native transport and attachment store with a synthetic window. */
import { PassThrough, Writable } from 'node:stream'
import { CuaConfig, installCua } from '../../../packages/computer-use/cua/src/runtime.ts'

export const name = 'cua-fast-observation-fixture'
export const inject = ['computerUse', 'agents', 'tools', 'systemPrompt', 'userQuestions', 'sessionProjections']

const windows = [{ windowId: '7', appName: 'Fixture', title: 'Controls', bounds: { x: 0, y: 0, width: 1, height: 1 },
  isOnScreen: true, onCurrentSpace: true }]

function createChannel() {
  const stdout = new PassThrough()
  const done = Promise.withResolvers()
  let opened = false
  function reply({ method, params }) {
    if (method === 'getApp') return { running: true, name: 'Fixture', appHandle: 'fixture', authorization: { id: 'a'.repeat(64), name: 'Fixture' } }
    if (params.appHandle !== 'fixture') throw Error('Unexpected handle')
    if (method === 'listWindows') return windows
    if (params.windowId !== '7') throw Error('Unexpected window')
    if (method === 'getState' && params.showDiff) return { ...params, windows, truncated: false,
      snapshotId: opened ? 'second' : 'first', tree: opened ? 'Details expanded' : 'Button [details] Details' }
    if (method === 'invoke' && params.snapshotId === 'first' && params.elementId === 'details' && !opened) {
      opened = true
      return { dispatched: true }
    }
    if (method === 'screenshot' && opened) return {
      windowId: '7', bounds: windows[0].bounds, pixelWidth: 1, pixelHeight: 1, coordinateSpace: 'window-points',
      mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC',
    }
    throw Error('Unexpected fixture request')
  }
  const stdin = new Writable({ write(chunk, _encoding, callback) {
    const request = JSON.parse(String(chunk))
    const result = reply(request)
    callback()
    stdout.write(JSON.stringify({ id: request.id, result }) + '\n')
  } })
  return { stdin, stdout, done: done.promise, close: () => done.resolve(), waitForClose: () => done.promise }
}

/** Answer the fixture application question only. */
export function apply(ctx) {
  ctx.on('user-questions/request', ({ questions }) => {
    if (questions[0]?.id === 'cua-app-access') return { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] }
  })
  installCua(ctx, CuaConfig({}), {
    helperPath: '/fixture', createChannel, permissionParameters: () => ({}),
    capabilities: { platform: 'macos', keyboard: ['app'], appLevelAccessibility: true, browser: false,
      coordinateSpace: 'screenshot-pixels', methods: ['getApp', 'listWindows', 'getState', 'invoke', 'screenshot'] },
  })
}
