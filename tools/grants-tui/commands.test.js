// @vitest-environment node
import { beforeEach, expect, test, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cmdDebug, cmdDown, cmdReset, cmdRestart, cmdUp } from './commands.js'
import { getSelectedFormDefIds, publishWorktreeGrants, runApplyFormDefs } from './form-defs.js'
import {
  clearState,
  getTailscaleShareIds,
  loadState,
  savePendingSwitchRoot,
  savePublishedBrokerRoot
} from './cli-state.js'
import { enableTailscaleServe, disableTailscaleServe, getTailscaleHostname } from './tailscale-serve.js'
import { revokeAllTailscaleSharesSync } from './tailscale-share.js'
import { composeFileArgs, getBrokerBuildRoot, getRunningComposeFiles, runCompose } from './docker.js'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }))
vi.mock('node:fs', () => ({ writeFileSync: vi.fn(), unlinkSync: vi.fn() }))
vi.mock('./docker.js', () => ({
  composeFileArgs: vi.fn(() => []),
  getLocalImages: vi.fn(() => new Set()),
  getRunningComposeFiles: vi.fn(() => ['compose.infra.yml']),
  getBrokerBuildRoot: vi.fn(() => '/checkouts/running-broker'),
  getUiBuildRoot: vi.fn(() => '/checkouts/running-ui'),
  runCompose: vi.fn(() => 0)
}))
vi.mock('./form-defs.js', () => ({
  getSelectedFormDefIds: vi.fn(() => []),
  runApplyFormDefs: vi.fn(() => 0),
  publishWorktreeGrants: vi.fn(() => 0)
}))
vi.mock('./cli-state.js', () => ({
  loadState: vi.fn(() => null),
  saveState: vi.fn(),
  savePublishedBrokerRoot: vi.fn(),
  savePendingSwitchRoot: vi.fn(),
  clearState: vi.fn(),
  getTailscaleShareIds: vi.fn(() => []),
  saveTailscaleShareIds: vi.fn()
}))
vi.mock('./tailscale-serve.js', () => ({
  getTailscaleHostname: vi.fn(),
  enableTailscaleServe: vi.fn(() => [443, 8443]),
  disableTailscaleServe: vi.fn(() => 0)
}))
vi.mock('./tailscale-share.js', () => ({ revokeAllTailscaleSharesSync: vi.fn(() => 0) }))

/**
 * @param {Partial<import('./cli-state.js').CliState>} overrides
 * @returns {import('./cli-state.js').CliState}
 */
const savedState = (overrides) => ({
  addons: [],
  scale: null,
  localServices: [],
  localFormDefSelections: [],
  ...overrides
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(loadState).mockReset()
  vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: '', stderr: '', pid: 1, output: [], signal: null })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

test('up reports a failed override apply instead of success after Docker started', () => {
  vi.mocked(loadState).mockReturnValue(savedState({ pendingSwitchRoot: '/checkouts/target' }))
  vi.mocked(getSelectedFormDefIds).mockReturnValueOnce(['example'])
  vi.mocked(runApplyFormDefs).mockReturnValueOnce(8)
  expect(cmdUp([], null, false, []).status).toBe(8)
  expect(runApplyFormDefs).toHaveBeenCalledTimes(1)
  expect(savePendingSwitchRoot).not.toHaveBeenCalled()
})

test('up clears a pending worktree switch after starting and publishing the stack', () => {
  const root = '/checkouts/target'
  vi.mocked(loadState).mockReturnValue(savedState({ pendingSwitchRoot: root }))

  expect(cmdUp([], null, false, [], root).status).toBe(0)
  expect(savePendingSwitchRoot).toHaveBeenCalledExactlyOnceWith(null)
})

test('up publishes the worktree grants before reconciling overrides and returns publication failures', () => {
  vi.mocked(publishWorktreeGrants).mockReturnValueOnce(6)
  const root = '/checkouts/my feature'
  expect(cmdUp([], null, false, [], root).status).toBe(6)
  expect(spawnSync).toHaveBeenCalledWith(
    `${root}/tools/setup-local-config.sh`,
    [],
    expect.objectContaining({ cwd: root })
  )
  expect(publishWorktreeGrants).toHaveBeenCalledWith(root)
  expect(runApplyFormDefs).not.toHaveBeenCalled()
})

