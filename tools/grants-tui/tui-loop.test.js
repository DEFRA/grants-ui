// @vitest-environment node
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import {
  buildMainMenuItems,
  handleChecksCommand,
  handleRefreshExamplesCommand,
  handleGasStateTool,
  handleTailscaleCommand,
  handleTailscaleSharesCommand,
  handleToolsCommand,
  offerEnvCopy,
  pickWorktree,
  refreshRuntimeStatus,
  switchRunningWorktree,
  worktreePickStatus
} from './tui-loop.js'
import { getGasGrant, listGasApplications, updateGasApplication } from './gas-state.js'
import { journeySteps, listJourneys, loadJourneyMetadata } from './journey.js'
import { RESET_COLOR, YELLOW } from './constants.js'
import { promptText, radioMenu, setRuntimeStatusLine, toggleMenu, truncateVisible } from './tui.js'
import {
  getBrokerBuildRoot,
  getRunningComposeFiles,
  getRunningAppBaseUrl,
  getRunningServices,
  getUiBuildRoot
} from './docker.js'
import { emptyState, loadState, saveAlwaysCopyEnv, savePendingSwitchRoot } from './cli-state.js'
import { canCopyEnv, copyEnv } from './worktrees.js'
import { getGasStatus } from './gas.js'
import { actionStatus, getLastRun, runInteractiveAction, setActionMenu } from './actions.js'
import { viewOutput } from './output.js'
import { inspectState } from './state-inspector.js'
import { getTailscaleSharingPolicyStatus } from './tailscale-policy.js'

vi.mock('./worktrees.js', () => ({
  canCopyEnv: vi.fn(() => false),
  copyEnv: vi.fn(),
  listWorktrees: () => [
    { path: '/first', label: 'main' },
    { path: '/second', label: 'feature' }
  ]
}))

vi.mock('./tui.js', async (importOriginal) => {
  /** @type {typeof import('./tui.js')} */
  const { statusLineWidth, truncateVisible, visibleLen } = await importOriginal()
  return {
    promptText: vi.fn(),
    radioMenu: vi.fn(),
    toggleMenu: vi.fn(),
    setRuntimeStatusLine: vi.fn(),
    statusLineWidth,
    truncateVisible,
    visibleLen
  }
})
vi.mock('./cli-state.js', async (importOriginal) => {
  /** @type {typeof import('./cli-state.js')} */
  const actual = await importOriginal()
  return {
    ...actual,
    loadState: vi.fn(actual.loadState),
    saveAlwaysCopyEnv: vi.fn(() => true),
    savePendingSwitchRoot: vi.fn()
  }
})
vi.mock('./docker.js', async (importOriginal) => {
  /** @type {typeof import('./docker.js')} */
  const actual = await importOriginal()
  return {
    ...actual,
    getBrokerBuildRoot: vi.fn(actual.getBrokerBuildRoot),
    getRunningComposeFiles: vi.fn(),
    getRunningServices: vi.fn(),
    getRunningAppBaseUrl: vi.fn(() => 'https://test.example.ts.net'),
    getUiBuildRoot: vi.fn(),
    journeyBaseUrl: vi.fn(() => 'http://localhost:3000')
  }
})
vi.mock('./gas.js', async (importOriginal) => ({ ...(await importOriginal()), getGasStatus: vi.fn() }))
vi.mock('./actions.js', async (importOriginal) => ({
  ...(await importOriginal()),
  runInteractiveAction: vi.fn(),
  getLastRun: vi.fn(),
  setActionMenu: vi.fn()
}))
vi.mock('./output.js', () => ({ viewOutput: vi.fn() }))
vi.mock('./state-inspector.js', () => ({ inspectState: vi.fn() }))
vi.mock('./tailscale-policy.js', () => ({ getTailscaleSharingPolicyStatus: vi.fn() }))
vi.mock('./journey.js', () => ({
  listJourneys: vi.fn(),
  journeySteps: vi.fn(),
  loadJourneyMetadata: vi.fn()
}))

const journeyCrnOptions = vi.fn()
const wontCompleteReason = vi.fn()
vi.mock('./gas-state.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getGasGrant: vi.fn(),
  listGasApplications: vi.fn(),
  updateGasApplication: vi.fn()
}))

test('GAS picker retains the current position in yellow and selecting it makes no update', async () => {
  vi.mocked(listGasApplications).mockReturnValue([
    {
      code: 'example',
      clientRef: 'example-ref',
      currentPhase: 'REVIEW',
      currentStage: 'CHECKS',
      currentStatus: 'PASSED'
    }
  ])
  vi.mocked(getGasGrant).mockReturnValue({
    phases: [{ code: 'REVIEW', stages: [{ code: 'CHECKS', statuses: ['PENDING', 'PASSED'] }] }]
  })
  vi.mocked(radioMenu).mockResolvedValueOnce('0').mockResolvedValueOnce('status').mockResolvedValueOnce('1')

  expect(stripVTControlCharacters(await handleGasStateTool())).toBe('GAS status unchanged')
  expect(vi.mocked(radioMenu).mock.calls[2][0]).toEqual([
    { key: '0', label: 'REVIEW > CHECKS > PENDING', colour: undefined, description: '' },
    { key: '1', label: 'REVIEW > CHECKS > PASSED', colour: YELLOW, description: '' }
  ])
  expect(vi.mocked(radioMenu).mock.calls[2][2]).toMatchObject({ initialKey: '1' })
  expect(updateGasApplication).not.toHaveBeenCalled()
})

test.each([false, true])(
  'manage GAS displays progress while it queues an offer or previews it (dryRun=%s)',
  async (dryRun) => {
    const application = { code: 'woodland', clientRef: 'test-ref' }
    vi.mocked(listGasApplications).mockReturnValue([application])
    vi.mocked(radioMenu).mockResolvedValueOnce('0').mockResolvedValueOnce('offer')

    await handleGasStateTool(dryRun)

    expect(runInteractiveAction).toHaveBeenCalledWith('generate-offer', [application, dryRun], 'Generating offer')
    expect(updateGasApplication).not.toHaveBeenCalled()
    expect(vi.mocked(radioMenu).mock.calls[1][0].map((item) => item.label)).toEqual([
      'change status ⇢',
      'generate offer',
      'prepare claim'
    ])
  }
)

