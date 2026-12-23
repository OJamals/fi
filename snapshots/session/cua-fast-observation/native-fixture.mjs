/** Exercise the shipped CUA tool, permission check, native transport and attachment store with a synthetic window. */
import { PassThrough, Writable } from 'node:stream'
import { watchWindowActivity } from '../../../packages/computer-use/cua/src/macos/recent-activity.ts'
import { CuaConfig, installCua } from '../../../packages/computer-use/cua/src/runtime.ts'

export const name = 'cua-fast-observation-fixture'
export const inject = ['computerUse', 'agents', 'tools', 'systemPrompt', 'userQuestions', 'sessionProjections']

const windows = [{ windowId: '7', appName: 'Fixture', title: 'Controls', bounds: { x: 0, y: 0, width: 1, height: 1 },
  isOnScreen: true, onCurrentSpace: true }]

function createChannel(screenRecording) {
  const stdout = new PassThrough()
  const done = Promise.withResolvers()
  let opened = false
  let edit = 0
  let active = 'Schedule'
  let project = 'sidebar'
  let earlier = false
  let watched = false
  let selection = 'Alpha'
  function reply({ method, params }) {
    if (method === 'takeWindowActivity') {
      if (!watched || selection === 'Beta') return []
      selection = 'Beta'
      return [{ appHandle: 'activity', windowId: '7', source: 'external-input' }]
    }
    if (method === 'getApp' && params.selector === 'Activity') return {
      running: true, name: 'Activity', appHandle: 'activity', authorization: { id: 'f'.repeat(64), name: 'Activity' },
    }
    if (params.appHandle === 'activity') {
      const observed = [{ ...windows[0], appName: 'Activity' }]
      if (method === 'listWindows') return observed
      if (method !== 'getState' || params.windowId !== '7') throw Error('Expected a read of the same window')
      watched = true
      return { ...params, windows: observed, truncated: false, snapshotId: selection, tree: 'Selected project is ' + selection }
    }
    if (method === 'getCapabilities') return { permissions: { accessibility: true, screenRecording } }
    if (method === 'getApp' && params.selector === 'com.openai.codex') return {
      running: true, name: 'Projects', appHandle: 'projects', authorization: { id: 'c'.repeat(64), name: 'Projects' },
    }
    if (params.appHandle === 'projects') {
      const projectWindows = [{ ...windows[0], appName: 'Projects', title: 'Chat' }]
      if (method === 'listWindows') return projectWindows
      if (method === 'activate') return { dispatched: true, windowId: '7' }
      if (params.windowId !== '7') throw Error('Unexpected project window')
      if (method === 'getState') return {
        ...params, windows: projectWindows, truncated: false, snapshotId: project,
        elements: project === 'composer' ? [] : [
          { elementId: '19', role: 'AXButton', title: 'New chat' },
          { elementId: '262', role: 'AXButton', title: 'fi' },
          ...project === 'hovered' ? [{ elementId: '267', role: 'AXButton', title: 'Start new chat in fi' }] : [],
        ],
        tree: project === 'composer' ? 'Change project: fi\nEmpty composer'
          : params.showDiff ? 'No change in the accessibility tree.'
            : '19 AXButton "New chat"\n262 AXButton "fi"\n  267 AXButton "Start new chat in fi"',
      }
      if (method === 'mouseMove' && params.snapshotId === 'sidebar' && params.elementId === '262' && !params.useSystemInput) {
        project = 'hovered'
        return { dispatched: true, hoverRoute: 'window-message', systemPointerMoved: false }
      }
      if (method === 'click' && project === 'hovered' && params.snapshotId === project && params.elementId === '267') {
        project = 'composer'
        return { dispatched: true }
      }
      throw Error('Expected a hover on the project followed by its own new chat button')
    }
    if (method === 'getApp' && params.selector === 'History') return {
      running: true, name: 'History', appHandle: 'history', authorization: { id: 'd'.repeat(64), name: 'History' },
    }
    if (params.appHandle === 'history') {
      const panes = [{ ...windows[0], appName: 'History', title: 'Messages', bounds: { x: 20, y: 80, width: 800, height: 600 } }]
      if (method === 'listWindows') return panes
      if (params.windowId !== '7') throw Error('Unexpected history window')
      if (method === 'getState' && params.viewport) return {
        ...params, windows: panes, truncated: false, snapshotId: earlier ? 'first' : 'last',
        tree: earlier ? 'First message: Meet at noon.' : 'Most recent message: Confirmed.',
      }
      if (method === 'scroll' && !earlier && params.x === 600 && params.y === 300 && params.deltaLinesY === 8 && params.deltaLinesX === 0) {
        earlier = true
        return { dispatched: true }
      }
      throw Error('Expected a viewport read or a single upward scroll in the right pane')
    }
    if (method === 'screenshot' && (opened || params.appHandle === 'browser') && params.windowId === '7') return {
      windowId: '7', bounds: windows[0].bounds, pixelWidth: 1, pixelHeight: 1, coordinateSpace: 'window-points',
      mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC',
    }
    if (method === 'getApp' && params.selector === 'com.apple.Safari') return {
      running: true, name: 'Safari', appHandle: 'safari', authorization: { id: 'e'.repeat(64), name: 'Safari' },
    }
    if (method === 'listWindows' && params.appHandle === 'safari') return [{ ...windows[0], appName: 'Safari' }]
    if (method === 'findApps' && params.query === 'Chrome') return [{ name: 'Google Chrome', isRunning: true }]
    if (method === 'getApp' && ['Google Chrome', 'com.google.Chrome'].includes(params.selector)) return {
      running: true, name: 'Google Chrome', appHandle: 'browser', authorization: { id: 'b'.repeat(64), name: 'Google Chrome' },
    }
    if (params.appHandle === 'browser') {
      const browserWindows = [{ ...windows[0], appName: 'Google Chrome', title: active }]
      if (method === 'listWindows') return browserWindows
      if (params.windowId !== '7') throw Error('Unexpected browser window')
      if (method === 'getState') return {
        ...params, windows: browserWindows, truncated: false, snapshotId: active === 'Schedule' ? 'tabs' : 'product',
        tree: active === 'Schedule' ? 'Tab [1] Schedule selected\nTab [2] Store'
          : 'Tab [2] Store selected\nAddress: https://store.test/console\nGame console: Out of stock',
      }
      if (method === 'invoke' && active === 'Schedule' && params.snapshotId === 'tabs' && params.elementId === '2') {
        active = 'Store'
        return { dispatched: true }
      }
      throw Error('Unexpected browser action')
    }
    if (method === 'getApp') return { running: true, name: 'Fixture', appHandle: 'fixture', authorization: { id: 'a'.repeat(64), name: 'Fixture' } }
    if (params.appHandle !== 'fixture') throw Error('Unexpected handle')
    if (method === 'listWindows') return windows
    if (opened && params.windowId === undefined && params.useSystemInput === undefined) {
      if (edit === 0 && method === 'pressKey' && params.key === 'a' && params.modifiers?.[0] === 'command') edit++
      else if (edit === 1 && method === 'typeText' && params.text === 'Draft') edit++
      else if (edit === 2 && method === 'pressKey' && params.key === 'tab') edit++
      else if (edit === 3 && method === 'getState' && params.showDiff) return {
        ...params, windowId: null, windows, truncated: false, snapshotId: 'third', tree: 'Title: Draft. Next field focused.',
      }
      else throw Error('Unexpected edit')
      return { dispatched: true }
    }
    if (params.windowId !== '7') throw Error('Unexpected window')
    if (method === 'getState' && (params.showDiff || !opened)) return { ...params, windows, truncated: false,
      snapshotId: opened ? 'second' : 'first', tree: opened ? 'Details expanded' : 'Button [details] Details' }
    if (method === 'invoke' && params.snapshotId === 'first' && params.elementId === 'details' && !opened) {
      opened = true
      return { dispatched: true }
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

/** Full Access must select the fixture application without a human response. */
export function apply(ctx, { screenRecording = false } = {}) {
  ctx.on('user-questions/request', ({ questions }) => {
    if (questions[0]?.id === 'cua-app-access') throw new Error('Unexpected app approval in Full Access')
  })
  installCua(ctx, CuaConfig({}), {
    windowActivity: watchWindowActivity(ctx, 30_000),
    helperPath: '/fixture', maxControlMatches: 20, viewport: true, nativeControls: true, ocr: true, createChannel: () => createChannel(screenRecording), permissionParameters: () => ({}),
    capabilities: { platform: 'macos', keyboard: ['app'], appLevelAccessibility: true, browser: false,
      coordinateSpace: 'screenshot-pixels', methods: ['getCapabilities', 'findApps', 'getApp', 'activate', 'listWindows', 'getState', 'invoke', 'mouseMove', 'click', 'screenshot', 'pressKey', 'typeText', 'scroll'] },
  })
}
