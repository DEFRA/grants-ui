/* eslint-disable no-console, curly */

import { basename, relative } from 'node:path'
import {
  ADDONS,
  ALT_SCREEN_ENTER,
  ALT_SCREEN_EXIT,
  CHECK,
  DIM,
  GREEN,
  HIDE_CURSOR,
  LOCAL_SERVICES,
  LOCAL_COLOUR,
  PURPLE,
  RED,
  RESET_COLOR,
  RESTART_HIDDEN_SERVICE,
  ROOT,
  SHOW_CURSOR,
  SNYK,
  SNYK_EXIT,
  SONAR,
  SONAR_EXIT,
  TEST_TARGETS,
  YELLOW
} from './constants.js'
import {
  actionStatus,
  cancelActiveAction,
  getActionRuns,
  getLastRun,
  runInteractiveAction,
  setActionMenu
} from './actions.js'
import { viewOutput } from './output.js'
import {
  buildStatusLine,
  getAllServices,
  getBrokerBuildRoot,
  getLocalImages,
  getRunningComposeFiles,
  getRunningAppBaseUrl,
  getRunningServices,
  getUiBuildRoot,
  journeyBaseUrl
} from './docker.js'
import { getSelectedFormDefIds, listOverrideSources } from './form-defs.js'
import { GAS_DIVIDER, gasStatusSegment, getGasStatus, setGasStatus } from './gas.js'
import { gasStatusChoices, getGasGrant, listGasApplications, updateGasApplication } from './gas-state.js'
import { journeySteps, listJourneys, loadJourneyMetadata } from './journey.js'
import {
  emptyState,
  getTailscaleShareIds,
  loadState,
  saveAlwaysCopyEnv,
  savePendingSwitchRoot,
  saveState
} from './cli-state.js'
import {
  promptScale,
  promptText,
  promptTextWithOptions,
  radioMenu,
  setRuntimeStatusLine,
  statusLineWidth,
  toggleMenu,
  visibleLen
} from './tui.js'
import { tailscaleEnabled, tailscaleSharesStatusSegment, tailscaleStatusSegment } from './tailscale.js'
import { TAILSCALE_SHARE_API_KEY } from './tailscale-share.js'
import { getTailscaleSharingPolicyStatus } from './tailscale-policy.js'
import { getTailscaleAvailability } from './tailscale-serve.js'
import { inspectState } from './state-inspector.js'
import { getLocalServiceRepo } from './local-images.js'
import { canCopyEnv, copyEnv, listWorktrees } from './worktrees.js'

// ---------------------------------------------------------------------------
// Main menu
// ---------------------------------------------------------------------------

const BACK_HINT = '↑ ↓  navigate    enter → select    esc → back'

/**
 * @param {string} current
 * @returns {Promise<string | null>} the picked worktree, or null when cancelled
 */
export async function pickWorktree(current) {
  const items = listWorktrees().map(({ path, label }) => ({ key: path, label, description: path }))
  const picked = await radioMenu(items, 'Select the grants-ui and broker config worktree', {
    initialKey: current,
    hint: BACK_HINT
  })
  return picked === '__quit__' ? null : picked
}

/**
 * @typedef {{ status: string, brief: string }} EnvNotice
 * `brief` stands in for `status` when the status line is too narrow for both it and the switch outcome.
 */

/** @type {EnvNotice} */
const NO_ENV_NOTICE = { status: '', brief: '' }

/**
 * Offer the linked checkout's `.env` to a picked worktree without one, for tools
 * run inside the worktree. Compose reads only the linked checkout's `.env`.
 * @param {boolean} dryRun
 * @param {string} worktree
 * @returns {Promise<EnvNotice | null>} what to report about the copy, or null when cancelled
 */
export async function offerEnvCopy(dryRun, worktree) {
  if (dryRun || !canCopyEnv(worktree)) return NO_ENV_NOTICE
  const choice = loadState()?.alwaysCopyEnv
    ? 'yes'
    : await radioMenu(
        [
          { key: 'yes', label: 'yes', description: `Copy ${ROOT}/.env` },
          { key: 'no', label: 'no', description: 'Leave the worktree without a .env' },
          { key: 'always', label: 'always', description: 'Copy it now and into every worktree picked later' }
        ],
        `Copy your .env into ${basename(worktree)}?`,
        { hint: BACK_HINT }
      )
  if (choice === '__quit__') return null
  if (choice !== 'yes' && choice !== 'always') return NO_ENV_NOTICE
  try {
    copyEnv(worktree)
  } catch (error) {
    // Only the error code: the message names both paths and would crowd the switch outcome off the line.
    const { code, message } = /** @type {NodeJS.ErrnoException} */ (error)
    const icon = `${RED}✖${RESET_COLOR}`
    return { status: `${icon}  Could not copy .env (${code ?? message})`, brief: `${icon}  .env (${code ?? message})` }
  }
  if (choice !== 'always' || saveAlwaysCopyEnv()) return NO_ENV_NOTICE
  const icon = `${YELLOW}⚠${RESET_COLOR}`
  return { status: `${icon}  Copied .env; could not save always`, brief: `${icon}  always not saved` }
}

/**
 * One status line for a worktree pick: any `.env` notice first, then the switch
 * outcome sized to fit the rest of the line. A line too narrow for the full notice
 * uses its brief form so the switch outcome stays visible.
 * @param {EnvNotice} env
 * @param {ReturnType<typeof getLastRun>} lastRun the run before the switch
 * @returns {string}
 */
export function worktreePickStatus(env, lastRun) {
  const completed = getLastRun()
  if (completed === lastRun) return env.status
  const line = (/** @type {string} */ notice) => {
    const prefix = notice ? `${notice}  ${GAS_DIVIDER}  ` : ''
    return (
      prefix +
      (completed.logPath
        ? actionStatus(completed, visibleLen(prefix))
        : `${RED}✖${RESET_COLOR}  Could not run action: ${completed.error}`)
    )
  }
  const full = line(env.status)
  return visibleLen(full) <= statusLineWidth() ? full : line(env.brief)
}

/** Compares paths, not strings: git and `resolve` format the same root differently on Windows. */
const isSamePath = (/** @type {string | null | undefined} */ path, /** @type {string} */ root) =>
  typeof path === 'string' && !relative(path, root)

/**
 * Rebuild grants-ui from `buildRoot` until both the UI and broker have switched.
 * Retry a stopped UI after a failed switch only if the backend is still running.
 * @param {boolean} dryRun
 * @param {string} buildRoot
 * @returns {Promise<void>}
 */
export async function switchRunningWorktree(dryRun, buildRoot) {
  const runningRoot = getUiBuildRoot({ runningOnly: true, fallback: null })
  const state = loadState()
  if (!runningRoot && !state?.pendingSwitchRoot) return
  const switched =
    isSamePath(runningRoot, buildRoot) &&
    isSamePath(getBrokerBuildRoot(), buildRoot) &&
    isSamePath(state?.publishedBrokerRoot, buildRoot)
  if (switched || (!runningRoot && !getRunningServices().includes('grants-ui-backend'))) {
    if (!dryRun && state?.pendingSwitchRoot) savePendingSwitchRoot(null)
    return
  }
  if (!dryRun) savePendingSwitchRoot(buildRoot)
  await runInteractiveAction(
    'restart',
    [['grants-ui'], dryRun, buildRoot],
    `Switching grants-ui to ${basename(buildRoot)}`
  )
}

/**
 * @param {{ addons?: string[], localServices?: string[], localFormDefSelections?: string[], localFormDefs?: boolean, tailscaleShareIds?: string[] } | null} savedState
 * @param {boolean} containersRunning
 * @param {string} [buildRoot]
 * @returns {object[]}
 */