test('manage GAS prepares a claim as an output-captured action', async () => {
  const application = { code: 'woodland', clientRef: 'test-ref' }
  vi.mocked(listGasApplications).mockReturnValue([application])
  vi.mocked(radioMenu).mockResolvedValueOnce('0').mockResolvedValueOnce('prepare-claim')

  await handleGasStateTool()

  expect(runInteractiveAction).toHaveBeenCalledWith(
    'prepare-claim',
    [application, false],
    'Preparing claim and creating entitlement'
  )
})

test('status picker refreshes after preparing a claim and can restore the original status', async () => {
  const application = {
    _id: { $oid: 'test-application' },
    code: 'woodland',
    clientRef: 'test-ref',
    currentPhase: 'AGREEMENT',
    currentStage: 'OFFER',
    currentStatus: 'STATUS_AGREEMENT_READY_FOR_APPLICANT'
  }
  const fresh = {
    ...application,
    _id: { ...application._id },
    currentPhase: 'CLAIM',
    currentStage: 'CLAIM',
    currentStatus: 'STATUS_AWAITING_CLAIM'
  }
  vi.mocked(listGasApplications).mockReturnValueOnce([application]).mockReturnValue([fresh])
  vi.mocked(getGasGrant).mockReturnValue({
    phases: [
      { code: 'AGREEMENT', stages: [{ code: 'OFFER', statuses: ['STATUS_AGREEMENT_READY_FOR_APPLICANT'] }] },
      { code: 'CLAIM', stages: [{ code: 'CLAIM', statuses: ['STATUS_AWAITING_CLAIM'] }] }
    ]
  })
  vi.mocked(radioMenu)
    .mockResolvedValueOnce('0')
    .mockResolvedValueOnce('prepare-claim')
    .mockResolvedValueOnce('status')
    .mockResolvedValueOnce('0')

  await handleGasStateTool()

  expect(vi.mocked(radioMenu).mock.calls[3][2]).toMatchObject({ initialKey: '1' })
  expect(updateGasApplication).toHaveBeenCalledWith(application, {
    phase: 'AGREEMENT',
    stage: 'OFFER',
    status: 'STATUS_AGREEMENT_READY_FOR_APPLICANT'
  })
})

test('status changes stop if the selected application has disappeared', async () => {
  vi.mocked(listGasApplications)
    .mockReturnValueOnce([{ _id: 'removed', code: 'woodland', clientRef: 'test-ref' }])
    .mockReturnValue([])
  vi.mocked(radioMenu).mockResolvedValueOnce('0').mockResolvedValueOnce('status')

  expect(await handleGasStateTool()).toContain('Application no longer exists')
  expect(updateGasApplication).not.toHaveBeenCalled()
  expect(getGasGrant).not.toHaveBeenCalled()
})

test('escaping a selected GAS application returns to the GAS application list', async () => {
  vi.mocked(listGasApplications).mockReturnValue([{ code: 'woodland', clientRef: 'test-ref' }])
  vi.mocked(radioMenu).mockResolvedValueOnce('0').mockResolvedValueOnce('__quit__').mockResolvedValueOnce('__quit__')

  await handleGasStateTool()

  expect(vi.mocked(radioMenu).mock.calls.map((call) => call[1])).toEqual([
    'Select a GAS application',
    'Manage GAS · woodland · test-ref',
    'Select a GAS application'
  ])
})

test('offer failures remain visible in the application submenu', async () => {
  const failure = { code: 1, signal: null, cancelled: false, label: 'Generating offer', logPath: '/tmp/offer.log' }
  vi.mocked(listGasApplications).mockReturnValue([{ code: 'woodland', clientRef: 'test-ref' }])
  vi.mocked(getLastRun).mockReturnValueOnce(null).mockReturnValueOnce(failure)
  vi.mocked(radioMenu).mockResolvedValueOnce('0').mockResolvedValueOnce('offer')

  await handleGasStateTool()

  expect(vi.mocked(radioMenu).mock.calls[2][2]?.statusLine).toContain('Generating offer — failed')
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(runInteractiveAction).mockResolvedValue(0)
  vi.mocked(getLastRun).mockReturnValue(null)
  vi.mocked(radioMenu).mockResolvedValue('__quit__')
  vi.mocked(getRunningComposeFiles).mockReturnValue(null)
  vi.mocked(getRunningServices).mockReturnValue([])
  vi.mocked(getUiBuildRoot).mockReturnValue(null)
  vi.mocked(listJourneys).mockReturnValue(['test-grant'])
  vi.mocked(loadJourneyMetadata).mockResolvedValue({
    defaultCrn: () => 'test-crn',
    journeyCrnOptions,
    wontCompleteReason
  })
  vi.mocked(getGasStatus).mockResolvedValue('RECEIVED')
  vi.mocked(journeyCrnOptions).mockReturnValue([{ crn: 'test-crn', note: 'Test user' }])
  vi.mocked(wontCompleteReason).mockReturnValue(null)
  vi.mocked(getTailscaleSharingPolicyStatus).mockResolvedValue('needs-setup')
})

afterEach(() => vi.unstubAllEnvs())

test('the main menu groups checks into one entry', () => {
  const keys = buildMainMenuItems(null, false).map((item) => item.key)
  expect(keys).toContain('checks')
  expect(keys).not.toContain('tailscale')
  expect(keys).not.toEqual(expect.arrayContaining(['lint']))
  expect(keys.filter((key) => ['format', 'test', 'sonar', 'snyk', 'check'].includes(key))).toEqual([])
})

test.each([false, true])('can pick a build worktree with containersRunning=%s', async (running) => {
  const menu = buildMainMenuItems(null, running, '/first')
  expect(menu.find((item) => item.key === 'worktree')?.description).toContain('/first')
  vi.mocked(radioMenu).mockResolvedValueOnce('/second').mockResolvedValueOnce('__quit__')
  expect(await pickWorktree('/first')).toBe('/second')
  expect(radioMenu).toHaveBeenCalledWith(
    expect.any(Array),
    expect.any(String),
    expect.objectContaining({ initialKey: '/first' })
  )
  expect(await pickWorktree('/second')).toBeNull()
})

/**
 * @param {{ ui: string | null, broker?: string, published?: string | null, pending?: string }} roots
 */
function mockStackRoots({ ui, broker = '/second', published = '/second', pending }) {
  vi.mocked(getUiBuildRoot).mockReturnValue(ui)
  vi.mocked(getBrokerBuildRoot).mockReturnValue(broker)
  vi.mocked(loadState).mockReturnValue({
    ...emptyState(),
    publishedBrokerRoot: published,
    ...(pending && { pendingSwitchRoot: pending })
  })
  onTestFinished(() => {
    vi.mocked(getBrokerBuildRoot).mockReset()
    vi.mocked(loadState).mockReset()
  })
}

