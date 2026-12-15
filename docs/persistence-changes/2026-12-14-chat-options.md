---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-14-chat-options

English | [中文](2026-12-14-chat-options.zh.md)

## Summary

Records the per-chat instructions, temperature and output limit as a model/options event.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-14-chat-options
baseline: false
changes:
  - root: "event:model/options"
    previous: null
    after: "4f675bba88f7bdfd4efd9b850e44124d4a04c051ee3119c0418960e929222d7a"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing Session logs need no conversion and keep their original defaults. Only a saved change adds the event. Readers without model/options refuse the affected log because skipping the event would lose instructions or restore obsolete generation settings. An empty object resets overrides.

<a id="verification"></a>
## Verification

The session-models.host.spec.ts suite checks validation, projection, prompt assembly, sampling and reset. The focused five-file Vitest run passed 102 tests.

<a id="dev-note"></a>
## Dev Note

None.
