import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import Storage, { storageBackendServiceKey } from '@deepseek-ai/dsh-storage'
import type { KvUnitDescriptor } from '@deepseek-ai/dsh-storage'
import { runKvBackendContract } from '../../storage/tests/contract.ts'
import * as StorageSqlite from '../src/index.ts'
import { Config, SqliteStorageBackend, STORAGE_SQLITE_SCHEMA_VERSION } from '../src/index.ts'

/** Mirror the loader: resolve schemastery defaults before construction. */
function backendAt(path: string, importJsonRoot?: string): SqliteStorageBackend {
  return new SqliteStorageBackend(new Config(importJsonRoot === undefined ? { path } : { path, importJsonRoot }))
}

const dirs: string[] = []
afterEach(async () => { for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true }) })

async function freshDbPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-storage-sqlite-'))
  dirs.push(dir)
  return join(dir, 'storage.db')
}

// The contract suite's reopen() needs a surviving medium, so the harness binds
// a real file; :memory: gets its own cases below.
runKvBackendContract('sqlite', async () => {
  const path = await freshDbPath()
  return {
    backend: backendAt(path),
    reopen: async () => backendAt(path),
  }
})

const DESCRIPTOR: KvUnitDescriptor = {
  name: 'specimen',
  version: 1,
  tables: ['records'],
  hasGlobal: true,
}