test.each([
  ['runs from another worktree', { ui: '/first', broker: '/first', published: '/first' }, false],
  ['runs from another worktree in a dry run', { ui: '/first', broker: '/first', published: '/first' }, true],
  ['runs from it but the broker does not', { ui: '/second', broker: '/first' }, false],
  ['runs from it but its config was never published', { ui: '/second', published: null }, false],
  ['stopped during a switch to it while the backend kept running', { ui: null, pending: '/second' }, false],
  ['stopped during a switch elsewhere while the backend kept running', { ui: null, pending: '/first' }, false]
])('picking a worktree rebuilds the UI from it when the UI %s', async (_, roots, dryRun) => {
  mockStackRoots(roots)
  if (roots.ui === null) {
    vi.mocked(getRunningServices).mockReturnValueOnce(['grants-ui-backend'])
  }
  await switchRunningWorktree(dryRun, '/second')
  expect(getUiBuildRoot).toHaveBeenCalledWith({ runningOnly: true, fallback: null })
  expect(runInteractiveAction).toHaveBeenCalledWith(
    'restart',
    [['grants-ui'], dryRun, '/second'],
    'Switching grants-ui to second'
  )
  if (dryRun) {
    expect(savePendingSwitchRoot).not.toHaveBeenCalled()
  }
})

test.each([
  ['the stack has fully switched to it', { ui: '/second' }, false, false],
  ['the UI label spells the same path differently', { ui: '/first/../second/' }, false, false],
  ['the UI is not running and no switch is unfinished', { ui: null }, false, false],
  ['the stack has switched but the pending marker remains', { ui: '/second', pending: '/first' }, false, true],
  ['the backend has stopped with a pending switch', { ui: null, pending: '/second' }, false, true],
  ['a dry run encounters a stale marker after a completed switch', { ui: '/second', pending: '/second' }, true, false],
  ['a dry run encounters a pending switch with the backend stopped', { ui: null, pending: '/second' }, true, false]
])('picking a worktree leaves the stack alone when %s', async (_, roots, dryRun, clearsPending) => {
  mockStackRoots(roots)
  await switchRunningWorktree(dryRun, '/second')
  expect(runInteractiveAction).not.toHaveBeenCalled()
  expect(vi.mocked(savePendingSwitchRoot).mock.calls).toEqual(clearsPending ? [[null]] : [])
})

test.each([0, 1])('the TUI records the pending worktree before a restart that exits %i', async (status) => {
  mockStackRoots({ ui: '/first', broker: '/first', published: '/first' })
  vi.mocked(runInteractiveAction).mockResolvedValueOnce(status)
  await switchRunningWorktree(false, '/second')
  expect(vi.mocked(savePendingSwitchRoot).mock.calls).toEqual([['/second']])
  expect(vi.mocked(savePendingSwitchRoot).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(runInteractiveAction).mock.invocationCallOrder[0]
  )
})

test.each([
  ['yes', true, false],
  ['always', true, true],
  ['no', false, false]
])('picking %s when offered the .env copies it=%s and remembers it=%s', async (choice, copies, remembers) => {
  vi.mocked(canCopyEnv).mockReturnValueOnce(true)
  vi.mocked(loadState).mockReturnValueOnce(emptyState())
  vi.mocked(radioMenu).mockResolvedValueOnce(choice)
  expect(await offerEnvCopy(false, '/second')).toEqual({ status: '', brief: '' })
  expect(radioMenu).toHaveBeenCalledWith(expect.any(Array), 'Copy your .env into second?', expect.any(Object))
  expect(copyEnv).toHaveBeenCalledTimes(copies ? 1 : 0)
  expect(saveAlwaysCopyEnv).toHaveBeenCalledTimes(remembers ? 1 : 0)
})

test('escaping the .env prompt cancels the worktree pick rather than declining the copy', async () => {
  vi.mocked(canCopyEnv).mockReturnValueOnce(true)
  vi.mocked(loadState).mockReturnValueOnce(emptyState())
  vi.mocked(radioMenu).mockResolvedValueOnce('__quit__')

  expect(await offerEnvCopy(false, '/second')).toBeNull()
  expect(copyEnv).not.toHaveBeenCalled()
  expect(runInteractiveAction).not.toHaveBeenCalled()
})

test('a failed always preference save warns after copying the .env', async () => {
  vi.mocked(canCopyEnv).mockReturnValueOnce(true)
  vi.mocked(loadState).mockReturnValueOnce(emptyState())
  vi.mocked(radioMenu).mockResolvedValueOnce('always')
  vi.mocked(saveAlwaysCopyEnv).mockReturnValueOnce(false)

  expect(await offerEnvCopy(false, '/second')).toEqual({
    status: `${YELLOW}⚠${RESET_COLOR}  Copied .env; could not save always`,
    brief: `${YELLOW}⚠${RESET_COLOR}  always not saved`
  })
  expect(copyEnv).toHaveBeenCalledWith('/second')
  expect(vi.mocked(copyEnv).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(saveAlwaysCopyEnv).mock.invocationCallOrder[0]
  )
})

test('an always choice copies the .env without asking again', async () => {
  vi.mocked(canCopyEnv).mockReturnValueOnce(true)
  vi.mocked(loadState).mockReturnValueOnce({ ...emptyState(), alwaysCopyEnv: true })
  await offerEnvCopy(false, '/second')
  expect(radioMenu).not.toHaveBeenCalled()
  expect(copyEnv).toHaveBeenCalledWith('/second')
})

test.each([
  ['in a dry run', true],
  ['when the worktree has a .env or the checkout has none', false]
])('the .env is neither offered nor copied %s', async (_, dryRun) => {
  vi.mocked(canCopyEnv).mockReturnValue(dryRun)
  onTestFinished(() => {
    vi.mocked(canCopyEnv).mockReturnValue(false)
  })
  expect(await offerEnvCopy(dryRun, '/second')).toEqual({ status: '', brief: '' })
  expect(radioMenu).not.toHaveBeenCalled()
  expect(copyEnv).not.toHaveBeenCalled()
})