test('up configures Tailscale before starting containers', () => {
  expect(cmdUp(['tailscale'], null, false, []).status).toBe(0)
  expect(enableTailscaleServe).toHaveBeenCalledWith(false)
  expect(vi.mocked(enableTailscaleServe).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(runCompose).mock.invocationCallOrder[0]
  )
})

test('switching the UI worktree also prepares, remounts and publishes the broker config', () => {
  const root = '/checkouts/my feature'
  expect(cmdUp([], null, true, [], root).status).toBe(0)
  expect(runCompose).toHaveBeenLastCalledWith(['up', '-d', '--wait', '--build'], true, root)
  expect(cmdRestart(['grants-ui'], false, root)).toBe(0)
  expect(runCompose).toHaveBeenLastCalledWith(
    ['up', '-d', '--no-deps', '--force-recreate', '--wait', '--build', 'grants-ui', 'grants-config-broker'],
    false,
    root
  )
  expect(publishWorktreeGrants).toHaveBeenCalledWith(root)
  expect(runApplyFormDefs).toHaveBeenCalledWith('reconcile', false, [], root)
  expect(savePendingSwitchRoot).not.toHaveBeenCalled()
})

test('rebuilding the UI from the mounted broker worktree leaves the broker running', () => {
  const root = '/checkouts/running-broker'
  vi.mocked(loadState).mockReturnValueOnce(savedState({ publishedBrokerRoot: root }))
  expect(cmdRestart(['grants-ui'], false, root)).toBe(0)
  expect(runCompose).toHaveBeenCalledWith(
    ['up', '-d', '--no-deps', '--force-recreate', '--build', 'grants-ui'],
    false,
    root
  )
  expect(publishWorktreeGrants).not.toHaveBeenCalled()
})

test('retrying a switch publishes even after Compose already mounted the target worktree', () => {
  const root = '/checkouts/target'
  vi.mocked(loadState).mockReturnValue(
    savedState({ publishedBrokerRoot: '/checkouts/previous', pendingSwitchRoot: root })
  )
  vi.mocked(publishWorktreeGrants).mockReturnValueOnce(6)
  expect(cmdRestart(['grants-ui'], false, root)).toBe(6)
  expect(savePublishedBrokerRoot).toHaveBeenCalledExactlyOnceWith(null)
  expect(savePendingSwitchRoot).not.toHaveBeenCalled()

  vi.mocked(getBrokerBuildRoot).mockReturnValueOnce(root)
  vi.mocked(loadState).mockReturnValue(savedState({ publishedBrokerRoot: null, pendingSwitchRoot: root }))
  expect(cmdRestart(['grants-ui'], false, root)).toBe(0)
  expect(publishWorktreeGrants).toHaveBeenCalledTimes(2)
  expect(savePublishedBrokerRoot).toHaveBeenLastCalledWith(root)
  expect(savePendingSwitchRoot).toHaveBeenCalledExactlyOnceWith(null)
})

test('a failed UI restart leaves the worktree switch pending', () => {
  const root = '/checkouts/target'
  vi.mocked(loadState).mockReturnValue(savedState({ pendingSwitchRoot: root }))
  vi.mocked(runCompose).mockReturnValueOnce(7)

  expect(cmdRestart(['grants-ui'], false, root)).toBe(7)
  expect(savePendingSwitchRoot).not.toHaveBeenCalled()
})

test.each([
  { targets: ['grants-ui'], scales: ['--scale', 'grants-ui=3'] },
  { targets: ['grants-ui-backend'], scales: ['--scale', 'grants-ui-backend=3'] },
  {
    targets: ['grants-ui', 'grants-ui-backend'],
    scales: ['--scale', 'grants-ui=3', '--scale', 'grants-ui-backend=3']
  }
])('HA restart preserves the saved replica count for $targets', ({ targets, scales }) => {
  const root = '/checkouts/running-broker'
  vi.mocked(getRunningComposeFiles).mockReturnValueOnce(['compose.infra.yml', 'compose.ha.yml'])
  vi.mocked(loadState).mockReturnValueOnce(savedState({ publishedBrokerRoot: root, scale: 3 }))

  expect(cmdRestart(targets, false, root)).toBe(0)
  const buildArgs = targets.includes('grants-ui') ? ['--build'] : []
  expect(runCompose).toHaveBeenCalledWith(
    ['up', '-d', '--no-deps', '--force-recreate', ...buildArgs, ...scales, ...targets],
    false,
    root
  )
})

