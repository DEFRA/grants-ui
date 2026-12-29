/* eslint-disable no-console, curly */

import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { basename, resolve } from 'node:path'
import { stringify } from 'yaml'

import {
  ADDONS,
  BOLD,
  DEBUG_COMPOSE_FILE,
  DIM,
  LOCAL_SERVICES,
  LOCAL_COLOUR,
  RED,
  RESET_COLOR,
  ROOT
} from './constants.js'
import { getSelectedFormDefIds } from './form-defs.js'
import { GAS_DIVIDER } from './gas.js'
import { loadState } from './cli-state.js'
import { registerTempFile } from './temp-files.js'

// ---------------------------------------------------------------------------
// Local image helpers
// ---------------------------------------------------------------------------

/** Returns the set of `<name>:local` image refs that exist in the local Docker daemon */
export function getLocalImages() {
  const result = spawnSync('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}'], { encoding: 'utf8' })
  if (result.status !== 0) return new Set()
  return new Set((result.stdout ?? '').trim().split('\n').filter(Boolean))
}

function getLocalImagePlatform(image) {
  const result = spawnSync(
    'docker',
    ['image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}{{if .Variant}}/{{.Variant}}{{end}}', image],
    { cwd: ROOT, encoding: 'utf8' }
  )
  return result.status === 0 ? result.stdout.trim() : null
}

/**
 * Write a temporary docker-compose override file that replaces the image for
 * each selected service with its `<name>:local` variant.
 * Services with an addon requirement are only included when its Compose file is active.
 * Returns the path to the temp file, or null if nothing to override.
 */
function writeTempOverride(localServiceKeys, files) {
  if (!localServiceKeys.length) return null
  const services = {}
  for (const key of new Set(localServiceKeys)) {
    const svc = LOCAL_SERVICES.find((s) => s.key === key)
    if (!svc) continue
    const addon = ADDONS.find((a) => a.key === svc.addon)
    if (addon && !files.some((f) => basename(f) === addon.composeFile)) continue
    const localImage = svc.key + ':local'
    const platform = getLocalImagePlatform(localImage)
    const override = { image: localImage, pull_policy: 'never' }
    // An addon can pin its published image to a different platform than the local build.
    if (platform) override.platform = platform
    services[svc.composeService] = override
  }
  if (!Object.keys(services).length) return null
  const tmpPath = resolve(os.tmpdir(), `grants-ui-cli-local-override-${process.pid}.yml`)
  fs.writeFileSync(tmpPath, stringify({ services }), 'utf8')
  registerTempFile(tmpPath)
  return tmpPath
}

// ---------------------------------------------------------------------------
// Docker compose helpers
// ---------------------------------------------------------------------------

function composeFiles(selectedAddonKeys) {
  const files = ['compose.infra.yml', 'compose.grants-ui.yml']
  const selected = new Set(selectedAddonKeys)
  for (const addon of ADDONS) {
    if (selected.has(addon.key)) files.push(addon.composeFile)
  }
  return files
}

export function composeFileArgs(selectedAddonKeys, localServiceKeys = []) {
  const files = composeFiles(selectedAddonKeys)
  const args = files.flatMap((f) => ['-f', f])
  if (localServiceKeys.length) {
    const tmp = writeTempOverride(localServiceKeys, files)
    if (tmp) args.push('-f', tmp)
  }
  return args
}

function isDebugComposeFile(file) {
  const name = basename(file)
  return name === DEBUG_COMPOSE_FILE || name.startsWith('grants-ui-cli-debug-override-')
}

export function debugComposeArgs(runningFiles, localServices) {
  // Session temporary files are removed when gt exits, but remain in the running container's labels.
  const files = runningFiles.filter(
    (file) => !isDebugComposeFile(file) && !basename(file).startsWith('grants-ui-cli-local-override-')
  )
  const localOverride = writeTempOverride(localServices, files)
  if (localOverride) files.push(localOverride)
  files.push(resolve(ROOT, DEBUG_COMPOSE_FILE))
  return files.flatMap((file) => ['-f', file])
}