const copyFailure = Object.assign(
  new Error(
    "EACCES: permission denied, copyfile '/home/developer/dev/defra/grants-ui/.env' -> '/home/developer/dev/defra/worktrees/TGC-1981-tui-worktree-switch/.env'"
  ),
  { code: 'EACCES' }
)

/** @param {Error} [error] */
async function failedEnvCopy(error = copyFailure) {
  vi.mocked(canCopyEnv).mockReturnValueOnce(true)
  vi.mocked(loadState).mockReturnValueOnce(emptyState())
  vi.mocked(radioMenu).mockResolvedValueOnce('always')
  vi.mocked(copyEnv).mockImplementationOnce(() => {
    throw error
  })
  const notice = await offerEnvCopy(false, '/TGC-1981-tui-worktree-switch')
  if (notice === null) {
    throw new Error('Expected an .env copy failure, not cancellation')
  }
  return notice
}

test('a failed .env copy reports its error code and does not save the always preference', async () => {
  const { status, brief } = await failedEnvCopy()
  expect(stripVTControlCharacters(status)).toBe('✖  Could not copy .env (EACCES)')
  expect(stripVTControlCharacters(brief)).toBe('✖  .env (EACCES)')
  expect(saveAlwaysCopyEnv).not.toHaveBeenCalled()
})

test('the worktree status shows only the .env status when no switch ran', () => {
  const previousRun = { code: 0, label: 'Previous action', logPath: '/tmp/previous.log' }
  vi.mocked(getLastRun).mockReturnValueOnce(previousRun)

  expect(worktreePickStatus({ status: 'Could not copy .env', brief: '.env' }, previousRun)).toBe('Could not copy .env')
})

test('the worktree status shows the action status alone when there is no .env warning', () => {
  const completed = { code: 0, label: 'Switching grants-ui', logPath: '/tmp/switch.log' }
  vi.mocked(getLastRun).mockReturnValueOnce(completed)

  expect(worktreePickStatus({ status: '', brief: '' }, null)).toBe(actionStatus(completed))
})

test('the worktree status reports when the switch could not start', () => {
  vi.mocked(getLastRun).mockReturnValueOnce({
    code: 1,
    label: 'Switching grants-ui',
    logPath: null,
    error: 'permission denied'
  })

  expect(stripVTControlCharacters(worktreePickStatus({ status: '', brief: '' }, null))).toBe(
    '✖  Could not run action: permission denied'
  )
})

const switchOutcomes = /** @type {const} */ ([
  [0, 'completed'],
  [1, 'failed (exit 1)'],
  [130, 'cancelled (exit 130)']
])

/**
 * The status line as the main menu shows it: indented two columns and truncated to columns - 1.
 * @param {number} columns
 * @param {import('./tui-loop.js').EnvNotice} notice
 * @param {number} code
 */
function shownPickStatus(columns, notice, code) {
  const previous = process.stdout.columns
  process.stdout.columns = columns
  onTestFinished(() => {
    process.stdout.columns = previous
  })
  vi.mocked(getLastRun).mockReturnValueOnce({
    code,
    signal: null,
    cancelled: code === 130,
    label: 'Switching grants-ui to TGC-1981-tui-worktree-switch',
    logPath: '/tmp/switch.log'
  })
  return stripVTControlCharacters(truncateVisible(`  ${worktreePickStatus(notice, null)}`, columns - 1))
}

test.each(
  [80, 72, 64].flatMap((columns) =>
    switchOutcomes.map(([code, outcome]) => /** @type {[number, number, string]} */ ([columns, code, outcome]))
  )
)('a %i-column status line keeps a failed .env copy and a switch that exited %i', async (columns, code, outcome) => {
  const shown = shownPickStatus(columns, await failedEnvCopy(), code)
  expect(shown).toMatch(/✖ {2}(Could not copy )?\.env \(EACCES\)/)
  expect(shown).toContain(outcome)
  expect(shown).toContain('l → output')
})

test.each([
  [80, 0, 'Could not copy .env (EACCES)'],
  [64, 1, '.env (EACCES)']
])('a %i-column line after a switch that exited %i names the copy failure as "%s"', async (columns, code, text) => {
  expect(shownPickStatus(columns, await failedEnvCopy(), code)).toContain(`✖  ${text}  │`)
})

test('a CJK error message and a failed preference save keep the switch outcome at 64 columns', async () => {
  expect(shownPickStatus(64, await failedEnvCopy(new Error('権限外')), 130)).toMatch(
    /\.env \(権限外\).*cancelled \(exit 130\) {2}l → output/
  )
  vi.mocked(canCopyEnv).mockReturnValueOnce(true)
  vi.mocked(loadState).mockReturnValueOnce(emptyState())
  vi.mocked(radioMenu).mockResolvedValueOnce('always')
  vi.mocked(saveAlwaysCopyEnv).mockReturnValueOnce(false)
  const notice = /** @type {import('./tui-loop.js').EnvNotice} */ (await offerEnvCopy(false, '/second'))
  expect(shownPickStatus(64, notice, 130)).toMatch(/⚠ {2}always not saved .*cancelled \(exit 130\) {2}l → output/)
})

test('example refresh is available only while containers are running', () => {
  expect(buildMainMenuItems(null, false).find((item) => item.key === 'refresh-examples')?.disabled).toBe(true)
  expect(buildMainMenuItems(null, true).find((item) => item.key === 'refresh-examples')?.disabled).toBe(false)
})

test.each(['keep', 'reset'])('example refresh passes the chosen application reset policy (%s)', async (choice) => {
  vi.mocked(radioMenu).mockResolvedValueOnce(choice)
  vi.mocked(runInteractiveAction).mockResolvedValueOnce(0)
  expect(stripVTControlCharacters(await handleRefreshExamplesCommand(false))).toContain('Example grants refreshed')
  expect(runInteractiveAction).toHaveBeenCalledWith(
    'refresh-examples',
    [false, choice === 'reset'],
    'Refreshing example grants'
  )
})

test('Tailscale and sharing is available from Tools while running and reflects the actual mode', async () => {
  vi.mocked(radioMenu).mockResolvedValue('__quit__')

  await handleToolsCommand(false, { containersRunning: true, tailscaleOn: true, tailscaleServiceRunning: true })

  const item = vi.mocked(radioMenu).mock.calls[0][0].find((i) => i.key === 'tailscale')
  if (!item) {
    throw new Error('Expected Tailscale menu item')
  }
  expect(item).toMatchObject({ label: 'tailscale & sharing ⇢', description: expect.stringContaining('Tailscale on') })
  expect(item.colour).toBeUndefined()
  expect(item.disabled).toBeUndefined()
})

