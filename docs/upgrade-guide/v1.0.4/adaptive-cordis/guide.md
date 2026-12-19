---
kind: upgrade-guide
description: "Web and Desktop ship one adaptive Cordis composition and retire the Standard, Minimal and Creator declarations."
---

# Use the automatic Cordis composition

English | [中文](guide.zh.md)

## Change

Web and Desktop keep the Automatic ID `ptc`. Saved chats that used `standard`, `minimal` or `cordis` reopen on that same composition unless a custom profile defines their original ID. Their logs stay intact. The old Minimal persistent shell and the separate Creator tool list no longer ship. Automatic includes Cordis inspection and checks approval for plugin management.

## Migration

1. In profile, home and bundle patches, remove overrides of `preset-standard`, `preset-minimal` and `preset-cordis`. Apply required changes to `preset-ptc` with its complete configuration. Remove old picker overrides and use `ptc` for new sessions.
2. If a workflow depends on the former restricted set of tools, define those restrictions explicitly before resuming it. A preset does not grant sandbox permissions.
3. Remove `DSH_TOOLS_MODE` from Web and Desktop launch settings. Restart fi and confirm the plugin inventory has one Automatic composition. Start a new chat to verify the tools for your task.
