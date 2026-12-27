/**
 * Agent-plane presentation selector: the row an agent preset carries to say
 * which form of its tools the model sees.
 *
 * The tool registry itself stays on the host plane — the agent loop's
 * scheduler, the API proxy's presenters, and every tool plugin are all its
 * consumers, so it cannot move into a preset. What a preset CAN own is the
 * presentation: `ctx.tools.presentAs()` declares it for the mounting SCOPE,
 * which is the preset's standing mount, so the declaration covers every agent
 * joined to that preset and a PTC mode preset runs beside native ones in one
 * process. One row per composition, not one per session.
 *
 * A PTC mode needs a TypeScript PTC runtime, which is a host-plane service
 * ([`dsh-ptc-runtime-node`](../../../ptc-runtime/ptc-runtime-node/README.md)).
 * This row therefore waits for it rather than assuming it: a preset selecting
 * PTC mode against a deployment that composes no runtime fails at mount, named
 * in the preset's own activation audit, instead of at the first prompt.
 * @module @deepseek-ai/dsh-agent-tool-presentation
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { ToolPresentationMode } from '@deepseek-ai/dsh-tools'
// Type-only: brings the `ctx.tools` Context merge into this program.
import type {} from '@deepseek-ai/dsh-tools'
import { StaticModel } from 'mini-semantic-search'
import { conversationProjection } from './conversations.ts'
import { loadRelations } from './relations.ts'
import { installAdaptiveSdk } from './adaptive.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * Hints and excerpts recalled from other chats in the project. Readers can preserve the text without recognizing the source.
     * @persistenceAttribution
     */
    'project-memory': { kind: 'project-memory' } & Extract<ContextFormed, { form: 'recall' }>
  }
}

/** Cordis plugin name. */
export const name = 'tool-presentation'

/**
 * Required services. `ptcRuntime` is NOT listed: a `native` row must mount in
 * a deployment that composes no runtime, and the mode-dependent wait is
 * declared inside {@link apply} instead.
 */
export const inject = ['tools']

/** How project memory is delivered to adaptive PTC agents. */
export type ProjectMemoryMode = 'auto' | 'on-demand'

/** Plugin config. */
export interface Config {
  /**
   * The form this agent's model sees. `native` sends every visible schema,
   * `ptc` sends only `run_code` plus a generated SDK, `both` sends both.
   * Required rather than defaulted: the deployment default is what a preset
   * without this row already gets, so an omitted value would mean the row was
   * composed for nothing.
   */
  mode: ToolPresentationMode
  /** Show full SDK documentation for relevant tools and look up others on demand. */
  adaptive?: boolean
  /** Recent human requests used for SDK selection, including the current input. */
  requestWindow?: number
  /** Share checkpointed preferences across registered project chats, including folders without code markers. */
  workspacePreferences?: boolean
  /**
   * `'auto'` (default) sends relevant project hints and excerpts with each request and exposes
   * `recall_memory` on demand; `'on-demand'` sends none and exposes `recall_memory`
   * in the SDK so the model pulls project memory only when needed.
   */
  memoryMode?: ProjectMemoryMode
  /** Maximum UTF-8 bytes of project conversation excerpts and framing. Zero disables semantic recall. */
  semanticMemoryBytes?: number
  /** Maximum number of prior exchanges to send with a request. */
  semanticMemoryItems?: number
  /** Maximum exchanges to check for independent word associations when sentence retrieval returns nothing. */
  semanticMemoryCandidates?: number
  /** Minimum similarity including the exact term bonus, unless more than half of the query terms match. */
  semanticMemoryThreshold?: number
  /** Other session logs to inspect for recent evidence. Zero disables all history recall. */
  memorySessions?: number
  /** Maximum recent events examined per chat. */
  memoryEvents?: number
  /** Maximum extra SDK declarations selected from successful experience. */
  learnedTools?: number
  /** Workspace entries that identify a code project, relative to the working directory. */
  projectMarkers?: string[]
}