test('Tailscale toggle is disabled with an install hint when unavailable', async () => {
  vi.mocked(radioMenu).mockResolvedValue('__quit__')

  await handleToolsCommand(false, {
    containersRunning: false,
    tailscaleOn: false,
    tailscaleAvailable: false,
    tailscaleAvailabilityDescription: 'Install Tailscale CLI'
  })

  const item = vi.mocked(radioMenu).mock.calls[0][0].find((i) => i.key === 'tailscale')
  if (!item) {
    throw new Error('Expected Tailscale menu item')
  }
  expect(item).toMatchObject({ disabled: true, description: 'Install Tailscale CLI' })
})

test('Tailscale menu makes managed external shares obvious', async () => {
  vi.mocked(radioMenu).mockResolvedValue('__quit__')

  await handleToolsCommand(false, {
    savedState: { tailscaleShareIds: ['one', 'two'] },
    containersRunning: true,
    tailscaleOn: true,
    tailscaleServiceRunning: true
  })

  const item = vi.mocked(radioMenu).mock.calls[0][0].find((i) => i.key === 'tailscale')
  if (!item) {
    throw new Error('Expected Tailscale menu item')
  }
  expect(item.description).toContain('2 share(s) active')
})

test('policy setup and active shares require an API key entered in gt', async () => {
  vi.stubEnv('GRANTS_UI_TAILSCALE_API_KEY', 'tskey-share')

  await handleTailscaleCommand({
    dryRun: false,
    savedState: null,
    containersRunning: false,
    tailscaleOn: false,
    tailscaleServiceRunning: true
  })

  const items = vi.mocked(radioMenu).mock.calls[0][0]
  expect(items.find((item) => item.key === 'shares')).toMatchObject({
    disabled: true,
    description: 'Enter an API key in this menu first'
  })
  expect(items.find((item) => item.key === 'policy')).toMatchObject({
    disabled: true,
    description: 'Enter an API key in this menu first'
  })
})

test('a Tailscale API key can be pasted into gt for the current session', async () => {
  vi.stubEnv('GRANTS_UI_TAILSCALE_API_KEY', '')
  vi.mocked(radioMenu).mockResolvedValueOnce('api-key').mockResolvedValueOnce('__quit__')
  vi.mocked(promptText).mockResolvedValue('tskey-api-session-only')

  await handleTailscaleCommand({
    dryRun: false,
    savedState: null,
    containersRunning: false,
    tailscaleOn: false,
    tailscaleServiceRunning: true
  })

  expect(promptText).toHaveBeenCalledWith(
    'Paste Tailscale Admin API access token',
    expect.objectContaining({ mask: true })
  )
  expect(process.env.GRANTS_UI_TAILSCALE_API_KEY).toBe('tskey-api-session-only')
  const firstMenuItems = vi.mocked(radioMenu).mock.calls[0][0]
  expect(firstMenuItems.find((item) => item.key === 'api-key')).toMatchObject({
    description: 'Paste a Tailscale Admin API access token (not saved)'
  })
  const secondMenuItems = vi.mocked(radioMenu).mock.calls[1][0]
  expect(secondMenuItems.find((item) => item.key === 'shares')).toMatchObject({ disabled: false })
  expect(secondMenuItems.find((item) => item.key === 'policy')).toMatchObject({ disabled: false })
})

test('the empty active-shares view is informational and backs out to its parent menu', async () => {
  vi.mocked(radioMenu).mockResolvedValueOnce('__quit__')

  await expect(handleTailscaleSharesCommand(false, [])).resolves.toBe('__back__')

  expect(vi.mocked(radioMenu).mock.calls[0][0]).toEqual([
    { key: 'none', label: 'no active shares', description: 'No shares created by gt', disabled: true }
  ])
})

test('runtime footer follows the running UI across worktree switches and stops', async () => {
  const files = ['compose.grants-ui.yml', 'compose.gas.yml']
  for (const name of ['first checkout', 'second checkout']) {
    vi.mocked(getUiBuildRoot).mockReturnValue(`/worktrees/${name}`)
    await refreshRuntimeStatus(files)
    expect(setRuntimeStatusLine).toHaveBeenLastCalledWith(expect.stringContaining(`Worktree: ${name}`))
  }
  vi.mocked(getUiBuildRoot).mockReturnValue(null)
  await refreshRuntimeStatus(files)
  expect(setRuntimeStatusLine).toHaveBeenLastCalledWith(expect.not.stringContaining('Worktree:'))
  await refreshRuntimeStatus(null)
  expect(setRuntimeStatusLine).toHaveBeenLastCalledWith(expect.stringContaining('No containers running'))
})

test('Tailscale address follows GAS in the persistent runtime footer', async () => {
  await refreshRuntimeStatus(['compose.infra.yml', 'compose.grants-ui.yml', 'compose.tailscale.yml'])
  const text = String(vi.mocked(setRuntimeStatusLine).mock.lastCall?.[0])
  expect(stripVTControlCharacters(text)).toContain('GAS: RECEIVED  │  Tailscale: https://test.example.ts.net')
  expect(text).not.toContain('\n')
  expect(getRunningAppBaseUrl).toHaveBeenCalledTimes(1)
})

test('Tailscale footer disappears after disabling, regardless of saved selection', async () => {
  await refreshRuntimeStatus(['compose.infra.yml', 'compose.grants-ui.yml'])
  expect(setRuntimeStatusLine).toHaveBeenCalledWith(expect.not.stringContaining('Tailscale:'))
  expect(getRunningAppBaseUrl).not.toHaveBeenCalled()
})

test('Tailscale footer remains visible when mode is enabled but the app is not running', async () => {
  await refreshRuntimeStatus(null, true)
  expect(stripVTControlCharacters(String(vi.mocked(setRuntimeStatusLine).mock.lastCall?.[0]))).toContain(
    'Tailscale: enabled · app not running'
  )
  expect(getRunningAppBaseUrl).not.toHaveBeenCalled()
})

