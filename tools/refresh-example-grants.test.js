// @vitest-environment node
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareExampleGrants } from './prepare-example-grants.js'
import {
  publicationStateScript,
  readinessScript,
  refreshExampleGrants,
  resetApplicationsScript
} from './refresh-example-grants.js'
import { runInNewContext } from 'node:vm'

const fixture = vi.hoisted(() => ({ root: '', directory: '' }))
vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }))
vi.mock('./prepare-example-grants.js', async (importOriginal) => ({
  ...(await importOriginal()),
  get ROOT() {
    return fixture.root
  },
  prepareExampleGrants: vi.fn()
}))

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubEnv('GRANTS_UI_BUILD_ROOT', '')
  fixture.root = await mkdtemp(join(tmpdir(), 'refresh-examples-test-'))
  fixture.directory = join(fixture.root, 'compose/config-broker/example-grants/example-grant-with-auth')
  await mkdir(join(fixture.directory, 'grants-ui'), { recursive: true })
  await mkdir(join(fixture.directory, 'gas'), { recursive: true })
  await writeFile(join(fixture.directory, 'grants-ui/example-grant-with-auth.yaml'), 'name: Edited example\n')
  await writeFile(join(fixture.directory, 'gas/gas.json'), '{"code":"example-grant-with-auth"}')
  vi.mocked(prepareExampleGrants).mockResolvedValue([
    {
      grant: 'example-grant-with-auth',
      version: '3.27.2',
      digest: 'example-digest',
      directory: fixture.directory,
      files: ['gas/gas.json', 'grants-ui/example-grant-with-auth.yaml']
    }
  ])
  vi.mocked(spawnSync).mockImplementation((_command, args = []) => {
    const stdout = args.includes('mongosh')
      ? args.at(-1)?.includes('const versions')
        ? 'EXAMPLES:{"publishedVersions":{"example-grant-with-auth":["3.27.1"]},"publicationReceipts":{},"activeBrokerVersions":{}}\n'
        : 'EXAMPLES:true\n'
      : '{}\n'
    return { status: 0, stdout, stderr: '', pid: 1, output: [], signal: null }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(fixture.root, { recursive: true, force: true })
})

test('refresh uploads the full bundle and asks the broker to publish it, retaining application state', async () => {
  await refreshExampleGrants()
  expect(prepareExampleGrants).toHaveBeenCalledWith({
    root: fixture.root,
    publishedVersions: { 'example-grant-with-auth': ['3.27.1'] },
    publicationReceipts: {}
  })
  const calls = vi.mocked(spawnSync).mock.calls
  const uploads = calls.filter(([, args]) => args?.includes('s3'))
  expect(uploads).toHaveLength(2)
  expect(uploads[0][1]).toContain('s3://configs-bucket/example-grant-with-auth/3.27.2/gas/gas.json')
  expect(uploads[1][2]?.input?.toString()).toBe('name: Edited example\n')
  const message = calls.find(([, args]) => args?.includes('send-message'))?.[1]?.at(-1)
  expect(JSON.parse(String(message))).toEqual({
    grant: 'example-grant-with-auth',
    version: '3.27.2',
    status: 'active',
    user: 'local-development',
    files: [
      'example-grant-with-auth/3.27.2/gas/gas.json',
      'example-grant-with-auth/3.27.2/grants-ui/example-grant-with-auth.yaml'
    ]
  })
  expect(calls.some(([, args]) => args?.at(-1)?.includes('deleteMany'))).toBe(false)
  expect(calls.at(-1)?.[1]?.at(-1)).toContain('config__form_definitions')
})

test('a selected worktree supplies the examples without changing the Docker Compose project', async () => {
  const worktree = join(fixture.root, 'selected worktree')
  await mkdir(join(worktree, 'compose/config-broker/example-grants/example-selected'), { recursive: true })
  vi.stubEnv('GRANTS_UI_BUILD_ROOT', worktree)
  vi.mocked(prepareExampleGrants).mockResolvedValueOnce([])

  await refreshExampleGrants()

  expect(prepareExampleGrants).toHaveBeenCalledWith(expect.objectContaining({ root: worktree }))
  const calls = vi.mocked(spawnSync).mock.calls
  expect(calls[0][1]?.at(-1)).toContain('const grants = ["example-selected"]')
  expect(calls.every(([, , options]) => options?.cwd === fixture.root)).toBe(true)
})

