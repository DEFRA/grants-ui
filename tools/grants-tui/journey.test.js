// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, test } from 'vitest'

const cli = fileURLToPath(new URL('../grants-tui.js', import.meta.url))
const preload = `
  import childProcess from 'node:child_process'
  import { syncBuiltinESMExports } from 'node:module'

  const spawnSync = childProcess.spawnSync
  const success = (stdout = '') => ({ status: 0, stdout })
  childProcess.spawnSync = (command, args, options) => {
    const selected = process.cwd()
    const running = process.env.TEST_RUNNING_UI_ROOT
    if (command === 'git') {
      if (args[0] === 'rev-parse') return success(selected + '\\n')
      if (args.includes('worktree')) return success('worktree ' + selected + '\\0\\0')
    }
    if (command === 'docker') {
      if (args[0] === 'compose') {
        if (args.includes('--all')) return success('stopped-ui\\n')
        if (args.includes('--status')) return success(running ? 'running-ui\\n' : '')
      }
      if (args[0] === 'inspect') {
        return success(args[1] === 'running-ui' ? running : selected + '-stopped')
      }
      throw new Error('Unexpected Docker command: ' + args.join(' '))
    }
    if (command === 'npx') {
      console.log('Install directory: ' + options.cwd)
      return success()
    }
    return spawnSync(command, args, options)
  }
  syncBuiltinESMExports()
`
const preloadUrl = `data:text/javascript,${encodeURIComponent(preload)}`

/** @type {string} */
let directory

/**
 * @param {string} root
 * @param {string} slug
 * @param {string} crn
 */
function writeJourney(root, slug, crn) {
  const runner = join(root, 'src/server/dev-tools/journey-runner')
  const acceptance = join(root, 'acceptance')
  mkdirSync(join(runner, 'journeys'), { recursive: true })
  mkdirSync(acceptance)
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  writeFileSync(join(runner, 'journeys', `${slug}.json`), JSON.stringify([{ slug: `${slug}-start` }]))
  writeFileSync(
    join(runner, 'journey-meta.js'),
    `export const defaultCrn = () => '${crn}'\nexport const wontCompleteReason = () => null\n`
  )
  writeFileSync(
    join(acceptance, 'journey-cli.js'),
    `console.log('Driver cwd: ' + process.cwd())\n` +
      `console.log('Driver from ${slug}: ' + process.argv.slice(2).join(' '))\n`
  )
}

/**
 * @param {string} running
 * @param {...string} args
 */
function runCli(running, ...args) {
  return spawnSync(process.execPath, ['--import', preloadUrl, cli, ...args], {
    cwd: join(directory, 'selected'),
    env: { ...process.env, TEST_RUNNING_UI_ROOT: running },
    encoding: 'utf8',
    timeout: 3000
  })
}

beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), 'gt journey-')))
  writeJourney(join(directory, 'running UI'), 'worktree-grant', '9000000608')
  writeJourney(join(directory, 'selected'), 'selected-grant', '9000000609')
})

afterEach(() => rmSync(directory, { recursive: true, force: true }))

test.each([
  ['running UI', 'running UI', 'worktree-grant', '9000000608'],
  ['no running UI', 'selected', 'selected-grant', '9000000609']
])('CLI discovers and runs the matching journey with %s', (mode, root, slug, crn) => {
  const running = mode === 'running UI' ? join(directory, root) : ''
  const acceptance = join(directory, root, 'acceptance')
  const run = runCli(running, 'journey', slug, '--base-url', 'http://localhost:3000')

  expect(run.status).toBe(0)
  expect(run.stdout).toContain(`Install directory: ${acceptance}`)
  expect(run.stdout).toContain(`Driver cwd: ${acceptance}`)
  expect(run.stdout).toContain(`Driver from ${slug}: ${slug} --start ${slug}-start --crn ${crn}`)
})

test('CLI help lists journeys from the running checkout, even when launched elsewhere', () => {
  const help = runCli(join(directory, 'running UI'), 'journey', '--help')

  expect(help.status).toBe(0)
  expect(help.stdout).toContain('headlessly (worktree-grant)')
  expect(help.stdout).not.toContain('selected-grant')
})