export function buildMainMenuItems(savedState, containersRunning, buildRoot = ROOT) {
  const localCount = savedState?.localServices?.length || 0
  const formDefSelectionCount = getSelectedFormDefIds(savedState, buildRoot).length
  const localFormDefsOn = formDefSelectionCount > 0
  const localActiveParts = []
  if (localCount) localActiveParts.push(`${localCount} local image${localCount > 1 ? 's' : ''}`)
  if (formDefSelectionCount) {
    localActiveParts.push(`${formDefSelectionCount} form-def override${formDefSelectionCount > 1 ? 's' : ''}`)
  }
  const localDesc = localActiveParts.length
    ? `${LOCAL_COLOUR}${localActiveParts.join(' + ')}${RESET_COLOR}`
    : 'Override services & form definitions locally'
  const refreshDescription = localCount
    ? localFormDefsOn
      ? 'Rebuild images, restart services & re-apply form-def overrides'
      : 'Rebuild local images & restart services'
    : 'Re-apply local form-def overrides'

  return [
    {
      key: 'up',
      label: 'up ⇢',
      description: containersRunning ? 'Already running — use restart, or reset first' : 'Start containers',
      disabled: containersRunning
    },
    { key: 'down', label: 'down', description: 'Stop containers (uses saved state)', disabled: !containersRunning },
    { key: 'debug', label: 'debug', description: 'Attach debugger to grants-ui', disabled: !containersRunning },
    {
      key: 'restart',
      label: 'restart ⇢',
      description: 'Restart selected running containers (--no-deps)',
      disabled: !containersRunning
    },
    { key: 'worktree', label: 'worktree ⇢', description: `Use grants-ui and broker config from ${buildRoot}` },
    { key: 'local', label: 'local ⇢', description: localDesc },
    // Refresh enabled images and form definitions without toggling them off
    // and on again. Styled using the local/refresh theme colours.
    ...(localCount || localFormDefsOn
      ? [
          {
            key: 'refresh-overrides',
            // Thin space before the glyph nudges it into alignment with the
            // other menu labels. Colour is applied in radioMenu's draw loop so
            // it can use separate resting and selected theme colours.
            label: ' ↳ refresh overrides',
            description: containersRunning ? refreshDescription : 'Start containers first to refresh overrides',
            disabled: !containersRunning
          }
        ]
      : []),
    {
      key: 'refresh-examples',
      label: 'refresh example grants ⇢',
      description: 'Publish edited example configs from this checkout',
      disabled: !containersRunning
    },
    { key: 'checks', label: 'checks ⇢', description: 'Tests, lint, security scans and pre-PR checks' },
    {
      key: 'tools',
      label: 'tools ⇢',
      description: 'Run grant journeys, manage GAS, inspect state and audit messages'
    },
    { key: 'reset', label: 'reset ⇢', description: 'Full teardown — removes volumes & images' }
  ]
}

/**
 * GAS status is served by mockserver only when the GAS addon (compose.gas.yml)
 * isn't running. In that mode return the current mocked status so it can be
 * shown on the status line and edited via `g`; otherwise null.
 * @param {boolean} containersRunning
 * @param {string[] | null} runningComposeFiles
 * @returns {Promise<string | null>}
 */
async function resolveGasStatus(containersRunning, runningComposeFiles) {
  const gasMockActive = containersRunning && !runningComposeFiles?.some((f) => f.endsWith('compose.gas.yml'))
  return gasMockActive ? await getGasStatus() : null
}

/**
 * Tailscale address and active-share segments appended to the status line.
 * @param {string[] | null} runningComposeFiles
 * @returns {string}
 */
function tailscaleStatusLine(runningComposeFiles) {
  const address = runningComposeFiles ? (getRunningAppBaseUrl() ?? 'address unavailable') : 'enabled · app not running'
  const shareCount = getTailscaleShareIds().length
  const sharesSegment = shareCount ? `  ${GAS_DIVIDER}  ${tailscaleSharesStatusSegment(shareCount)}` : ''
  return `  ${GAS_DIVIDER}  ${tailscaleStatusSegment(address)}${sharesSegment}`
}

export async function refreshRuntimeStatus(
  runningComposeFiles = getRunningComposeFiles(),
  tailscaleOn = tailscaleEnabled(runningComposeFiles)
) {
  const gasStatus = await resolveGasStatus(!!runningComposeFiles, runningComposeFiles)
  const runningRoot = runningComposeFiles && getUiBuildRoot({ runningOnly: true, fallback: null })
  const worktree = runningRoot ? `  ${GAS_DIVIDER}  Worktree: ${basename(runningRoot)}` : ''
  const runtimeLine = buildStatusLine(runningComposeFiles) + worktree
  const gasLine = gasStatus === null ? runtimeLine : `${runtimeLine}  ${GAS_DIVIDER}  ${gasStatusSegment(gasStatus)}`
  const tailscaleLine = tailscaleOn ? tailscaleStatusLine(runningComposeFiles) : ''
  setRuntimeStatusLine(gasLine + tailscaleLine)
  return gasStatus
}

// ---------------------------------------------------------------------------
// Command handlers — one per main-menu item, each returns the next status line
// ---------------------------------------------------------------------------

/**
 * @param {string | null} gasStatus
 * @returns {Promise<string>}
 */
async function handleGasCommand(gasStatus) {
  // Common statuses offered as selectable presets, with a free-form field as
  // the last option for anything else. Land the cursor on the preset matching
  // the current status (leaving the field blank); if it's not a preset,
  // pre-fill the field with it "selected" so it's obvious you overtype it.
  const GAS_STATUS_OPTIONS = ['RECEIVED', 'STATUS_AWAITING_CLAIM']
  const current = gasStatus === 'RECEIVED (default)' ? 'RECEIVED' : (gasStatus ?? '')
  const matched = GAS_STATUS_OPTIONS.includes(current) ? current : null
  const nextStatus = await promptTextWithOptions('Set mocked GAS application status', {
    options: GAS_STATUS_OPTIONS,
    selectedOption: matched,
    initial: matched ? '' : current,
    hint: '↑ ↓  move    type to edit    enter → save    esc → cancel'
  })
  const trimmed = nextStatus?.trim()
  if (!trimmed) return ''
  const ok = await setGasStatus(trimmed)
  // The runtime footer reflects the saved GAS status on the next render.
  return ok ? '' : `${RED}✖${RESET_COLOR}  Failed to set GAS status — is mockserver running?`
}

async function handleRestartCommand(dryRun, buildRoot) {
  // Let the user pick which containers to restart (none selected by default; non-running are disabled)
  // `mongo-ready` is a one-shot readiness helper, never a restartable container — always hide it
  const runningServices = getRunningServices().filter((s) => s !== RESTART_HIDDEN_SERVICE)
  if (!runningServices.length) {
    return `${DIM}No running containers to restart${RESET_COLOR}`
  }
  const runningSet = new Set(runningServices)
  const allServices = getAllServices().filter((s) => s !== RESTART_HIDDEN_SERVICE)
  const serviceNames = allServices.length ? allServices : runningServices
  const serviceItems = serviceNames.map((s) => ({
    key: s,
    label: s,
    description: runningSet.has(s) ? '' : `${DIM}not running${RESET_COLOR}`,
    disabled: !runningSet.has(s),
    selected: false
  }))
  const restartToggled = await toggleMenu(serviceItems, 'Select containers to restart  (restarts with --no-deps)')
  if (restartToggled === null) return ''
  const selectedServices = restartToggled.filter((i) => i.selected).map((i) => i.key)
  if (!selectedServices.length) {
    return `${DIM}No containers selected — restart cancelled${RESET_COLOR}`
  }

  const restartStatus = await runInteractiveAction(
    'restart',
    [selectedServices, dryRun, buildRoot],
    'Restarting containers'
  )

  const postRestartFiles = getRunningComposeFiles()
  return restartStatus !== 0
    ? `${RED}✖${RESET_COLOR}  Docker exited with code ${restartStatus} — check output above`
    : buildStatusLine(postRestartFiles)
}

/**
 * @param {boolean} dryRun
 * @param {{ addons: string[], localServices?: string[] } | null} savedState
 * @param {string} buildRoot
 */
async function handleUpCommand(dryRun, savedState, buildRoot) {
  // Show addon toggle menu
  const savedAddonKeys = new Set(savedState ? savedState.addons : [])
  const addonItems = ADDONS.map((a) => ({ ...a, selected: savedAddonKeys.has(a.key) }))

  const toggled = await toggleMenu(addonItems, 'Select addons  (core services always included)')
  if (toggled === null) return ''

  const selectedAddons = toggled.filter((a) => a.selected).map((a) => a.key)

  let scale = null
  if (selectedAddons.includes('ha')) {
    const chosen = await promptScale()
    if (chosen === null) return '' // ESC from scale menu — back to main
    scale = chosen
  }

  // Use saved local service selections (set via the 'local' menu item)
  const localImages = getLocalImages()
  const selectedLocalServices = savedState
    ? (savedState.localServices ?? []).filter((/** @type {string} */ k) => localImages.has(k + ':local'))
    : []

  const started = Date.now()
  const upStatus = await runInteractiveAction(
    'up',
    [selectedAddons, scale, dryRun, selectedLocalServices, buildRoot],
    'Starting containers'
  )
  const elapsedSeconds = ((Date.now() - started) / 1000).toFixed(1)

  const postUpFiles = getRunningComposeFiles()
  if (upStatus !== 0) {
    return `${RED}✖${RESET_COLOR}  Docker exited with code ${upStatus} — check docker logs`
  }
  const startedSuffix = elapsedSeconds ? `  ${DIM}Started in ${elapsedSeconds}s${RESET_COLOR}` : ''
  return `${buildStatusLine(postUpFiles)}${startedSuffix}`
}

