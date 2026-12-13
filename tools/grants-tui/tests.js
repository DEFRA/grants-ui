/* eslint-disable no-console, curly */

import { spawnSync } from 'node:child_process'
import * as os from 'node:os'
import { resolve } from 'node:path'

import { DIM, RED, RESET_COLOR, ROOT, TEST_TARGETS } from './constants.js'

/**
 * Where a test suite's combined output is tee'd. The interactive menu runs inside
 * the alternate screen buffer and clears it on return, so streamed output is lost
 * from scroll-back.
 * @param {string} targetKey  one of TEST_TARGETS[].key
 * @returns {string}  absolute path to the target's tee'd log file
 */
export function testLogPath(targetKey) {
  return resolve(os.tmpdir(), `grants-tui-test-${targetKey}.log`)
}

/**
 * Run a test target (`npm run <script>`) with inherited stdio so vitest output
 * streams straight to the terminal. Returns the child exit code (0 = pass).
 * @param {string} targetKey  one of TEST_TARGETS[].key
 * @param {boolean} [dryRun]  print the command without running it
 * @param {string} [buildRoot]
 * @returns {number}  child exit code (0 = pass, 1 = fail/unknown target)
 */
export function cmdTest(targetKey, dryRun = false, buildRoot = ROOT) {
  const target = TEST_TARGETS.find((t) => t.key === targetKey)
  if (!target) {
    console.error(`\n  ${RED}✖${RESET_COLOR}  Unknown test target: '${targetKey}'\n`)
    return 1
  }
  console.log(`\n  ${DIM}▶${RESET_COLOR}  npm run ${target.script}  ${DIM}(${target.description})${RESET_COLOR}\n`)
  if (dryRun) return 0
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, ...target.env }
  if (target.needsDocker) env.GRANTS_UI_BUILD_ROOT = buildRoot

  if (process.platform === 'win32') {
    const result = spawnSync('npm.cmd', ['run', target.script], {
      cwd: buildRoot,
      stdio: 'inherit',
      encoding: 'utf8',
      env
    })
    return result.status ?? 1
  }
  const logFile = testLogPath(targetKey)
  const result = spawnSync('bash', ['-c', `set -o pipefail; npm run ${target.script} 2>&1 | tee "${logFile}"`], {
    cwd: buildRoot,
    stdio: 'inherit',
    encoding: 'utf8',
    env
  })

  console.log(`\n  ${DIM}output: ${logFile}${RESET_COLOR}`)
  return result.status ?? 1
}

/**
 * Run every suite, even after a failure, and preserve the first failing exit code.
 * The action worker captures all suites and this summary in a single output log.
 * @param {boolean} [dryRun]
 * @param {(target: string, dryRun: boolean) => number} [runTest]
 * @returns {number}
 */
export function cmdAllTests(dryRun = false, runTest = cmdTest) {
  const results = TEST_TARGETS.map((target) => ({ key: target.key, code: runTest(target.key, dryRun) }))
  console.log('\nAll tests summary:')
  for (const result of results) {
    console.log(`  ${result.key}: ${result.code === 0 ? 'passed' : `failed (exit ${result.code})`}`)
  }
  return results.find((result) => result.code !== 0)?.code ?? 0
}
