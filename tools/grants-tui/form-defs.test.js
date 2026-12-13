// @vitest-environment node
import { beforeEach, expect, test, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { loadState } from './cli-state.js'
import { publishWorktreeGrants, runApplyFormDefs, runRefreshExamples } from './form-defs.js'
import { ROOT } from './constants.js'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }))
vi.mock('./docker.js', () => ({ getBrokerBuildRoot: () => ROOT }))
vi.mock('./cli-state.js', () => ({ loadState: vi.fn(() => null) }))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(spawnSync).mockReturnValue({ status: 0, stdout: '', stderr: '', pid: 1, output: [], signal: null })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

test('manual refresh reapplies selected example overrides but leaves real grant overrides alone', () => {
  vi.mocked(loadState).mockReturnValueOnce({
    addons: [],
    scale: null,
    localServices: [],
    localFormDefSelections: ['example-grant-with-auth::local', 'woodland::repo:grants-config-woodland']
  })
  expect(runRefreshExamples()).toBe(0)
  expect(spawnSync).toHaveBeenCalledTimes(2)
  expect(vi.mocked(spawnSync).mock.calls[1][2]?.env?.GRANTS_UI_FORMDEF_SELECTION).toBe('example-grant-with-auth::local')
})

test('startup publishes real grants as well as examples and leaves override reconciliation to its caller', () => {
  expect(publishWorktreeGrants(ROOT)).toBe(0)
  expect(vi.mocked(spawnSync).mock.calls[0][1]).toContain('--include-real-grants')
  expect(loadState).not.toHaveBeenCalled()
  expect(spawnSync).toHaveBeenCalledOnce()
})

test('explicit reset is forwarded to the refresh script', () => {
  expect(runRefreshExamples(false, true)).toBe(0)
  expect(vi.mocked(spawnSync).mock.calls[0][1]).toContain('--reset-applications')
})

test('refresh failure does not reapply overrides and returns the child exit code', () => {
  vi.mocked(spawnSync).mockReturnValueOnce({ status: 7, stdout: '', stderr: '', pid: 1, output: [], signal: null })
  expect(runRefreshExamples()).toBe(7)
  expect(loadState).not.toHaveBeenCalled()
  expect(spawnSync).toHaveBeenCalledOnce()
})

test('dry-run does not start a process or load persisted selections', () => {
  expect(runRefreshExamples(true)).toBe(0)
  expect(spawnSync).not.toHaveBeenCalled()
  expect(loadState).not.toHaveBeenCalled()
})

test('applies worktree overrides with the linked checkout as the command directory', () => {
  const buildRoot = '/checkouts/selected'
  expect(runApplyFormDefs('disable', false, ['woodland::local'], buildRoot)).toBe(0)
  expect(spawnSync).toHaveBeenCalledExactlyOnceWith(
    process.execPath,
    expect.arrayContaining(['disable']),
    expect.objectContaining({
      cwd: ROOT,
      env: expect.objectContaining({
        GRANTS_UI_BUILD_ROOT: buildRoot,
        GRANTS_UI_FORMDEF_SELECTION: 'woodland::local'
      })
    })
  )
})

test('reconciliation forwards an empty selection to retire overrides with no remaining source files', () => {
  expect(runApplyFormDefs('reconcile', false, [], ROOT)).toBe(0)
  expect(spawnSync).toHaveBeenCalledExactlyOnceWith(
    process.execPath,
    expect.arrayContaining(['reconcile']),
    expect.objectContaining({ env: expect.objectContaining({ GRANTS_UI_FORMDEF_SELECTION: '' }) })
  )
})
