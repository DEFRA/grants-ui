import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { relative } from 'node:path'
import { ROOT } from './constants.js'

/** Git's NUL-delimited format keeps spaces and other path characters intact. */
export function listWorktrees(root = ROOT) {
  const result = spawnSync('git', ['-C', root, 'worktree', 'list', '--porcelain', '-z'], { encoding: 'utf8' })
  const worktrees = []
  if (result.status === 0) {
    for (const record of result.stdout.split('\0\0')) {
      const [first, ...fields] = record.split('\0')
      const path = first.slice('worktree '.length)
      if (
        !first.startsWith('worktree ') ||
        fields.includes('bare') ||
        fields.some((field) => field.startsWith('prunable')) ||
        !existsSync(path)
      ) {
        continue
      }
      const branch = fields.find((field) => field.startsWith('branch refs/heads/'))
      const head = fields.find((field) => field.startsWith('HEAD '))
      worktrees.push({ path, label: branch?.slice('branch refs/heads/'.length) ?? `detached at ${head?.slice(5, 12)}` })
    }
  }
  return worktrees.length ? worktrees : [{ path: root, label: 'Linked checkout' }]
}

export function launchWorktree(root = ROOT, cwd = process.cwd()) {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' })
  if (result.status !== 0) {
    return root
  }
  const current = result.stdout.replace(/\r?\n$/, '')
  if (!relative(root, current)) {
    return root
  }
  return listWorktrees(root).find(({ path }) => !relative(path, current))?.path ?? root
}
