/* eslint-disable no-console, curly */

import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { APPLY_FORM_DEFS_SCRIPT, DIM, RESET_COLOR, ROOT } from './constants.js'
import { discoverOverrides } from '../apply-local-form-defs.mjs'
import { loadState } from './cli-state.js'
import { getBrokerBuildRoot } from './docker.js'
import { EXAMPLES_DIRECTORY } from '../prepare-example-grants.js'

function publishConfig(root, ...flags) {
  const script = fileURLToPath(new URL('../refresh-example-grants.js', import.meta.url))
  const result = spawnSync(process.execPath, [script, ...flags], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, GRANTS_UI_BUILD_ROOT: root }
  })
  return result.status ?? 1
}

export function publishWorktreeGrants(buildRoot) {
  return publishConfig(buildRoot, '--include-real-grants')
}

export function runRefreshExamples(dryRun = false, resetApplications = false) {
  if (dryRun) {
    console.log('Would refresh checked-in example grants')
    return 0
  }
  const root = getBrokerBuildRoot()
  const status = resetApplications ? publishConfig(root, '--reset-applications') : publishConfig(root)
  if (status !== 0) return status
  const exampleGrants = new Set(
    readdirSync(join(root, EXAMPLES_DIRECTORY), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  )
  const selection = getSelectedFormDefIds(loadState(), root).filter((id) => exampleGrants.has(id.split('::')[0]))
  return selection.length ? runApplyFormDefs('enable', false, selection, root) : 0
}

// ---------------------------------------------------------------------------
// Local form-definition override helpers
// ---------------------------------------------------------------------------

/**
 * Discover every selectable form-definition override, from both the in-repo
 * `local-form-definitions` folder and any sibling `grants-config-*` repo
 * checkouts placed next to grants-ui. Each entry carries a stable `id`
 * (`<grant>::<sourceKey>`) used as the selection key, its `grant`, and a
 * human-readable `source`. Discovery failures degrade to an empty list so the
 * menu never crashes.
 * @param {string} [buildRoot]
 * @returns {import('../apply-local-form-defs.mjs').OverrideEntry[]}
 */
export function listOverrideSources(buildRoot = ROOT) {
  try {
    return discoverOverrides({ buildRoot }).overrides
  } catch {
    return []
  }
}

/**
 * Resolve the persisted set of selected override ids, migrating the legacy
 * boolean `localFormDefs` flag (all folder overrides on/off) to the per-grant
 * `localFormDefSelections` array on first read.
 * @param {{ localFormDefSelections?: string[], localFormDefs?: boolean } | null} state
 * @param {string} [buildRoot]
 * @returns {string[]}
 */
export function getSelectedFormDefIds(state, buildRoot = ROOT) {
  if (!state) {
    return []
  }
  if (Array.isArray(state.localFormDefSelections)) {
    return state.localFormDefSelections
  }
  // Legacy migration: the old single toggle enabled every folder override.
  if (state.localFormDefs) {
    return listOverrideSources(buildRoot)
      .filter((o) => o.source === 'local-form-definitions')
      .map((o) => o.id)
  }
  return []
}

/**
 * Run the local form-definition override applier against the running stack.
 * Reconcile treats the selection as the full desired set, including an empty
 * set. Enable and disable are targeted when a selection is given.
 * @param {'enable'|'disable'|'reconcile'} mode
 * @param {boolean} [dryRun]
 * @param {string[] | null} [selection]
 * @param {string} [buildRoot]
 * @returns {number}
 */
export function runApplyFormDefs(mode, dryRun = false, selection = null, buildRoot) {
  const action = { enable: 'Applying', disable: 'Removing', reconcile: 'Reconciling' }[mode]
  console.log(`\n  ${DIM}▶${RESET_COLOR}  ${action} local form-definition overrides…\n`)
  if (dryRun) return 0
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, GRANTS_UI_BUILD_ROOT: buildRoot ?? getBrokerBuildRoot() }
  if (selection === null) {
    delete env.GRANTS_UI_FORMDEF_SELECTION
  } else {
    env.GRANTS_UI_FORMDEF_SELECTION = selection.join(',')
  }
  const result = spawnSync(process.execPath, [APPLY_FORM_DEFS_SCRIPT, mode], {
    cwd: ROOT,
    stdio: 'inherit',
    encoding: 'utf8',
    env
  })
  return result.status ?? 1
}
