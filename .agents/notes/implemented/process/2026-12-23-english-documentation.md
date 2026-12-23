# Agent Note: English documentation

Status: implemented

## Problem

Maintaining two versions of each page let readers encounter stale instructions. Generators, review hooks and the website also required a second document for each change, even when only the English text was maintained.

## Decision

Maintain one English source per page. Generators and checks read that source directly. The site serves it at the root and at existing `/en/` addresses so bookmarks continue to work. The [archive verifier](../../../../scripts/archived-agent-notes.ts) checks each previously sealed English note against its original digest by reconstructing the removed language link during the manifest upgrade. The [archive policy](2026-07-26-frozen-agent-note-archive.md) still protects the body of every note.

## Alternatives considered

Keeping stale pages available would leave conflicting instructions in search results. Removing the `/en/` routes would break published links. Replacing the archive manifest without checking the previous hashes could hide edits to historical text.

## Consequences

The [former publishing workflow](../../archived/process/2026-07-02-bilingual-docs-and-pairing-gate.md) and [section hashes](../../archived/process/2026-09-23-section-keyed-translation-pairing-records.md) are historical. Product interface dictionaries, localized test fixtures and checks for supported application locales remain independent of the documentation language.
