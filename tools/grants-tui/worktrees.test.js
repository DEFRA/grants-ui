// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { launchWorktree, listWorktrees } from './worktrees.js'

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

test('still offers the linked checkout when Git discovery is unavailable', () => {
  expect(listWorktrees(directory)).toEqual([{ path: directory, label: 'Linked checkout' }])
})