test.each([
  { addons: [], scale: 3 },
  { addons: ['compose.ha.yml'], scale: null },
  { addons: ['compose.ha.yml'], scale: 1 }
])('UI restart omits scale with overlays $addons and saved scale $scale', ({ addons, scale }) => {
  const root = '/checkouts/running-broker'
  vi.mocked(getRunningComposeFiles).mockReturnValueOnce(['compose.infra.yml', ...addons])
  vi.mocked(loadState).mockReturnValueOnce(savedState({ publishedBrokerRoot: root, scale }))

  expect(cmdRestart(['grants-ui'], false, root)).toBe(0)
  expect(runCompose).toHaveBeenCalledWith(
    ['up', '-d', '--no-deps', '--force-recreate', '--build', 'grants-ui'],
    false,
    root
  )
})

test('a failed broker setup leaves the current stack untouched', () => {
  vi.mocked(getBrokerBuildRoot).mockReturnValueOnce('/current')
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 7, stdout: '', stderr: '', pid: 1, output: [], signal: null })
  expect(cmdRestart(['grants-ui'], false, '/next')).toBe(7)
  expect(runCompose).not.toHaveBeenCalled()
  expect(publishWorktreeGrants).not.toHaveBeenCalled()
})

test('restarting another service skips the UI build and leaves the switch pending', () => {
  vi.mocked(loadState).mockReturnValue(savedState({ pendingSwitchRoot: '/checkouts/target' }))

  expect(cmdRestart(['redis'], false)).toBe(0)
  expect(runCompose).toHaveBeenCalledWith(
    ['up', '-d', '--no-deps', '--force-recreate', 'redis'],
    false,
    expect.any(String)
  )
  expect(savePendingSwitchRoot).not.toHaveBeenCalled()
})

test('a fresh restart process resolves the hostname for a running Tailscale stack', () => {
  vi.stubEnv('TAILSCALE_HOSTNAME', '')
  try {
    vi.mocked(getRunningComposeFiles).mockReturnValueOnce(['compose.infra.yml', 'compose.tailscale.yml'])
    expect(cmdRestart(['grants-ui'], false, '/checkouts/feature')).toBe(0)
    expect(getTailscaleHostname).toHaveBeenCalledOnce()
    expect(composeFileArgs).toHaveBeenCalledWith(['tailscale'], [])
  } finally {
    vi.unstubAllEnvs()
  }
})

test('debug keeps the running UI worktree', () => {
  expect(cmdDebug()).toBe(0)
  expect(runCompose).toHaveBeenCalledWith(
    ['-f', 'compose.debug.yml', 'up', '-d', '--no-deps', 'grants-ui'],
    false,
    '/checkouts/running-ui'
  )
})

test('HA and Tailscale fail before Serve or Docker changes', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(cmdUp(['ha', 'tailscale'], 2, false, []).status).toBe(1)
  expect(enableTailscaleServe).not.toHaveBeenCalled()
  expect(runCompose).not.toHaveBeenCalled()
})

test('down removes matching proxies after the containers stop', () => {
  vi.mocked(loadState).mockReturnValueOnce(savedState({ addons: ['tailscale'], tailscaleShareIds: ['share-1'] }))
  vi.mocked(getTailscaleShareIds).mockReturnValueOnce(['share-1'])
  expect(cmdDown(false)).toBe(0)
  expect(revokeAllTailscaleSharesSync).toHaveBeenCalledWith(false)
  expect(vi.mocked(revokeAllTailscaleSharesSync).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(runCompose).mock.invocationCallOrder[0]
  )
  expect(disableTailscaleServe).toHaveBeenCalledWith(false)
  expect(vi.mocked(disableTailscaleServe).mock.invocationCallOrder[0]).toBeGreaterThan(
    vi.mocked(runCompose).mock.invocationCallOrder[0]
  )
  expect(savePendingSwitchRoot).not.toHaveBeenCalled()
})

test('down does not create state when no worktree switch is pending', () => {
  expect(cmdDown(false)).toBe(0)
  expect(savePendingSwitchRoot).not.toHaveBeenCalled()
})