const DEFAULT_SEMANTIC_CANDIDATES = 24
const DEFAULT_SEMANTIC_ITEMS = 2
const DEFAULT_SEMANTIC_THRESHOLD = 0.4
const DEFAULT_REQUEST_WINDOW = 2
const DEFAULT_MEMORY_EVENTS = 256
const DEFAULT_LEARNED_TOOLS = 2

/** Runtime schema. */
export const Config: z<Config> = z.object({
  mode: z.union(['native', 'ptc', 'both'] as const).required(),
  adaptive: z.boolean(),
  requestWindow: z.natural().min(1).default(DEFAULT_REQUEST_WINDOW),
  workspacePreferences: z.boolean().default(false),
  memoryMode: z.union(['auto', 'on-demand'] as const).default('auto'),
  semanticMemoryBytes: z.natural().max(4096).default(0),
  semanticMemoryItems: z.natural().min(1).max(6).default(DEFAULT_SEMANTIC_ITEMS),
  semanticMemoryCandidates: z.natural().min(1).max(128).default(DEFAULT_SEMANTIC_CANDIDATES),
  semanticMemoryThreshold: z.number().min(0.05).max(1).default(DEFAULT_SEMANTIC_THRESHOLD),
  memorySessions: z.natural().max(32).default(0),
  memoryEvents: z.natural().min(1).max(2048).default(DEFAULT_MEMORY_EVENTS),
  learnedTools: z.natural().max(8).default(DEFAULT_LEARNED_TOOLS),
  projectMarkers: z.array(z.string().pattern(/^(?!\.{1,2}$)[^/\\]+$/)),
})

/**
 * Declare the tool presentation for every agent this composition covers.
 * @param ctx - the mounting composition's scope context (a preset's standing scope).
 * @param config - the selected presentation.
 * @returns Resolves after any required local embedding table loads and the presentation is declared.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  if (config.adaptive && config.mode !== 'ptc') throw new Error('Adaptive SDK documentation requires mode: ptc')
  if (config.semanticMemoryBytes && (!config.adaptive || !config.workspacePreferences)) {
    throw new Error('Semantic memory requires adaptive mode and workspacePreferences')
  }
  if (config.memoryMode === 'on-demand' && !config.adaptive) {
    throw new Error('On-demand project memory requires adaptive mode')
  }
  if (config.memoryMode === 'on-demand' && !config.memorySessions) {
    throw new Error('On-demand project memory requires a positive memorySessions budget')
  }
  if (config.mode === 'native') {
    ctx.tools.presentAs('native')
    return
  }
  // The wait is the loud failure: an entry still pending on `ptcRuntime` is
  // what `dsh-agent-preset-registry` reports as an unusable row, naming this id.
  if (config.adaptive) {
    const bytes = config.semanticMemoryBytes ?? 0
    const model = bytes && config.memorySessions ? await StaticModel.load() : undefined
    if (ctx.fiber.uid === null) return
    ctx.inject(['ptcRuntime', 'sessionProjections'], (scope: Context) => {
      installAdaptiveSdk(scope, {
        markers: config.projectMarkers ?? [], window: config.requestWindow ?? DEFAULT_REQUEST_WINDOW,
        workspacePreferences: config.workspacePreferences ?? false,
        memoryMode: config.memoryMode ?? 'auto',
        sessions: config.memorySessions ?? 0, events: config.memoryEvents ?? DEFAULT_MEMORY_EVENTS,
        tools: config.learnedTools ?? DEFAULT_LEARNED_TOOLS,
        ...model && { semantic: {
          model, projection: conversationProjection(model), bytes, loadRelations,
          items: config.semanticMemoryItems ?? DEFAULT_SEMANTIC_ITEMS,
          candidates: config.semanticMemoryCandidates ?? DEFAULT_SEMANTIC_CANDIDATES,
          threshold: config.semanticMemoryThreshold ?? DEFAULT_SEMANTIC_THRESHOLD,
        } },
      })
    })
    return
  }
  ctx.inject(['ptcRuntime'], (runtimeCtx: Context) => {
    runtimeCtx.tools.presentAs(config.mode)
  })
}
