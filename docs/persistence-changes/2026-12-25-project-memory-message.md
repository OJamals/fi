---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-25-project-memory-message

## Summary

Adds the project-memory message source for recalled hints and conversation excerpts.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-25-project-memory-message
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-22-cua-window-activity"
    after: "895591a224a793ee72b3ac463280b2b17e0bfc0a76f11a72b50dff3d2a2f69f2"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-22-cua-window-activity"
    after: "0dbeeac727d9c70b387835fb283d74c2c37350f32eb85eae0a5e83bdeb67aa7b"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-22-cua-window-activity"
    after: "34a177fd0bb7c2b4d38d3e3eb55685405cd523e571ac2350eac987bb9f1f9218"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-22-cua-window-activity"
    after: "e4f81db1204313bdbfe0f28d7c2f2cc4660799773ce042ec61d1296a6f7db39e"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid. The source uses the existing recall form without references, so readers that do not know the kind show it as an ordinary context message. Model history treats it like every other recorded user-role message.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/core/agent-tool-presentation/tests: 232 tests passed. The shipped Automatic Cordis cases in apps/cli/tests/web-agent-presets.e2e.ts: 3 tests passed.

<a id="dev-note"></a>
## Dev Note

None.
