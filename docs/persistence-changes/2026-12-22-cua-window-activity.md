---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-22-cua-window-activity

## Summary

The new cua-activity source identifies a logged reminder to check a window after another agent or external input interacted with it.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-22-cua-window-activity
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-09-21-user-question-reply"
    after: "929cf8a67856d955eecb5ad06eca4f2ba6465588695c6c1a1b353a46a167b45c"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-09-21-user-question-reply"
    after: "c57ad91975c04e620191f9e81f2371da8e41820c5b5e7d5c7ca9372b455ce418"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-11-fi-title-reasoning"
    after: "43b14642a6e5bac7887a02d0dbb307c129d51cc0e87d42a08ee64177b900712d"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-09-21-user-question-reply"
    after: "4180e3e46b5ea49b93be694c7360974768c6642da745c03716e259066cae32ef"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The source only labels a notice. The existing user message carries the complete reminder as text. Readers preserve an unfamiliar source without needing the macOS provider. No saved window handle, image, permission or replay instruction depends on recognizing the label. Existing sessions retain version 4.

<a id="verification"></a>
## Verification

The CUA activity tests exercised permission changes, repeated input, cancellation, session isolation and quiet steps. The cua-window-activity session replay reconstructed the reminder from the log.

<a id="dev-note"></a>
## Dev Note

None.
