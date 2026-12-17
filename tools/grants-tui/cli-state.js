/* eslint-disable curly */

import * as fs from 'node:fs'

import { STATE_FILE } from './constants.js'

// ---------------------------------------------------------------------------
// State persistence
// ---------------------------------------------------------------------------

export const STATE_VERSION = 1

/**
 * @typedef {object} InspectorSelection
 * @property {string} [grantCode]
 * @property {string} [sbi]
 * @property {string} [grantVersion]
 */

/**
 * @typedef {object} CliState
 * @property {number} [version]  
 * @property {string[]} addons
 * @property {number | null} scale
 * @property {string[]} localServices
 * @property {string | null} [publishedBrokerRoot]  Set only after broker publication and override reconciliation succeed
 * @property {string[]} [localFormDefSelections]  Unset only while a legacy `localFormDefs` flag awaits migration
 * @property {string[]} [tailscaleShareIds]  
 * @property {InspectorSelection} [stateInspector]  
 * @property {boolean} [localFormDefs]  
 * @property {boolean} [alwaysCopyEnv]  Copy the linked checkout's `.env` into picked worktrees without asking
 * @property {string | null} [pendingSwitchRoot]  Worktree a TUI switch started on and has not finished; cleared by `down` and a successful `up` or `grants-ui` restart
 */

/** @returns {CliState} */
export function emptyState() {
  return { addons: [], scale: null, localServices: [], localFormDefSelections: [] }
}

/** @param {unknown} value */
const isStringArray = (value) => Array.isArray(value) && value.every((v) => typeof v === 'string')

/** @param {unknown} value */
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Leave selections unset only when absent and a legacy `localFormDefs` flag awaits
 * migration; otherwise keep the valid string entries
 * @param {Record<string, unknown>} state
 */
function normaliseFormDefSelections(state) {
  if (!('localFormDefSelections' in state)) {
    if (state.localFormDefs !== true) state.localFormDefSelections = []
  } else if (!isStringArray(state.localFormDefSelections)) {
    state.localFormDefSelections = Array.isArray(state.localFormDefSelections)
      ? state.localFormDefSelections.filter((id) => typeof id === 'string')
      : []
  }
}

/**
 * Fill missing required keys and drop known keys with the wrong type
 * @param {Record<string, unknown>} raw
 * @returns {CliState}
 */
function normaliseState(raw) {
  /** @type {Record<string, unknown>} */
  const state = { ...raw }
  for (const key of ['addons', 'localServices']) {
    if (!isStringArray(state[key])) state[key] = []
  }
  if (typeof state.scale !== 'number') state.scale = null
  if ('tailscaleShareIds' in state && !Array.isArray(state.tailscaleShareIds)) delete state.tailscaleShareIds
  if ('stateInspector' in state && !isPlainObject(state.stateInspector)) delete state.stateInspector
  if ('localFormDefs' in state && typeof state.localFormDefs !== 'boolean') delete state.localFormDefs
  if ('alwaysCopyEnv' in state && typeof state.alwaysCopyEnv !== 'boolean') delete state.alwaysCopyEnv
  if ('pendingSwitchRoot' in state && typeof state.pendingSwitchRoot !== 'string') delete state.pendingSwitchRoot
  normaliseFormDefSelections(state)
  return /** @type {CliState} */ (state)
}

/**
 * Merge a patch into the saved state and write it owner-only. Writes to a temp file
 * and renames it over the original, so a failed write keeps the last valid state.
 * @param {Partial<CliState>} patch
 */
function writeState(patch) {
  const state = { ...(loadState() ?? emptyState()), ...patch, version: STATE_VERSION }
  const tmpFile = `${STATE_FILE}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), { mode: 0o600 })
    fs.chmodSync(tmpFile, 0o600)
    fs.renameSync(tmpFile, STATE_FILE)
  } catch (error) {
    fs.rmSync(tmpFile, { force: true })
    throw error
  }
}

/** @returns {boolean} whether the preference was saved; a failed write is not fatal */
export function saveAlwaysCopyEnv() {
  try {
    writeState({ alwaysCopyEnv: true })
    return true
  } catch {
    return false
  }
}

/** @param {string | null} root */
export function savePublishedBrokerRoot(root) {
  writeState({ publishedBrokerRoot: root })
}

/** @param {string | null} root */
export function savePendingSwitchRoot(root) {
  try {
    writeState({ pendingSwitchRoot: root })
  } catch {
    // Non-fatal: without it, a switch that left grants-ui stopped is retried by `up`.
  }
}

export function saveState(addons, scale, localServices = [], localFormDefSelections = []) {
  try {
    writeState({ addons, scale, localServices, localFormDefSelections })
  } catch {
    // non-fatal
  }
}

/**
 * IDs of Tailscale device invites created by gt. The invite URLs are deliberately
 * never persisted: anyone with one can accept the share.
 * @param {string[]} ids
 */
export function saveTailscaleShareIds(ids) {
  try {
    writeState({ tailscaleShareIds: [...new Set(ids)] })
  } catch {
    // Non-fatal: the Tailscale admin console remains the source of truth.
  }
}

/** @param {CliState | null | undefined} state */
export function getTailscaleShareIds(state = loadState()) {
  return Array.isArray(state?.tailscaleShareIds) ? state.tailscaleShareIds.filter((id) => typeof id === 'string') : []
}

/**
 * Store query preferences only, never fetched application state.
 * @param {InspectorSelection} selection
 */
export function saveInspectorSelection(selection) {
  try {
    writeState({ stateInspector: selection })
  } catch {
    // Preferences are optional; the inspector can still run.
  }
}

/**
 * The saved state, or null when nothing has been saved
 * @returns {CliState | null}
 */
export function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
      return isPlainObject(raw) ? normaliseState(raw) : null
    }
  } catch {
    // non-fatal
  }
  return null
}

export function clearState() {
  try {
    if (fs.existsSync(STATE_FILE)) fs.unlinkSync(STATE_FILE)
  } catch {
    // non-fatal
  }
}
