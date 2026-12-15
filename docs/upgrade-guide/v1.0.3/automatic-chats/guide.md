---
kind: upgrade-guide
description: "New Web and Desktop chats start automatically with PTC and no longer offer a preset picker."
---

# Chat tools adapt automatically

English | [中文](guide.zh.md)

## Change

Web and Desktop start new chats with `ptc`. The new-chat picker, header label and Agent presets settings page are absent from the shipped interface. fi chooses which tool instructions to show from the workspace and the conversation. The registry keeps old picker choices but ignores them in new chats. Existing sessions retain their recorded preset. Permission and plan controls stay separate.

## Migration

1. Start a new chat to use automatic tool selection. If you maintain a custom profile, check `$FI_HOME/profiles/<profile>/cordis.patch.yml` for overrides of `agent-preset-registry` and `preset-ptc`. Remove obsolete overrides of those rows to inherit the bundle defaults.
2. Open a new chat and confirm that the composer accepts a prompt without a mode selection. The first model request lists only `run_code`.
