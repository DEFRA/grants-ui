// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cmdCheck } from './commands.js'
import { ROOT, SONAR } from './constants.js'
import { cmdSonar } from './sonar.js'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }))
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal()),
  existsSync: vi.fn(),
  readFileSync: vi.fn(),
  writeFileSync: vi.fn()
}))

afterEach(() => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test.each(['sonar', 'check'])('%s scans the selected checkout with the linked server credentials', async (action) => {
  const buildRoot = resolve(ROOT, '..', 'selected checkout')
  const source = 'src/selected.js'
  const snykBin = resolve(buildRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'snyk.cmd' : 'snyk')
  const checkoutFiles = [resolve(buildRoot, source), resolve(buildRoot, 'coverage/lcov.info'), snykBin]
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.mocked(existsSync).mockImplementation((path) => checkoutFiles.includes(String(path)))
  vi.mocked(readFileSync).mockImplementation((path) => {
    if (path === SONAR.stateFile) {
      return JSON.stringify({ token: 'test-token' })
    }
    if (path === resolve(buildRoot, '.scannerwork/report-task.txt')) {
      return 'ceTaskId=selected-task\n'
    }
    return ''
  })
  vi.mocked(spawnSync).mockImplementation((command) => ({
    pid: 1,
    output: [],
    status: 0,
    signal: null,
    stdout: command === 'git' ? source : '',
    stderr: ''
  }))
  const replies = {
    '/api/system/status': { status: 'UP' },
    '/api/authentication/validate': { valid: true },
    '/api/ce/task?id=selected-task': { task: { status: 'SUCCESS', analysisId: 'selected-analysis' } },
    '/api/qualitygates/project_status?analysisId=selected-analysis': { projectStatus: { status: 'ERROR' } }
  }
  const fetchSonar = vi.fn(async (url) => {
    const { pathname, search } = new URL(url)
    return Response.json(replies[pathname + search] ?? { task: { status: 'FAILED' } })
  })
  vi.stubGlobal('fetch', fetchSonar)

  const result = action === 'check' ? await cmdCheck(false, buildRoot) : await cmdSonar({ buildRoot, changed: true })

  expect(result).toBe(1)
  const requests = fetchSonar.mock.calls.map(([url]) => url.slice(SONAR.hostUrl.length))
  expect(requests).toContain('/api/authentication/validate')
  expect(requests).not.toContain('/api/users/change_password')
  expect(requests).toContain('/api/qualitygates/project_status?analysisId=selected-analysis')
  expect(writeFileSync).not.toHaveBeenCalledWith(SONAR.stateFile, expect.anything())

  const processes = vi.mocked(spawnSync).mock.calls
  const scanner = processes.find(([, args]) => args?.includes(SONAR.scannerService))
  expect(scanner?.[1]).toEqual(expect.arrayContaining([SONAR.composeFile, `-Dsonar.inclusions=${source}`]))
  expect(processes.every(([, , options]) => options?.cwd === buildRoot)).toBe(true)
  const commandLines = processes.map(([command, args]) => [command, ...(args ?? [])].join(' '))
  const unitRuns = commandLines.filter((line) => /npm(?:\.cmd)? run test(?: |$)/.test(line))
  expect(unitRuns).toHaveLength(action === 'check' ? 1 : 0)
  if (action === 'check') {
    expect(commandLines.some((line) => line.includes(snykBin))).toBe(true)
    const acceptance = processes.find(([, args]) => args?.join(' ').includes('test:acceptance'))
    expect(acceptance?.[2]?.env?.GRANTS_UI_BUILD_ROOT).toBe(buildRoot)
  }
})
