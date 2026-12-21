// @vitest-environment node
import { beforeEach, expect, test, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { parse } from 'yaml'
import {
  buildStatusLine,
  composeFileArgs,
  debugComposeArgs,
  getAllServices,
  getRunningComposeFiles,
  getRunningServices,
  getUiBuildRoot,
  runCompose,
  tailscaleComposeArgs,
  journeyBaseUrl
} from './docker.js'
import { ROOT } from './constants.js'
import { buildMainMenuItems } from './tui-loop.js'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }))
vi.mock('./cli-state.js', () => ({ loadState: vi.fn(() => null) }))

const composePsArgs = ['compose', '-f', 'compose.infra.yml', '-f', 'compose.grants-ui.yml', 'ps', '--orphans']
const result = (stdout = '', status = 0) => ({ stdout, status, stderr: '', pid: 1, signal: null, output: [] })

beforeEach(() => vi.mocked(spawnSync).mockReset())

test("keeps the linked checkout's .env when building from a worktree with its own", () => {
  const worktree = mkdtempSync(join(tmpdir(), 'gt env-'))
  try {
    writeFileSync(join(worktree, '.env'), 'COMPOSE_PROJECT_NAME=other\nGRANTS_UI_BACKEND_AUTH_TOKEN=other\n')
    vi.mocked(spawnSync).mockReturnValue(result())
    runCompose(['up'], false, worktree)
    expect(spawnSync).toHaveBeenCalledWith('docker', ['compose', 'up'], expect.objectContaining({ cwd: ROOT }))
  } finally {
    rmSync(worktree, { recursive: true, force: true })
  }
})

test('passes the selected source directory to Compose while keeping the same project directory', () => {
  const worktree = '/checkouts/feature branch'
  vi.mocked(spawnSync).mockReturnValueOnce(result())
  expect(runCompose(['up', '--build'], false, worktree)).toBe(0)
  expect(spawnSync).toHaveBeenCalledWith(
    'docker',
    ['compose', 'up', '--build'],
    expect.objectContaining({
      cwd: ROOT,
      env: expect.objectContaining({ GRANTS_UI_BUILD_ROOT: worktree })
    })
  )
  const { services } = parse(readFileSync(new URL('../../compose.grants-ui.yml', import.meta.url), 'utf8'))
  const ui = services['grants-ui']
  expect(services['grants-config-broker'].volumes).toContainEqual(
    expect.objectContaining({ source: `${ui.build.context}/compose/config-broker-local`, target: '/home/node/config' })
  )
  expect(ui.build.context).toBe(`\${GRANTS_UI_BUILD_ROOT:-.}`)
  expect(ui.volumes).toContainEqual(
    expect.objectContaining({ source: `${ui.build.context}/src`, target: '/home/node/src' })
  )
  expect(ui.volumes).not.toContain('/home/node/node_modules')
})

test.each([
  ['/my worktree', '/my worktree'],
  ['', ROOT]
])('reads the active checkout label %j for live reconfiguration', (label, expected) => {
  vi.mocked(spawnSync)
    .mockReturnValueOnce(result('ui-id\n'))
    .mockReturnValueOnce(result(label + '\n'))
  expect(getUiBuildRoot()).toBe(expected)
})

test.each([
  [[], 'Running'],
  [['/repo/compose.debug.yml'], 'Debugging'],
  [['/tmp/grants-ui-cli-debug-override-123.yml'], 'Debugging']
])('runtime status describes the stack without a command-result icon', (extraFiles, label) => {
  const status = buildStatusLine([
    'compose.infra.yml',
    'compose.grants-ui.yml',
    'compose.land-grants.yml',
    ...extraFiles
  ])
  expect(stripVTControlCharacters(status)).toBe(`${label}: Core, Land Grants`)
})

test('publishes the inspector only on loopback and only in debug mode', () => {
  const core = parse(readFileSync(new URL('../../compose.grants-ui.yml', import.meta.url), 'utf8'))
  const args = debugComposeArgs(
    ['compose.infra.yml', 'compose.grants-ui.yml', '/tmp/custom.yml', '/tmp/grants-ui-cli-debug-override-123.yml'],
    []
  )
  expect(args).toEqual([
    '-f',
    'compose.infra.yml',
    '-f',
    'compose.grants-ui.yml',
    '-f',
    '/tmp/custom.yml',
    '-f',
    `${ROOT}/compose.debug.yml`
  ])
  const debug = parse(readFileSync(args.at(-1), 'utf8'))
  expect(core.services['grants-ui'].ports).toEqual(['3000:3000'])
  expect(debug.services['grants-ui']).toEqual({
    command: ['npm', 'run', 'dev:debug'],
    environment: { NODE_INSPECT_ADDRESS: '0.0.0.0:9229' },
    ports: ['127.0.0.1:9229:9229']
  })
})

