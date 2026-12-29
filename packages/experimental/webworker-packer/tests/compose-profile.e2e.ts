/** Profile composition reads only its throwaway Harness home. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { composeProfile } from '../src/repository.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')

it.each(['FI_HOME', 'DSH_HOME'])('ignores the home that %s names', (name) => {
  const home = join(mkdtempSync(join(tmpdir(), 'dsh-packer-home-')), 'home')
  mkdirSync(home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
    rmSync(resolve(home, '..'), { recursive: true, force: true })
  })
  vi.stubEnv(name, home)

  expect(composeProfile(REPO_ROOT, 'sdk')).toContain('- id: ')
  expect(readdirSync(home)).toEqual([])
})
