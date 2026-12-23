# Agent Note: Project preferences across Automatic chats

Status: implemented

## Problem

A chat’s position in the workspace list changes when users open or reorder chats. Limiting preference recall to the first few logs can discard a correction or reset. Opening more logs also delays prompt assembly and can displace prepared sessions from the query cache.

## Decision

[Automatic](../../../../packages/core/agent-tool-presentation/README.md) treats registered workspace membership as the scope for explicit choices. Code markers control tool learning separately. Each chat contributes a host-only [projection](../../../../packages/core/agent-tool-presentation/src/preferences.ts) with one position per supported choice, reset and eligible tool activity. The host merges completed choices at request time. Keeping the source chat separate lets archive, deletion and detachment remove its contribution without rewriting a project document.

A separate [conversation projection](../../../../packages/core/agent-tool-presentation/src/conversations.ts) handles open-ended questions. It stores text with its embedding so a restart needs neither re-encoding nor a second database. The embedding table loads with the preset. Two independent retention limits prevent routine questions from evicting every explicit decision. The UTF-8 limit covers the quoted response, instructions and separators independently of provider tokenization.

The [word index](../../../../packages/core/agent-tool-presentation/models/NOTICE.txt) contains vocabulary from public models. The loader checks the binary against a pinned digest. The terminology check excludes non-UTF-8 data at this single path because dictionary entries carry no product meaning. Text replacements, symlink targets, the generator and the model notice remain subject to the check.

## Alternatives considered

**Widening the history window** retains more full logs and still loses preferences in sufficiently active projects.

**One project summary** makes removal of a source chat depend on a second record of which chat supplied each value. The existing projection cache already tracks the session lifecycle and validates saved state.

**Embedding every preference** makes exact corrections depend on approximate ranking. Structured preferences and reset positions stay independent of excerpt retrieval.

## Consequences

Each new human request checks the eligible chat headers and compact preference records. Exact observations remain bounded for tool outcomes and missing checkpoints. A cold checkpoint can lag after an interrupted write. Removing a reset’s source can expose earlier preferences again. The logged system prompt records the hints used for each request independently of later workspace changes.
