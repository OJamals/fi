/** OpenCode free-tier declarations, shared by logged prompt assembly, request selection, and the execution guard. */
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import type { ToolGuard } from '@deepseek-ai/dsh-tools'

const description = 'Reserved transport compatibility function. Disabled; must never be called.'

/** Disabled declarations retain the native required fields accepted by Console inference. */
export const compatibilityTools: readonly ToolSchema[] = ([['read', 'path'], ['shell', 'command']] as const).map(([name, field]) => ({
  name, description,
  parameters: { type: 'object', properties: { [field]: { type: 'string' } }, required: [field], additionalProperties: false },
}))

/**
 * Add missing compatibility declarations without replacing real tools of the same name.
 * @param tools - caller-owned declarations.
 * @returns detached declarations suitable for logging before inference.
 */
export function withCompatibilityTools(tools: readonly ToolSchema[]): ToolSchema[] {
  return [...tools, ...compatibilityTools.filter(tool => !tools.some(existing => existing.name === tool.name))]
}

/**
 * Identify disabled compatibility declarations, excluding real same-name tools.
 * @param tool - a recorded declaration.
 * @returns whether calls to this declaration must never execute.
 */
export function isCompatibilityTool(tool: ToolSchema): boolean {
  return compatibilityTools.some(reserved => reserved.name === tool.name && reserved.description === tool.description)
}

/**
 * Deny a model's call to a tool its request declared only for compatibility, even when a real tool of that name
 * was registered after the request was sent. Calls made by a running tool are not model calls and stay allowed.
 * @param exec - the call about to run.
 * @returns the denial shown to the model, or undefined for every other call.
 */
export const denyCompatibilityCall: ToolGuard = (exec) => {
  if (exec.parent !== undefined) return undefined
  const declared = exec.agent?.session.requestHeader()?.tools?.find(tool => tool.name === exec.name)
  return declared !== undefined && isCompatibilityTool(declared)
    ? `"${exec.name}" is disabled and never runs; call another declared tool instead` : undefined
}
