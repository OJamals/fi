/** Shared route selection for image-bearing tool results. */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution } from './index.ts'

/**
 * Resolve image input for the current account, probing only when metadata is missing.
 * @param ctx - tool context with an optional model service.
 * @param execution - the caller and cancellation signal for this tool invocation.
 * @returns the latest routed model and its image support, or undefined without a route.
 * An inconclusive check leaves support unknown. Preparation failures reject.
 */
export async function resolveToolImageInput(ctx: Context, execution: Readonly<ToolExecution>): Promise<{
  provider: string
  model: string
  supportsImages: boolean | undefined
} | undefined> {
  const { agent, signal } = execution
  const routed = agent?.session.requestHeader()?.config
  const provider = routed?.provider ?? agent?.options.provider
  const model = routed?.model ?? agent?.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) return undefined
  const supportsImages = await llm.resolveImageInput(provider, model, signal)
  return { provider, model, supportsImages }
}
