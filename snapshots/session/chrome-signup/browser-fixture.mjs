/** Replay a background assignment with Desktop's real tool and adaptive SDK. */
import * as presentation from '../../../packages/core/agent-tool-presentation/src/index.ts'
import { registerChromeTool } from '../../../apps/desktop-host/src/chrome-tool.ts'

export const name = 'chrome-signup-fixture'
export const inject = ['tools', 'systemPrompt', 'ptcRuntime', 'permissionPresets']

export function apply(ctx) {
  const tab = { tabId: 22, title: 'Signup', origin: 'https://signup.test', active: false, assigned: false }
  let clicked = false
  const dispatch = async (_owner, input) => {
    if (input.op === 'list') return { tabs: [tab], more: false }
    if (input.tabId !== tab.tabId) throw Error('Wrong tab')
    if (input.op === 'assign') {
      tab.assigned = true
      return tab
    }
    if (!tab.assigned) throw Error('Tab is unavailable')
    if (input.op === 'read') return { tabId: tab.tabId, title: tab.title, url: tab.origin + '/',
      snapshot: clicked ? 'ba58d7df-5a4a-4aa8-89cd-47c874f9aeba' : 'ec14d502-1014-49fb-8f00-bd1cca824928',
      content: clicked ? 'Enter your email' : 'Get started', truncated: false,
      targets: clicked ? [{ target: 0, kind: 'fill', label: 'Email' }] : [{ target: 0, kind: 'click', label: 'Sign up' }] }
    if (input.op === 'click') {
      clicked = true
      if (input.expect !== 'Enter your email') throw Error('Missing result check')
      return { tabId: tab.tabId, done: true, dispatched: true, verification: 'matched',
        observation: await dispatch(_owner, { op: 'read', tabId: tab.tabId }) }
    }
    else if (input.op === 'release') tab.assigned = false
    else throw Error('Unexpected browser operation')
    return { tabId: tab.tabId, done: true }
  }
  ctx.effect(() => registerChromeTool(ctx, dispatch, () => {}))
  ctx.on('agent/created', async ({ agent }) => {
    await agent.ctx.plugin(presentation, { mode: 'ptc', adaptive: true }).await()
  })
}