async function writeRealConfig(root, override) {
  const directory = join(root, 'compose/config-broker-local/woodland@1.2.3')
  const upstream = join(root, 'compose/config-broker-local/.upstream-allowlists/woodland@1.2.3/grants-ui')
  const allowlists = join(root, 'compose/config-broker/local-allowlists')
  await mkdir(join(root, 'compose/config-broker/example-grants/example-grant-with-auth'), { recursive: true })
  await mkdir(join(directory, 'grants-ui'), { recursive: true })
  await mkdir(join(directory, 'gas'), { recursive: true })
  await mkdir(upstream, { recursive: true })
  await mkdir(allowlists, { recursive: true })
  await writeFile(join(directory, 'grants-ui/woodland.yaml'), 'name: Woodland\n')
  await writeFile(join(directory, 'grants-ui/allowlist.yaml'), 'local:\n  sbis: ["800000001"]\n')
  await writeFile(join(upstream, 'allowlist.yaml'), 'dev:\n  allowAll: true\n')
  await writeFile(join(allowlists, 'woodland.yaml'), override)
  await writeFile(join(directory, 'gas/gas.json'), '{"code":"woodland"}')
}

test('same-tag switches publish changed real configs, skip identical content and republish on switching back', async () => {
  const secondWorktree = join(fixture.root, 'another-worktree')
  const original = 'local:\n  sbis: ["800000001"]\n'
  const changed = 'local:\n  sbis: ["800000002"]\n'
  await writeRealConfig(fixture.root, original)
  await writeRealConfig(secondWorktree, changed)
  await rm(join(secondWorktree, 'compose/config-broker-local/.upstream-allowlists'), { recursive: true })
  vi.mocked(prepareExampleGrants).mockResolvedValue([])
  const brokerVersions = ['1.2.3']
  const receipts = {}
  const messages = []
  const uploads = new Map()
  const deletions = []
  vi.mocked(spawnSync).mockImplementation((_command, args = [], options) => {
    let stdout = '{}\n'
    if (args.includes('mongosh')) {
      /** @type {unknown} */
      let result = true
      const script = args.at(-1) ?? ''
      if (script.includes('const versions')) {
        result = {
          publishedVersions: { woodland: [...brokerVersions, '1.2.4'] },
          activeBrokerVersions: { woodland: brokerVersions },
          publicationReceipts: receipts
        }
      } else if (script.includes('deleteMany')) {
        runInNewContext(script, {
          db: {
            getCollection: () => ({
              deleteMany: (filter) => {
                deletions.push(filter)
                return { deletedCount: 0 }
              }
            })
          },
          print: () => {}
        })
      } else {
        runInNewContext(script, {
          db: {
            getCollection: (name) => {
              if (name === 'config__form_definitions') {
                return { findOne: ({ major, minor, patch }) => brokerVersions.includes(`${major}.${minor}.${patch}`) }
              }
              if (name === 'config__allowlist_entries') {
                const allowlist = uploads.get(
                  `s3://configs-bucket/woodland/${brokerVersions.at(-1)}/grants-ui/allowlist.yaml`
                )
                const sbi = allowlist.match(/80000000[12]/)?.[0]
                return { find: () => ({ toArray: () => [{ type: 'sbi', value: sbi }] }) }
              }
              return {
                bulkWrite: (operations) => {
                  for (const {
                    replaceOne: { replacement }
                  } of operations) {
                    receipts[replacement._id] = replacement
                  }
                }
              }
            }
          },
          print: (output) => {
            result = JSON.parse(output.slice('EXAMPLES:'.length))
          }
        })
      }
      stdout = `EXAMPLES:${JSON.stringify(result)}\n`
    } else if (args.includes('send-message')) {
      const message = JSON.parse(args.at(-1) ?? '')
      messages.push(message)
      brokerVersions.push(message.version)
    } else if (args.includes('s3')) {
      const key = args.find((arg) => arg.startsWith('s3://'))
      if (!key || !options?.input) {
        throw new Error('Expected an S3 object key and upload body')
      }
      uploads.set(key, options.input.toString())
    }
    return { status: 0, stdout, stderr: '', pid: 1, output: [], signal: null }
  })

  await refreshExampleGrants()
  expect(messages).toEqual([])

  const configRefresh = { includeRealGrants: true }
  await refreshExampleGrants(configRefresh)
  expect(messages.map(({ version }) => version)).toEqual(['1.2.5'])
  expect(messages[0]).toMatchObject({
    grant: 'woodland',
    status: 'active',
    files: [
      'woodland/1.2.5/gas/gas.json',
      'woodland/1.2.5/grants-ui/allowlist.yaml',
      'woodland/1.2.5/grants-ui/woodland.yaml'
    ]
  })
  expect(uploads.get('s3://configs-bucket/woodland/1.2.5/grants-ui/allowlist.yaml')).toBe(original)

  vi.stubEnv('GRANTS_UI_BUILD_ROOT', secondWorktree)
  await refreshExampleGrants(configRefresh)
  expect(uploads.get('s3://configs-bucket/woodland/1.2.6/grants-ui/allowlist.yaml')).toBe(changed)
  await refreshExampleGrants(configRefresh)
  expect(messages.map(({ version }) => version)).toEqual(['1.2.5', '1.2.6'])

  vi.stubEnv('GRANTS_UI_BUILD_ROOT', fixture.root)
  await refreshExampleGrants({ ...configRefresh, resetApplications: true })
  expect(uploads.get('s3://configs-bucket/woodland/1.2.7/grants-ui/allowlist.yaml')).toBe(original)
  expect(deletions).toHaveLength(6)
  expect(deletions.every(({ grantCode }) => grantCode.$in.join(',') === 'example-grant-with-auth')).toBe(true)
  const cache = join(fixture.root, 'compose/config-broker-local')
  const versions = JSON.parse(await readFile(join(cache, '.real-grants.json'), 'utf8'))
  expect(versions).toEqual({ woodland: { baseVersion: '1.2.3', version: '1.2.7' } })
  await expect(readFile(join(cache, 'woodland@1.2.7/grants-ui/woodland.yaml'))).rejects.toMatchObject({
    code: 'ENOENT'
  })

  await rm(join(fixture.root, 'compose/config-broker/local-allowlists/woodland.yaml'))
  await refreshExampleGrants(configRefresh)
  expect(uploads.get('s3://configs-bucket/woodland/1.2.8/grants-ui/allowlist.yaml')).toBe('dev:\n  allowAll: true\n')
})

