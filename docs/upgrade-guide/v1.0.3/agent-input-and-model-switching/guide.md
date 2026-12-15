---
kind: upgrade-guide
description: "Host inbox readers must select queues, and prompt callers must give distinct submissions distinct request IDs."
---

# Update inbox readers and model switching

English | [中文](guide.zh.md)

## Change

The Host inbox projection separates queued and claimed messages. Preparation failures return unstarted messages to the queue. Prompt retries with the same request ID remain idempotent after delivery. Automatic compaction checks the selected model before switching and scales default headroom to the available window.

Saving **Chat settings** writes a required `model/options` event. Existing chats keep their previous behavior until edited. Older builds cannot open logs that contain this event.

## Migration

1. Read `ctx.sessionProjections.stateOf(session, 'inbox').queues` on the Host. The Client still receives queues directly. Use `agent.inbox.clear()` to discard restored input deliberately.
2. Reuse a request ID only for retries of one submission. Assign a new ID when the user submits again.
3. Load `@deepseek-ai/dsh-session-projection` before `compaction-basic`. Check explicit `headroomTokens` and output caps against each adapter’s `contextWindow`. If `MODEL_SWITCH_COMPACTION_FAILED` occurs, correct the configuration or choose a larger model before retrying the queued input.
4. Update all clients that share a profile before saving chat overrides. Resetting the controls restores defaults but retains the earlier log entries.
