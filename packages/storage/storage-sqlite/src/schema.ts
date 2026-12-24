/**
 * Schema + open-time helpers for the SQLite storage backend: the physical
 * layout version, the database open/configure sequence (permissions, pragmas,
 * version checks and migration), and the unit metadata/backup tables. Unit record
 * tables are created per descriptor in `index.ts`.
 * @module @deepseek-ai/dsh-storage-sqlite/schema
 */

import type { DatabaseSync } from 'node:sqlite'
import { closeSync, mkdtempSync, openSync, rmSync } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { StorageError } from '@deepseek-ai/dsh-storage'

/**
 * The on-disk physical layout version, stored in `PRAGMA user_version`.
 * Orthogonal to each unit's own `version` (stamped per unit in the `units`
 * row). Layout 1 upgrades on open. Unknown stamped versions fail before writes.
 */
export const STORAGE_SQLITE_SCHEMA_VERSION = 2

/**
 * Journal modes the backend will run under. `wal` is the default; the
 * rollback-journal modes (`delete`/`truncate`/`persist`) exist for
 * filesystems where WAL's shared-memory files do not work (network mounts).
 * `memory`/`off` are excluded: dropping journal durability silently
 * contradicts the durability clause of the KV backend contract.
 */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'

/* jscpd:ignore-start -- deliberately mirrors the session-query-sqlite open
   sequence. Each package owns a distinct database identity and schema, so a
   shared helper would couple otherwise independent storage providers (see the
   domain KV storage Agent Note's reuse audit). */
/**
 * Exclusively create a missing database file with owner-only permissions.
 * Existing files retain their modes, and errors other than `EEXIST` propagate.
 * `DatabaseSync` reopens by path, so this does not protect confidentiality or
 * integrity when another principal can replace the database entry in its
 * parent directory.
 */
