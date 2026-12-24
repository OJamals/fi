/**
 * End-to-end tests for SessionProjectionCache routed to `@deepseek-ai/dsh-storage-sqlite`:
 * checkpoint writes at create/`turn/end`/detach, synchronous reads across reopen,
 * cross-version `compatibleVersions` + `cachedPredecessorTitle`, backup-and-skip
 * into `unit_record_backups`, and non-destructive `importJsonRoot` migration from
 * both per-record JSON trees and legacy `v3-single-unit.json`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import SessionStore, { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { SessionHeader } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import {
  apply as storageJsonApply,
  Config as storageJsonConfig,
  inject as storageJsonInject,
  name as storageJsonName,
} from '@deepseek-ai/dsh-storage-json'
import {
  apply as storageSqliteApply,
  Config as storageSqliteConfig,
  inject as storageSqliteInject,
  name as storageSqliteName,
} from '@deepseek-ai/dsh-storage-sqlite'
import {
  apply as storageDomainApply,
  Config as storageDomainConfig,
  inject as storageDomainInject,
  name as storageDomainName,
} from '@deepseek-ai/dsh-storage-domain'
import SessionProjectionCache from '../src/index.ts'
import { projectionCacheDomainSpec } from '../src/spec.ts'

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    title: string | null
  }
  interface SessionProjectionMap {
    title: string | null
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'fixtures-test/set-title': { title: string }
  }
  interface OutOfBandSessionEventMap {
    'fixtures-test/set-title': true
  }
}

const titleUnit = {
  key: 'title',
  stateSchema: z.string().nullable(),
  init: () => null,
  apply: (state, event) => (event.type === 'fixtures-test/set-title' ? event.data.title : state),
  wire: { viewSchema: z.string().nullable(), view: state => state },
  stateVersion: 1,
} satisfies ProjectionDefinition<'title', string | null>

const FIXTURES = fileURLToPath(new URL('./fixtures/', import.meta.url))

interface FixtureDoc {
  version: number
  record: {
    identity: { createdAt: number; cwd?: string }
    rows: Record<string, { ver: number; seq: number; val: unknown }>
  }
}

function headerFor(id: SessionId, identity: { createdAt: number; cwd?: string }): SessionHeader {
  return {
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: identity.createdAt,
    isSeeded: false,
    ...(identity.cwd === undefined ? {} : { cwd: identity.cwd }),
  }
}

const contexts: Context[] = []
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function makeDirs(): Promise<{ dbPath: string; jsonRoot: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-projcache-sqlite-'))
  dirs.push(dir)
  return { dbPath: join(dir, 'cache.db'), jsonRoot: join(dir, 'json') }
}

async function mountCache(dbPath: string, importJsonRoot?: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(
    { name: storageJsonName, inject: storageJsonInject, apply: storageJsonApply, Config: storageJsonConfig },
    { root: join(dbPath, '..', 'unused-json') },
  )
  await ctx.plugin(
    { name: storageSqliteName, inject: storageSqliteInject, apply: storageSqliteApply, Config: storageSqliteConfig },
    importJsonRoot === undefined ? { path: dbPath } : { path: dbPath, importJsonRoot },
  )
  await ctx.plugin(
    { name: storageDomainName, inject: storageDomainInject, apply: storageDomainApply, Config: storageDomainConfig },
    { backend: 'json', routes: { session_projcache: 'sqlite' } },
  )
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  ctx.sessionProjections.register(titleUnit)
  const error = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  await ctx.plugin(SessionProjectionCache, { writeEveryEvents: 100, writeIntervalMs: 60_000 })
  return { ctx, cache: ctx.sessionProjectionCache, error }
}

async function waitForTitleRow(dbPath: string, id: SessionId, title: string | null): Promise<void> {
  await vi.waitFor(() => {
    const db = new DatabaseSync(dbPath)
    try {
      const row = db.prepare('SELECT version, value FROM u_session_projcache_sessions WHERE key = ?').get(id) as
        | { version: number; value: string }
        | undefined
      expect(row?.version).toBe(projectionCacheDomainSpec.version)
      const parsed = JSON.parse(row?.value ?? '{}') as { rows?: { title?: { val?: unknown } } }
      expect(parsed.rows?.title?.val).toBe(title)
    } finally {
      db.close()
    }
  }, { timeout: 5_000 })
}

describe('SessionProjectionCache over storage-sqlite', () => {
  it('persists checkpoints at create, turn/end, and detach and serves synchronous reads after reopen', async () => {
    const { dbPath } = await makeDirs()
    const id = SessionId('sqlite-session')
    const { ctx } = await mountCache(dbPath)
    const session = ctx.sessions.create(id)
    const header = session.header
    await waitForTitleRow(dbPath, id, null)
    const events = [
      session.append('fixtures-test/set-title', { title: 'first' }),
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } }),
    ]
    await waitForTitleRow(dbPath, id, 'first')

    events.push(session.append('fixtures-test/set-title', { title: 'final' }))
    await ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(ctx), 1)
    await waitForTitleRow(dbPath, id, 'final')

    const { cache } = await mountCache(dbPath)
    expect(cache.cachedSnapshot(header, ['title'])?.values).toEqual({ title: 'final' })
    expect(cache.cachedState(header, titleUnit)).toBe('final')
    const cold = cache.coldSnapshot(header, SessionLogOffset(0), events)
    expect(cold.values.title).toBe('final')
  })

  it('serves compatibleVersions predecessor titles and rewrites rows to the current version', async () => {
    const { dbPath } = await makeDirs()
    const id = SessionId('predecessor-sqlite')
    const first = await mountCache(dbPath)
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)

    const v5Doc = JSON.parse(await readFile(join(FIXTURES, 'v5-session-doc.json'), 'utf8')) as FixtureDoc
    const db = new DatabaseSync(dbPath)
    db.prepare('INSERT INTO u_session_projcache_sessions (key, version, value) VALUES (?, ?, ?)').run(
      id,
      v5Doc.version,
      JSON.stringify(v5Doc.record),
    )
    db.close()

    const { ctx, cache } = await mountCache(dbPath)
    const header = headerFor(id, v5Doc.record.identity)
    expect(cache.cachedSnapshot(header, ['title'])).toBeUndefined()
    expect(cache.cachedPredecessorTitle(header)).toEqual({
      asOfSeq: v5Doc.record.rows['title']?.seq,
      values: { title: v5Doc.record.rows['title']?.val },
    })

    const session = ctx.sessions.create(id)
    session.append('fixtures-test/set-title', { title: 'rewritten' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await waitForTitleRow(dbPath, id, 'rewritten')
  })

  it('backs up schema-invalid rows into unit_record_backups and skips them on boot', async () => {
    const { dbPath } = await makeDirs()
    const first = await mountCache(dbPath)
    const survivor = first.ctx.sessions.create(SessionId('survivor'))
    survivor.append('fixtures-test/set-title', { title: 'ok' })
    survivor.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await waitForTitleRow(dbPath, survivor.header.id, 'ok')
    await first.ctx.fiber.dispose()
    contexts.splice(contexts.indexOf(first.ctx), 1)

    const db = new DatabaseSync(dbPath)
    db.prepare('INSERT INTO u_session_projcache_sessions (key, version, value) VALUES (?, ?, ?)').run(
      'broken',
      projectionCacheDomainSpec.version,
      JSON.stringify({ identity: { createdAt: 'not-a-number' }, rows: 'bad' }),
    )
    db.close()

    const { cache, error } = await mountCache(dbPath)
    expect(error).toHaveBeenCalledWith(expect.stringContaining("record 'broken'"))
    expect(error).toHaveBeenCalledWith(expect.stringContaining('sqlite:unit_record_backups#'))
    expect(cache.cachedSnapshot(headerFor(SessionId('broken'), { createdAt: 0 }), ['title'])).toBeUndefined()
    expect(cache.cachedSnapshot(survivor.header, ['title'])?.values).toEqual({ title: 'ok' })

    const inspect = new DatabaseSync(dbPath)
    const backups = inspect.prepare(
      'SELECT unit, table_name, record_key, version, value FROM unit_record_backups',
    ).all() as Array<{ unit: string; table_name: string; record_key: string; version: number; value: string }>
    const remaining = inspect.prepare('SELECT key FROM u_session_projcache_sessions WHERE key = ?').get('broken')
    inspect.close()
    expect(remaining).toBeUndefined()
    expect(backups).toHaveLength(1)
    expect(backups[0]).toMatchObject({
      unit: 'session_projcache',
      table_name: 'sessions',
      record_key: 'broken',
      version: projectionCacheDomainSpec.version,
    })
  })

  it('imports a per-record JSON tree non-destructively via importJsonRoot', async () => {
    const { dbPath, jsonRoot } = await makeDirs()
    const id = SessionId('json-migrated')
    const sourcePath = join(jsonRoot, projectionCacheDomainSpec.name, 'sessions', `${id}.json`)
    await mkdir(join(jsonRoot, projectionCacheDomainSpec.name, 'sessions'), { recursive: true })
    await cp(join(FIXTURES, 'v5-session-doc.json'), sourcePath)
    const before = await readFile(sourcePath, 'utf8')
    const doc = JSON.parse(before) as FixtureDoc

    const { cache } = await mountCache(dbPath, jsonRoot)
    const header = headerFor(id, doc.record.identity)
    expect(cache.cachedPredecessorTitle(header)).toEqual({
      asOfSeq: doc.record.rows['title']?.seq,
      values: { title: doc.record.rows['title']?.val },
    })
    expect(await readFile(sourcePath, 'utf8')).toBe(before)
  })

  it('imports legacy v3-single-unit.json non-destructively via importJsonRoot and rewrites current', async () => {
    const { dbPath, jsonRoot } = await makeDirs()
    await mkdir(jsonRoot, { recursive: true })
    const legacyPath = join(jsonRoot, `${projectionCacheDomainSpec.name}.json`)
    await cp(join(FIXTURES, 'v3-single-unit.json'), legacyPath)
    const before = await readFile(legacyPath, 'utf8')
    const archive = JSON.parse(before) as {
      unit: { version: number }
      tables: { sessions: Record<string, FixtureDoc['record']> }
    }
    const firstEntry = Object.entries(archive.tables.sessions)[0]
    expect(firstEntry).toBeDefined()
    if (firstEntry === undefined) throw new Error('expected at least one session in v3 fixture')
    const [sid, record] = firstEntry

    const { ctx, cache } = await mountCache(dbPath, jsonRoot)
    const header = headerFor(SessionId(sid), record.identity)
    expect(cache.cachedSnapshot(header, ['title'])).toBeUndefined()
    expect(cache.cachedPredecessorTitle(header)).toEqual({
      asOfSeq: record.rows['title']?.seq,
      values: { title: record.rows['title']?.val },
    })
    expect(await readFile(legacyPath, 'utf8')).toBe(before)

    const session = ctx.sessions.create(SessionId(sid))
    session.append('fixtures-test/set-title', { title: 'sqlite-rewritten' })
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await waitForTitleRow(dbPath, SessionId(sid), 'sqlite-rewritten')
    expect(await readFile(legacyPath, 'utf8')).toBe(before)
  })
})