test('switching Tailscale mode returns to the Tailscale and sharing menu', async () => {
  vi.mocked(getRunningComposeFiles).mockReturnValue(['compose.infra.yml', 'compose.tailscale.yml'])
  vi.mocked(runInteractiveAction).mockResolvedValue(0)
  vi.mocked(radioMenu).mockResolvedValueOnce('mode').mockResolvedValueOnce('__quit__')

  await expect(
    handleTailscaleCommand({
      dryRun: false,
      savedState: null,
      containersRunning: true,
      tailscaleOn: false,
      tailscaleServiceRunning: true
    })
  ).resolves.toBe('')

  expect(runInteractiveAction).toHaveBeenCalledWith('tailscale', [true, false], 'Enabling Tailscale mode')
  expect(vi.mocked(radioMenu).mock.calls.filter((call) => call[1] === 'Tailscale & sharing')).toHaveLength(2)
  expect(setRuntimeStatusLine).toHaveBeenCalledWith(expect.stringContaining('Tailscale: https://test.example.ts.net'))
})

test('sharing an app returns to Tailscale and sharing before returning to Tools', async () => {
  vi.mocked(runInteractiveAction).mockResolvedValue(0)
  vi.mocked(radioMenu)
    .mockResolvedValueOnce('tailscale')
    .mockResolvedValueOnce('create')
    .mockResolvedValueOnce('__quit__')
    .mockResolvedValueOnce('__quit__')

  await handleToolsCommand(false, {
    containersRunning: true,
    tailscaleOn: true,
    tailscaleServiceRunning: true,
    tailscaleSession: { apiKeyEntered: true }
  })

  expect(runInteractiveAction).toHaveBeenCalledWith(
    'tailscale-share:create',
    [false],
    'Creating single-use Tailscale share'
  )
  expect(vi.mocked(radioMenu).mock.calls.map((call) => call[1])).toEqual([
    'Tools',
    'Tailscale & sharing',
    'Tailscale & sharing',
    'Tools'
  ])
})

test('setting up the sharing policy returns to Tailscale and sharing', async () => {
  vi.mocked(runInteractiveAction).mockResolvedValue(0)
  vi.mocked(radioMenu).mockResolvedValueOnce('policy').mockResolvedValueOnce('apply').mockResolvedValueOnce('__quit__')

  await handleTailscaleCommand({
    dryRun: false,
    savedState: null,
    containersRunning: true,
    tailscaleOn: true,
    tailscaleServiceRunning: true,
    tailscaleSession: { apiKeyEntered: true }
  })

  expect(runInteractiveAction).toHaveBeenCalledWith(
    'tailscale-policy:setup',
    [true],
    'Previewing and applying Tailscale sharing policy'
  )
  expect(vi.mocked(radioMenu).mock.calls.map((call) => call[1])).toEqual([
    'Tailscale & sharing',
    'Set up Tailscale sharing policy',
    'Tailscale & sharing'
  ])
})

test('checks exposes each suite directly and escape starts no action', async () => {
  vi.mocked(radioMenu).mockResolvedValue('__quit__')
  await expect(handleChecksCommand(false)).resolves.toBe('')
  const items = vi.mocked(radioMenu).mock.calls[0][0]
  expect(items.map((item) => item.key)).toEqual([
    'format',
    'lint',
    'test:unit',
    'test:acceptance',
    'all-tests',
    'sonar',
    'snyk',
    'check'
  ])
  expect(items.some((item) => item.label.includes('⇢'))).toBe(false)
  expect(runInteractiveAction).not.toHaveBeenCalled()
})

test('the tools submenu exposes audit scripts with descriptions and escape starts no action', async () => {
  expect(buildMainMenuItems(null, false)).toContainEqual(expect.objectContaining({ key: 'tools', label: 'tools ⇢' }))
  expect(buildMainMenuItems(null, true).some((item) => item.key === 'journey')).toBe(false)
  await expect(handleToolsCommand(false)).resolves.toBe('')
  const items = vi.mocked(radioMenu).mock.calls[0][0]
  expect(items.map((item) => item.key)).toEqual([
    'state',
    'journey',
    'gas:state',
    'tailscale',
    'audit:logs',
    'audit:queue',
    'audit:clear'
  ])
  expect(items.every((item) => item.description.length > 0)).toBe(true)
  expect(items[6].description).toMatch(/Purge.*queue.*restart grants-ui/)
  expect(items[2]).toMatchObject({ disabled: true, description: expect.stringContaining('GAS addon') })
  expect(items[1]).toMatchObject({ label: 'journey ⇢', disabled: true, description: expect.stringContaining('Chrome') })
  expect(runInteractiveAction).not.toHaveBeenCalled()
})

test('application state opens the inspector and returns to Tools without starting a worker', async () => {
  vi.mocked(radioMenu).mockResolvedValueOnce('state')

  await handleToolsCommand(false)

  expect(inspectState).toHaveBeenCalledExactlyOnceWith(false)
  expect(runInteractiveAction).not.toHaveBeenCalled()
  expect(vi.mocked(radioMenu).mock.calls.map((call) => call[1])).toEqual(['Tools', 'Tools'])
})

test.each(['headless', 'headed'])('journey runs from Tools with arrows only for further prompts (%s)', async (mode) => {
  vi.mocked(getRunningComposeFiles).mockReturnValue(['compose.infra.yml', 'compose.grants-ui.yml'])
  vi.mocked(getUiBuildRoot).mockReturnValue('/running')
  vi.mocked(journeySteps).mockReturnValue([])
  for (const choice of ['journey', 'test-grant', mode, 'keep', '__end__']) {
    vi.mocked(radioMenu).mockResolvedValueOnce(choice)
  }

  await handleToolsCommand(true)

  const calls = vi.mocked(radioMenu).mock.calls
  expect(calls[0][0].find((item) => item.key === 'journey')).toMatchObject({ disabled: false })
  expect(calls[1][0][0].label).toBe('test-grant ⇢')
  expect(calls[2][0].every((item) => item.label.endsWith(' ⇢'))).toBe(true)
  expect(calls[3][0].every((item) => item.label.endsWith(' ⇢'))).toBe(true)
  expect(calls[4][0][0].label).toBe('Run to the end')
  expect(calls.at(-1)?.[1]).toBe('Tools')
  expect(runInteractiveAction).toHaveBeenCalledWith(
    'journey',
    ['test-grant', expect.objectContaining({ headed: mode === 'headed', clear: false }), true],
    expect.any(String)
  )
})