/**
 * Restart any service whose local-image setting changed (--no-deps).
 * @param {boolean} dryRun
 * @param {string[]} servicesToRestart
 * @param {string} brokerRoot
 * @returns {Promise<string | null>} an error status line, or null on success
 */
async function restartChangedLocalServices(dryRun, servicesToRestart, brokerRoot) {
  if (!servicesToRestart.length) return null
  const restartStatus = await runInteractiveAction(
    'restart',
    [servicesToRestart, dryRun, brokerRoot],
    'Restarting local services'
  )
  return restartStatus !== 0
    ? `${RED}✖${RESET_COLOR}  Docker exited with code ${restartStatus} — check output above`
    : null
}

/**
 * Reconcile the form-definition overrides — remove the ones just deselected
 * and (re)publish the ones now selected.
 * @param {boolean} dryRun
 * @param {string[]} addedFormDefIds
 * @param {string[]} removedFormDefIds
 * @param {string[]} newFormDefIds
 * @param {string} brokerRoot
 * @returns {Promise<boolean>} true on success
 */
async function reconcileFormDefOverrides(dryRun, addedFormDefIds, removedFormDefIds, newFormDefIds, brokerRoot) {
  let applyStatus = 0
  if (newFormDefIds.length === 0) {
    // Everything turned off — a full disable (marker sweep) reverts every
    // grant to its repo version and clears any leftover override.
    applyStatus = await runInteractiveAction(
      'form-defs',
      ['disable', dryRun, null, brokerRoot],
      'Removing form-def overrides'
    )
  } else {
    if (removedFormDefIds.length)
      applyStatus = await runInteractiveAction(
        'form-defs',
        ['disable', dryRun, removedFormDefIds, brokerRoot],
        'Removing form-def overrides'
      )
    if (applyStatus === 0 && addedFormDefIds.length)
      applyStatus = await runInteractiveAction(
        'form-defs',
        ['enable', dryRun, addedFormDefIds, brokerRoot],
        'Applying form-def overrides'
      )
  }
  return applyStatus === 0
}

/**
 * When containers are already running, apply local-override changes
 * immediately. Returns null when nothing actually changed, so the caller
 * falls back to the generic "here's what's selected" summary.
 * @param {boolean} dryRun
 * @param {string[]} servicesToRestart
 * @param {boolean} formDefsChanged
 * @param {string[]} addedFormDefIds
 * @param {string[]} removedFormDefIds
 * @param {string[]} newFormDefIds
 * @param {string} brokerRoot
 * @returns {Promise<string | null>}
 */
async function applyRunningLocalOverrideChanges(
  dryRun,
  servicesToRestart,
  formDefsChanged,
  addedFormDefIds,
  removedFormDefIds,
  newFormDefIds,
  brokerRoot
) {
  const messages = []

  if (servicesToRestart.length) {
    const restartError = await restartChangedLocalServices(dryRun, servicesToRestart, brokerRoot)
    if (restartError) return restartError
    messages.push(`Restarted: ${servicesToRestart.join(', ')}`)
  }

  if (formDefsChanged) {
    const ok = await reconcileFormDefOverrides(dryRun, addedFormDefIds, removedFormDefIds, newFormDefIds, brokerRoot)
    if (!ok) return `${RED}✖${RESET_COLOR}  Form-definition override change failed — check output above`
    messages.push(`Form-def overrides: ${newFormDefIds.length} active`)
  }

  return messages.length ? `${LOCAL_COLOUR}✔  ${messages.join('  ·  ')}${RESET_COLOR}` : null
}

/**
 * Dedicated local image + form-definition override selection — only visited
 * when the user wants to change what runs locally.
 * @param {boolean} dryRun
 * @param {{ localServices?: string[], localFormDefSelections?: string[], localFormDefs?: boolean } | null} savedState
 * @param {boolean} containersRunning
 * @param {string} [buildRoot]
 * @returns {Promise<string>}
 */
export async function handleLocalCommand(dryRun, savedState, containersRunning, buildRoot = ROOT) {
  const brokerRoot = containersRunning && !dryRun ? getBrokerBuildRoot() : buildRoot
  const localImages = getLocalImages()
  const previousLocalServices = savedState?.localServices ?? []
  const previousLocalServiceSet = new Set(previousLocalServices)
  const previousFormDefIds = getSelectedFormDefIds(savedState, brokerRoot)
  const previousFormDefIdSet = new Set(previousFormDefIds)
  const localServiceItems = LOCAL_SERVICES.map((s) => {
    const hasImage = localImages.has(s.key + ':local')
    const repo = hasImage ? null : getLocalServiceRepo(s.key)
    return {
      ...s,
      label: s.key,
      description: hasImage
        ? 'local image available'
        : repo
          ? `build from ../${s.key} on apply`
          : 'no local image or sibling Dockerfile',
      disabled: !hasImage && !repo,
      selected: previousLocalServiceSet.has(s.key) && hasImage
    }
  })

  // One toggle per discoverable form-definition override (folder + sibling
  // `grants-config-*` repos). The `formdef|` key prefix distinguishes these
  // rows from the local-image service rows when reading the toggle result.
  const FORMDEF_KEY_PREFIX = 'formdef|'
  const overrideSources = listOverrideSources(brokerRoot)
  const formDefItems = overrideSources.map((o) => ({
    key: `${FORMDEF_KEY_PREFIX}${o.id}`,
    label: `form-def: ${o.grant}`,
    description: `${o.source} (base ${o.repoVersion})`,
    disabled: false,
    selected: previousFormDefIdSet.has(o.id)
  }))

  const localTitle = containersRunning
    ? 'Local overrides  (changes apply now)'
    : "Local overrides  (applied on next 'up')"
  const localToggled = await toggleMenu([...formDefItems, ...localServiceItems], localTitle)
  if (localToggled === null) return ''

  const newLocalServices = localToggled
    .filter((i) => i.selected && !i.disabled && !i.key.startsWith(FORMDEF_KEY_PREFIX))
    .map((i) => i.key)
  const newFormDefIds = localToggled
    .filter((i) => i.selected && !i.disabled && i.key.startsWith(FORMDEF_KEY_PREFIX))
    .map((i) => i.key.slice(FORMDEF_KEY_PREFIX.length))
  for (const key of newLocalServices.filter((key) => !localImages.has(key + ':local'))) {
    const status = await runInteractiveAction('build-local-image', [key, dryRun], `Building ${key}:local`)
    if (status !== 0) {
      return `${RED}✖${RESET_COLOR}  Build failed or cancelled for ${key}:local — selections not saved; l → output`
    }
  }
  // Persist local selections into saved state (create state if none exists)
  const currentState = loadState() ?? emptyState()
  saveState(currentState.addons, currentState.scale, newLocalServices, newFormDefIds)

  if (containersRunning) {
    const newLocalServiceSet = new Set(newLocalServices)
    const changedKeys = LOCAL_SERVICES.map((s) => s.key).filter(
      (k) => previousLocalServiceSet.has(k) !== newLocalServiceSet.has(k)
    )
    const runningSet = new Set(getRunningServices())
    const servicesToRestart = /** @type {string[]} */ (
      changedKeys
        .map((k) => LOCAL_SERVICES.find((s) => s.key === k)?.composeService)
        .filter((name) => name && runningSet.has(name))
    )

    const newFormDefIdSet = new Set(newFormDefIds)
    const addedFormDefIds = newFormDefIds.filter((id) => !previousFormDefIdSet.has(id))
    const removedFormDefIds = previousFormDefIds.filter((id) => !newFormDefIdSet.has(id))
    const formDefsChanged = addedFormDefIds.length > 0 || removedFormDefIds.length > 0

    const runningResult = await applyRunningLocalOverrideChanges(
      dryRun,
      servicesToRestart,
      formDefsChanged,
      addedFormDefIds,
      removedFormDefIds,
      newFormDefIds,
      brokerRoot
    )
    if (runningResult !== null) return runningResult
  }

  const n = newLocalServices.length
  const summaryParts = []
  if (n) summaryParts.push(`${n} service${n > 1 ? 's' : ''} using local image${n > 1 ? 's' : ''}`)
  if (newFormDefIds.length) {
    summaryParts.push(`${newFormDefIds.length} form-def override${newFormDefIds.length > 1 ? 's' : ''}`)
  }
  return summaryParts.length
    ? `${LOCAL_COLOUR}✔  ${summaryParts.join('  ·  ')}${RESET_COLOR}`
    : `${DIM}Local overrides updated${RESET_COLOR}`
}

/**
 * @param {boolean} dryRun
 * @param {string} [buildRoot]
 */
