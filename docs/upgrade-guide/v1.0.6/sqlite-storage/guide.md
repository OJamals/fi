---
kind: upgrade-guide
description: "fi upgrades recognized layout 1 SQLite domain databases on first open and keeps a private backup."
---

# Check an automatic SQLite storage upgrade

## Change

The optional [SQLite storage backend](../../../../packages/storage/storage-sqlite/README.md) upgrades fi 1.0.6 databases from layout 1 to layout 2 when it opens them. The new layout supports per-record versions and backups. Older builds cannot open the upgraded file. The default JSON backend, session logs and [search index](../session-search/guide.md) need no conversion.

## Migration

1. Close other fi instances using the same database before the first launch. Allow space for a database copy and the SQLite transaction journal. Keep the configured path unchanged.
2. Start fi. The backend verifies a backup in a new `<database>.v1-<suffix>/storage.db` beside the database. It checks row counts, integrity and foreign keys before committing the upgrade. Verify a known record and keep the backup private.
3. If the upgrade fails, resolve the reported storage issue and reopen fi. A failed transaction leaves layout 1 available for retry. An unfamiliar schema needs inspection before it can be upgraded.
4. To inspect the old data with fi 1.0.6, stop fi and point the older build at a separate copy of the verified backup. That snapshot excludes later writes. Keep the upgraded database and its journal files together.