test.each(['headless', 'headed'])('journey can stop at a selected page in %s mode', async (mode) => {
  vi.mocked(getRunningComposeFiles).mockReturnValue(['compose.infra.yml', 'compose.grants-ui.yml'])
  vi.mocked(getUiBuildRoot).mockReturnValue('/running')
  vi.mocked(journeySteps).mockReturnValue([
    { slug: 'start', name: 'Start' },
    { slug: 'check-answers', name: 'Check answers' }
  ])
  for (const choice of ['journey', 'test-grant', mode, 'keep', '2']) {
    vi.mocked(radioMenu).mockResolvedValueOnce(choice)
  }

  await handleToolsCommand(true)

  const stopMenu = vi.mocked(radioMenu).mock.calls.find((call) => call[1] === "Run 'test-grant' how?")
  expect(stopMenu?.[0]).toEqual([
    expect.objectContaining({ key: '__end__' }),
    expect.objectContaining({ key: 'window-closed' }),
    { key: '1', label: '1. start', description: 'Start' },
    { key: '2', label: '2. check-answers', description: 'Check answers' }
  ])
  expect(runInteractiveAction).toHaveBeenCalledWith(
    'journey',
    ['test-grant', expect.objectContaining({ headed: mode === 'headed', stop: '2' }), true],
    mode === 'headed' ? 'Running journey test-grant — close browser when finished' : 'Running journey test-grant'
  )
})

test('journey with more than one known-good CRN prompts for a choice, and the pick reaches the run', async () => {
  vi.mocked(getRunningComposeFiles).mockReturnValue(['compose.infra.yml', 'compose.grants-ui.yml'])
  vi.mocked(getUiBuildRoot).mockReturnValue('/running')
  vi.mocked(journeySteps).mockReturnValue([])
  vi.mocked(journeyCrnOptions).mockReturnValue([
    { crn: '9000000608', note: 'happy path' },
    { crn: '9000000610', note: 'no eligible actions' }
  ])
  for (const choice of ['journey', 'test-grant', '9000000610', 'headless', 'keep', '__end__']) {
    vi.mocked(radioMenu).mockResolvedValueOnce(choice)
  }

  await handleToolsCommand(true)

  const calls = vi.mocked(radioMenu).mock.calls
  expect(calls[2][1]).toBe("Select a CRN for 'test-grant'")
  expect(calls[2][0]).toEqual([
    expect.objectContaining({ key: '9000000608', description: 'happy path' }),
    expect.objectContaining({ key: '9000000610', description: 'no eligible actions' })
  ])
  expect(runInteractiveAction).toHaveBeenCalledWith(
    'journey',
    ['test-grant', expect.objectContaining({ crn: '9000000610' }), true],
    expect.any(String)
  )
})

test.each([
  ['run', true],
  ['cancel', false]
])(
  "won't-complete journey shows an acknowledgement prompt, and choosing '%s' %s the run",
  async (choice, shouldRun) => {
    vi.mocked(getRunningComposeFiles).mockReturnValue(['compose.infra.yml', 'compose.grants-ui.yml'])
    vi.mocked(getUiBuildRoot).mockReturnValue('/running')
    vi.mocked(journeySteps).mockReturnValue([])
    vi.mocked(wontCompleteReason).mockReturnValue(['It stops halfway through.'])
    for (const menuChoice of ['journey', 'test-grant', 'headless', 'keep', choice, ...(shouldRun ? ['__end__'] : [])]) {
      vi.mocked(radioMenu).mockResolvedValueOnce(menuChoice)
    }

    const statusLine = await handleToolsCommand(true)

    const calls = vi.mocked(radioMenu).mock.calls
    expect(calls[4][1]).toBe("⚠  'test-grant' will NOT complete — run anyway?")
    if (shouldRun) {
      expect(runInteractiveAction).toHaveBeenCalledWith('journey', expect.any(Array), expect.any(String))
    } else {
      expect(runInteractiveAction).not.toHaveBeenCalled()
      expect(statusLine).toContain("Journey 'test-grant' cancelled")
    }
  }
)