export async function handleRefreshOverridesCommand(dryRun, buildRoot = ROOT) {
  const state = loadState()
  const localServices = state?.localServices ?? []
  const hasFormDefs = state?.localFormDefSelections?.length || state?.localFormDefs
  const brokerRoot =
    !dryRun && (hasFormDefs || localServices.includes('grants-config-broker')) ? getBrokerBuildRoot() : buildRoot
  const refreshIds = getSelectedFormDefIds(state, brokerRoot)
  const messages = []

  // Finish all builds before recreating containers, then publish form
  // definitions against the refreshed services.
  for (const key of localServices) {
    const status = await runInteractiveAction('build-local-image', [key, dryRun], `Rebuilding ${key}:local`)
    if (status !== 0) {
      return `${RED}✖${RESET_COLOR}  Override refresh stopped: rebuild failed or cancelled for ${key}:local — l → output`
    }
  }
  if (localServices.length) {
    messages.push(
      `${dryRun ? 'rebuild' : 'rebuilt'} ${localServices.length} local image${localServices.length > 1 ? 's' : ''}`
    )
    const runningSet = new Set(getRunningServices())
    const servicesToRestart = LOCAL_SERVICES.filter(
      (service) => localServices.includes(service.key) && runningSet.has(service.composeService)
    ).map((service) => service.composeService)
    if (servicesToRestart.length) {
      const status = await runInteractiveAction(
        'restart',
        [servicesToRestart, dryRun, brokerRoot],
        'Restarting services with rebuilt local images'
      )
      if (status !== 0) {
        return `${RED}✖${RESET_COLOR}  Local images rebuilt; service restart failed or cancelled — l → output`
      }
      messages.push(`${dryRun ? 'restart' : 'restarted'} ${servicesToRestart.join(', ')}`)
    }
  }
  if (refreshIds.length) {
    const status = await runInteractiveAction(
      'form-defs',
      ['enable', dryRun, refreshIds, brokerRoot],
      'Re-applying form-def overrides'
    )
    if (status !== 0) {
      return `${RED}✖${RESET_COLOR}  ${messages.length ? messages.join(' · ') + '; ' : ''}Form-def override refresh failed or cancelled — l → output`
    }
    messages.push(
      `${dryRun ? 're-apply' : 're-applied'} ${refreshIds.length} form-def override${refreshIds.length > 1 ? 's' : ''}`
    )
  }
  return messages.length
    ? `${LOCAL_COLOUR}✔  ${dryRun ? 'Override refresh preview' : 'Overrides refreshed'}: ${messages.join(' · ')}${RESET_COLOR}`
    : `${DIM}No local overrides enabled${RESET_COLOR}`
}

export async function handleRefreshExamplesCommand(dryRun) {
  const choice = await radioMenu(
    [
      { key: 'keep', label: 'refresh', description: 'Keep saved example applications' },
      {
        key: 'reset',
        label: 'refresh and reset example applications',
        description: 'Delete example application state, locks and submissions in Grants UI Backend'
      }
    ],
    'Refresh example grants'
  )
  if (choice === '__quit__') return ''
  const status = await runInteractiveAction(
    'refresh-examples',
    [dryRun, choice === 'reset'],
    'Refreshing example grants'
  )
  return status === 0
    ? `${GREEN}✔${RESET_COLOR}  Example grants refreshed`
    : `${RED}✖${RESET_COLOR}  Example refresh failed — check output above`
}

/**
 * @param {boolean} dryRun
 * @param {string} [buildRoot]
 */
export async function handleChecksCommand(dryRun, buildRoot = ROOT) {
  const items = [
    { key: 'format', label: 'format', description: 'Format code and docs with Prettier (updates files)' },
    { key: 'lint', label: 'lint', description: 'Run JavaScript, SCSS and type checks' },
    ...TEST_TARGETS.map((target) => ({
      key: `test:${target.key}`,
      label: `${target.label} tests`,
      description: target.note ? `${target.description} (${target.note})` : target.description
    })),
    { key: 'all-tests', label: 'all tests', description: 'Run unit and acceptance tests' },
    { key: 'sonar', label: 'sonar', description: 'Scan src/ with local SonarQube (dashboard left running)' },
    { key: 'snyk', label: 'snyk', description: 'Scan dependencies for vulnerabilities (same as CI)' },
    { key: 'check', label: 'pre-pr check', description: 'All tests, Snyk and a PR-scoped Sonar scan (CI gates)' }
  ]
  return handleActionSubmenu(items, 'Checks', (selected) => runSelectedCheck(selected, dryRun, buildRoot))
}

/**
 * @param {Partial<CommandContext>} tailscaleContext
 * @returns {string | undefined}
 */
function tailscaleToolDescription(tailscaleContext) {
  if (tailscaleContext.tailscaleOn) {
    const shareCount = getTailscaleShareIds(tailscaleContext.savedState).length
    return shareCount ? `Tailscale on · ${shareCount} share(s) active` : 'Tailscale on'
  }
  if (tailscaleContext.tailscaleAvailable === false) return tailscaleContext.tailscaleAvailabilityDescription
  return 'Enable Tailscale mode — HTTPS phone testing and external sharing'
}

/**
 * @param {boolean} dryRun
 * @param {Partial<CommandContext>} [tailscaleContext]
 */
export async function handleToolsCommand(dryRun, tailscaleContext = {}) {
  const runningComposeFiles = getRunningComposeFiles()
  const journeyRoot = runningComposeFiles && getUiBuildRoot({ runningOnly: true, fallback: null })
  const gasRunning =
    (runningComposeFiles?.some((file) => file.endsWith('compose.gas.yml')) ?? false) &&
    getRunningServices().includes('fg-gas-backend')
  const items = [
    {
      key: 'state',
      label: 'application state',
      description: 'Inspect saved state, search JSON and compare refreshes (read-only)'
    },
    {
      key: 'journey',
      label: 'journey ⇢',
      description: 'Automatically fill a grant journey in the background or watch it in Chrome',
      disabled: !journeyRoot
    },
    {
      key: 'gas:state',
      label: 'manage GAS ⇢',
      description: gasRunning
        ? 'View applications, change status and generate offers'
        : 'Available when the GAS addon is running',
      disabled: !gasRunning
    },
    {
      key: 'tailscale',
      label: 'tailscale & sharing ⇢',
      description: tailscaleToolDescription(tailscaleContext),
      ...(tailscaleContext.tailscaleAvailable === false ? { disabled: true } : {})
    },
    { key: 'audit:logs', label: 'audit logs', description: 'Show audit entries from grants-ui container logs' },
    { key: 'audit:queue', label: 'audit queue', description: 'Show the 10 most recent local audit messages' },
    { key: 'audit:clear', label: 'clear audit', description: 'Purge the local audit queue and restart grants-ui' }
  ]
  const labels = {
    'audit:logs': 'Reading audit logs',
    'audit:queue': 'Reading audit queue',
    'audit:clear': 'Clearing audit queue and restarting grants-ui'
  }
  return handleActionSubmenu(items, 'Tools', async (selected) => {
    if (selected === 'tailscale') {
      return handleTailscaleCommand({
        dryRun,
        savedState: tailscaleContext.savedState ?? loadState(),
        containersRunning: tailscaleContext.containersRunning ?? !!runningComposeFiles,
        tailscaleOn: tailscaleContext.tailscaleOn ?? false,
        tailscaleServiceRunning: tailscaleContext.tailscaleServiceRunning ?? false,
        tailscaleSession: tailscaleContext.tailscaleSession
      })
    }
    if (selected === 'state') await inspectState(dryRun)
    if (selected === 'gas:state') return handleGasStateTool(dryRun)
    if (selected === 'journey' && journeyRoot) return handleJourneyCommand(dryRun, journeyRoot)
    if (Object.hasOwn(labels, selected)) {
      const previousRun = getLastRun()
      await runInteractiveAction(selected, [dryRun], labels[selected])
      const completed = getLastRun()
      if (['audit:logs', 'audit:queue'].includes(selected) && completed !== previousRun && completed?.logPath) {
        await viewOutput(completed)
      }
    }
    return ''
  })
}

