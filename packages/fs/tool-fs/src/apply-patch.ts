/** Codex-style multi-file patch tool over the guarded patch executor. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { executePatch } from './patch/index.ts'
import { patchOutputSchema, patchToolValue, renderPatch, patchPresentationMeta } from './apply-patch-output.ts'
import { presentPatchCall, presentPatchResult } from './apply-patch-presentation.ts'
import type { FsEscalationArgs, FsSandboxController } from './sandbox.ts'

/** Model arguments after tool-schema validation. */
interface ApplyPatchArgs extends FsEscalationArgs { input: string }

/**
 * Register the patch tool and scope-aware guidance using the shared mutation controller.
 * @param ctx - plugin effect scope and filesystem services.
 * @param sandbox - per-call policy resolver and denial mapper.
 */
export function applyApplyPatchTool(ctx: Context, sandbox: FsSandboxController): void {
  ctx.systemPrompt.section({
    name: 'tool:apply_patch', order: ctx.systemPrompt.getSectionOrder('TOOL_APPLY_PATCH'),
    text: ({ scope }) => ctx.tools.get('apply_patch', scope) === undefined ? ''
      : 'Use apply_patch for multi-file or multi-hunk changes. Read existing targets first. Preflight failures change nothing. After a partial failure, re-read affected files before retrying.',
  })
  ctx.tools.register(defineTool({
    name: 'apply_patch',
    deniedWith: ['write', 'edit'],
    description: 'Add, update, move or delete UTF-8 files in one patch.',
    parameters: {
      // Named `input` as in the Codex apply_patch tool; models trained on it send that key.
      input: { type: 'string', required: true,
        description: 'Start with *** Begin Patch and end with *** End Patch. Use *** Add File: path (+ lines), '
          + '*** Delete File: path, or *** Update File: path with optional *** Move to: path. '
          + 'Use @@ hunks with space for context, - for removal and + for addition. '
          + '*** End of File anchors the last hunk. Paths are session-relative.',
      },
      ...sandbox.escalationModes.length > 0 ? sandbox.schemaFields() : {},
    },
    output: {
      schema: patchOutputSchema,
      render: (_args, value) => [{ type: 'text', text: renderPatch(value) }],
      presentationMeta: (_args, value) => patchPresentationMeta(value),
    },
    async execute(args: ApplyPatchArgs, exec) {
      const sandboxPolicy = await sandbox.resolvePolicy('apply_patch', args, exec)
      return patchToolValue(await executePatch(ctx, sandbox, exec, { patch: args.input, sandboxPolicy }))
    },
    presentCall: args => presentPatchCall(args.input),
    presentResult: (_args, result) => presentPatchResult(result),
  }))
}
