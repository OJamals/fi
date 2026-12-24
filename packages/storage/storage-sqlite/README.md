---
description: "SQLite storage backend for hosts and maintainers choosing, configuring, or debugging document-per-row KV storage in one database file."
kind: "package-reference"
---

# @deepseek-ai/dsh-storage-sqlite

## Summary

`dsh-storage-sqlite` is a storage backend that hosts every routed unit in one SQLite database file, storing each record as one JSON document per row, registered as backend `sqlite`. A single record update touches exactly one row, which is what makes this the right medium for high-frequency, point-sized writes. Choose it when a domain's data changes often or the deployment prefers one queryable database; choose the JSON backend when the data should be readable as plain files. The backend is host-side only: it contributes no prompt, tool, or schema, so the model and the agent loop never see it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Use this package when a composition keeps frequently updated domain data in one database: route the relevant domains to this backend and each unit materializes as tables in the configured database file.

### When to choose it

Choose it when writes are frequent and point-sized — each key maps to exactly one row, so updating one record touches one row instead of rewriting a whole file. Choose the JSON backend when humans inspect or edit the stored data as plain files. The synchronous `node:sqlite` driver blocks the JavaScript thread for the duration of each single-statement call, which is fine at domain-data scale but worth accounting for at high write rates.

### Configuration

Three fields: the database path, the journal mode, and an optional legacy JSON root for one-time `per-record` import. `:memory:` opens an in-process database whose contents disappear with the process.

```yaml
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-sqlite'
  config:
    path: /var/lib/dsh/data.db
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: sqlite
```

| Field | Default | Meaning |
|---|---|---|
| `path` | required | SQLite database file path, or `:memory:` |
| `journalMode` | `wal` | Journal mode: `wal`, `delete`, `truncate`, or `persist` |
| `importJsonRoot` | unset | Optional `storage-json` root for one-time, non-destructive import of missing `per-record` units |

`wal` suits local disks; a rollback-journal mode (`delete`/`truncate`/`persist`) fits filesystems where WAL's shared-memory files do not work, such as network mounts. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-storage-sqlite) is the exhaustive source for every accepted field and its JSDoc.

### Observable behavior

Missing directories and database files are created owner-only (`0o700`/`0o600`); an existing database keeps its modes. In `single` layout, a unit whose stored format version differs from its descriptor rejects `version-mismatch`; unparsable JSON rejects `malformed-medium`; and `backupRecord` is omitted. In `per-record` layout, each row carries its own `version` column, `loadAll` accepts the descriptor's current version plus `compatibleVersions` and skips rows or globals with unaccepted versions or unparsable JSON, a unit version bump updates `units.version`, and `backupRecord` transactionally copies the row into `unit_record_backups` before deleting it from the unit table. Reopening a unit under a different layout than recorded in `units.layout` rejects `malformed-medium`. When `importJsonRoot` is set and a `per-record` unit has no row in `units` yet, opening it imports accepted records non-destructively from `<importJsonRoot>/<name>/` (falling back to `<importJsonRoot>/<name>.json` only when no declared record or global document exists) while preserving each record's version stamp and never editing or deleting source files. The unit metadata and records commit together. If the import fails, opening the unit again retries it. Opening a recognized layout 1 file automatically creates a private backup and upgrades the file. The [upgrade guide](../../../docs/upgrade-guide/v1.0.6/sqlite-storage/guide.md) covers recovery. Failures carry stable `StorageError` codes, and writes are durable once resolved.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The backend is a document-per-row layout over one `node:sqlite` connection, designed so a per-key update is a single prepared statement.

### Design concept

- **Document per row.** Each unit table becomes a physical STRICT table `u_<unit>_<table>` (`(key TEXT PRIMARY KEY, value TEXT NOT NULL)` for `single`, `(key TEXT PRIMARY KEY, version INTEGER NOT NULL, value TEXT NOT NULL)` for `per-record`) whose `value` column holds the record's JSON text; the global singleton lives in a shared `unit_globals` table with a nullable `version` column; backed-up `per-record` rows move into `unit_record_backups`. One key update touches exactly one row — the reason to route a high-churn domain here.
- **Single-statement atomicity and backup transactions.** Single-record writes and deletes are single prepared statements, so SQLite's per-statement atomicity satisfies the KV contract; `per-record` backups and one-time JSON imports wrap multi-statement changes in `BEGIN IMMEDIATE` / `COMMIT` with `ROLLBACK` on error. Write ordering stays the caller's responsibility (the domain layer's write chain).
- **Names validated before DDL.** Unit and table names must match `UNIT_NAME_RE` before they reach DDL, so no external input is ever interpolated into SQL identifiers.
- **Versions fail loud.** The physical layout version lives in `PRAGMA user_version` (fresh databases stamp it last); unit format versions and layouts live in the `units` table. An unrecognized layout version or a conflicting `units.layout` fails the open.

### Open sequence

Opening the database dynamically imports `node:sqlite`, creates the parent as `0o700`, exclusively creates a missing file as `0o600`, enables foreign keys, checks `user_version` before setting the journal mode, creates the `units`, `unit_globals`, and `unit_record_backups` metadata tables, and stamps fresh databases last so a failure leaves the medium unstamped.

Layout 1 has no application identifier. The backend recognizes its original table definitions and reserves the writer with `BEGIN IMMEDIATE`. A separate reader copies the committed data with `VACUUM INTO`. The backend checks the copy and the upgraded database against the original row counts, verifies SQLite integrity and foreign keys, and commits both new columns, the backup table and the layout stamp together.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: backend registration, `path`/`journalMode`/`importJsonRoot` config, unit materialization, JSON import |
| [`src/schema.ts`](src/schema.ts) | Open sequence, dynamic `node:sqlite` load, physical layout version, metadata/backup tables, record table naming |
| [`src/unit.ts`](src/unit.ts) | One opened unit: `single` and `per-record` prepared statements, JSON parsing, transactional backup, close |
| — | No runtime invariant companion is published; schema-version and unit-version consistency are open-time checks that reject before a unit exists, and durability needs the backend round-trip tests in the shared KV conformance suite; this package exposes no continuously observable in-process relation. |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when this backend's view is not enough: the subsystem reference is the authoritative contract, and the sibling backend shows the alternative medium.

- [Storage subsystem](../../../docs/subsystems/storage.md) — the backend contract, domain semantics, and generated API.
- [Storage package map](../README.md) — the family's packages and their repository position.
- [JSON storage backend](../storage-json/README.md) — the human-readable medium for small, inspectable data.
- [domain KV storage Agent Note](../../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md) — the design behind the backend family and the deferred session-backend migration.

-----

<a id="model-experience"></a>
## Model Experience

### Stored domain records

#### What the model sees

Nothing. This backend contributes no prompt, tool, or schema; it persists non-session domain data behind `ctx.storage` for host-side consumers only.

#### Token effect

Zero live-request tokens.

#### KV Cache effect

None — the backend never touches live request prefixes.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this backend is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **Synchronous driver blocks the event loop** — a point write executes one statement. Imports and backups block until their transactions finish.
- **No busy-wait or retry policy** — a competing connection holding a write lock rejects the operation immediately instead of waiting; the domain layer's write chain serializes writes within one process, and cross-process coordination is out of scope.
- **Open sequence duplicated with the query provider** — `openDatabase` and `session-query-sqlite` both enforce SQLite file ownership, but each package owns a distinct application identity and schema; no shared medium helper couples them.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
