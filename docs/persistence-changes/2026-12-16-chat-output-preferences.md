---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-16-chat-output-preferences

English | [中文](2026-12-16-chat-output-preferences.zh.md)

## Summary

Adds optional output format and response detail preferences to model/options.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-16-chat-output-preferences
baseline: false
changes:
  - root: "event:model/options"
    previous: "2026-12-14-chat-options"
    after: "cc1fa3f2b992bc5afc974bd8886a86d77b45f96b8ecbd145b661152dcbca5d58"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing events omit both fields and keep their original instructions. An empty object still resets all preferences. The prompt includes the requested format and detail only when selected.

<a id="verification"></a>
## Verification

All 28 tests in session-models.host.spec.ts passed, including validation, literal prompt assembly and reset.

<a id="dev-note"></a>
## Dev Note

None.
