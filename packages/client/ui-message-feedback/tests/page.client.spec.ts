/**
 * The node half publishes two page facts on every index render: whether the
 * Host's telemetry backend shares feedback, and the configured report address.
 */
import { Context } from '@deepseek-ai/cordis'
import type { IndexInjection } from '@deepseek-ai/dsh-host-webserver'
import type { SessionTelemetrySharingStatus } from '@deepseek-ai/dsh-session-telemetry'
import { afterEach, describe, expect, it } from 'vitest'
import { apply, Config } from '../src/index.ts'
import { FEEDBACK_PAGE_GLOBAL } from '../src/page.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

/** Mount the node half beside an optional telemetry backend and render one index table. */
async function published(config: Parameters<typeof Config>[0], sharing?: SessionTelemetrySharingStatus): Promise<IndexInjection[]> {
  const ctx = new Context()
  contexts.push(ctx)
  apply(ctx, Config(config))
  // The backend mounts after this plugin: the facts are read when a page is served.
  if (sharing !== undefined) ctx.provide('sessionTelemetry', { sharing } as never)
  const table: IndexInjection[] = []
  await ctx.parallel('webserver/index-inject', table)
  return table
}

describe('feedback page facts', () => {
  it.each([
    [undefined, true],
    ['disabled', true],
    ['feedback-only', false],
    ['full', false],
  ] as const)('with telemetry sharing %s, reports localOnly %s', async (sharing, localOnly) => {
    expect(await published({}, sharing)).toEqual([
      { kind: 'global', name: FEEDBACK_PAGE_GLOBAL, value: { localOnly } },
    ])
  })

  it('publishes the configured report address', async () => {
    expect(await published({ reportUrl: 'https://tracker.example/new?title=Report' })).toEqual([
      { kind: 'global', name: FEEDBACK_PAGE_GLOBAL, value: { localOnly: true, reportUrl: 'https://tracker.example/new?title=Report' } },
    ])
  })

  it.each(['http://tracker.example/new', 'javascript:alert(1)', 'https://', 'tracker.example/new', ''])(
    'refuses the report address %j at load', (reportUrl) => {
      expect(() => Config({ reportUrl })).toThrow()
    },
  )
})
