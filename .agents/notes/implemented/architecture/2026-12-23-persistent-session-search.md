# Agent Note: Reuse the session search index between launches

Status: implemented

## Problem

A first search in a new fi process reread and indexed every persisted session. Most histories had few changes since the preceding search. Multiple processes can share a home directory, while the search engine keeps cursor generations and live session overrides on one connection.

## Decision

The [base](../../../../packages/bundle/base/cordis.patch.yml) and [Web](../../../../packages/bundle/web-app/cordis.patch.yml) bundles open the same derived index on first search. The first process holds an exclusive SQLite lock. A second process uses its own temporary database on contention. The [query engine](../../../../packages/session-query/session-query-sqlite/src/index.ts) reconciles persistence revisions and exclusions before returning results. Project memory still uses session observations and projections.

## Alternatives considered

An in-memory index avoids a second copy of searchable text but repeats the initial work after every restart. Concurrent writers to one index would require shared generation management across processes. Opening on startup would charge users who never search.

## Consequences

The cache holds conversation text and can be rebuilt from session logs. Reconciliation removes obsolete results at the next search. The [upgrade guide](../../../../docs/upgrade-guide/v1.0.6/session-search/guide.md) describes clearing the cache and selecting memory-only search. The separate [domain storage backend](../../../../packages/storage/storage-sqlite/README.md) contains authoritative data, so layout upgrades require a verified backup and a transaction.
