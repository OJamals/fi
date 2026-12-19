/** Apply Desktop's adaptive tool presentation to the headless agent that owns the test browser. */
import * as presentation from '../../../packages/core/agent-tool-presentation/src/index.ts'
import * as fixture from '../cua-fast-observation/native-fixture.mjs'

export const name = 'cua-browser-tab-fixture'
export const inject = [...fixture.inject, 'ptcRuntime']

export function apply(ctx) {
  fixture.apply(ctx)
  ctx.on('agent/created', async ({ agent }) => {
    await agent.ctx.plugin(presentation, { mode: 'ptc', adaptive: true }).await()
  })
}
