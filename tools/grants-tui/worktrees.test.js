// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { canCopyEnv, copyEnv, launchWorktree, listWorktrees } from './worktrees.js'

const directory = realpathSync(mkdtempSync(join(tmpdir(), 'gt worktrees-')))
const main = join(directory, 'main')
const worktree = join(directory, 'feature branch')
const unrelated = join(worktree, 'another-repo')

function git(cwd, ...args) {
  execFileSync(
    'git',
    [
      '-c',
      `core.hooksPath=${directory}/no-hooks`,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      ...args
    ],
    { cwd, stdio: 'pipe' }
  )
}

beforeAll(() => {
  mkdirSync(main)
  git(main, 'init', '-b', 'main')
  git(main, 'commit', '--no-gpg-sign', '--allow-empty', '-m', 'init')
  git(main, 'worktree', 'add', '--detach', worktree)
  mkdirSync(join(worktree, 'src'))
  mkdirSync(unrelated)
  git(unrelated, 'init')
  const stale = join(directory, 'stale')
  git(main, 'worktree', 'add', '--detach', stale)
  rmSync(stale, { recursive: true })
})

afterAll(() => rmSync(directory, { recursive: true, force: true }))

test('lists existing checkouts, including detached HEADs and paths with spaces', () => {
  expect(listWorktrees(main)).toEqual([
    { path: main, label: 'main' },
    { path: worktree, label: expect.stringMatching(/^detached at [0-9a-f]+$/) }
  ])
})

test.each([main, unrelated, directory])('defaults to the linked checkout from %s', (cwd) => {
  expect(launchWorktree(main, cwd)).toBe(main)
})

test('selects a registered worktree from any subdirectory even when linked from a secondary checkout', () => {
  expect(launchWorktree(main, join(worktree, 'src'))).toBe(worktree)
  expect(launchWorktree(worktree, main)).toBe(main)
})

test('copies the linked checkout .env into a worktree without one, owner-only and never over an existing file', () => {
  const env = join(main, '.env')
  expect(canCopyEnv(worktree, main)).toBe(false)
  writeFileSync(env, 'LAND_MAPS_API_KEY=test-key\n')
  chmodSync(env, 0o600)
  expect(canCopyEnv(main, main)).toBe(false)
  expect(canCopyEnv(worktree, main)).toBe(true)
  copyEnv(worktree, main)
  const copied = join(worktree, '.env')
  expect(readFileSync(copied, 'utf8')).toBe('LAND_MAPS_API_KEY=test-key\n')
  // Windows reports POSIX permission bits as 0o666 whatever the file's ACLs allow.
  if (process.platform !== 'win32') {
    expect(statSync(copied).mode & 0o777).toBe(0o600)
  }
  expect(canCopyEnv(worktree, main)).toBe(false)
  writeFileSync(copied, 'LAND_MAPS_API_KEY=worktree-key\n')
  expect(() => copyEnv(worktree, main)).toThrow(/EEXIST/)
  expect(readFileSync(copied, 'utf8')).toBe('LAND_MAPS_API_KEY=worktree-key\n')
  rmSync(copied)
  rmSync(env)
})

test('still offers the linked checkout when Git discovery is unavailable', () => {
  expect(listWorktrees(directory)).toEqual([{ path: directory, label: 'Linked checkout' }])
})