/** Select a GAS application and manage its status or trigger its offer process. */
export async function handleGasStateTool(dryRun = false) {
  let applications
  try {
    applications = listGasApplications()
  } catch (error) {
    return `${RED}✖${RESET_COLOR}  Could not read GAS applications — ${/** @type {Error} */ (error).message}`
  }
  if (!applications.length) return `${DIM}No applications found in GAS${RESET_COLOR}`

  const applicationItems = applications.map((application, index) => ({
    key: String(index),
    label: `${application.code ?? 'unknown'} · ${application.clientRef ?? 'no client reference'} ⇢`,
    description: `${application.currentPhase ?? '—'} > ${application.currentStage ?? '—'} > ${application.currentStatus ?? '—'}`
  }))
  let statusLine = ''
  while (true) {
    const picked = await radioMenu(applicationItems, 'Select a GAS application', {
      hint: '↑ ↓ navigate    enter → select    esc → back'
    })
    if (picked === '__quit__') return statusLine
    const application = applications[Number(picked)]

    statusLine = await handleActionSubmenu(
      [
        {
          key: 'status',
          label: 'change status ⇢',
          description: 'Set local GAS status directly; does not run processes'
        },
        {
          key: 'offer',
          label: 'generate offer',
          description: 'Send the configured Caseworking event to run GENERATE_OFFER'
        },
        {
          key: 'prepare-claim',
          label: 'prepare claim',
          description: 'Offer, accept and complete the agreement, then create the PA3 entitlement'
        }
      ],
      `Manage GAS · ${application.code} · ${application.clientRef}`,
      async (selected) => {
        if (selected === 'status') return handleGasStatusChange(application, dryRun)
        if (selected === 'prepare-claim') {
          await runInteractiveAction('prepare-claim', [application, dryRun], 'Preparing claim and creating entitlement')
          return ''
        }
        if (selected !== 'offer') return ''
        await runInteractiveAction('generate-offer', [application, dryRun], 'Generating offer')
        return ''
      }
    )
  }
}

async function handleGasStatusChange(application, dryRun) {
  try {
    const fresh = listGasApplications().find(
      (candidate) => JSON.stringify(candidate._id) === JSON.stringify(application._id)
    )
    if (!fresh) throw new Error('Application no longer exists')
    Object.assign(application, fresh)
  } catch (error) {
    return `${RED}✖${RESET_COLOR}  Could not refresh GAS application — ${/** @type {Error} */ (error).message}`
  }
  let grant
  try {
    grant = getGasGrant(application)
  } catch (error) {
    return `${RED}✖${RESET_COLOR}  Could not read the GAS grant definition — ${/** @type {Error} */ (error).message}`
  }
  const choices = gasStatusChoices(grant)
  const currentIndex = choices.findIndex(
    (choice) =>
      choice.phase === application.currentPhase &&
      choice.stage === application.currentStage &&
      choice.status === application.currentStatus
  )
  if (!choices.length) {
    return `${RED}✖${RESET_COLOR}  No valid statuses found for ${application.code} version ${application.version}`
  }
  const choiceItems = choices.map((choice, index) => ({
    key: String(index),
    label: `${choice.phase} > ${choice.stage} > ${choice.status}`,
    colour: index === currentIndex ? YELLOW : undefined,
    description: ''
  }))
  const chosen = await radioMenu(choiceItems, `Set GAS status for ${application.code} · ${application.clientRef}`, {
    initialKey: currentIndex >= 0 ? String(currentIndex) : undefined,
    hint: '↑ ↓ navigate    enter → save    esc → back'
  })
  if (chosen === '__quit__') return ''
  if (Number(chosen) === currentIndex) return `${DIM}GAS status unchanged${RESET_COLOR}`
  const next = choices[Number(chosen)]
  if (dryRun) return `${DIM}Would set GAS status to ${next.phase} > ${next.stage} > ${next.status}${RESET_COLOR}`
  try {
    updateGasApplication(application, next)
    Object.assign(application, { currentPhase: next.phase, currentStage: next.stage, currentStatus: next.status })
    return `${GREEN}✔${RESET_COLOR}  GAS status set to ${next.phase} > ${next.stage} > ${next.status}`
  } catch (error) {
    return `${RED}✖${RESET_COLOR}  Could not update GAS application — ${/** @type {Error} */ (error).message}`
  }
}

async function handleActionSubmenu(items, title, runSelected) {
  let statusLine = ''
  while (true) {
    await refreshRuntimeStatus()
    const lastRun = getLastRun()
    setActionMenu(items, title)
    const selected = await radioMenu(items, title, {
      hint: `↑ ↓ navigate    enter → run${lastRun?.logPath ? '    l → output' : ''}    esc → back`,
      statusLine,
      outputAvailable: !!lastRun?.logPath
    })
    if (selected === '__quit__') return statusLine
    if (selected === '__output__') {
      await viewOutput(lastRun)
      continue
    }
    statusLine = await runSelected(selected)
    const completed = getLastRun()
    if (completed !== lastRun) {
      statusLine = completed.logPath
        ? actionStatus(completed)
        : `${RED}✖${RESET_COLOR}  Could not run action: ${completed.error}`
    }
  }
}

async function runSelectedCheck(selected, dryRun, buildRoot) {
  const options = { root: buildRoot }
  const target = TEST_TARGETS.find((item) => `test:${item.key}` === selected)
  if (target) {
    await runInteractiveAction('test', [target.key, dryRun], `Running ${target.key} tests`, options)
    return ''
  }
  if (selected === 'all-tests') {
    await runInteractiveAction('all-tests', [dryRun], 'Running all tests', options)
    return ''
  }
  if (selected === 'lint' || selected === 'format') {
    const label = selected === 'format' ? 'Formatting code and docs' : 'Running lint checks'
    await runInteractiveAction(selected, [dryRun], label, options)
    return ''
  }
  const handlers = { sonar: handleSonarCommand, snyk: handleSnykCommand, check: handleCheckCommand }
  return handlers[selected] ? handlers[selected](dryRun, options) : ''
}

// ---------------------------------------------------------------------------
// Journey wizard — a little back/forward step machine, one function per step.
// Each step returns 'back' (esc — go back a step), 'skip' (doesn't apply to
// this journey — advance in whichever direction we're already travelling, so
// backward navigation jumps over it too), 'next' (answered, move forward), or
// 'cancel' (terminal — abandon the wizard, with an optional status message).
// ---------------------------------------------------------------------------

const CANCEL_HINT = '↑ ↓  navigate    enter → select    esc → cancel'

/**
 * @typedef {{ buildRoot: string, metadata: Awaited<ReturnType<typeof loadJourneyMetadata>>,
 *   steps: ReturnType<typeof journeySteps>, chosen: string, crn: string | undefined, mode: string | undefined,
 *   clearChoice: string | undefined, commonLand: string | undefined, mockNoActions: boolean,
 *   mockWindowClosed: boolean, stop: string | undefined }} JourneyWizardCtx
 */

/**
 * @param {JourneyWizardCtx} ctx
 * @param {string[]} journeys
 */
async function journeyStepSelectJourney(ctx, journeys) {
  const { journeyCrnOptions, wontCompleteReason } = ctx.metadata
  const journeyItems = journeys.map((slug) => {
    const crns = journeyCrnOptions(slug)
    const description = wontCompleteReason(slug)
      ? `${YELLOW}⚠ may not complete${RESET_COLOR}`
      : `${DIM}CRN ${crns[0]?.crn ?? '—'}${RESET_COLOR}`
    return { key: slug, label: `${slug} ⇢`, description }
  })
  const picked = await radioMenu(journeyItems, 'Select a journey to run', { hint: CANCEL_HINT })
  // esc on the first prompt → back to Tools (no message, unlike step 4's decline)
  if (picked === '__quit__') return { type: 'cancel', message: null }
  ctx.chosen = picked
  ctx.steps = journeySteps(ctx.buildRoot, picked)
  return { type: 'next' }
}

/** @param {JourneyWizardCtx} ctx */
async function journeyStepCrn(ctx) {
  // Pick the CRN to sign in as. Journeys with more than one known-good CRN
  // prompt; a single option is used automatically (methane has none — the
  // won't-complete acknowledgement below covers it).
  const crnOptions = ctx.metadata.journeyCrnOptions(ctx.chosen)
  if (crnOptions.length <= 1) {
    ctx.crn = crnOptions[0]?.crn
    return { type: 'skip' }
  }
  const crnItems = crnOptions.map((o) => ({ key: o.crn, label: `${o.crn} ⇢`, description: o.note }))
  const picked = await radioMenu(crnItems, `Select a CRN for '${ctx.chosen}'`, { hint: BACK_HINT })
  if (picked === '__quit__') return { type: 'back' }
  ctx.crn = picked
  return { type: 'next' }
}

/** @param {JourneyWizardCtx} ctx */
async function journeyStepMode(ctx) {
  // Pick how to run it — headless (bundled Chromium) or headed (your Chrome).
  const modeItems = [
    { key: 'headless', label: 'headless ⇢', description: 'Run in the background (bundled Chromium)' },
    { key: 'headed', label: 'headed ⇢', description: 'Watch it in your installed Google Chrome' }
  ]
  const picked = await radioMenu(modeItems, `Run '${ctx.chosen}' — headed or headless?`, { hint: BACK_HINT })
  if (picked === '__quit__') return { type: 'back' }
  ctx.mode = picked
  return { type: 'next' }
}

