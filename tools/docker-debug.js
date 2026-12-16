/* eslint-disable no-console */

import { spawnSync } from 'node:child_process'
import { loadState } from './grants-tui/cli-state.js'
import { DEBUG_SERVICE, ROOT } from './grants-tui/constants.js'
import { debugComposeArgs, getRunningComposeFiles, getUiBuildRoot, runCompose } from './grants-tui/docker.js'
import { tailscaleEnabled } from './grants-tui/tailscale.js'
import { getTailscaleHostname } from './grants-tui/tailscale-serve.js'

function debug() {
  const runningFiles = getRunningComposeFiles()
  const buildRoot = getUiBuildRoot({ fallback: null })
  if (!runningFiles || !buildRoot) {
    console.error('Start grants-ui in this Docker Compose project before debugging.')
    return 1
  }

  if (tailscaleEnabled(runningFiles) && !process.env.TAILSCALE_HOSTNAME) {
    getTailscaleHostname()
  }
  const fileArgs = debugComposeArgs(runningFiles, loadState()?.localServices ?? [])
  // Compose merges ports by host IP as well as port number. A wildcard mapping
  // in an existing override would otherwise survive the loopback mapping.
  const config = spawnSync('docker', ['compose', ...fileArgs, 'config', '--format', 'json', DEBUG_SERVICE], {
    cwd: ROOT,
    env: { ...process.env, GRANTS_UI_BUILD_ROOT: buildRoot },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  })
  if (config.status !== 0) {
    return config.status ?? 1
  }

  const ports = JSON.parse(config.stdout).services[DEBUG_SERVICE].ports
  if (ports.some((port) => port.target === 9229 && port.host_ip !== '127.0.0.1')) {
    console.error('Remove any grants-ui inspector port mapping from the stack’s Compose files and retry.')
    return 1
  }

  const stopped = runCompose([...fileArgs, 'stop', DEBUG_SERVICE], false, buildRoot)
  if (stopped !== 0) {
    return stopped
  }

  return runCompose(
    [...fileArgs, 'run', '--service-ports', '--name', 'grants-ui-debug', '--rm', DEBUG_SERVICE],
    false,
    buildRoot
  )
}

try {
  process.exitCode = debug()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