/** Preserve the running stack's addons and custom overrides during a live URL switch. */
export function tailscaleComposeArgs(runningFiles, enabled, localServices = []) {
  const files = runningFiles.filter(
    (f) =>
      basename(f) !== 'compose.tailscale.yml' && !f.includes('grants-ui-cli-local-override-') && !isDebugComposeFile(f)
  )
  if (enabled) files.push(resolve(ROOT, 'compose.tailscale.yml'))
  const localOverride = writeTempOverride(localServices, files)
  if (localOverride) files.push(localOverride)
  if (runningFiles.some(isDebugComposeFile)) files.push(resolve(ROOT, DEBUG_COMPOSE_FILE))
  return files.flatMap((f) => ['-f', f])
}

/**
 * Compose always runs from the linked checkout and reads its `.env`, whichever
 * worktree grants-ui builds from: a live switch recreates only grants-ui and the
 * broker, so the project name and shared credentials must not change with it.
 */
export function runCompose(args, dryRun = false, buildRoot = ROOT) {
  const fullArgs = ['compose', ...args]
  const displayArgs = fullArgs.map((a) => {
    if (typeof a !== 'string') return a
    if (a.includes('grants-ui-cli-local-override-')) return '<local-override>'
    return a
  })
  console.log(`\n  ${DIM}▶${RESET_COLOR}  docker ${displayArgs.join(' ')}\n`)
  if (dryRun) return 0
  const result = spawnSync('docker', fullArgs, {
    cwd: ROOT,
    env: { ...process.env, GRANTS_UI_BUILD_ROOT: buildRoot },
    stdio: 'inherit',
    encoding: 'utf8'
  })
  return result.status ?? 1
}

export function buildStatusLine(runningFiles) {
  if (!runningFiles?.length) {
    return `${DIM}No containers running${RESET_COLOR}`
  }
  const isDebugging = runningFiles.some(isDebugComposeFile)
  // The core stack always spans compose.infra + compose.grants-ui (and the legacy
  // single `compose`); collapse them into one "Core" chip so the status line reads
  // "Core" instead of listing each core compose file separately.
  const CORE_BASES = new Set(['compose', 'compose.infra', 'compose.grants-ui'])
  let hasCore = false
  const addonLabels = []
  runningFiles
    .filter(
      (f) =>
        !f.includes('grants-ui-cli-local-override-') &&
        !isDebugComposeFile(f) &&
        basename(f) !== 'compose.tailscale.yml'
    )
    .forEach((f) => {
      const base = f
        .split('/')
        .pop()
        .replace(/\.yml$/, '')
      if (CORE_BASES.has(base)) {
        hasCore = true
        return
      }
      const addon = ADDONS.find((a) => a.composeFile === base + '.yml')
      addonLabels.push(addon ? addon.label : base)
    })
  const labels = hasCore ? ['Core', ...addonLabels] : addonLabels
  if (!labels.length) {
    return `${DIM}No containers running${RESET_COLOR}`
  }
  const state = loadState()
  const localKeys = state?.localServices?.length ? state.localServices : []
  const formDefCount = getSelectedFormDefIds(state).length
  // Local overrides sit behind the same subtle divider used before the GAS badge,
  // read as a plain `Local: …` chip (no parentheses, no `images:` prefix): the
  // overridden image keys and the form-def override count, listed bare.
  const localBits = []
  if (localKeys.length) localBits.push(localKeys.join(', '))
  if (formDefCount) localBits.push(`${formDefCount} form-def overrides`)
  const localSuffix = localBits.length
    ? `  ${GAS_DIVIDER}  ${LOCAL_COLOUR}Local: ${localBits.join(', ')}${RESET_COLOR}`
    : ''
  const runningWord = isDebugging ? `${RED}Debugging${RESET_COLOR}` : 'Running'
  return `${runningWord}: ${BOLD}${labels.join(', ')}${RESET_COLOR}${localSuffix}`
}

// Let Compose resolve the project exactly as `up` does, including worktree
// directory names and COMPOSE_PROJECT_NAME overrides. Include addon services
// even though only the core files are needed to identify the project.
function composePs(args) {
  return spawnSync('docker', ['compose', ...composeFileArgs([]), 'ps', '--orphans', ...args], {
    cwd: ROOT,
    encoding: 'utf8'
  })
}

