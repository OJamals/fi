---
kind: upgrade-guide
description: "Shipped profiles now enable full-text search on first use and match terms in any order by default."
---

# Choose how fi searches session content

## Change

In fi 1.0.6 the base and Web bundles disabled full-text search. The first search now creates a reusable index under `cache/session-search.db` in fi’s home directory. It contains searchable conversation text. Indexing can take longer on large histories. The next search reconciles stored changes and deletions. A concurrent instance that cannot acquire the index lock searches in memory. Deployments that already enabled search now get ranked matches for all query terms in any order by default.

## Migration

1. Keep the defaults to enable ranked content search. To disable the index, add the following entry to the profile's `cordis.patch.yml`, or edit the existing `session-query-sqlite` entry.

```yaml
- id: session-query-sqlite
  config:
    path: ':memory:'
    openAt: never
```

2. For a temporary index, use the patch above with `openAt: first-search`. Changing the setting leaves any existing index on disk. To clear it, close all fi instances and remove only `cache/session-search.db` and its SQLite sidecars.
3. If you already enabled search and require consecutive terms, keep your existing `path` and `openAt` and set `queryMode: phrase` in the same config. The [search reference](../../../../packages/session-query/session-query-sqlite/README.md) describes per-request overrides.
4. Restart fi. With search disabled, a phrase unique to a message body should no longer find its chat through content search. With phrase mode enabled, reversing the terms should exclude a message that contains only the original phrase.