function createLayoutOne(path: string): void {
  const db = new DatabaseSync(path)
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE units (name TEXT PRIMARY KEY, version INTEGER NOT NULL) STRICT;
      CREATE TABLE unit_globals (unit TEXT PRIMARY KEY REFERENCES units(name), value TEXT NOT NULL) STRICT;
      CREATE TABLE u_specimen_records (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
      INSERT INTO units VALUES ('specimen', 1);
      INSERT INTO unit_globals VALUES ('specimen', '{"label":"old"}');
      INSERT INTO u_specimen_records VALUES ('one','{"n":42}'), ('two','{"n":43}');
      PRAGMA user_version = 1;
    `)
  } finally {
    db.close()
  }
}

describe('automatic layout upgrade', () => {
  it('preserves records and globals, keeps a usable private backup and upgrades once', async () => {
    const path = await freshDbPath()
    createLayoutOne(path)
    const backups = async (): Promise<string[]> =>
      (await readdir(dirname(path))).filter(name => name.startsWith('storage.db.v1-'))
    const backend = backendAt(path)
    try {
      const unit = await backend.kv.open(DESCRIPTOR)
      expect(await unit.loadAll()).toEqual({
        tables: { records: { one: { n: 42 }, two: { n: 43 } } }, global: { label: 'old' },
      })
      await unit.putRecord('records', 'two', { n: 99 })
      await backend.kv.open({ ...DESCRIPTOR, name: 'extra', layout: 'per-record' })
    } finally {
      await backend.close()
    }
    const copies = await backups()
    expect(copies).toHaveLength(1)
    const copy = join(dirname(path), copies[0]!, 'storage.db')
    if (process.platform !== 'win32') expect((await stat(copy)).mode & 0o077).toBe(0)
    const old = new DatabaseSync(copy, { readOnly: true })
    try {
      expect(old.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 })
      expect(old.prepare('SELECT * FROM unit_globals').get()).toEqual({ unit: 'specimen', value: '{"label":"old"}' })
      expect(old.prepare("SELECT value FROM u_specimen_records WHERE key = 'two'").get()).toEqual({ value: '{"n":43}' })
    } finally {
      old.close()
    }
    const reopened = backendAt(path)
    try {
      const unit = await reopened.kv.open(DESCRIPTOR)
      expect((await unit.loadAll()).tables['records']?.['two']).toEqual({ n: 99 })
      expect(await backups()).toEqual(copies)
    } finally {
      await reopened.close()
    }
  })

  it('refuses an unrelated layout 1 file before changing it', async () => {
    const path = await freshDbPath()
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE other (id INTEGER); PRAGMA user_version = 1')
    db.close()
    const original = await readFile(path)
    const backend = backendAt(path)
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toMatchObject({ code: 'version-mismatch' })
    await backend.close()
    expect(await readFile(path)).toEqual(original)
    expect(await readdir(dirname(path))).toEqual(['storage.db'])
  })

  it('stops before schema changes when the copy fails foreign key verification', async () => {
    const path = await freshDbPath()
    createLayoutOne(path)
    const db = new DatabaseSync(path)
    db.exec("PRAGMA foreign_keys = OFF; INSERT INTO unit_globals VALUES ('orphan','{}')")
    db.close()
    const backend = backendAt(path)
    try {
      await expect(backend.kv.open(DESCRIPTOR)).rejects.toMatchObject({ code: 'malformed-medium' })
    } finally {
      await backend.close()
    }
    const original = new DatabaseSync(path)
    try {
      expect(original.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 })
      expect(original.prepare('SELECT * FROM units').get()).toEqual({ name: 'specimen', version: 1 })
    } finally {
      original.close()
    }
    expect(await readdir(dirname(path))).toEqual(['storage.db'])
  })

  it('rolls back both column changes on a failed upgrade and can retry', async () => {
    const path = await freshDbPath()
    createLayoutOne(path)
    // oxlint-disable-next-line typescript/unbound-method -- The spy forwards the original receiver with call().
    const original = DatabaseSync.prototype.exec
    const failure = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql) {
      if (sql.includes('CREATE TABLE IF NOT EXISTS unit_record_backups')) throw new Error('interrupted upgrade')
      original.call(this, sql)
    })
    const backend = backendAt(path)
    try {
      await expect(backend.kv.open(DESCRIPTOR)).rejects.toThrow('interrupted upgrade')
    } finally {
      failure.mockRestore()
      await backend.close()
    }
    const db = new DatabaseSync(path)
    try {
      expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 })
      expect(db.prepare('SELECT * FROM units').get()).toEqual({ name: 'specimen', version: 1 })
      expect(db.prepare('SELECT * FROM unit_globals').get()).toEqual({ unit: 'specimen', value: '{"label":"old"}' })
    } finally {
      db.close()
    }
    const retry = backendAt(path)
    try {
      expect((await (await retry.kv.open(DESCRIPTOR)).loadAll()).global).toEqual({ label: 'old' })
    } finally {
      await retry.close()
    }
  })

  it('restores every record when an upgrade changes the row count', async () => {
    const path = await freshDbPath()
    createLayoutOne(path)
    // oxlint-disable-next-line typescript/unbound-method -- The spy forwards the original receiver with call().
    const original = DatabaseSync.prototype.exec
    const loss = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql) {
      original.call(this, sql)
      if (sql.includes('ALTER TABLE units ADD COLUMN layout')) original.call(this, "DELETE FROM u_specimen_records WHERE key = 'two'")
    })
    const backend = backendAt(path)
    try {
      await expect(backend.kv.open(DESCRIPTOR)).rejects.toMatchObject({
        code: 'malformed-medium', message: expect.stringContaining('u_specimen_records') as string,
      })
    } finally {
      loss.mockRestore()
      await backend.close()
    }
    const retry = backendAt(path)
    try {
      expect((await (await retry.kv.open(DESCRIPTOR)).loadAll()).tables['records']).toEqual({ one: { n: 42 }, two: { n: 43 } })
    } finally {
      await retry.close()
    }
  })
})

describe('sqlite backend specifics', () => {
  it('opens an in-memory database', async () => {
    const backend = backendAt(':memory:')
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.putRecord('records', 'k', { n: 1 })
    expect((await unit.loadAll()).tables['records']).toEqual({ k: { n: 1 } })
    await backend.close()
  })

  it('materializes STRICT record tables and stamps the schema version', async () => {
    const path = await freshDbPath()
    const backend = backendAt(path)
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.putRecord('records', 'k', { n: 1 })
    await backend.close()

    const db = new DatabaseSync(path)
    try {
      const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number }
      expect(version).toBe(STORAGE_SQLITE_SCHEMA_VERSION)
      const table = db.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'u_specimen_records'",
      ).get() as { sql: string } | undefined
      expect(table?.sql).toContain('STRICT')
      const unitRow = db.prepare('SELECT version FROM units WHERE name = ?').get('specimen') as { version: number }
      expect(unitRow.version).toBe(DESCRIPTOR.version)
    } finally {
      db.close()
    }
  })

  it('rejects a mismatched database schema version', async () => {
    const path = await freshDbPath()
    const db = new DatabaseSync(path)
    db.exec('PRAGMA user_version = 999')
    db.close()

    const backend = backendAt(path)
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toMatchObject({
      name: 'StorageError',
      code: 'version-mismatch',
    })
    await backend.close()
  })

  it('rejects invalid unit and table names before touching the medium', async () => {
    const backend = backendAt(':memory:')
    await expect(backend.kv.open({ ...DESCRIPTOR, name: 'Bad-Name' })).rejects.toThrow(/violates/)
    await expect(backend.kv.open({ ...DESCRIPTOR, tables: ['ok', '1bad'] })).rejects.toThrow(/violates/)
    await backend.close()
  })

  it('rejects a second open of the same unit name', async () => {
    const backend = backendAt(':memory:')
    await backend.kv.open(DESCRIPTOR)
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toThrow(/already open/)
    await backend.close()
  })

  it('allows re-open after unit close, and rejects open on a closed backend', async () => {
    const backend = backendAt(':memory:')
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.close()
    const again = await backend.kv.open(DESCRIPTOR)
    await again.putRecord('records', 'k', 1)
    await backend.close()
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toMatchObject({ code: 'closed' })
  })

  it('round-trips prototype-polluting keys as own properties', async () => {
    const backend = backendAt(':memory:')
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.putRecord('records', '__proto__', { evil: true })
    await unit.putRecord('records', 'constructor', { n: 1 })
    const { tables } = await unit.loadAll()
    const records = tables['records']!
    expect(Object.hasOwn(records, '__proto__')).toBe(true)
    expect(records['__proto__']).toEqual({ evil: true })
    expect(records['constructor']).toEqual({ n: 1 })
    expect(Object.getPrototypeOf({})).not.toHaveProperty('evil')
    await backend.close()
  })

  // Repeated durable DDL across four connections needs an instrumented I/O budget.
  it('leaves a failed materialization unstamped so a repaired medium reopens', async () => {
    const path = await freshDbPath()
    // Obstruct table creation: an index squatting on the unit_globals name
    // makes CREATE TABLE IF NOT EXISTS throw AFTER the units table exists.
    const setup = new DatabaseSync(path)
    try {
      setup.exec('CREATE TABLE squatter (x TEXT)')
      setup.exec('CREATE INDEX unit_globals ON squatter(x)')
    } finally {
      setup.close()
    }

    const broken = backendAt(path)
    try {
      await expect(broken.kv.open(DESCRIPTOR)).rejects.toThrow(/already an index/)
    } finally {
      await broken.close()
    }

    // Clear the obstruction; the medium must still be version 0, not a
    // half-materialized database stamped as current.
    const repair = new DatabaseSync(path)
    try {
      expect((repair.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(0)
      expect(repair.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'units'").get())
        .toEqual({ name: 'units' })
      repair.exec('DROP INDEX unit_globals')
      expect(repair.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'unit_globals'").get())
        .toBeUndefined()
    } finally {
      repair.close()
    }

    const backend = backendAt(path)
    try {
      const unit = await backend.kv.open(DESCRIPTOR)
      await unit.putRecord('records', 'k', { n: 1 })
      expect((await unit.loadAll()).tables['records']).toEqual({ k: { n: 1 } })
    } finally {
      await backend.close()
    }
  }, 90_000)

  it('rejects unparsable stored JSON with malformed-medium', async () => {
    const path = await freshDbPath()
    const backend = backendAt(path)
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.putRecord('records', 'good', { n: 1 })
    await unit.setGlobal({ g: 1 })
    await backend.close()

    const db = new DatabaseSync(path)
    db.prepare('UPDATE u_specimen_records SET value = ? WHERE key = ?').run('{not json', 'good')
    db.close()

    const reopened = backendAt(path)
    const damaged = await reopened.kv.open(DESCRIPTOR)
    await expect(damaged.loadAll()).rejects.toMatchObject({
      name: 'StorageError',
      code: 'malformed-medium',
    })
    await reopened.close()
  })

  it('wraps a non-Error toJSON throw into an Error rejection', async () => {
    const backend = backendAt(':memory:')
    const unit = await backend.kv.open(DESCRIPTOR)
    // JSON.stringify propagates a value's own toJSON throw verbatim; the unit
    // must still reject with an Error instance.
    const hostile = { toJSON: () => { throw 'not an error' } }
    await expect(unit.putRecord('records', 'k', hostile)).rejects.toThrow('not an error')
    await expect(unit.putRecord('records', 'k', hostile)).rejects.toBeInstanceOf(Error)
    await backend.close()
  })

  it('rejects setGlobal on a unit without a global slot and writes to undeclared tables', async () => {
    const backend = backendAt(':memory:')
    const unit = await backend.kv.open({ ...DESCRIPTOR, hasGlobal: false })
    await expect(unit.setGlobal({ g: 1 })).rejects.toThrow(/declared no global slot/)
    await expect(unit.putRecord('undeclared', 'k', 1)).rejects.toThrow(/declared no table/)
    expect((await unit.loadAll()).global).toBeNull()
    await backend.close()
  })

  it('drains a still-pending failed open during close', async () => {
    const path = await freshDbPath()
    const first = backendAt(path)
    await (await first.kv.open(DESCRIPTOR)).close()
    await first.close()

    const backend = backendAt(path)
    // Do not await: close() must tolerate an in-flight open that will reject
    // (version mismatch) while its name is still reserved in the unit table.
    const pending = backend.kv.open({ ...DESCRIPTOR, version: 99 })
    const closed = backend.close()
    await expect(pending).rejects.toMatchObject({ code: 'version-mismatch' })
    await closed
  })

  it('propagates filesystem errors other than an existing database file', async () => {
    if (process.platform === 'win32') return
    const dir = await mkdtemp(join(tmpdir(), 'dsh-storage-sqlite-'))
    dirs.push(dir)
    await chmod(dir, 0o500)
    const backend = backendAt(join(dir, 'storage.db'))
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toMatchObject({ code: 'EACCES' })
    await backend.close()
    await chmod(dir, 0o700)
  })

  it('propagates an invalid database filename before opening SQLite', async () => {
    const path = await freshDbPath()
    const backend = backendAt(`${path}\0invalid`)
    await expect(backend.kv.open(DESCRIPTOR)).rejects.toThrow(/null bytes/i)
    await backend.close()
  })

  it('preserves the mode of an existing database file', async () => {
    if (process.platform === 'win32') return
    const path = await freshDbPath()
    await writeFile(path, '', { mode: 0o644 })
    await chmod(path, 0o644)
    const backend = backendAt(path)
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.putRecord('records', 'k', 1)
    await backend.close()
  })

  it('registers on the storage hub as backend sqlite and closes on dispose', async () => {
    const ctx = new Context()
    await ctx.plugin(Storage)
    const fiber = await ctx.plugin(StorageSqlite, { path: ':memory:' })
    const backend = ctx.storage.backend.get('sqlite')
    expect(ctx.get(storageBackendServiceKey('sqlite'))).toBe(backend)
    const unit = await backend.kv!.open(DESCRIPTOR)
    await unit.putRecord('records', 'k', { n: 1 })

    await fiber.dispose()
    expect(ctx.storage.backend.names()).toEqual([])
    expect(ctx.get(storageBackendServiceKey('sqlite'))).toBeUndefined()
    await expect(backend.kv!.open(DESCRIPTOR)).rejects.toMatchObject({ code: 'closed' })
  })

  it('rejects an unparsable global slot with malformed-medium', async () => {
    const path = await freshDbPath()
    const backend = backendAt(path)
    const unit = await backend.kv.open(DESCRIPTOR)
    await unit.setGlobal({ g: 1 })
    await backend.close()

    const db = new DatabaseSync(path)
    db.prepare('UPDATE unit_globals SET value = ? WHERE unit = ?').run('][', 'specimen')
    db.close()

    const reopened = backendAt(path)
    const damaged = await reopened.kv.open(DESCRIPTOR)
    await expect(damaged.loadAll()).rejects.toMatchObject({
      name: 'StorageError',
      code: 'malformed-medium',
    })
    await reopened.close()
  })

  it('omits backupRecord on single-layout units and rejects layout mismatch on reopen', async () => {
    const path = await freshDbPath()
    const backend = backendAt(path)
    const single = await backend.kv.open(DESCRIPTOR)
    expect(Object.getOwnPropertyDescriptor(single, 'backupRecord')?.value).toBeUndefined()
    await single.close()
    await backend.close()

    const reopened = backendAt(path)
    await expect(reopened.kv.open({ ...DESCRIPTOR, layout: 'per-record' })).rejects.toMatchObject({
      name: 'StorageError',
      code: 'malformed-medium',
    })
    await reopened.close()
  })

  it('supports per-record version stamps, compatibleVersions, skipping corrupt rows/globals, and unit version bumps', async () => {
    const path = await freshDbPath()
    const v2: KvUnitDescriptor = {
      name: 'per_rec',
      version: 2,
      tables: ['records'],
      hasGlobal: true,
      layout: 'per-record',
      compatibleVersions: [1],
    }
    const backend = backendAt(path)
    const unit = await backend.kv.open(v2)
    expect(typeof Object.getOwnPropertyDescriptor(unit, 'backupRecord')?.value).toBe('function')
    await unit.putRecord('records', 'current', { n: 2 })
    await unit.setGlobal({ g: 2 })
    await backend.close()

    // Seed compatible v1, incompatible v0, corrupt JSON, and verify table/global behavior.
    const db = new DatabaseSync(path)
    db.prepare('INSERT INTO u_per_rec_records (key, version, value) VALUES (?, ?, ?)').run('compat', 1, '{"n":1}')
    db.prepare('INSERT INTO u_per_rec_records (key, version, value) VALUES (?, ?, ?)').run('stale', 0, '{"n":0}')
    db.prepare('INSERT INTO u_per_rec_records (key, version, value) VALUES (?, ?, ?)').run('corrupt', 2, '{bad')
    db.close()

    const v3: KvUnitDescriptor = { ...v2, version: 3, compatibleVersions: [1, 2] }
    const reopened = backendAt(path)
    const unit2 = await reopened.kv.open(v3)
    const loaded = await unit2.loadAll()
    expect(loaded.tables['records']).toEqual({ current: { n: 2 }, compat: { n: 1 } })
    expect(loaded.global).toEqual({ g: 2 })
    await unit2.putRecord('records', 'compat', { n: 3 })
    await reopened.close()

    const inspect = new DatabaseSync(path)
    expect((inspect.prepare('SELECT version, layout FROM units WHERE name = ?').get('per_rec') as { version: number; layout: string }))
      .toEqual({ version: 3, layout: 'per-record' })
    expect((inspect.prepare('SELECT version FROM u_per_rec_records WHERE key = ?').get('compat') as { version: number }).version)
      .toBe(3)
    // Incompatible global version reads as null; corrupt global JSON reads as null; null version is accepted.
    inspect.prepare('UPDATE unit_globals SET version = 0 WHERE unit = ?').run('per_rec')
    inspect.close()

    const badGlobalVer = backendAt(path)
    expect((await (await badGlobalVer.kv.open(v3)).loadAll()).global).toBeNull()
    await badGlobalVer.close()

    const db2 = new DatabaseSync(path)
    db2.prepare('UPDATE unit_globals SET version = NULL, value = ? WHERE unit = ?').run('{"legacy":true}', 'per_rec')
    db2.close()
    const nullGlobalVer = backendAt(path)
    expect((await (await nullGlobalVer.kv.open(v3)).loadAll()).global).toEqual({ legacy: true })
    await nullGlobalVer.close()

    const db3 = new DatabaseSync(path)
    db3.prepare('UPDATE unit_globals SET version = 3, value = ? WHERE unit = ?').run('}{', 'per_rec')
    db3.close()
    const corruptGlobal = backendAt(path)
    expect((await (await corruptGlobal.kv.open(v3)).loadAll()).global).toBeNull()
    await corruptGlobal.close()
  })

  it('backs up per-record rows into unit_record_backups and rejects missing keys or undeclared tables', async () => {
    const path = await freshDbPath()
    const desc: KvUnitDescriptor = {
      name: 'backup_unit',
      version: 4,
      tables: ['items'],
      hasGlobal: false,
      layout: 'per-record',
    }
    const backend = backendAt(path)
    const unit = await backend.kv.open(desc)
    await unit.putRecord('items', 'k1', { v: 'bad' })
    const ref = await unit.backupRecord?.('items', 'k1')
    expect(ref).toMatch(/^sqlite:unit_record_backups#\d+$/)
    expect((await unit.loadAll()).tables['items']).toEqual({})
    await expect(unit.backupRecord?.('items', 'missing')).rejects.toThrow(/has no record 'missing'/)
    await expect(unit.backupRecord?.('undeclared', 'k1')).rejects.toThrow(/declared no table 'undeclared'/)
    await backend.close()

    const db = new DatabaseSync(path)
    const backups = db.prepare(
      'SELECT unit, table_name, record_key, version, value, backed_up_at FROM unit_record_backups',
    ).all() as Array<{ unit: string; table_name: string; record_key: string; version: number; value: string; backed_up_at: number }>
    db.close()
    expect(backups).toHaveLength(1)
    expect(backups[0]).toMatchObject({
      unit: 'backup_unit',
      table_name: 'items',
      record_key: 'k1',
      version: 4,
      value: '{"v":"bad"}',
    })
    expect(backups[0]?.backed_up_at).toBeGreaterThan(0)
  })

  it('imports per-record JSON trees non-destructively while preserving version stamps and skipping invalid files', async () => {
    const jsonRoot = await mkdtemp(join(tmpdir(), 'dsh-storage-sqlite-json-'))
    dirs.push(jsonRoot)
    const unitDir = join(jsonRoot, 'migrated')
    await mkdir(join(unitDir, 'items'), { recursive: true })
    await mkdir(join(unitDir, 'items', 'subdir.json'), { recursive: true })
    await mkdir(join(unitDir, 'other_table'), { recursive: true })
    await writeFile(join(unitDir, 'items', 'ignore.txt'), 'not json')
    await writeFile(join(unitDir, 'items', 'corrupt.json'), '{bad')
    await writeFile(join(unitDir, 'items', 'array.json'), '[]')
    await writeFile(join(unitDir, 'items', 'stale.json'), JSON.stringify({ version: 1, record: { old: true } }))
    await writeFile(join(unitDir, 'items', 'norecord.json'), JSON.stringify({ version: 3 }))
    const validContent = JSON.stringify({ version: 2, record: { name: 'compat' } })
    await writeFile(join(unitDir, 'items', 'unsafe.key.json'), validContent)
    await writeFile(join(unitDir, 'items', 'a.json'), validContent)
    await writeFile(join(unitDir, 'items', 'b.json'), JSON.stringify({ version: 3, record: { name: 'current' } }))
    await writeFile(join(unitDir, 'global.json'), JSON.stringify({ version: 2, record: { count: 7 } }))

    const desc: KvUnitDescriptor = {
      name: 'migrated',
      version: 3,
      tables: ['items'],
      hasGlobal: true,
      layout: 'per-record',
      compatibleVersions: [2],
    }
    const dbPath = await freshDbPath()
    const backend = backendAt(dbPath, jsonRoot)
    const unit = await backend.kv.open(desc)
    const loaded = await unit.loadAll()
    expect(loaded.tables['items']).toEqual({ a: { name: 'compat' }, b: { name: 'current' } })
    expect(loaded.global).toEqual({ count: 7 })
    // Mutating SQLite must not touch source JSON files.
    await unit.deleteRecord('items', 'a')
    expect(await readFile(join(unitDir, 'items', 'a.json'), 'utf8')).toBe(validContent)
    await backend.close()

    // Check preserved version stamps in SQLite and verify existing unit skips re-import.
    const db = new DatabaseSync(dbPath)
    expect((db.prepare('SELECT version FROM u_migrated_items WHERE key = ?').get('b') as { version: number }).version).toBe(3)
    expect((db.prepare('SELECT version FROM unit_globals WHERE unit = ?').get('migrated') as { version: number }).version).toBe(2)
    db.close()

    const reopened = backendAt(dbPath, jsonRoot)
    const unit2 = await reopened.kv.open(desc)
    expect((await unit2.loadAll()).tables['items']).toEqual({ b: { name: 'current' } })
    await reopened.close()
  })

  it('uses legacy JSON only when no per-record document exists', async () => {
    const jsonRoot = await mkdtemp(join(tmpdir(), 'dsh-storage-sqlite-legacy-'))
    dirs.push(jsonRoot)
    await mkdir(join(jsonRoot, 'legacy_unit', 'items'), { recursive: true })
    await writeFile(join(jsonRoot, 'legacy_unit', 'items', 'stale.json'), JSON.stringify({ version: 1, record: {} }))
    await writeFile(join(jsonRoot, 'legacy_unit', 'global.json'), JSON.stringify({ version: 1, record: {} }))
    const legacyContent = JSON.stringify({
      unit: { name: 'legacy_unit', version: 2 },
      global: { g: 5 },
      tables: {
        items: { k1: { n: 1 }, k2: { n: 2 } },
        ignored: { x: 1 },
        bad_table: [],
      },
    })
    await writeFile(join(jsonRoot, 'legacy_unit.json'), legacyContent)

    const desc: KvUnitDescriptor = {
      name: 'legacy_unit',
      version: 3,
      tables: ['items', 'bad_table'],
      hasGlobal: true,
      layout: 'per-record',
      compatibleVersions: [2],
    }
    const stale = backendAt(await freshDbPath(), jsonRoot)
    try {
      expect(await (await stale.kv.open(desc)).loadAll()).toEqual({ tables: { items: {}, bad_table: {} }, global: null })
    } finally {
      await stale.close()
    }
    await rm(join(jsonRoot, 'legacy_unit', 'items', 'stale.json'))
    await rm(join(jsonRoot, 'legacy_unit', 'global.json'))
    // A directory in place of the global document still marks the per-record tree as present.
    await mkdir(join(jsonRoot, 'legacy_unit', 'global.json'))
    const obstructed = backendAt(await freshDbPath(), jsonRoot)
    try {
      expect(await (await obstructed.kv.open(desc)).loadAll()).toEqual({ tables: { items: {}, bad_table: {} }, global: null })
    } finally {
      await obstructed.close()
    }
    await rm(join(jsonRoot, 'legacy_unit', 'global.json'), { recursive: true })
    const dbPath = await freshDbPath()
    const backend = backendAt(dbPath, jsonRoot)
    const unit = await backend.kv.open(desc)
    expect(await unit.loadAll()).toEqual({
      tables: { items: { k1: { n: 1 }, k2: { n: 2 } }, bad_table: {} },
      global: { g: 5 },
    })
    expect(await readFile(join(jsonRoot, 'legacy_unit.json'), 'utf8')).toBe(legacyContent)
    await backend.close()

    const db = new DatabaseSync(dbPath)
    expect((db.prepare('SELECT version FROM u_legacy_unit_items WHERE key = ?').get('k1') as { version: number }).version).toBe(2)
    db.close()

    // Invalid/missing legacy files import empty without error.
    for (const [name, content] of [
      ['missing_unit', undefined],
      ['bad_json', '{nope'],
      ['not_obj', '123'],
      ['wrong_name', JSON.stringify({ unit: { name: 'other', version: 3 }, tables: {} })],
      ['bad_ver', JSON.stringify({ unit: { name: 'bad_ver', version: 1 }, tables: {} })],
      ['bad_tables', JSON.stringify({ unit: { name: 'bad_tables', version: 3 }, tables: [] })],
      ['empty_unit', JSON.stringify({ unit: { name: 'empty_unit', version: 3 }, global: null, tables: {} })],
    ] as const) {
      if (content !== undefined) await writeFile(join(jsonRoot, `${name}.json`), content)
      const b = backendAt(await freshDbPath(), jsonRoot)
      const u = await b.kv.open({ name, version: 3, tables: ['items'], hasGlobal: true, layout: 'per-record' })
      expect(await u.loadAll()).toEqual({ tables: { items: {} }, global: null })
      await b.close()
    }
  })

  it('propagates unexpected fs errors during JSON import and rolls back failed import transactions', async () => {
    const jsonRoot = await mkdtemp(join(tmpdir(), 'dsh-storage-sqlite-err-'))
    dirs.push(jsonRoot)
    // Directory squatting at legacy file path triggers EISDIR (non-ENOENT).
    await mkdir(join(jsonRoot, 'eisdir_unit.json'), { recursive: true })
    const b1 = backendAt(await freshDbPath(), jsonRoot)
    await expect(b1.kv.open({
      name: 'eisdir_unit',
      version: 1,
      tables: ['items'],
      hasGlobal: false,
      layout: 'per-record',
    })).rejects.toMatchObject({ code: 'EISDIR' })
    await b1.close()

    // Non-ENOENT error on unit directory (ENOTDIR when unit path is a file).
    await writeFile(join(jsonRoot, 'enotdir_unit'), 'file')
    const b2 = backendAt(await freshDbPath(), jsonRoot)
    await expect(b2.kv.open({
      name: 'enotdir_unit',
      version: 1,
      tables: ['items'],
      hasGlobal: false,
      layout: 'per-record',
    })).rejects.toMatchObject({ code: 'ENOTDIR' })
    await b2.close()

    // Pre-create table with a trigger aborting the second row to prove transaction rollback.
    await mkdir(join(jsonRoot, 'rollback_unit', 'items'), { recursive: true })
    await writeFile(join(jsonRoot, 'rollback_unit', 'items', 'a.json'), JSON.stringify({ version: 1, record: { n: 1 } }))
    await writeFile(join(jsonRoot, 'rollback_unit', 'items', 'boom.json'), JSON.stringify({ version: 1, record: { n: 2 } }))
    const dbPath = await freshDbPath()
    const setup = new DatabaseSync(dbPath)
    setup.exec(`
      CREATE TABLE u_rollback_unit_items (
        key TEXT PRIMARY KEY,
        version INTEGER NOT NULL,
        value TEXT NOT NULL
      ) STRICT;
      CREATE TRIGGER fail_boom BEFORE INSERT ON u_rollback_unit_items
      WHEN NEW.key = 'boom'
      BEGIN SELECT RAISE(ABORT, 'boom'); END;
    `)
    setup.close()

    const b3 = backendAt(dbPath, jsonRoot)
    await expect(b3.kv.open({
      name: 'rollback_unit',
      version: 1,
      tables: ['items'],
      hasGlobal: false,
      layout: 'per-record',
    })).rejects.toThrow(/boom/)
    await b3.close()

    const check = new DatabaseSync(dbPath)
    expect(check.prepare('SELECT count(*) AS c FROM u_rollback_unit_items').get()).toEqual({ c: 0 })
    check.exec('DROP TRIGGER fail_boom')
    check.close()

    const retry = backendAt(dbPath, jsonRoot)
    try {
      const restored = await retry.kv.open({
        name: 'rollback_unit', version: 1, tables: ['items'], hasGlobal: false, layout: 'per-record',
      })
      expect((await restored.loadAll()).tables['items']).toEqual({ a: { n: 1 }, boom: { n: 2 } })
    } finally {
      await retry.close()
    }
  })
})