/** @param {JourneyWizardCtx} ctx */
async function journeyStepClear(ctx) {
  // Choose whether to flush saved application state first — the same reset
  // the "Clear application state" footer link performs — so the run starts
  // from step 1 rather than resuming the furthest-reached page.
  const clearItems = [
    {
      key: 'keep',
      label: 'keep state ⇢',
      description: 'Resume from where this application left off'
    },
    {
      key: 'clear',
      label: 'clear state ⇢',
      description: 'Reset to step 1 (like the footer "Clear application state" link)'
    }
  ]
  const picked = await radioMenu(clearItems, `Clear application state for '${ctx.chosen}' before running?`, {
    hint: BACK_HINT
  })
  if (picked === '__quit__') return { type: 'back' }
  ctx.clearChoice = picked
  return { type: 'next' }
}

/** @param {JourneyWizardCtx} ctx */
async function journeyStepAck(ctx) {
  // For journeys known not to complete (e.g. farm-payments), make the user
  // acknowledge why before running — a selectable confirm, not just a keypress.
  const wontComplete = ctx.metadata.wontCompleteReason(ctx.chosen)
  if (!wontComplete) return { type: 'skip' }
  const ackItems = [
    { key: 'cancel', label: 'Cancel', description: 'Back to the menu' },
    { key: 'run', label: 'Run anyway ⇢', description: wontComplete.join(' ') }
  ]
  const ack = await radioMenu(ackItems, `${YELLOW}⚠  '${ctx.chosen}' will NOT complete — run anyway?${RESET_COLOR}`, {
    hint: BACK_HINT
  })
  if (ack === '__quit__') return { type: 'back' }
  if (ack !== 'run') return { type: 'cancel', message: `${DIM}Journey '${ctx.chosen}' cancelled${RESET_COLOR}` }
  return { type: 'next' }
}

/** @param {JourneyWizardCtx} ctx */
async function journeyStepCommonLand(ctx) {
  // Offer a common-land yes/no override before running, for journeys with a
  // yesNo step that supports it (currently woodland's grazing-rights question)
  // - so a run can walk the "yes" branch (guidance page + confirmation
  // section) without editing the journey definition file. Only offered for
  // journeys that actually have such a step.
  if (!ctx.steps.some((s) => s.overrideKey === 'commonLand')) {
    ctx.commonLand = undefined
    return { type: 'skip' }
  }
  const commonLandItems = [
    {
      key: 'no',
      label: 'No ⇢',
      description: 'Standard journey - confirmation page shows only the default "What happens next" content'
    },
    {
      key: 'yes',
      label: 'Yes ⇢',
      description:
        'Shows the guidance page, and the confirmation page adds a "What you need to do" section on common land obligations'
    }
  ]
  const picked = await radioMenu(commonLandItems, `Common land or shared grazing for '${ctx.chosen}'?`, {
    hint: BACK_HINT
  })
  if (picked === '__quit__') return { type: 'back' }
  ctx.commonLand = picked
  return { type: 'next' }
}

/**
 * One combined "how should this run go" menu: run to the end, force a
 * dev-tools mock, or stop at a chosen page. "Window closed" applies to every
 * journey and sits right after the default; "no eligible actions" only applies
 * to journeys with a map step
 * (the local seed gives every parcel at least one action, so it's the only
 * way to reach that page's error). Headed runs leave the browser open for
 * inspection; headless runs exit when they reach the chosen page.
 * @param {JourneyWizardCtx} ctx
 */
async function journeyStepStop(ctx) {
  const hasMapStep = ctx.steps.some((s) => s.type === 'mapParcel')
  const stopItems = [
    { key: '__end__', label: 'Run to the end', description: 'Complete the whole journey, unmocked' },
    {
      key: 'window-closed',
      label: 'Window closed',
      description: "Force the application-window-closed redirect on the grant's start page"
    },
    ...(hasMapStep
      ? [
          {
            key: 'no-actions',
            label: 'Mock no eligible actions',
            description: 'Land parcels report no actions — shows the error on the map page'
          }
        ]
      : []),
    ...ctx.steps.map((s, i) => ({
      key: String(i + 1),
      label: `${i + 1}. ${s.slug}`,
      description: s.name === s.slug ? '' : s.name
    }))
  ]
  const picked = await radioMenu(stopItems, `Run '${ctx.chosen}' how?`, { hint: BACK_HINT })
  if (picked === '__quit__') return { type: 'back' }
  ctx.mockNoActions = picked === 'no-actions'
  ctx.mockWindowClosed = picked === 'window-closed'
  ctx.stop = ['__end__', 'window-closed', 'no-actions'].includes(picked) ? undefined : picked
  return { type: 'next' }
}

const JOURNEY_WIZARD_STEPS = [
  journeyStepSelectJourney,
  journeyStepCrn,
  journeyStepMode,
  journeyStepClear,
  journeyStepAck,
  journeyStepCommonLand,
  journeyStepStop
]

/**
 * Walk the journey setup as a sequence of prompts, so `esc` goes back one
 * prompt rather than abandoning the whole flow. `dir` tracks whether we're
 * moving forwards (a selection) or backwards (an esc); a step that doesn't
 * apply is skipped in whichever direction we're travelling, so back-navigation
 * always lands on the previous *visible* prompt.
 * @param {string[]} journeys
 * @param {string} buildRoot
 * @returns {Promise<{ cancelled: true, statusLine: string } | { cancelled: false, ctx: JourneyWizardCtx }>}
 */
async function runJourneyWizard(journeys, buildRoot) {
  /** @type {JourneyWizardCtx} */
  const ctx = {
    buildRoot,
    metadata: await loadJourneyMetadata(buildRoot),
    steps: [],
    chosen: '',
    crn: undefined,
    mode: undefined,
    clearChoice: undefined,
    commonLand: undefined,
    mockNoActions: false,
    mockWindowClosed: false,
    stop: undefined
  }
  let step = 0
  let dir = 1
  let cancelledStatus = null

  while (step >= 0 && step < JOURNEY_WIZARD_STEPS.length) {
    const outcome = await JOURNEY_WIZARD_STEPS[step](ctx, journeys)
    if (outcome.type === 'back') {
      dir = -1
      step -= 1
      continue
    }
    if (outcome.type === 'skip') {
      step += dir
      continue
    }
    if (outcome.type === 'cancel') {
      cancelledStatus = outcome.message
      step = -1
      break
    }
    dir = 1
    step += 1
  }

  if (step < 0) return { cancelled: true, statusLine: cancelledStatus ?? '' }
  return { cancelled: false, ctx }
}

/**
 * @param {boolean} dryRun
 * @param {string} buildRoot
 */
async function handleJourneyCommand(dryRun, buildRoot) {
  const journeys = listJourneys(buildRoot)
  if (!journeys.length) {
    return `${DIM}No journey definitions found${RESET_COLOR}`
  }

  const wizardResult = await runJourneyWizard(journeys, buildRoot)
  if (wizardResult.cancelled) return wizardResult.statusLine
  const { ctx } = wizardResult

  const code = await runInteractiveAction(
    'journey',
    [
      ctx.chosen,
      {
        buildRoot,
        crn: ctx.crn,
        stop: ctx.stop,
        commonLand: ctx.commonLand,
        mockNoActions: ctx.mockNoActions,
        mockWindowClosed: ctx.mockWindowClosed,
        baseUrl: journeyBaseUrl(),
        headed: ctx.mode === 'headed',
        clear: ctx.clearChoice === 'clear',
        acknowledged: true
      },
      dryRun
    ],
    ctx.stop && ctx.mode === 'headed'
      ? `Running journey ${ctx.chosen} — close browser when finished`
      : `Running journey ${ctx.chosen}`
  )

  return code === 0
    ? `${PURPLE}✔  Journey '${ctx.chosen}' completed${RESET_COLOR}`
    : `${RED}✖${RESET_COLOR}  Journey '${ctx.chosen}' did not complete (exit ${code}) — check output above`
}

async function handleSonarCommand(dryRun, options) {
  const code = await runInteractiveAction('sonar', [{ dryRun }], 'Running Sonar scan', options)

  const sonarLink = `${DIM}results: ${SONAR.hostUrl}${RESET_COLOR}`
  if (dryRun) return `${DIM}Sonar dry-run complete${RESET_COLOR}`
  if (code === SONAR_EXIT.OK) return `${PURPLE}✔  Quality gate passed${RESET_COLOR} — ${sonarLink}`
  if (code === SONAR_EXIT.GATE_FAILED) return `${RED}✖  Quality gate FAILED${RESET_COLOR} — ${sonarLink}`
  return `${RED}✖${RESET_COLOR}  Sonar run error — output: ${SONAR.logFile}`
}