test('dry-run makes no Docker calls and does not rewrite generated config', async () => {
  await refreshExampleGrants({ dryRun: true, resetApplications: true })
  expect(spawnSync).not.toHaveBeenCalled()
  expect(prepareExampleGrants).not.toHaveBeenCalled()
})

test('a failed upload stops before release or application reset', async () => {
  vi.mocked(spawnSync).mockImplementation((_command, args = []) => ({
    status: args.includes('s3') ? 1 : 0,
    stdout: 'EXAMPLES:{"publishedVersions":{},"publicationReceipts":{},"activeBrokerVersions":{}}\n',
    stderr: 'Upload failed',
    pid: 1,
    output: [],
    signal: null
  }))
  await expect(refreshExampleGrants({ resetApplications: true })).rejects.toThrow('Upload failed')
  expect(vi.mocked(spawnSync).mock.calls.some(([, args]) => args?.includes('send-message'))).toBe(false)
  expect(vi.mocked(spawnSync).mock.calls.some(([, args]) => args?.at(-1)?.includes('deleteMany'))).toBe(false)
})

test('reset runs only after the new example definitions are ready', async () => {
  await refreshExampleGrants({ resetApplications: true })
  const scripts = vi.mocked(spawnSync).mock.calls.map(([, args]) => args?.at(-1))
  expect(scripts.at(-2)).toContain('config__form_definitions')
  expect(scripts.at(-1)).toContain('deleteMany')
})