export function getRunningComposeFiles() {
  const ps = composePs(['--status', 'running', '--quiet'])
  if (ps.status !== 0) return null
  const ids = (ps.stdout ?? '').trim().split('\n').filter(Boolean)
  if (!ids.length) return null

  const inspect = spawnSync(
    'docker',
    [
      'inspect',
      ...ids,
      '--format',
      '{{ index .Config.Labels "com.docker.compose.service" }}\t{{ index .Config.Labels "com.docker.compose.project.config_files" }}'
    ],
    { encoding: 'utf8' }
  )
  if (inspect.status !== 0 || !inspect.stdout.trim()) return null
  // A live switch recreates only the UI and auth stub. Other containers retain
  // old config-file labels, so the UI is authoritative for the current mode.
  const lines = inspect.stdout.trim().split('\n')
  const selected =
    lines.find((line) => line.startsWith('grants-ui\t')) ??
    lines.find((line) => line.startsWith('fcp-defra-id-stub\t')) ??
    lines[0]
  return selected
    .slice(selected.indexOf('\t') + 1)
    .split(',')
    .map((f) => f.trim())
}

function inspectService(service, format, statusArgs) {
  const ps = composePs([...statusArgs, '--quiet', service])
  const id = ps.stdout?.trim().split('\n')[0]
  if (ps.status !== 0 || !id) return null
  const result = spawnSync('docker', ['inspect', id, '--format', format], { encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : null
}

function serviceBuildRoot(service, statusArgs = ['--all']) {
  const root = inspectService(service, '{{ index .Config.Labels "uk.gov.defra.grants-ui.build-root" }}', statusArgs)
  return root === null ? null : resolve(ROOT, root || '.')
}

export function getBrokerBuildRoot() {
  return serviceBuildRoot('grants-config-broker') ?? ROOT
}

/**
 * @template {string | null} [Fallback=string]
 * @param {{ runningOnly?: boolean, fallback?: Fallback }} [options]
 * @returns {string | Fallback}
 */
export function getUiBuildRoot({ runningOnly = false, fallback } = {}) {
  const root = serviceBuildRoot('grants-ui', runningOnly ? ['--status', 'running'] : undefined)
  return root ?? (fallback === undefined ? ROOT : fallback)
}

/** Read only the public URL from the running UI, without exposing other environment values. */
export function getRunningAppBaseUrl() {
  const value = inspectService(
    'grants-ui',
    '{{range .Config.Env}}{{if eq (index (split . "=") 0) "APP_BASE_URL"}}{{println .}}{{end}}{{end}}',
    ['--status', 'running']
  )
  return value?.replace(/^APP_BASE_URL=/, '') || null
}

/**
 * Base URL for the running app: the HA addon fronts it with an HTTPS nginx proxy
 * on 4000, every other stack serves plain HTTP on 3000. Used to default
 * `gt journey`'s target so it works without a manual --base-url.
 * @returns {string}
 */
export function journeyBaseUrl() {
  const runningFiles = getRunningComposeFiles()
  if (runningFiles?.some((f) => f.endsWith('compose.tailscale.yml'))) {
    return getRunningAppBaseUrl() ?? 'http://localhost:3000'
  }
  return runningFiles?.some((f) => f.endsWith('compose.ha.yml')) ? 'https://localhost:4000' : 'http://localhost:3000'
}

/**
 * Compose service listing shared by getRunningServices/getAllServices.
 * @param {boolean} all Include stopped containers (`-a`)
 * @returns {string[]}
 */
function dockerPsServiceLabels(all) {
  const ps = composePs([...(all ? ['--all'] : ['--status', 'running']), '--services'])
  if (ps.status !== 0) return []
  return (ps.stdout ?? '').trim().split('\n').filter(Boolean)
}

/** Returns the list of running compose service names for the grants-ui project */
export function getRunningServices() {
  return dockerPsServiceLabels(false)
}

/** Returns all compose service names (running or stopped) for the grants-ui project */
export function getAllServices() {
  return [...new Set(dockerPsServiceLabels(true))]
}