test('the journey wizard uses definitions and metadata from the running UI, not the selected worktree', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'gt journey-'))
  const running = join(directory, 'running UI')
  const selected = join(directory, 'selected')
  /** @type {typeof import('./journey.js')} */
  const journey = await vi.importActual('./journey.js')

  try {
    for (const [root, slug, step, crn, warning] of [
      [running, 'worktree-grant', 'worktree-start', '9000000608', 'The running journey stops after sign-in.'],
      [selected, 'selected-grant', 'selected-start', '9000000609', 'Do not show the selected journey warning.']
    ]) {
      const runner = join(root, 'src/server/dev-tools/journey-runner')
      mkdirSync(join(runner, 'journeys'), { recursive: true })
      writeFileSync(join(root, 'package.json'), '{"type":"module"}')
      writeFileSync(join(runner, 'journeys', `${slug}.json`), JSON.stringify([{ slug: step }]))
      writeFileSync(
        join(runner, 'journey-meta.js'),
        `export const journeyCrnOptions = () => [{ crn: '${crn}' }]\n` +
          `export const wontCompleteReason = () => ['${warning}']\n`
      )
    }

    vi.mocked(getRunningComposeFiles).mockReturnValue(['compose.grants-ui.yml'])
    vi.mocked(getUiBuildRoot).mockReturnValue(running)
    vi.mocked(listJourneys).mockImplementationOnce(journey.listJourneys)
    vi.mocked(journeySteps).mockImplementationOnce(journey.journeySteps)
    vi.mocked(loadJourneyMetadata).mockImplementationOnce(journey.loadJourneyMetadata)
    for (const choice of ['journey', 'worktree-grant', 'headless', 'keep', 'run', '1']) {
      vi.mocked(radioMenu).mockResolvedValueOnce(choice)
    }

    await handleToolsCommand(true, { buildRoot: selected })

    const calls = vi.mocked(radioMenu).mock.calls
    expect(calls[1][0]).toEqual([expect.objectContaining({ key: 'worktree-grant' })])
    expect(calls[4][0]).toContainEqual(
      expect.objectContaining({ key: 'run', description: 'The running journey stops after sign-in.' })
    )
    expect(calls[5][0]).toContainEqual(expect.objectContaining({ key: '1', label: '1. worktree-start' }))
    expect(runInteractiveAction).toHaveBeenCalledWith(
      'journey',
      ['worktree-grant', expect.objectContaining({ buildRoot: running, crn: '9000000608', stop: '1' }), true],
      expect.any(String)
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('GAS state is enabled only while the GAS compose service is running', async () => {
  vi.mocked(getRunningComposeFiles).mockReturnValue(['compose.infra.yml', 'compose.grants-ui.yml', 'compose.gas.yml'])
  vi.mocked(getRunningServices).mockReturnValue(['grants-ui', 'fg-gas-backend'])

  await handleToolsCommand(false)

  expect(vi.mocked(radioMenu).mock.calls[0][0].find((item) => item.key === 'gas:state')).toMatchObject({
    disabled: false,
    description: expect.stringContaining('change')
  })
})

test.each(['audit:logs', 'audit:queue', 'audit:clear'])(
  '%s runs and returns to Tools with output available',
  async (action) => {
    const completed = { label: action, code: 0, logPath: '/tmp/gt-audit.log' }
    vi.mocked(radioMenu).mockResolvedValueOnce(action).mockResolvedValueOnce('__output__')
    vi.mocked(runInteractiveAction).mockImplementationOnce(async () => {
      vi.mocked(getLastRun).mockReturnValue(completed)
      return 0
    })

    await expect(handleToolsCommand(true)).resolves.toContain('completed')

    expect(runInteractiveAction).toHaveBeenCalledExactlyOnceWith(action, [true], expect.any(String))
    expect(vi.mocked(radioMenu).mock.calls.map((call) => call[1])).toEqual(['Tools', 'Tools', 'Tools'])
    expect(vi.mocked(radioMenu).mock.calls[1][2]).toMatchObject({ outputAvailable: true })
    expect(setActionMenu).toHaveBeenCalledWith(expect.any(Array), 'Tools')
    expect(viewOutput).toHaveBeenCalledWith(completed)
    expect(viewOutput).toHaveBeenCalledTimes(action === 'audit:clear' ? 1 : 2)
  }
)

test.each(['audit:logs', 'audit:queue', 'audit:clear'])(
  '%s opens output automatically only for audit reads, before returning to Tools',
  async (action) => {
    const completed = { label: action, code: 0, logPath: '/tmp/gt-audit.log' }
    vi.mocked(radioMenu).mockResolvedValueOnce(action)
    vi.mocked(runInteractiveAction).mockImplementationOnce(async () => {
      expect(viewOutput).not.toHaveBeenCalled()
      vi.mocked(getLastRun).mockReturnValue(completed)
      return 0
    })

    await handleToolsCommand(false)

    if (action === 'audit:clear') {
      expect(viewOutput).not.toHaveBeenCalled()
    } else {
      expect(viewOutput).toHaveBeenCalledExactlyOnceWith(completed)
      expect(vi.mocked(viewOutput).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(radioMenu).mock.invocationCallOrder[1]
      )
    }
    expect(vi.mocked(radioMenu).mock.calls.map((call) => call[1])).toEqual(['Tools', 'Tools'])
  }
)

test.each([
  ['format', 'format', [true]],
  ['lint', 'lint', [true]],
  ['test:unit', 'test', ['unit', true]],
  ['test:acceptance', 'test', ['acceptance', true]],
  ['all-tests', 'all-tests', [true]],
  ['sonar', 'sonar', [{ dryRun: true }]],
  ['snyk', 'snyk', [true]],
  ['check', 'check', [true]]
])('%s starts its action in the selected worktree without a nested menu', async (selection, action, args) => {
  vi.mocked(radioMenu).mockResolvedValueOnce(String(selection))
  await handleChecksCommand(true, '/selected worktree')
  expect(runInteractiveAction).toHaveBeenCalledExactlyOnceWith(action, args, expect.any(String), {
    root: '/selected worktree'
  })
  expect(radioMenu).toHaveBeenCalledTimes(2)
  expect(vi.mocked(radioMenu).mock.calls.every((call) => call[1] === 'Checks')).toBe(true)
  expect(setActionMenu).toHaveBeenCalledWith(expect.any(Array), 'Checks')
  expect(toggleMenu).not.toHaveBeenCalled()
})

test('checks keeps failures and output in the submenu and lets the user run another check', async () => {
  vi.mocked(radioMenu).mockResolvedValueOnce('lint').mockResolvedValueOnce('__output__').mockResolvedValueOnce('format')
  const failed = { label: 'Running lint checks', code: 1, logPath: '/tmp/gt-lint.log' }
  const passed = { label: 'Formatting code and docs', code: 0, logPath: '/tmp/gt-format.log' }
  vi.mocked(runInteractiveAction)
    .mockImplementationOnce(async () => {
      vi.mocked(getLastRun).mockReturnValue(failed)
      return 1
    })
    .mockImplementationOnce(async () => {
      vi.mocked(getLastRun).mockReturnValue(passed)
      return 0
    })

  await expect(handleChecksCommand(false)).resolves.toContain('completed')

  const prompts = vi.mocked(radioMenu).mock.calls
  expect(prompts.map((call) => call[1])).toEqual(['Checks', 'Checks', 'Checks', 'Checks'])
  expect(prompts[1][2]).toMatchObject({ statusLine: expect.stringContaining('failed (exit 1)'), outputAvailable: true })
  expect(prompts[2][2]?.statusLine).toBe(prompts[1][2]?.statusLine)
  expect(prompts[3][2]?.statusLine).toContain('completed')
  expect(viewOutput).toHaveBeenCalledExactlyOnceWith(failed)
  expect(runInteractiveAction).toHaveBeenCalledTimes(2)
})

test('checks refreshes runtime separately from the command result after an action', async () => {
  vi.mocked(getRunningComposeFiles)
    .mockReturnValueOnce(['compose.infra.yml', 'compose.grants-ui.yml', 'compose.land-grants.yml'])
    .mockReturnValueOnce(null)
  vi.mocked(radioMenu).mockResolvedValueOnce('test:acceptance')
  vi.mocked(runInteractiveAction).mockImplementationOnce(async () => {
    vi.mocked(getLastRun).mockReturnValue({ label: 'Acceptance tests', code: 0, logPath: '/tmp/gt-tests.log' })
    return 0
  })
  await handleChecksCommand(false)
  expect(setRuntimeStatusLine).toHaveBeenNthCalledWith(1, expect.stringContaining('Land Grants'))
  expect(setRuntimeStatusLine).toHaveBeenNthCalledWith(1, expect.stringContaining('RECEIVED'))
  expect(setRuntimeStatusLine).toHaveBeenNthCalledWith(2, expect.stringContaining('No containers running'))
  const status = vi.mocked(radioMenu).mock.calls[1][2]?.statusLine
  expect(status).toContain('completed')
  expect(status).toContain('output')
  expect(status).not.toMatch(/Running:|GAS:/)
})
