---
kind: upgrade-guide
description: "Custom FileSystem implementations must support guarded patch, delete and move operations."
---

# Implement guarded patch operations in custom filesystem providers

English | [中文](guide.zh.md)

## Change

The `FileSystem` base class now requires `patchText`, `deleteFile` and `moveFile`. The bundled local, sandbox and SSH providers implement all three. The base bundle and Web presets expose `apply_patch` alongside `edit`. Explicitly denying either `write` or `edit` also blocks inherited patches.

## Migration

1. Implement the three methods in each custom provider using the [filesystem reference](../../../subsystems/filesystem.md). Check versions and sandbox policy when committing. If removing a move source fails after publishing the destination, report both effects.
2. To keep the previous tool set, set `applyPatch: false` in the `tool-fs` configuration. If you use an allow list and want patch editing, add `apply_patch` to it.
3. Compile your provider and verify that it rejects a stale source without changing either file. Test a successful move and confirm that the destination is present and the source is absent.
