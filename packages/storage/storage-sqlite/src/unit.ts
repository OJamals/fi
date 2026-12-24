/**
 * One opened SQLite KV unit: prepared per-table statements over the
 * `u_<unit>_<table>` record tables plus this unit's row in the shared
 * `unit_globals` table. `single` units use single-statement primitives without
 * per-row versions or backup; `per-record` units stamp each row with a version
 * column, skip unaccepted or unparsable rows on `loadAll`, and expose
 * `backupRecord` to move a row into `unit_record_backups` inside a
 * transaction. Write ordering remains the caller's responsibility per the KV
 * contract.
 * @module @deepseek-ai/dsh-storage-sqlite/unit
 */

import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { StorageError } from '@deepseek-ai/dsh-storage'
import type { KvUnit, KvUnitDescriptor } from '@deepseek-ai/dsh-storage'
import { recordTableName } from './schema.ts'

/** Prepared statements for one declared table. */
interface TableStatements {
  upsert: StatementSync
  remove: StatementSync
  selectAll: StatementSync
}

/** Prepared statements needed to back up one `per-record` table row. */
interface BackupTableStatements {
  selectOne: StatementSync
  remove: StatementSync
}

/**
 * The SQLite {@link KvUnit}. Constructed by the backend AFTER the unit's
 * record tables exist; statements are prepared once here and reused for every
 * primitive. Values are stored as JSON text in the `value` column.
 */
export class SqliteKvUnit implements KvUnit {
  private readonly layout: 'single' | 'per-record'
  private readonly acceptedVersions: ReadonlySet<number>
  private readonly tables = new Map<string, TableStatements>()
  private readonly globalUpsert: StatementSync | undefined
  private readonly globalSelect: StatementSync | undefined
  /** Present only for `per-record` units; omitted on `single` units. */
  readonly backupRecord?: (table: string, key: string) => Promise<string>
  private closed = false