test('detects a worktree stack through Compose and enables the running-stack menu actions', () => {
  const files = [`${ROOT}/compose.infra.yml`, `${ROOT}/compose.grants-ui.yml`, `${ROOT}/compose.land-grants.yml`]
  vi.mocked(spawnSync)
    .mockReturnValueOnce(result('worktree-container-id\n'))
    .mockReturnValueOnce(result(files.join(',') + '\n'))

  const running = getRunningComposeFiles()
  expect(running).toEqual(files)
  expect(spawnSync).toHaveBeenNthCalledWith(1, 'docker', [...composePsArgs, '--status', 'running', '--quiet'], {
    cwd: ROOT,
    encoding: 'utf8'
  })
  expect(spawnSync).toHaveBeenNthCalledWith(
    2,
    'docker',
    [
      'inspect',
      'worktree-container-id',
      '--format',
      '{{ index .Config.Labels "com.docker.compose.service" }}\t{{ index .Config.Labels "com.docker.compose.project.config_files" }}'
    ],
    { encoding: 'utf8' }
  )
  const items = buildMainMenuItems(null, !!running)
  expect(items.find((item) => item.key === 'up')?.disabled).toBe(true)
  expect(items.filter((item) => ['down', 'debug', 'restart'].includes(item.key)).map((item) => item.disabled)).toEqual([
    false,
    false,
    false
  ])
})

test('running and stopped service discovery uses the same project and includes addons', () => {
  vi.mocked(spawnSync)
    .mockReturnValueOnce(result('grants-ui\nland-grants-backend\n'))
    .mockReturnValueOnce(result('grants-ui\ngrants-ui\nland-grants-backend\nmongo-ready\n'))
  expect(getRunningServices()).toEqual(['grants-ui', 'land-grants-backend'])
  expect(getAllServices()).toEqual(['grants-ui', 'land-grants-backend', 'mongo-ready'])
  expect(spawnSync).toHaveBeenNthCalledWith(1, 'docker', [...composePsArgs, '--status', 'running', '--services'], {
    cwd: ROOT,
    encoding: 'utf8'
  })
  expect(spawnSync).toHaveBeenNthCalledWith(2, 'docker', [...composePsArgs, '--all', '--services'], {
    cwd: ROOT,
    encoding: 'utf8'
  })
})

test.each([result(), result('partial output', 1)])(
  'does not inspect containers when discovery returns none or fails',
  (ps) => {
    vi.mocked(spawnSync).mockReturnValueOnce(ps)
    expect(getRunningComposeFiles()).toBeNull()
    expect(spawnSync).toHaveBeenCalledTimes(1)
  }
)

test('live mode detection uses UI labels even when unchanged dependencies appear first', () => {
  vi.mocked(spawnSync)
    .mockReturnValueOnce(result('redis-id\nui-id\n'))
    .mockReturnValueOnce(
      result(
        'redis\tcompose.infra.yml,compose.grants-ui.yml\ngrants-ui\tcompose.infra.yml,compose.grants-ui.yml,compose.tailscale.yml\n'
      )
    )
  expect(getRunningComposeFiles()).toContain('compose.tailscale.yml')
})

test('live switching preserves custom Compose files and removes only the Tailscale overlay', () => {
  const files = ['compose.infra.yml', 'compose.grants-ui.yml', '/tmp/custom.yml', '/repo/compose.tailscale.yml']
  expect(tailscaleComposeArgs(files, false)).toEqual([
    '-f',
    'compose.infra.yml',
    '-f',
    'compose.grants-ui.yml',
    '-f',
    '/tmp/custom.yml'
  ])
  expect(tailscaleComposeArgs(files, true)).toEqual([
    '-f',
    'compose.infra.yml',
    '-f',
    'compose.grants-ui.yml',
    '-f',
    '/tmp/custom.yml',
    '-f',
    `${ROOT}/compose.tailscale.yml`
  ])
})

