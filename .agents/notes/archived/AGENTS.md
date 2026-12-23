# AGENTS.md — Archived Agent Notes

Archived Agent Notes under the kind directories record historical decisions. Never edit, reformat, repair, delete or move a sealed note. Use active notes and documentation for current guidance.

Follow [dsh-archive-agent-notes](../../skills/dsh-archive-agent-notes/SKILL.md). Move the English file, insert `Archived: YYYY-MM-DD` below `Status: implemented`, and repair or remove inbound links. Leave outbound links untouched. Run `pnpm run verify-archived-agent-notes --write` to append hashes for new notes. Verification rejects changed or missing sealed notes, unknown kind folders and invalid archive metadata.

The version 2 manifest retains English notes. When the base manifest is version 1, the verifier reconstructs the removed language link to check each original English digest. This transition permits no other changes to the text. Subsequent comparisons use the version 2 seals directly.
