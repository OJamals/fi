import { describe, expect, it } from 'vitest'
import {
  extendArchiveManifest,
  parseArchiveManifest,
  renderArchiveManifest,
  validateArchiveArtifacts,
  validateArchiveManifestExtension,
  type ArchiveManifest,
} from './archived-agent-notes.ts'
import { isArchivedAgentNotePath } from './repo-files.ts'

const path = 'process/2026-07-26-example.md'
const header = '# Agent Note: Example\n\nStatus: implemented\nArchived: 2026-07-26\n\n'
const body = '## Problem\n\nExample.\n'

function fixture(text = header + body): Map<string, Buffer> {
  return new Map([[path, Buffer.from(text)]])
}

function seal(artifacts: Map<string, Buffer>): ArchiveManifest {
  return { version: 2, files: extendArchiveManifest({ version: 2, files: {} }, artifacts).files }
}

describe('archived Agent Notes', () => {
  it('recognizes archived paths with POSIX and Windows separators', () => {
    expect(isArchivedAgentNotePath('.agents/notes/archived/process/example.md')).toBe(true)
    expect(isArchivedAgentNotePath('.agents\\notes\\archived\\process\\example.md')).toBe(true)
    expect(isArchivedAgentNotePath('.agents/notes/implemented/process/example.md')).toBe(false)
  })

  it('accepts an English note with valid metadata', () => {
    expect(validateArchiveArtifacts(fixture())).toEqual([])
  })

  it.each([
    ['Status: proposed\nArchived: 2026-07-26', /requires `Status: implemented`/],
    ['Status: implemented\n\nArchived: 2026-07-26', /immediately after the status/],
    ['Status: implemented\nArchived: 2026-02-30', /valid date/],
    ['Status: implemented\nArchived: 2026-07-25', /predates the note filename/],
  ])('rejects invalid archive metadata: %s', (metadata, error) => {
    expect(validateArchiveArtifacts(fixture(`# Historical decision\n${metadata}\n`)).join('\n')).toMatch(error)
  })

  it.each(['example.zh.md', 'example.i18n.yaml', 'example.md/other.md'])('rejects %s', (suffix) => {
    const files = fixture()
    files.set(path.replace('example.md', suffix), Buffer.from(header))
    expect(validateArchiveArtifacts(files)).toHaveLength(1)
  })

  it('reconstructs the sealed English bytes only during the move from version 1', () => {
    const link = 'English | [中文](2026-07-26-example.zh.md)\n\n'
    const original = fixture(header + link + body)
    original.set(path.replace('.md', '.zh.md'), Buffer.from('translation'))
    original.set(path.replace('.md', '.i18n.yaml'), Buffer.from('record'))
    const baseline: ArchiveManifest = { ...seal(original), version: 1 }
    const files = fixture()
    const current = seal(files)
    expect(validateArchiveManifestExtension(baseline, current, files)).toEqual([])
    const changed = fixture(header + body + 'extra')
    expect(validateArchiveManifestExtension(baseline, seal(changed), changed)).toContain(`${path}: sealed manifest hash changed`)
    expect(validateArchiveManifestExtension(baseline, current, changed)).toHaveLength(1)
    expect(validateArchiveManifestExtension(baseline, seal(new Map()), files)).toHaveLength(1)
    expect(validateArchiveManifestExtension(current, baseline, original)).toHaveLength(1)
    expect(validateArchiveManifestExtension(seal(original), current, files)).toHaveLength(3)
  })

  it('allows additions but rejects changes or deletions even with replacement seals', () => {
    const baseline = seal(fixture())
    const files = fixture()
    files.set('process/2026-07-26-other.md', Buffer.from(header + body))
    expect(extendArchiveManifest(baseline, files).added).toEqual(['process/2026-07-26-other.md'])
    expect(validateArchiveManifestExtension(baseline, seal(files), files)).toEqual([])
    files.set(path, Buffer.from('changed'))
    expect(extendArchiveManifest(baseline, files).errors).toEqual([`${path}: sealed content hash changed`])
    expect(validateArchiveManifestExtension(baseline, seal(files), files)).toEqual([`${path}: sealed manifest hash changed`])
    files.delete(path)
    expect(extendArchiveManifest(baseline, files).errors).toContain(`${path}: sealed artifact is missing`)
    expect(validateArchiveManifestExtension(baseline, seal(files), files)).toContain(`${path}: sealed manifest entry is missing`)
  })

  it('round-trips the deterministic manifest schema', () => {
    const content = renderArchiveManifest({ 'process/z.md': `sha256:${'a'.repeat(64)}` })
    expect(parseArchiveManifest(content)).toEqual({
      version: 2,
      files: { 'process/z.md': `sha256:${'a'.repeat(64)}` },
    })
  })
})