async function handleCheckCommand(dryRun, options) {
  const code = await runInteractiveAction('check', [dryRun], 'Running pre-pr checks', options)
  if (dryRun) return `${DIM}pre-pr check dry-run complete${RESET_COLOR}`
  return code === 0
    ? `${PURPLE}✔  pre-pr check passed${RESET_COLOR} — ${DIM}${CHECK.logFile}${RESET_COLOR}`
    : `${RED}✖  pre-pr check failed${RESET_COLOR} — summary: ${CHECK.logFile}`
}

async function handleSnykCommand(dryRun, options) {
  const code = await runInteractiveAction('snyk', [dryRun], 'Running Snyk scan', options)

  if (dryRun) return `${DIM}Snyk dry-run complete${RESET_COLOR}`
  if (code === SNYK_EXIT.OK) return `${PURPLE}✔  Snyk: no vulnerabilities found${RESET_COLOR}`
  if (code === SNYK_EXIT.VULNS) return `${RED}✖  Snyk: vulnerabilities found${RESET_COLOR} — output: ${SNYK.logFile}`
  return `${RED}✖${RESET_COLOR}  Snyk run error — not logged in? run 'snyk auth' (free account works) — output: ${SNYK.logFile}`
}

/**
 * down / debug / reset — these hand off to docker (blocking) then report status.
 * @param {'down' | 'debug' | 'reset'} command
 * @param {boolean} dryRun
 */
async function handleDockerLifecycleCommand(command, dryRun) {
  if (command === 'reset') {
    const confirmItems = [
      { key: 'yes', label: 'Yes', description: 'Remove all containers, volumes and local images' },
      { key: 'no', label: 'No', description: 'Cancel and return to main menu' }
    ]
    const confirmed = await radioMenu(confirmItems, `${YELLOW}⚠  Confirm reset?${RESET_COLOR}`, {
      hint: '↑ ↓  navigate    enter → select    esc → cancel',
      arrowThemeKey: 'reset'
    })
    if (confirmed !== 'yes') {
      return confirmed === '__quit__' ? '' : `${DIM}Reset cancelled${RESET_COLOR}`
    }
  }

  const labels = { down: 'Stopping containers', debug: 'Starting debugger', reset: 'Resetting Docker stack' }
  const runStatus = await runInteractiveAction(command, [dryRun], labels[command])

  const postRunFiles = getRunningComposeFiles()
  return runStatus !== 0
    ? `${RED}✖${RESET_COLOR}  Docker exited with code ${runStatus} — check output above`
    : buildStatusLine(postRunFiles)
}

/**
 * @param {{ canCreateShare: boolean, tailscaleServiceRunning: boolean, tailscaleOn: boolean, containersRunning: boolean, apiKeyHint: string }} status
 * @returns {string}
 */
function createShareDescription({
  canCreateShare,
  tailscaleServiceRunning,
  tailscaleOn,
  containersRunning,
  apiKeyHint
}) {
  if (canCreateShare) return 'Create and copy a single-use invitation'
  if (!tailscaleServiceRunning) return 'Connect Tailscale first'
  if (!tailscaleOn || !containersRunning) return 'Start grants-ui with Tailscale mode first'
  return apiKeyHint
}

/**
 * @param {{ tailscaleServiceRunning: boolean, apiKeyEntered: boolean, shareCount: number, apiKeyHint: string }} status
 * @returns {string}
 */
function activeSharesDescription({ tailscaleServiceRunning, apiKeyEntered, shareCount, apiKeyHint }) {
  if (!tailscaleServiceRunning) return 'Connect Tailscale first'
  if (!apiKeyEntered) return apiKeyHint
  return shareCount ? `${shareCount} gt-created share(s) can be revoked` : 'No gt-created shares'
}

/** Tailscale mode and external-share actions, kept together to make active access obvious. */
export async function handleTailscaleCommand(ctx) {
  let containersRunning = ctx.containersRunning
  let tailscaleOn = ctx.tailscaleOn
  let apiKeyEntered = ctx.tailscaleSession?.apiKeyEntered ?? false
  let statusLine = ''
  while (true) {
    const shareIds = getTailscaleShareIds()
    const tailscaleServiceRunning = ctx.tailscaleServiceRunning
    const canCreateShare = tailscaleServiceRunning && containersRunning && tailscaleOn && apiKeyEntered
    const canSetupPolicy = tailscaleServiceRunning && apiKeyEntered
    const canManageShares = tailscaleServiceRunning && apiKeyEntered
    const apiKeyHint = 'Enter an API key in this menu first'
    let policyDescription = apiKeyHint
    if (tailscaleServiceRunning && apiKeyEntered) {
      try {
        policyDescription =
          (await getTailscaleSharingPolicyStatus()) === 'active'
            ? 'Sharing policy active — shared users are restricted to browser ports'
            : 'Set up the restricted shared-user grant'
      } catch {
        policyDescription = 'Could not check sharing policy — select to inspect or set up'
      }
    }
    const items = [
      {
        key: 'mode',
        label: tailscaleOn ? 'disable Tailscale mode' : 'enable Tailscale mode',
        description: tailscaleOn ? 'Revoke gt shares and restore localhost' : 'HTTPS phone testing'
      },
      {
        key: 'api-key',
        label: 'enter API key',
        description: apiKeyEntered
          ? 'API key available for this gt session'
          : 'Paste a Tailscale Admin API access token (not saved)',
        ...(apiKeyEntered ? { colour: GREEN } : {})
      },
      {
        key: 'create',
        label: 'share grants-ui',
        description: createShareDescription({
          canCreateShare,
          tailscaleServiceRunning,
          tailscaleOn,
          containersRunning,
          apiKeyHint
        }),
        disabled: !canCreateShare
      },
      {
        key: 'shares',
        label: 'active shares ⇢',
        description: activeSharesDescription({
          tailscaleServiceRunning,
          apiKeyEntered,
          shareCount: shareIds.length,
          apiKeyHint
        }),
        disabled: !canManageShares
      },
      {
        key: 'policy',
        label: 'set up sharing policy',
        description: tailscaleServiceRunning ? policyDescription : 'Connect Tailscale first',
        disabled: !canSetupPolicy
      }
    ]
    const selected = await radioMenu(items, 'Tailscale & sharing', {
      hint: '↑ ↓  navigate    enter → select    esc → back',
      statusLine
    })
    if (selected === '__quit__') return ''
    if (selected === 'api-key') {
      const apiKey = await promptText('Paste Tailscale Admin API access token', {
        hint: 'paste key    enter → use for this gt session    esc → cancel',
        mask: true
      })
      if (apiKey?.trim()) {
        process.env[TAILSCALE_SHARE_API_KEY] = apiKey.trim()
        apiKeyEntered = true
        if (ctx.tailscaleSession) ctx.tailscaleSession.apiKeyEntered = true
        statusLine = `${GREEN}✔${RESET_COLOR}  API key available for this gt session only`
      } else if (apiKey === '') {
        statusLine = `${YELLOW}⚠${RESET_COLOR}  No API key entered`
      }
      continue
    }
    if (selected === 'mode') {
      const status = await runInteractiveAction(
        'tailscale',
        [!tailscaleOn, ctx.dryRun],
        tailscaleOn ? 'Revoking shares and disabling Tailscale mode' : 'Enabling Tailscale mode'
      )
      const files = getRunningComposeFiles()
      containersRunning = !!files
      tailscaleOn = containersRunning ? tailscaleEnabled(files) : (loadState()?.addons?.includes('tailscale') ?? false)
      await refreshRuntimeStatus(files, tailscaleOn)
      const modeState = tailscaleOn ? 'enabled' : 'disabled'
      statusLine =
        status === 0
          ? `${GREEN}✔${RESET_COLOR}  Tailscale mode ${modeState}`
          : `${RED}✖${RESET_COLOR}  Tailscale switch failed — check output`
      continue
    }
    if (selected === 'create') {
      const status = await runInteractiveAction(
        'tailscale-share:create',
        [ctx.dryRun],
        'Creating single-use Tailscale share'
      )
      statusLine =
        status === 0
          ? `${GREEN}✔${RESET_COLOR}  Share created and tester message copied`
          : `${RED}✖${RESET_COLOR}  Could not create share`
      continue
    }
    if (selected === 'policy') {
      const confirmed = await radioMenu(
        [
          { key: 'cancel', label: 'cancel', description: 'Do not change the tailnet policy' },
          { key: 'apply', label: 'apply policy', description: 'Add only the grants-ui-dev host and TCP 443/8443 grant' }
        ],
        'Set up Tailscale sharing policy',
        { hint: '↑ ↓  choose    enter → confirm    esc → back' }
      )
      if (confirmed !== 'apply') continue
      const status = await runInteractiveAction(
        'tailscale-policy:setup',
        [!ctx.dryRun],
        'Previewing and applying Tailscale sharing policy'
      )
      statusLine =
        status === 0
          ? `${GREEN}✔${RESET_COLOR}  Tailscale sharing policy is ready`
          : `${RED}✖${RESET_COLOR}  Could not update Tailscale sharing policy`
      continue
    }
    const sharesStatus = await handleTailscaleSharesCommand(ctx.dryRun, shareIds)
    if (sharesStatus === '__back__') continue
    statusLine = sharesStatus
  }
}

