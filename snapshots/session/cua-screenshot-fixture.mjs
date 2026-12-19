/** Apply Desktop's adaptive tool presentation to the headless agent that owns the test browser. */
import * as presentation from '../../packages/core/agent-tool-presentation/src/index.ts'
import * as fixture from './cua-fast-observation/native-fixture.mjs'

export const name = 'cua-screenshot-browser'
export const inject = [...fixture.inject, 'ptcRuntime']

export function apply(ctx) {
  fixture.apply(ctx, { screenRecording: true })
  ctx.on('agent/created', async ({ agent }) => {
    await agent.ctx.plugin(presentation, { mode: 'ptc', adaptive: true }).await()
  })
}

export const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWNgZGIGAAAOAAeCcsnOAAAAAElFTkSuQmCC'

export const code = [
  'const caps = await tools.cua({method:"getCapabilities",params:{}})',
  'if (!caps.methods.includes("screenshot")) throw Error("Screenshot method missing")',
  'for (const selector of ["com.apple.Safari", "com.google.Chrome"]) {',
  '  const app = await tools.cua({method:"getApp",params:{selector},observe:"windows"})',
  '  if (!app.result.screenshotAvailable) throw Error("Screenshot unavailable for " + selector)',
  '  if (selector === "com.google.Chrome") await tools.cua({method:"screenshot",params:{appHandle:app.result.appHandle,windowId:app.observation[0].windowId}})',
  '}',
  'return "Captured Chrome"',
].join('\n')