test('down clears a pending worktree switch even if Tailscale Serve cleanup fails', () => {
  vi.mocked(loadState).mockReturnValueOnce(
    savedState({ addons: ['tailscale'], pendingSwitchRoot: '/checkouts/target' })
  )
  vi.mocked(disableTailscaleServe).mockReturnValueOnce(1)

  expect(cmdDown(false)).toBe(1)
  expect(savePendingSwitchRoot).toHaveBeenCalledExactlyOnceWith(null)
  expect(vi.mocked(savePendingSwitchRoot).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(disableTailscaleServe).mock.invocationCallOrder[0]
  )
})

test('down omits the Tailscale environment overlay from Compose interpolation', () => {
  vi.mocked(loadState).mockReturnValueOnce(savedState({ addons: ['land-grants', 'tailscale'] }))

  expect(cmdDown(false)).toBe(0)

  expect(composeFileArgs).toHaveBeenCalledWith(['land-grants'], [])
})

test('down leaves the stack running when a share cannot be revoked', () => {
  vi.mocked(loadState).mockReturnValueOnce(savedState({ addons: ['tailscale'], tailscaleShareIds: ['share-1'] }))
  vi.mocked(getTailscaleShareIds).mockReturnValueOnce(['share-1'])
  vi.mocked(revokeAllTailscaleSharesSync).mockReturnValueOnce(1)
  vi.spyOn(console, 'error').mockImplementation(() => {})

  expect(cmdDown(false)).toBe(1)
  expect(runCompose).not.toHaveBeenCalled()
  expect(disableTailscaleServe).not.toHaveBeenCalled()
})

test('debug dry-run does not execute any Docker commands', () => {
  expect(cmdDebug(true)).toBe(0)
  expect(spawnSync).not.toHaveBeenCalled()
})

test('debug preserves the stop failure and does not attempt to restart', () => {
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 9, stdout: '', stderr: '', pid: 1, output: [], signal: null })
  expect(cmdDebug()).toBe(9)
  expect(spawnSync).toHaveBeenCalledTimes(1)
})

test('reset returns a teardown failure but completes independent cleanup', () => {
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 17, stdout: '', stderr: '', pid: 1, output: [], signal: null })
  expect(cmdReset(false)).toBe(17)
  expect(spawnSync).toHaveBeenCalledWith(
    'docker',
    ['compose', '-f', expect.any(String), 'down', '--volumes'],
    expect.objectContaining({ cwd: expect.any(String), stdio: 'inherit' })
  )
  expect(clearState).toHaveBeenCalledOnce()
})

test('reset supplies the core stack before the Land Grants overlay', () => {
  expect(cmdReset(false)).toBe(0)
  expect(spawnSync).toHaveBeenNthCalledWith(
    1,
    'docker',
    [
      'compose',
      '-f',
      'compose.infra.yml',
      '-f',
      'compose.grants-ui.yml',
      'down',
      '--volumes',
      '--remove-orphans',
      '--rmi',
      'local'
    ],
    expect.objectContaining({ cwd: expect.any(String), stdio: 'inherit' })
  )
  expect(spawnSync).toHaveBeenNthCalledWith(
    2,
    'docker',
    [
      'compose',
      '-f',
      'compose.infra.yml',
      '-f',
      'compose.grants-ui.yml',
      '-f',
      'compose.land-grants.yml',
      'down',
      '--volumes',
      '--remove-orphans',
      '--rmi',
      'local'
    ],
    expect.objectContaining({ cwd: expect.any(String), stdio: 'inherit' })
  )
})

test('reset removes the seeded Postgres image when present and leaves unrelated images alone', () => {
  vi.mocked(spawnSync).mockImplementation((_command, args) => ({
    status: 0,
    stdout: args?.[0] === 'images' ? 'defradigital/land-grants-postgres-seeded\nunrelated/image\n' : '',
    stderr: '',
    pid: 1,
    output: [],
    signal: null
  }))
  expect(cmdReset(false)).toBe(0)
  expect(spawnSync).toHaveBeenCalledWith(
    'docker',
    ['rmi', '-f', 'defradigital/land-grants-postgres-seeded'],
    expect.objectContaining({ stdio: 'inherit' })
  )
})

test('reset dry-run does not query or change Docker', () => {
  expect(cmdReset(true)).toBe(0)
  expect(spawnSync).not.toHaveBeenCalled()
})