async function createDatabaseFile(path: string): Promise<void> {
  try {
    const handle = await open(path, 'wx', 0o600)
    await handle.close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/**
 * Open the database and apply its schema and pragmas. Missing directories and
 * database files are created owner-only (`:memory:` skips filesystem setup).
 * A zero `user_version` is stamped with {@link STORAGE_SQLITE_SCHEMA_VERSION};
 * layout 1 upgrades in a transaction after a verified backup.
 * @param path - the SQLite database file to open, or `:memory:`.
 * @param journalMode - validated journal pragma.
 * @returns the open handle with pragmas applied and the unit metadata tables ensured.
 */
export async function openDatabase(path: string, journalMode: JournalMode): Promise<DatabaseSync> {
  const actual = path === ':memory:' ? path : resolve(path)
  if (actual !== ':memory:') {
    await mkdir(dirname(actual), { recursive: true, mode: 0o700 })
    await createDatabaseFile(actual)
  }
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(actual)
  try {
    configureDatabase(db, actual, journalMode, DatabaseSync)
    return db
  } catch (error: unknown) {
    db.close()
    throw error
  }
}

function configureDatabase(db: DatabaseSync, path: string, journalMode: JournalMode, Database: typeof DatabaseSync): void {
  db.exec('PRAGMA foreign_keys = ON')
  // `PRAGMA user_version` always returns exactly one row { user_version }.
  const { user_version: onDisk } = db.prepare('PRAGMA user_version').get() as { user_version: number }
  if (onDisk === 1) upgradeLayoutOne(db, path, Database)
  else if (onDisk !== 0 && onDisk !== STORAGE_SQLITE_SCHEMA_VERSION) {
    throw new StorageError(
      'version-mismatch',
      `storage database at "${path}" has schema version ${onDisk}, incompatible with this build (${STORAGE_SQLITE_SCHEMA_VERSION})`,
    )
  }
  /* jscpd:ignore-end */
  db.exec(`PRAGMA journal_mode = ${journalMode.toUpperCase()}`)
  if (onDisk === 1) return
  ensureTables(db)
  if (onDisk === 0) {
    // Stamp fresh databases LAST: the stamp asserts the layout is complete,
    // so a failure above must leave the medium unstamped (a re-open after
    // the obstruction is cleared retries materialization from scratch).
    db.exec(`PRAGMA user_version = ${STORAGE_SQLITE_SCHEMA_VERSION}`)
  }
}

/** Layout 1 has no application id. Check the released DDL before writing to a version-1 file. */
function legacyTables(db: DatabaseSync, path: string): string[] {
  const tables = db.prepare("SELECT name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all()
  const names = tables.map(row => String(row['name']))
  const recognized = tables.every((row) => {
    const name = String(row['name'])
    let columns: string
    if (name === 'units') columns = 'nametextprimarykey,versionintegernotnull'
    else if (name === 'unit_globals') columns = 'unittextprimarykeyreferencesunits(name),valuetextnotnull'
    else if (/^u_[a-z][a-z0-9_]*_[a-z][a-z0-9_]*$/.test(name)) columns = 'keytextprimarykey,valuetextnotnull'
    else return false
    const sql = String(row['sql']).toLowerCase().replace(/[\s"]/g, '')
    return sql === `createtable${name}(${columns})strict`
  })
  if (!recognized || !names.includes('units') || !names.includes('unit_globals')
    || db.prepare('PRAGMA application_id').get()?.['application_id'] !== 0) {
    throw new StorageError('version-mismatch', `storage database at "${path}" is not a recognized fi layout 1 database`)
  }
  return names
}

function verifyContents(db: DatabaseSync, counts: ReadonlyMap<string, number>, version: number): void {
  if (db.prepare('PRAGMA user_version').get()?.['user_version'] !== version
    || db.prepare('PRAGMA integrity_check').get()?.['integrity_check'] !== 'ok'
    || db.prepare('PRAGMA foreign_key_check').get() !== undefined) {
    throw new StorageError('malformed-medium', 'SQLite storage upgrade failed integrity verification')
  }
  for (const [table, count] of counts) {
    if (recordCount(db, table) !== count) {
      throw new StorageError('malformed-medium', `SQLite storage upgrade changed the row count for "${table}"`)
    }
  }
}

function recordCount(db: DatabaseSync, table: string): number {
  // Only identifiers checked by legacyTables reach this statement.
  const row = db.prepare(`SELECT count(*) AS n FROM "${table}"`).get() as { n: number }
  return row.n
}

/** Hold the writer reservation across the second connection's WAL-aware snapshot and both ALTERs. */
function upgradeLayoutOne(db: DatabaseSync, path: string, Database: typeof DatabaseSync): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    const tables = legacyTables(db, path)
    const counts = new Map(tables.map(table => [table, recordCount(db, table)]))
    const directory = mkdtempSync(`${path}.v1-`)
    const copy = join(directory, 'storage.db')
    try {
      closeSync(openSync(copy, 'wx', 0o600))
      const reader = new Database(path, { readOnly: true })
      try {
        reader.prepare('VACUUM INTO ?').run(copy)
      } finally {
        reader.close()
      }
      const backup = new Database(copy, { readOnly: true })
      try {
        verifyContents(backup, counts, 1)
      } finally {
        backup.close()
      }
    } catch (error) {
      rmSync(directory, { recursive: true, force: true })
      throw error
    }
    db.exec(`
      ALTER TABLE units ADD COLUMN layout TEXT NOT NULL DEFAULT 'single' CHECK (layout IN ('single', 'per-record'));
      ALTER TABLE unit_globals ADD COLUMN version INTEGER;
    `)
    ensureTables(db)
    db.exec('PRAGMA user_version = 2')
    verifyContents(db, counts, 2)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function ensureTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS units (
      name    TEXT PRIMARY KEY,
      version INTEGER NOT NULL,
      layout  TEXT NOT NULL DEFAULT 'single' CHECK (layout IN ('single', 'per-record'))
    ) STRICT
  `)
  db.exec(`
    CREATE TABLE IF NOT EXISTS unit_globals (
      unit    TEXT PRIMARY KEY REFERENCES units(name),
      version INTEGER,
      value   TEXT NOT NULL
    ) STRICT
  `)
  db.exec(`
    CREATE TABLE IF NOT EXISTS unit_record_backups (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      unit         TEXT NOT NULL,
      table_name   TEXT NOT NULL,
      record_key   TEXT NOT NULL,
      version      INTEGER,
      value        TEXT NOT NULL,
      backed_up_at INTEGER NOT NULL
    ) STRICT
  `)
}

/**
 * Physical table name for one unit table. Both segments are validated against
 * `UNIT_NAME_RE` before reaching this, so the result is safe to interpolate
 * into DDL and prepared-statement text.
 * @param unit - Validated unit name.
 * @param table - Validated table name.
 * @returns the `u_<unit>_<table>` identifier.
 */
export function recordTableName(unit: string, table: string): string {
  return `u_${unit}_${table}`
}
