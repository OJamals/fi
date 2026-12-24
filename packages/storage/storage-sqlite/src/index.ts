/**
 * SQLite storage backend for the storage hub: one database file hosts every
 * routed unit, document-per-row (`key TEXT` / `value TEXT` JSON, plus
 * `version INTEGER NOT NULL` in `per-record` layout). Registers as backend
 * `sqlite`; the disposer unregisters first, then closes the medium.
 * @module @deepseek-ai/dsh-storage-sqlite
 */

import { readdir, readFile } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { StorageError, UNIT_NAME_RE, storageBackendServiceKey } from '@deepseek-ai/dsh-storage'
import type { KvFacet, KvUnit, KvUnitDescriptor, StorageBackend } from '@deepseek-ai/dsh-storage'
import { openDatabase, recordTableName, type JournalMode } from './schema.ts'
import { SqliteKvUnit } from './unit.ts'

export { STORAGE_SQLITE_SCHEMA_VERSION, type JournalMode } from './schema.ts'

/** Cordis plugin name. */
export const name = 'storage-sqlite'
/** The backend registers on the storage hub. */
export const inject = ['storage']

/** Plugin configuration. */
export interface Config {
  /**
   * Filesystem path to the SQLite database file. The special value `:memory:`
   * opens an in-process database (tests). On filesystems with POSIX modes,
   * missing directories and databases are created owner-only; existing path
   * modes are preserved. Filesystem setup errors other than an existing
   * database fail the open. The backend does not protect confidentiality or
   * integrity when another principal can replace the database entry in its
   * parent directory.
   */
  path: string
  /**
   * SQLite `journal_mode` pragma. `wal` (the default) suits local disks; pick
   * a rollback-journal mode (`delete`/`truncate`/`persist`) on filesystems
   * where WAL's shared-memory files do not work (network mounts). See
   * {@link JournalMode}.
   */
  journalMode?: JournalMode
  /**
   * Optional directory path of an existing `storage-json` root for one-time,
   * non-destructive import of `per-record` units that have no entry yet in
   * SQLite. Source JSON files are never edited or deleted.
   */
  importJsonRoot?: string
}

/** Schemastery validator for {@link Config}. */
export const Config: z<Config> = z.object({
  path: z.string().required(),
  journalMode: z.union(['wal', 'delete', 'truncate', 'persist'] as const).default('wal'),
  importJsonRoot: z.string(),
})

interface ImportedRecordRow {
  table: string
  key: string
  version: number
  value: string
}

interface ImportedUnitData {
  rows: ImportedRecordRow[]
  global: { version: number; value: string } | undefined
}

/**
 * The SQLite {@link StorageBackend}. Owns one `DatabaseSync` connection and
 * the open-unit table; `kv.open` validates names, enforces the per-unit
 * layout and version stamp in `units`, ensures the unit's record tables, and
 * optionally imports missing `per-record` units from a JSON backend root.
 */
export class SqliteStorageBackend implements StorageBackend {
  /** The key-value facet; the only shape this backend serves. */
  readonly kv: KvFacet = { open: descriptor => this.openUnit(descriptor) }

  private readonly ready: Promise<DatabaseSync>
  private readonly importJsonRoot: string | undefined
  /** Open (or still-opening) units by name; presence is the double-open guard. */
  private readonly units = new Map<string, Promise<SqliteKvUnit>>()
  private closing: Promise<void> | undefined

  /**
   * @param config - Validated plugin configuration.
   */
  constructor(config: Config) {
    this.importJsonRoot = config.importJsonRoot
    this.ready = openDatabase(config.path, (config as Required<Config>).journalMode)
    // Mark the rejection handled: every primitive re-awaits `ready`, so an
    // open failure still surfaces to each caller; this guard only prevents an
    // unhandled-rejection crash when the failure precedes the first use.
    this.ready.catch(() => {})
  }

  private openUnit(descriptor: KvUnitDescriptor): Promise<KvUnit> {
    if (this.closing !== undefined) {
      return Promise.reject(new StorageError('closed', 'sqlite storage backend is closed'))
    }
    if (!UNIT_NAME_RE.test(descriptor.name)) {
      return Promise.reject(new Error(`kv unit name '${descriptor.name}' violates ${UNIT_NAME_RE}`))
    }
    for (const table of descriptor.tables) {
      if (!UNIT_NAME_RE.test(table)) {
        return Promise.reject(new Error(`kv table name '${table}' in unit '${descriptor.name}' violates ${UNIT_NAME_RE}`))
      }
    }
    if (this.units.has(descriptor.name)) {
      return Promise.reject(new Error(`kv unit '${descriptor.name}' is already open (double-open is a caller bug)`))
    }
    // Reserve the name synchronously so a concurrent second open of the same
    // name rejects instead of racing past the guard during the awaits below.
    const pending = this.materializeUnit(descriptor)
    this.units.set(descriptor.name, pending)
    pending.catch(() => this.units.delete(descriptor.name))
    return pending
  }