export async function handleTailscaleSharesCommand(dryRun, shareIds) {
  if (!shareIds.length) {
    await radioMenu(
      [{ key: 'none', label: 'no active shares', description: 'No shares created by gt', disabled: true }],
      'Active Tailscale shares',
      {
        hint: 'esc → back'
      }
    )
    return '__back__'
  }
  const items = [
    { key: 'all', label: 'revoke all shares', description: 'Immediately remove access for every gt-created share' },
    ...shareIds.map((id) => ({ key: id, label: `revoke ${id}`, description: 'Immediately remove access' }))
  ]
  const selected = await radioMenu(items, 'Active Tailscale shares', {
    hint: '↑ ↓  navigate    enter → revoke    esc → back'
  })
  if (selected === '__quit__') return '__back__'
  const action = selected === 'all' ? 'tailscale-share:revoke-all' : 'tailscale-share:revoke'
  const args = selected === 'all' ? [dryRun] : [selected, dryRun]
  const status = await runInteractiveAction(
    action,
    args,
    selected === 'all' ? 'Revoking all Tailscale shares' : 'Revoking Tailscale share'
  )
  return status === 0
    ? `${GREEN}✔${RESET_COLOR}  Tailscale access revoked`
    : `${RED}✖${RESET_COLOR}  Could not revoke share`
}

/**
 * @typedef {{ dryRun: boolean, buildRoot: string, savedState: object | null, containersRunning: boolean, tailscaleOn: boolean, tailscaleServiceRunning: boolean, tailscaleAvailable?: boolean, tailscaleAvailabilityDescription?: string, tailscaleSession?: { apiKeyEntered: boolean } }} CommandContext
 */

/** @type {Record<string, (ctx: CommandContext) => Promise<string>>} */
const COMMAND_HANDLERS = {
  restart: (ctx) => handleRestartCommand(ctx.dryRun, ctx.buildRoot),
  up: (ctx) => handleUpCommand(ctx.dryRun, ctx.savedState, ctx.buildRoot),
  local: (ctx) => handleLocalCommand(ctx.dryRun, ctx.savedState, ctx.containersRunning, ctx.buildRoot),
  'refresh-overrides': (ctx) => handleRefreshOverridesCommand(ctx.dryRun, ctx.buildRoot),
  'refresh-examples': (ctx) => handleRefreshExamplesCommand(ctx.dryRun),
  checks: (ctx) => handleChecksCommand(ctx.dryRun, ctx.buildRoot),
  tools: (ctx) => handleToolsCommand(ctx.dryRun, ctx),
  down: (ctx) => handleDockerLifecycleCommand('down', ctx.dryRun),
  debug: (ctx) => handleDockerLifecycleCommand('debug', ctx.dryRun),
  reset: (ctx) => handleDockerLifecycleCommand('reset', ctx.dryRun)
}

// ---------------------------------------------------------------------------
// Loop entrypoint
// ---------------------------------------------------------------------------

/** SIGINT handler: restore terminal state if Ctrl+C hits outside raw mode */
function registerSigintHandler() {
  process.on('SIGINT', () => {
    if (cancelActiveAction()) return
    process.stdout.write(ALT_SCREEN_EXIT + SHOW_CURSOR)
    if (process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(false)
      } catch {
        /* ignore */
      }
    }
    process.exit(130)
  })
}

function quitTui() {
  process.stdout.write(ALT_SCREEN_EXIT + SHOW_CURSOR)
  process.stdin.destroy()
  process.exit(0)
}

/**
 * Draw the main menu and wait for a choice.
 * @param {{ savedState: ReturnType<typeof loadState>, statusLine: string, buildRoot: string }} options
 */
async function promptMainMenu({ savedState, statusLine, buildRoot }) {
  const runningComposeFiles = getRunningComposeFiles()
  const containersRunning = !!runningComposeFiles
  const tailscaleOn = containersRunning
    ? tailscaleEnabled(runningComposeFiles)
    : (savedState?.addons?.includes('tailscale') ?? false)
  const menuItems = buildMainMenuItems(savedState, containersRunning, buildRoot)
  const lastRun = getLastRun()
  if (getActionRuns().length) {
    menuItems.push({ key: 'output', label: 'output ⇢', description: 'Browse output from this session (l → latest)' })
  }
  setActionMenu(menuItems)
  const gasStatus = await refreshRuntimeStatus(runningComposeFiles, tailscaleOn)
  const gasReachable = gasStatus !== null
  const menuHint = gasReachable ? '↑ ↓  navigate    enter → select    g → set GAS status    esc → quit' : ''

  const command = await radioMenu(menuItems, 'What do you want to do?', {
    statusLine,
    hint: menuHint,
    gasEditable: gasReachable,
    outputAvailable: !!lastRun?.logPath
  })
  return { command, containersRunning, tailscaleOn, lastRun, gasStatus }
}

/**
 * View the latest run's output (`__output__`) or pick one from the session's runs (`output`).
 * @param {string} command
 * @param {ReturnType<typeof getLastRun>} lastRun
 */
async function browseOutput(command, lastRun) {
  if (command === '__output__') {
    await viewOutput(lastRun)
    return
  }
  const runs = getActionRuns()
  const picked = await radioMenu(
    runs.map((run, index) => ({
      key: String(index),
      label: run.label,
      description: `exit ${run.code}`
    })),
    'Action output — newest first',
    { hint: '↑ ↓ navigate    enter → view output    esc → back' }
  )
  if (picked !== '__quit__') await viewOutput(runs[Number(picked)])
}

/**
 * Show the latest action's outcome, or preserve the handler's summary when it
 * describes several actions such as rebuilding and refreshing overrides.
 * @param {(context: object) => Promise<string>} handler
 * @param {object} context
 * @param {ReturnType<typeof getLastRun>} lastRun  last run before the handler started
 * @param {boolean} [preserveSummary] keep a multi-action handler's complete result
 * @returns {Promise<string>}
 */
export async function runCommandHandler(handler, context, lastRun, preserveSummary = false) {
  const statusLine = await handler(context)
  const completed = getLastRun()
  if (completed === lastRun || preserveSummary) return statusLine
  return completed.logPath ? actionStatus(completed) : `${RED}✖${RESET_COLOR}  Could not run action: ${completed.error}`
}

/**
 * Run the interactive TUI: a menu-driven loop that keeps returning to the main
 * menu until the user quits. Requires a TTY on stdin.
 * @param {boolean} dryRun
 * @param {string} buildRoot
 */
export async function runInteractiveLoop(dryRun, buildRoot) {
  if (!process.stdin.isTTY) {
    console.error('No command given and stdin is not a TTY. Run with --help for usage.')
    process.exit(1)
  }

  registerSigintHandler()

  // Check once at startup so rendering the menu does not repeatedly invoke
  // Tailscale's local service.
  const tailscaleAvailability = getTailscaleAvailability()

  // Enter alternate screen buffer so the TUI leaves no residue in scroll-back
  process.stdout.write(ALT_SCREEN_ENTER + HIDE_CURSOR)

  let statusLine = ''
  let quitRequested = false
  const tailscaleSession = { apiKeyEntered: false }

  while (!quitRequested) {
    const savedState = loadState()
    const { command, containersRunning, tailscaleOn, lastRun, gasStatus } = await promptMainMenu({
      savedState,
      statusLine,
      buildRoot
    })

    if (command === '__output__' || command === 'output') {
      await browseOutput(command, lastRun)
      continue
    }
    statusLine = ''

    if (command === 'worktree') {
      const picked = await pickWorktree(buildRoot)
      if (!picked) continue
      const envNotice = await offerEnvCopy(dryRun, picked)
      if (envNotice === null) continue
      buildRoot = picked
      await switchRunningWorktree(dryRun, buildRoot)
      statusLine = worktreePickStatus(envNotice, lastRun)
    } else if (command === '__gas__') {
      statusLine = await handleGasCommand(gasStatus)
    } else if (command === '__quit__') {
      quitRequested = true
    } else if (COMMAND_HANDLERS[command]) {
      const context = {
        dryRun,
        buildRoot,
        savedState,
        containersRunning,
        tailscaleOn,
        tailscaleServiceRunning: tailscaleAvailability.running,
        tailscaleAvailable: tailscaleAvailability.available,
        tailscaleAvailabilityDescription: tailscaleAvailability.description,
        tailscaleSession
      }
      statusLine = await runCommandHandler(COMMAND_HANDLERS[command], context, lastRun, command === 'refresh-overrides')
    }
  }

  quitTui()
}