test('live switching keeps the loopback debug override last', () => {
  const files = ['compose.infra.yml', 'compose.grants-ui.yml', '/repo/compose.debug.yml']
  expect(tailscaleComposeArgs(files, true)).toEqual([
    '-f',
    'compose.infra.yml',
    '-f',
    'compose.grants-ui.yml',
    '-f',
    `${ROOT}/compose.tailscale.yml`,
    '-f',
    `${ROOT}/compose.debug.yml`
  ])
})

test('Tailscale has its own runtime section instead of a duplicate core addon label', () => {
  expect(stripVTControlCharacters(buildStatusLine(['compose.grants-ui.yml', 'compose.tailscale.yml']))).toBe(
    'Running: Core'
  )
})

test('local overrides use each image platform, including for services with a published platform pin', () => {
  vi.mocked(spawnSync).mockReturnValueOnce(result('linux/amd64\n')).mockReturnValueOnce(result('linux/arm64/v8\r\n'))

  const args = composeFileArgs(['land-grants'], ['fcp-defra-id-stub', 'land-grants-api'])
  expect(spawnSync).toHaveBeenCalledTimes(2)
  expect(spawnSync).toHaveBeenNthCalledWith(
    1,
    'docker',
    ['image', 'inspect', '--format', expect.any(String), 'fcp-defra-id-stub:local'],
    { cwd: ROOT, encoding: 'utf8' }
  )
  expect(parse(readFileSync(args[args.length - 1], 'utf8')).services).toEqual({
    'fcp-defra-id-stub': { image: 'fcp-defra-id-stub:local', pull_policy: 'never', platform: 'linux/amd64' },
    'land-grants-backend': { image: 'land-grants-api:local', pull_policy: 'never', platform: 'linux/arm64/v8' }
  })
})

test('a missing local image keeps the local tag without guessing its platform', () => {
  vi.mocked(spawnSync).mockReturnValueOnce(result('', 1))

  const args = composeFileArgs([], ['fcp-defra-id-stub'])
  expect(parse(readFileSync(args[args.length - 1], 'utf8')).services['fcp-defra-id-stub']).toEqual({
    image: 'fcp-defra-id-stub:local',
    pull_policy: 'never'
  })
})

test('scoring is optional even when its local image override is saved', () => {
  expect(composeFileArgs([], ['grants-scoring-api'])).toEqual([
    '-f',
    'compose.infra.yml',
    '-f',
    'compose.grants-ui.yml'
  ])
  expect(composeFileArgs(['scoring'])).toEqual([
    '-f',
    'compose.infra.yml',
    '-f',
    'compose.grants-ui.yml',
    '-f',
    'compose.scoring.yml'
  ])
  expect(stripVTControlCharacters(buildStatusLine(['compose.grants-ui.yml', 'compose.scoring.yml']))).toBe(
    'Running: Core, Scoring'
  )
  expect(spawnSync).not.toHaveBeenCalled()
})

test('scoring local images survive live Tailscale switching', () => {
  vi.mocked(spawnSync).mockReturnValue(result('linux/arm64\n'))
  const args = composeFileArgs(['scoring'], ['grants-scoring-api'])
  const override = parse(readFileSync(args[args.length - 1], 'utf8'))
  expect(override.services['grants-scoring-api']).toEqual({
    image: 'grants-scoring-api:local',
    pull_policy: 'never',
    platform: 'linux/arm64'
  })
  const files = args.filter((arg) => arg !== '-f')
  const switched = tailscaleComposeArgs(files, true, ['grants-scoring-api'])
  expect(switched).toContain('compose.scoring.yml')
  expect(parse(readFileSync(switched[switched.length - 1], 'utf8'))).toEqual(override)
})

test('journey defaults to the running Tailscale public URL', () => {
  vi.mocked(spawnSync)
    .mockReturnValueOnce(result('ui-id\n'))
    .mockReturnValueOnce(result('grants-ui\tcompose.infra.yml,compose.grants-ui.yml,compose.tailscale.yml\n'))
    .mockReturnValueOnce(result('ui-id\n'))
    .mockReturnValueOnce(result('APP_BASE_URL=https://test.example.ts.net\n'))
  expect(journeyBaseUrl()).toBe('https://test.example.ts.net')
})