test('publication discovery includes both backend-only override versions and successful example receipts', () => {
  const brokerFind = vi.fn(() => ({
    sort: () => [
      { grant: 'woodland', version: '1.2.5', status: 'active', archived: true },
      { grant: 'woodland', version: '1.2.5', status: 'active' },
      { grant: 'woodland', version: '1.2.4', status: 'active' },
      { grant: 'example-grant-with-auth', version: '3.27.1', status: 'active' }
    ]
  }))
  const backendFind = vi.fn(() => [{ grantCode: 'example-grant-with-auth', major: 3, minor: 27, patch: 2 }])
  const receiptsFind = vi.fn(() => [{ _id: 'example-grant-with-auth', version: '3.27.1', digest: 'example-digest' }])
  const print = vi.fn()
  runInNewContext(publicationStateScript(['example-grant-with-auth', 'woodland'], ['woodland']), {
    db: {
      getSiblingDB: () => ({ getCollection: () => ({ find: brokerFind }) }),
      getCollection: (name) => ({
        find: name === 'config__form_definitions' ? backendFind : receiptsFind
      })
    },
    print
  })
  expect(brokerFind).toHaveBeenCalledWith({ grant: { $in: ['example-grant-with-auth', 'woodland'] } })
  expect(backendFind).toHaveBeenCalledWith({ grantCode: { $in: ['example-grant-with-auth', 'woodland'] } })
  expect(receiptsFind).toHaveBeenCalledWith({ _id: { $in: ['example-grant-with-auth', 'woodland'] } })
  expect(print).toHaveBeenCalledOnce()
  const [output] = print.mock.calls[0]
  expect(JSON.parse(output.slice('EXAMPLES:'.length))).toEqual({
    publishedVersions: { 'example-grant-with-auth': ['3.27.1', '3.27.2'], woodland: ['1.2.5', '1.2.5', '1.2.4'] },
    publicationReceipts: { 'example-grant-with-auth': { version: '3.27.1', digest: 'example-digest' } },
    activeBrokerVersions: { woodland: ['1.2.4'] }
  })
})

test('readiness records example receipts only once their active definitions are present', () => {
  const findOne = vi.fn().mockReturnValueOnce(null).mockReturnValueOnce({})
  const bulkWrite = vi.fn()
  const print = vi.fn()
  const script = readinessScript([{ grant: 'example-grant-with-auth', version: '3.27.2', digest: 'example-digest' }])
  const context = {
    db: {
      getCollection: (name) => (name === 'config__form_definitions' ? { findOne } : { bulkWrite })
    },
    print
  }

  runInNewContext(script, { ...context })
  expect(bulkWrite).not.toHaveBeenCalled()
  expect(print).toHaveBeenLastCalledWith('EXAMPLES:false')

  runInNewContext(script, { ...context })
  expect(bulkWrite).toHaveBeenCalledExactlyOnceWith([
    {
      replaceOne: {
        filter: { _id: 'example-grant-with-auth' },
        replacement: { _id: 'example-grant-with-auth', version: '3.27.2', digest: 'example-digest' },
        upsert: true
      }
    }
  ])
  expect(print).toHaveBeenLastCalledWith('EXAMPLES:true')
})

test('real publication is not ready until the backend has ingested the new allowlist', () => {
  const toArray = vi
    .fn()
    .mockReturnValueOnce([{ type: 'allowAll', value: 'true' }])
    .mockReturnValueOnce([{ type: 'sbi', value: '800000002' }])
  const bulkWrite = vi.fn()
  const print = vi.fn()
  const script = readinessScript([
    { grant: 'woodland', version: '1.2.5', digest: 'digest', allowlist: { sbis: ['800000002'] } }
  ])
  const context = {
    db: {
      getCollection: (name) => {
        if (name === 'config__form_definitions') {
          return { findOne: () => ({}) }
        }
        return { find: () => ({ toArray }), bulkWrite }
      }
    },
    print
  }
  runInNewContext(script, { ...context })
  expect(bulkWrite).not.toHaveBeenCalled()
  expect(print).toHaveBeenLastCalledWith('EXAMPLES:false')
  runInNewContext(script, { ...context })
  expect(bulkWrite).toHaveBeenCalledOnce()
  expect(print).toHaveBeenLastCalledWith('EXAMPLES:true')
})

test('the explicit reset script scopes every deletion to example grant codes', () => {
  const deleteMany = vi.fn((filter) => ({ deletedCount: filter.grantCode ? 2 : 0 }))
  const getCollection = vi.fn(() => ({ deleteMany }))
  const print = vi.fn()
  runInNewContext(resetApplicationsScript(['example-grant-with-auth']), {
    db: { getCollection },
    print
  })
  expect(getCollection).toHaveBeenCalledWith('state__grant_application_stages')
  expect(deleteMany).toHaveBeenCalledTimes(6)
  for (const [filter] of deleteMany.mock.calls) {
    expect(filter).toEqual({ grantCode: { $in: ['example-grant-with-auth'] } })
  }
  expect(print).toHaveBeenCalledWith(expect.stringContaining('EXAMPLES:'))
})
