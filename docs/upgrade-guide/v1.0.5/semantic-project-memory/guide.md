---
kind: upgrade-guide
description: "Automatic can now include short excerpts from other chats in the same project in the prompt sent to the selected model."
---

# Choose whether to share project chat excerpts

## Change

Automatic in Web and Desktop previously shared structured preferences and read-only tool guidance. It now also indexes short excerpts of completed conversations locally. A relevant excerpt can reach the model provider selected for a different chat in the same project and becomes part of that chat’s log. See [project memory](../../../agent-presets.md#what-carries-across-chats) for scope and limits.

## Migration

1. To keep sharing only structured preferences and tool guidance, set `semanticMemoryBytes` to `0` on the `tool-presentation` row in your complete `preset-ptc` configuration in `cordis.patch.yml`. To disable all cross-chat recall, set `memorySessions` to `0` instead.
2. Restart fi and start a new chat. Check the active preset configuration and confirm that a question about a decision in another chat adds no project conversation excerpts to the logged system prompt.