  /**
   * @param db - Open database handle owned by the backend (never closed here).
   * @param descriptor - Validated descriptor whose record tables already exist.
   * @param onClose - Backend callback releasing this unit's open-name slot.
   */
  constructor(
    db: DatabaseSync,
    private readonly descriptor: KvUnitDescriptor,
    private readonly onClose: () => void,
  ) {
    this.layout = descriptor.layout ?? 'single'
    this.acceptedVersions = new Set([descriptor.version, ...(descriptor.compatibleVersions ?? [])])
    const backupTables = this.layout === 'per-record' ? new Map<string, BackupTableStatements>() : undefined
    for (const table of descriptor.tables) {
      // Both name segments are validated against UNIT_NAME_RE by the backend,
      // so the physical identifier is safe to interpolate into statement text.
      const physical = recordTableName(descriptor.name, table)
      const remove = db.prepare(`DELETE FROM "${physical}" WHERE key = ?`)
      if (this.layout === 'per-record') {
        this.tables.set(table, {
          upsert: db.prepare(
            `INSERT INTO "${physical}" (key, version, value) VALUES (?, ?, ?) `
            + 'ON CONFLICT(key) DO UPDATE SET version = excluded.version, value = excluded.value',
          ),
          remove,
          selectAll: db.prepare(`SELECT key, version, value FROM "${physical}"`),
        })
        backupTables?.set(table, {
          selectOne: db.prepare(`SELECT version, value FROM "${physical}" WHERE key = ?`),
          remove,
        })
      } else {
        this.tables.set(table, {
          upsert: db.prepare(
            `INSERT INTO "${physical}" (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          ),
          remove,
          selectAll: db.prepare(`SELECT key, value FROM "${physical}"`),
        })
      }
    }
    if (descriptor.hasGlobal) {
      if (this.layout === 'per-record') {
        this.globalUpsert = db.prepare(
          'INSERT INTO unit_globals (unit, version, value) VALUES (?, ?, ?) '
          + 'ON CONFLICT(unit) DO UPDATE SET version = excluded.version, value = excluded.value',
        )
        this.globalSelect = db.prepare('SELECT version, value FROM unit_globals WHERE unit = ?')
      } else {
        this.globalUpsert = db.prepare(
          'INSERT INTO unit_globals (unit, version, value) VALUES (?, NULL, ?) '
          + 'ON CONFLICT(unit) DO UPDATE SET version = NULL, value = excluded.value',
        )
        this.globalSelect = db.prepare('SELECT value FROM unit_globals WHERE unit = ?')
      }
    }
    if (backupTables !== undefined) {
      const backupInsert = db.prepare(
        'INSERT INTO unit_record_backups (unit, table_name, record_key, version, value, backed_up_at) '
        + 'VALUES (?, ?, ?, ?, ?, ?)',
      )
      this.backupRecord = (table, key) => this.doBackupRecord(db, backupInsert, backupTables, table, key)
    }
  }

  loadAll(): Promise<{ tables: Record<string, Record<string, unknown>>; global: unknown }> {
    return this.settle(() => {
      const tables: Record<string, Record<string, unknown>> = {}
      for (const [name, statements] of this.tables) {
        // Null prototype: record keys are arbitrary strings, so '__proto__'
        // must land as an own property instead of mutating the prototype.
        const records: Record<string, unknown> = Object.create(null) as Record<string, unknown>
        if (this.layout === 'per-record') {
          for (const row of statements.selectAll.all() as Array<{ key: string; version: number; value: string }>) {
            if (!this.acceptedVersions.has(row.version)) continue
            const parsed = tryParseJson(row.value)
            if (parsed.ok) records[row.key] = parsed.value
          }
        } else {
          for (const row of statements.selectAll.all() as Array<{ key: string; value: string }>) {
            records[row.key] = this.parseValue(row.value, `table '${name}' key '${row.key}'`)
          }
        }
        tables[name] = records
      }
      let global: unknown = null
      if (this.globalSelect !== undefined) {
        if (this.layout === 'per-record') {
          const row = this.globalSelect.get(this.descriptor.name) as { version: number | null; value: string } | undefined
          if (row !== undefined && (row.version === null || this.acceptedVersions.has(row.version))) {
            const parsed = tryParseJson(row.value)
            if (parsed.ok) global = parsed.value
          }
        } else {
          const row = this.globalSelect.get(this.descriptor.name) as { value: string } | undefined
          if (row !== undefined) global = this.parseValue(row.value, 'global slot')
        }
      }
      return { tables, global }
    })
  }

  /** Parse one stored value column, mapping bad JSON to `malformed-medium`. */
  private parseValue(text: string, slot: string): unknown {
    try {
      return JSON.parse(text)
    } catch (error) {
      throw new StorageError(
        'malformed-medium',
        `kv unit '${this.descriptor.name}' holds unparsable JSON at ${slot}`,
        { cause: error },
      )
    }
  }

  putRecord(table: string, key: string, value: unknown): Promise<void> {
    return this.settle(() => {
      const statements = this.statementsFor(table)
      if (this.layout === 'per-record') {
        statements.upsert.run(key, this.descriptor.version, JSON.stringify(value))
      } else {
        statements.upsert.run(key, JSON.stringify(value))
      }
    })
  }

  deleteRecord(table: string, key: string): Promise<void> {
    return this.settle(() => {
      this.statementsFor(table).remove.run(key)
    })
  }

  setGlobal(value: unknown): Promise<void> {
    return this.settle(() => {
      if (this.globalUpsert === undefined) {
        throw new Error(`kv unit '${this.descriptor.name}' declared no global slot`)
      }
      if (this.layout === 'per-record') {
        this.globalUpsert.run(this.descriptor.name, this.descriptor.version, JSON.stringify(value))
      } else {
        this.globalUpsert.run(this.descriptor.name, JSON.stringify(value))
      }
    })
  }

  close(): Promise<void> {
    if (!this.closed) {
      this.closed = true
      this.onClose()
    }
    return Promise.resolve()
  }

  private doBackupRecord(
    db: DatabaseSync,
    backupInsert: StatementSync,
    backupTables: Map<string, BackupTableStatements>,
    table: string,
    key: string,
  ): Promise<string> {
    return this.settle(() => {
      const statements = backupTables.get(table)
      if (statements === undefined) {
        throw new Error(`kv unit '${this.descriptor.name}' declared no table '${table}'`)
      }
      db.exec('BEGIN IMMEDIATE')
      try {
        const row = statements.selectOne.get(key) as { version: number; value: string } | undefined
        if (row === undefined) {
          throw new Error(`kv unit '${this.descriptor.name}' table '${table}' has no record '${key}' to back up`)
        }
        const result = backupInsert.run(this.descriptor.name, table, key, row.version, row.value, Date.now())
        statements.remove.run(key)
        db.exec('COMMIT')
        return `sqlite:unit_record_backups#${String(result.lastInsertRowid)}`
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  /**
   * Run one synchronous primitive behind the closed guard, mapping a throw to
   * a rejection so the Promise-returning contract never throws synchronously.
   */
  private settle<T>(operation: () => T): Promise<T> {
    try {
      this.ensureOpen()
      return Promise.resolve(operation())
    } catch (error) {
      // Non-Error throws can only enter through JSON.stringify propagating a
      // value's own toJSON throw; wrap those, preserve every real Error.
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new StorageError('closed', `kv unit '${this.descriptor.name}' is closed`)
    }
  }

  private statementsFor(table: string): TableStatements {
    const statements = this.tables.get(table)
    if (statements === undefined) {
      throw new Error(`kv unit '${this.descriptor.name}' declared no table '${table}'`)
    }
    return statements
  }
}

function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    // Per-record reads treat unparsable JSON as absent rather than failing the unit.
    return { ok: false }
  }
}