  private async materializeUnit(descriptor: KvUnitDescriptor): Promise<SqliteKvUnit> {
    const db = await this.ready
    const layout = descriptor.layout ?? 'single'
    const row = db.prepare('SELECT version, layout FROM units WHERE name = ?').get(descriptor.name) as
      | { version: number; layout: string }
      | undefined
    if (row !== undefined && row.layout !== layout) {
      throw new StorageError(
        'malformed-medium',
        `kv unit '${descriptor.name}' is stored with layout '${row.layout}', incompatible with descriptor layout '${layout}'`,
      )
    }
    if (row !== undefined && layout === 'single' && row.version !== descriptor.version) {
      throw new StorageError(
        'version-mismatch',
        `kv unit '${descriptor.name}' is stamped version ${row.version} on the medium, `
        + `incompatible with descriptor version ${descriptor.version}`,
      )
    }
    // Collect legacy JSON data before creating/inserting the unit row so a
    // read failure leaves no half-materialized metadata in SQLite.
    const imported = layout === 'per-record' && this.importJsonRoot !== undefined && row === undefined
      ? await collectLegacyJson(descriptor, this.importJsonRoot)
      : undefined
    // The units row also marks a completed import. Publish it with the records so a failed open can retry.
    db.exec('BEGIN IMMEDIATE')
    try {
      if (row === undefined) {
        db.prepare('INSERT INTO units (name, version, layout) VALUES (?, ?, ?)').run(
          descriptor.name,
          descriptor.version,
          layout,
        )
      } else if (layout === 'per-record' && row.version !== descriptor.version) {
        db.prepare('UPDATE units SET version = ? WHERE name = ?').run(descriptor.version, descriptor.name)
      }
      for (const table of descriptor.tables) {
        // Both segments passed UNIT_NAME_RE, so the identifier is safe in DDL.
        const columns = layout === 'per-record'
          ? 'key TEXT PRIMARY KEY, version INTEGER NOT NULL, value TEXT NOT NULL'
          : 'key TEXT PRIMARY KEY, value TEXT NOT NULL'
        db.exec(`CREATE TABLE IF NOT EXISTS "${recordTableName(descriptor.name, table)}" (${columns}) STRICT`)
      }
      if (imported !== undefined) {
        insertImportedRecords(db, descriptor, imported)
      }
      const unit = new SqliteKvUnit(db, descriptor, () => {
        this.units.delete(descriptor.name)
      })
      db.exec('COMMIT')
      return unit
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Close every open unit and release the database. Idempotent; concurrent
   * and repeated calls resolve once teardown finishes.
   * @returns resolution after the medium is released.
   */
  close(): Promise<void> {
    this.closing ??= this.doClose()
    return this.closing
  }

  private async doClose(): Promise<void> {
    let db: DatabaseSync
    try {
      db = await this.ready
    } catch {
      // The medium never opened; that failure already rejected the opener and
      // every unit call, so there is nothing left to release here.
      return
    }
    for (const pending of [...this.units.values()]) {
      const unit = await pending.catch(() => undefined)
      await unit?.close()
    }
    db.close()
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parsePerRecordJson(text: string, acceptedVersions: ReadonlySet<number>): { version: number; value: string } | undefined {
  let doc: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isPlainRecord(parsed)) return undefined
    doc = parsed
  } catch {
    // Malformed legacy JSON records are skipped during one-time import.
    return undefined
  }
  const version = doc['version']
  if (typeof version !== 'number' || !acceptedVersions.has(version)) return undefined
  if (!Object.hasOwn(doc, 'record')) return undefined
  return { version, value: JSON.stringify(doc['record']) }
}

async function readDirIfExists(path: string): Promise<Dirent[] | undefined> {
  try {
    return await readdir(path, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function collectPerRecordJson(
  descriptor: KvUnitDescriptor,
  unitDir: string,
  acceptedVersions: ReadonlySet<number>,
): Promise<ImportedUnitData | undefined> {
  const entries = await readDirIfExists(unitDir)
  if (entries === undefined) return undefined
  let hasDocuments = false
  const declaredTables = new Set(descriptor.tables)
  const rows: ImportedRecordRow[] = []
  let global: { version: number; value: string } | undefined
  for (const entry of entries) {
    if (entry.isDirectory() && declaredTables.has(entry.name)) {
      const files = await readdir(join(unitDir, entry.name), { withFileTypes: true })
      for (const file of files) {
        if (!file.name.endsWith('.json')) continue
        hasDocuments = true
        if (!file.isFile()) continue
        const key = file.name.slice(0, -'.json'.length)
        if (!/^[a-zA-Z0-9_-]+$/.test(key)) continue
        const text = await readFile(join(unitDir, entry.name, file.name), 'utf8')
        const parsed = parsePerRecordJson(text, acceptedVersions)
        if (parsed !== undefined) {
          rows.push({ table: entry.name, key, version: parsed.version, value: parsed.value })
        }
      }
    } else if (entry.name === 'global.json' && descriptor.hasGlobal) {
      hasDocuments = true
      if (!entry.isFile()) continue
      const text = await readFile(join(unitDir, entry.name), 'utf8')
      const parsed = parsePerRecordJson(text, acceptedVersions)
      if (parsed !== undefined) global = parsed
    }
  }
  return hasDocuments ? { rows, global } : undefined
}

async function collectLegacySingleJson(
  descriptor: KvUnitDescriptor,
  legacyPath: string,
  acceptedVersions: ReadonlySet<number>,
): Promise<ImportedUnitData | undefined> {
  let text: string
  try {
    text = await readFile(legacyPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  let doc: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isPlainRecord(parsed)) return undefined
    doc = parsed
  } catch {
    // Malformed legacy whole-unit file is skipped without modifying it.
    return undefined
  }
  const unit = doc['unit']
  if (!isPlainRecord(unit) || unit['name'] !== descriptor.name) return undefined
  const version = unit['version']
  if (typeof version !== 'number' || !acceptedVersions.has(version)) return undefined
  const tables = doc['tables']
  if (!isPlainRecord(tables)) return undefined
  const declaredTables = new Set(descriptor.tables)
  const rows: ImportedRecordRow[] = []
  for (const [table, records] of Object.entries(tables)) {
    if (!declaredTables.has(table) || !isPlainRecord(records)) continue
    for (const [key, value] of Object.entries(records)) {
      rows.push({ table, key, version, value: JSON.stringify(value) })
    }
  }
  const rawGlobal = doc['global']
  const global = descriptor.hasGlobal && rawGlobal !== undefined && rawGlobal !== null
    ? { version, value: JSON.stringify(rawGlobal) }
    : undefined
  return rows.length === 0 && global === undefined ? undefined : { rows, global }
}

async function collectLegacyJson(descriptor: KvUnitDescriptor, importJsonRoot: string): Promise<ImportedUnitData | undefined> {
  const acceptedVersions = new Set([descriptor.version, ...(descriptor.compatibleVersions ?? [])])
  const fromDir = await collectPerRecordJson(descriptor, join(importJsonRoot, descriptor.name), acceptedVersions)
  if (fromDir !== undefined) return fromDir
  return collectLegacySingleJson(descriptor, join(importJsonRoot, `${descriptor.name}.json`), acceptedVersions)
}

function insertImportedRecords(db: DatabaseSync, descriptor: KvUnitDescriptor, imported: ImportedUnitData): void {
  const statements = new Map<string, StatementSync>()
  for (const row of imported.rows) {
    let insert = statements.get(row.table)
    if (insert === undefined) {
      const physical = recordTableName(descriptor.name, row.table)
      insert = db.prepare(
        `INSERT INTO "${physical}" (key, version, value) VALUES (?, ?, ?) `
        + 'ON CONFLICT(key) DO UPDATE SET version = excluded.version, value = excluded.value',
      )
      statements.set(row.table, insert)
    }
    insert.run(row.key, row.version, row.value)
  }
  if (imported.global !== undefined) {
    db.prepare(
      'INSERT INTO unit_globals (unit, version, value) VALUES (?, ?, ?) '
      + 'ON CONFLICT(unit) DO UPDATE SET version = excluded.version, value = excluded.value',
    ).run(descriptor.name, imported.global.version, imported.global.value)
  }
}

/**
 * Register the SQLite backend as `sqlite` on the storage hub. The disposer
 * unregisters the name first, then closes the backend.
 * @param ctx - Plugin context (must inject `storage`).
 * @param config - Validated plugin configuration.
 */
export function apply(ctx: Context, config: Config) {
  const backend = new SqliteStorageBackend(config)
  ctx.effect(() => {
    const dispose = ctx.storage.backend.register('sqlite', backend)
    return async () => {
      dispose()
      await backend.close()
    }
  }, 'storage-sqlite.registerBackend')
  ctx.provide(storageBackendServiceKey('sqlite'), backend)
}
