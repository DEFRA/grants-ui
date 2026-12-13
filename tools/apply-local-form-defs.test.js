import * as fs from 'node:fs'
import * as os from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REAL_STATE_FILE } from './prepare-example-grants.js'
import {
  applyLocalOverrideNameSuffix,
  buildDisableScript,
  buildEnableScript,
  dedupeByGrant,
  discoverOverrides,
  filterOverridesBySelection,
  findRepoVersion,
  mongoExecArgs,
  parseSelectionEnv
} from './apply-local-form-defs.mjs'

/** @type {string} */
let tmp
/** @type {string} */
let formDefsDir
/** @type {string} */
let configBrokerLocalDir
/** @type {string} */
let siblingReposDir

beforeEach(() => {
  tmp = fs.mkdtempSync(join(os.tmpdir(), 'apply-local-form-defs-'))
  formDefsDir = join(tmp, 'local-form-definitions')
  configBrokerLocalDir = join(tmp, 'config-broker-local')
  // An isolated, empty sibling-repos dir keeps discovery hermetic — otherwise it
  // would default to the real folder grants-ui lives in and pick up checkouts.
  siblingReposDir = join(tmp, 'siblings')
  fs.mkdirSync(formDefsDir, { recursive: true })
  fs.mkdirSync(configBrokerLocalDir, { recursive: true })
  fs.mkdirSync(siblingReposDir, { recursive: true })
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

/** Run discoverOverrides against the isolated temp dirs. */
function discover(overrides = {}) {
  return discoverOverrides({ formDefsDir, configBrokerLocalDir, siblingReposDir, ...overrides })
}

/** Helper to create an override file under <grant>/grants-ui/<file> */
function writeOverride(grant, fileName = `${grant}.yaml`, contents = 'engine: V2\nname: Example\n') {
  const dir = join(formDefsDir, grant, 'grants-ui')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(join(dir, fileName), contents)
}

/** Helper to create a sibling config-repo override at grants-config-<repo>/configurations/<grant>/grants-ui/<file> */
function writeSiblingOverride(repo, grant, fileName = `${grant}.yaml`, contents = 'engine: V2\nname: Example\n') {
  const dir = join(siblingReposDir, `grants-config-${repo}`, 'configurations', grant, 'grants-ui')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(join(dir, fileName), contents)
}

/** Helper to create a pulled grant version folder */
function writeRepoVersion(grant, version) {
  fs.mkdirSync(join(configBrokerLocalDir, `${grant}@${version}`, 'grants-ui'), { recursive: true })
}

describe('findRepoVersion', () => {
  it('returns the highest semver version folder for the grant', () => {
    writeRepoVersion('woodland', '1.2.3')
    writeRepoVersion('woodland', '1.2.10')
    writeRepoVersion('other', '9.9.9')
    expect(findRepoVersion(configBrokerLocalDir, 'woodland')).toBe('1.2.10')
  })

  it('returns null when the grant was never pulled', () => {
    expect(findRepoVersion(configBrokerLocalDir, 'missing')).toBeNull()
  })

  it('returns null when the config-broker-local folder is absent', () => {
    expect(findRepoVersion(join(tmp, 'nope'), 'woodland')).toBeNull()
  })
})

describe('discoverOverrides', () => {
  it('ignores the retired example config repo without affecting real grant repos', () => {
    writeSiblingOverride('example-grants', 'example-grant-with-auth')
    writeSiblingOverride('woodland', 'woodland')
    writeRepoVersion('example-grant-with-auth', '3.27.1')
    writeRepoVersion('woodland', '1.40.16')

    const { overrides, warnings } = discover()
    expect(warnings).toEqual([])
    expect(overrides.map(({ grant }) => grant)).toEqual(['woodland'])
  })
  it('pairs each override with its pulled repo version', () => {
    writeOverride('woodland')
    writeRepoVersion('woodland', '1.2.3')

    const { overrides, warnings } = discover()

    expect(warnings).toEqual([])
    expect(overrides).toHaveLength(1)
    expect(overrides[0]).toMatchObject({
      id: 'woodland::local',
      grant: 'woodland',
      source: 'local-form-definitions',
      repoVersion: '1.2.3'
    })
    expect(overrides[0].file).toMatch(/woodland[/\\]grants-ui[/\\]woodland\.yaml$/)
  })

  it('pairs worktree and sibling overrides with versions from the worktree cache', () => {
    const buildRoot = join(tmp, 'worktrees', 'selected')
    const localDir = join(buildRoot, 'compose/config-broker/local-form-definitions/woodland/grants-ui')
    fs.mkdirSync(localDir, { recursive: true })
    fs.writeFileSync(join(localDir, 'woodland.yaml'), 'engine: V2\nname: Example\n')
    writeSiblingOverride('grasslands', 'grasslands')
    for (const directory of ['woodland@2.3.4', 'grasslands@3.4.5']) {
      fs.mkdirSync(join(buildRoot, 'compose/config-broker-local', directory, 'grants-ui'), { recursive: true })
    }
    fs.writeFileSync(
      join(buildRoot, 'compose/config-broker-local', REAL_STATE_FILE),
      JSON.stringify({ woodland: { baseVersion: '2.3.4', version: '2.3.6' } })
    )

    const { overrides, warnings } = discoverOverrides({ buildRoot, siblingReposDir })

    expect(warnings).toEqual([])
    expect(overrides).toMatchObject([
      { id: 'woodland::local', file: join(localDir, 'woodland.yaml'), repoVersion: '2.3.6' },
      { id: 'grasslands::grants-config-grasslands', repoVersion: '3.4.5' }
    ])
  })

  it('ignores the published local version when it came from an older upstream release', () => {
    writeOverride('woodland')
    writeRepoVersion('woodland', '1.2.3')
    writeRepoVersion('woodland', '1.2.4')
    fs.writeFileSync(
      join(configBrokerLocalDir, REAL_STATE_FILE),
      JSON.stringify({ woodland: { baseVersion: '1.2.3', version: '1.2.6' } })
    )

    expect(discover().overrides).toMatchObject([{ grant: 'woodland', repoVersion: '1.2.4' }])
  })

  it('warns and skips a grant present in overrides but not pulled', () => {
    writeOverride('grasslands')

    const { overrides, warnings } = discover()

    expect(overrides).toEqual([])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/grasslands/)
    expect(warnings[0]).toMatch(/not pulled/)
  })

  it('warns when a grant folder has no form-definition file', () => {
    fs.mkdirSync(join(formDefsDir, 'woodland', 'grants-ui'), { recursive: true })
    writeRepoVersion('woodland', '1.2.3')

    const { overrides, warnings } = discover()

    expect(overrides).toEqual([])
    expect(warnings[0]).toMatch(/No form-definition file/)
  })

  it('ignores the committed README and non-directory entries', () => {
    fs.writeFileSync(join(formDefsDir, 'README.md'), '# readme')
    writeOverride('woodland')
    writeRepoVersion('woodland', '2.0.0')

    const { overrides } = discover()

    expect(overrides.map((o) => o.grant)).toEqual(['woodland'])
  })

  it('returns nothing when the overrides folder is empty', () => {
    const { overrides, warnings } = discover()
    expect(overrides).toEqual([])
    expect(warnings).toEqual([])
  })

  it('discovers overrides from a sibling grants-config-* repo', () => {
    writeSiblingOverride('grasslands', 'grasslands')
    writeRepoVersion('grasslands', '0.4.0')

    const { overrides, warnings } = discover()

    expect(warnings).toEqual([])
    expect(overrides).toHaveLength(1)
    expect(overrides[0]).toMatchObject({
      id: 'grasslands::grants-config-grasslands',
      grant: 'grasslands',
      source: 'grants-config-grasslands',
      repoVersion: '0.4.0'
    })
    expect(overrides[0].file).toMatch(
      /grants-config-grasslands[/\\]configurations[/\\]grasslands[/\\]grants-ui[/\\]grasslands\.yaml$/
    )
  })

  it('picks the <grant>.yaml form definition over a co-located allowlist.yaml', () => {
    // Real config repos ship an allowlist.yaml beside the form def; it sorts
    // alphabetically before <grant>.yaml but is NOT a form definition.
    writeSiblingOverride('grasslands', 'grasslands', 'allowlist.yaml', 'dev:\n  allowAll: true\n')
    writeSiblingOverride('grasslands', 'grasslands')
    writeRepoVersion('grasslands', '0.4.0')

    const { overrides, warnings } = discover()

    expect(warnings).toEqual([])
    expect(overrides).toHaveLength(1)
    expect(overrides[0].id).toBe('grasslands::grants-config-grasslands')
    expect(overrides[0].file).toMatch(/grants-ui[/\\]grasslands\.yaml$/)
    expect(overrides[0].file).not.toMatch(/allowlist\.yaml$/)
  })

  it('ignores a sibling grants-ui folder that only holds an allowlist.yaml', () => {
    writeSiblingOverride('grasslands', 'grasslands', 'allowlist.yaml', 'dev:\n  allowAll: true\n')
    writeRepoVersion('grasslands', '0.4.0')

    const { overrides, warnings } = discover()

    expect(overrides).toEqual([])
    expect(warnings).toEqual([])
  })

  it('prefers <grant>.yaml over a co-located allowlist.yaml in the local folder', () => {
    const dir = join(formDefsDir, 'grasslands', 'grants-ui')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, 'allowlist.yaml'), 'dev:\n  allowAll: true\n')
    fs.writeFileSync(join(dir, 'grasslands.yaml'), 'engine: V2\nname: Example\n')
    writeRepoVersion('grasslands', '0.4.0')

    const { overrides } = discover()

    expect(overrides).toHaveLength(1)
    expect(overrides[0].file).toMatch(/grants-ui[/\\]grasslands\.yaml$/)
  })

  it('lists folder and sibling overrides for the same grant as distinct sources', () => {
    writeOverride('grasslands')
    writeSiblingOverride('grasslands', 'grasslands')
    writeRepoVersion('grasslands', '0.4.0')

    const { overrides } = discover()

    expect(overrides.map((o) => o.id)).toEqual(['grasslands::local', 'grasslands::grants-config-grasslands'])
  })

  it('ignores sibling repos with no grants-ui form definition', () => {
    // A sibling repo that only holds a non-grants-ui service (e.g. an allowlist).
    const dir = join(siblingReposDir, 'grants-config-land-grants', 'configurations', 'land-grants', 'actions')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, 'action.yaml'), 'x: 1\n')
    writeRepoVersion('land-grants', '1.0.0')

    const { overrides, warnings } = discover()

    expect(overrides).toEqual([])
    expect(warnings).toEqual([])
  })

  it('ignores sibling directories that are not named grants-config-*', () => {
    const dir = join(siblingReposDir, 'some-other-repo', 'configurations', 'woodland', 'grants-ui')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(join(dir, 'woodland.yaml'), 'engine: V2\n')
    writeRepoVersion('woodland', '1.2.3')

    const { overrides } = discover()

    expect(overrides).toEqual([])
  })
})

describe('parseSelectionEnv', () => {
  it('returns null when unset (act on every override)', () => {
    expect(parseSelectionEnv(undefined)).toBeNull()
  })

  it('splits a comma-separated list into trimmed ids', () => {
    expect(parseSelectionEnv('a::local, b::grants-config-b ,')).toEqual(['a::local', 'b::grants-config-b'])
  })

  it('returns an empty array for an empty string (nothing selected)', () => {
    expect(parseSelectionEnv('')).toEqual([])
  })
})

describe('filterOverridesBySelection', () => {
  const overrides = [
    { id: 'a::local', grant: 'a' },
    { id: 'b::grants-config-b', grant: 'b' }
  ]

  it('returns every override unchanged for a null selection', () => {
    expect(filterOverridesBySelection(overrides, null)).toEqual(overrides)
  })

  it('keeps only the overrides whose id is selected', () => {
    expect(filterOverridesBySelection(overrides, ['b::grants-config-b'])).toEqual([overrides[1]])
  })

  it('returns nothing for an empty selection', () => {
    expect(filterOverridesBySelection(overrides, [])).toEqual([])
  })
})

describe('dedupeByGrant', () => {
  it('keeps the first source per grant and warns about the rest', () => {
    const overrides = [
      { id: 'grasslands::local', grant: 'grasslands', source: 'local-form-definitions' },
      { id: 'grasslands::grants-config-grasslands', grant: 'grasslands', source: 'grants-config-grasslands' }
    ]

    const { overrides: deduped, warnings } = dedupeByGrant(overrides)

    expect(deduped.map((o) => o.id)).toEqual(['grasslands::local'])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatch(/Multiple overrides selected for grant "grasslands"/)
  })

  it('leaves distinct grants untouched', () => {
    const overrides = [
      { id: 'a::local', grant: 'a', source: 'local-form-definitions' },
      { id: 'b::grants-config-b', grant: 'b', source: 'grants-config-b' }
    ]

    const { overrides: deduped, warnings } = dedupeByGrant(overrides)

    expect(deduped).toEqual(overrides)
    expect(warnings).toEqual([])
  })
})

describe('applyLocalOverrideNameSuffix', () => {
  it('appends a ` (local override active)` suffix to the name', () => {
    const definition = { engine: 'V2', name: 'Woodland' }
    const result = applyLocalOverrideNameSuffix(definition)
    expect(result.name).toBe('Woodland (local override active)')
    // mutates in place and returns the same object
    expect(result).toBe(definition)
  })

  it('is idempotent and does not stack the suffix', () => {
    const definition = { name: 'Woodland' }
    applyLocalOverrideNameSuffix(definition)
    applyLocalOverrideNameSuffix(definition)
    expect(definition.name).toBe('Woodland (local override active)')
  })

  it('leaves the definition unchanged when there is no property `name`', () => {
    const definition = {}
    applyLocalOverrideNameSuffix(definition)
    expect(definition).toEqual({})
  })
})

const definitions = 'config__form_definitions'
const applications = 'state__grant_application_state'
const locks = 'state__grant_application_locks'
const submissions = 'state__grant_application_submissions'

function matches(doc, query) {
  return Object.entries(query).every(([field, expected]) => {
    if (field === '$or') {
      return expected.some((clause) => matches(doc, clause))
    }
    const actual = field.split('.').reduce((value, key) => value?.[key], doc)
    if (expected && typeof expected === 'object') {
      if ('$in' in expected) {
        return expected.$in.includes(actual)
      }
      if ('$ne' in expected) {
        return actual !== expected.$ne
      }
      if ('$regex' in expected) {
        return typeof actual === 'string' && new RegExp(expected.$regex).test(actual)
      }
      throw new Error(`Unsupported query for ${field}`)
    }
    return expected === null ? (actual ?? null) === null : actual === expected
  })
}

function memoryMongo(seed) {
  const collections = structuredClone(seed)
  let nextId = 0
  return {
    rows: (name) => collections[name] ?? [],
    run(script, sleep = () => {}) {
      const output = []
      runInNewContext(script, {
        db: {
          getCollection(name) {
            const rows = (collections[name] ??= [])
            return {
              find(query) {
                const found = rows.filter((row) => matches(row, query))
                return Object.assign(found, { toArray: () => found })
              },
              findOne: (query) => rows.find((row) => matches(row, query)),
              insertOne: (doc) => rows.push({ _id: `new-${++nextId}`, ...structuredClone(doc) }),
              updateOne(query, { $set }) {
                Object.assign(
                  rows.find((row) => matches(row, query)),
                  structuredClone($set)
                )
              },
              deleteOne(query) {
                const index = rows.findIndex((row) => matches(row, query))
                return { deletedCount: index < 0 ? 0 : rows.splice(index, 1).length }
              },
              deleteMany(query) {
                const kept = rows.filter((row) => !matches(row, query))
                const deletedCount = rows.length - kept.length
                rows.splice(0, rows.length, ...kept)
                return { deletedCount }
              }
            }
          }
        },
        print: (line) => output.push(line),
        sleep
      })
      return output
    }
  }
}

function formDoc(grantCode, version, definition = { name: grantCode }) {
  const [major, minor, patch] = version.split('.').map(Number)
  return {
    _id: `${grantCode}@${version}`,
    grantCode,
    version,
    major,
    minor,
    patch,
    status: 'active',
    definition,
    allowMultipleApplications: false,
    updatedAt: new Date(0)
  }
}

const localDefinition = (name) => applyLocalOverrideNameSuffix({ name, engine: 'V2' })

describe('buildEnableScript', () => {
  const overrides = [{ grant: 'woodland', repoVersion: '1.2.3' }]

  it.each([true, false, undefined, 'true'])('saves the persistence flag from metadata (%s)', (enabled) => {
    const base = { ...formDoc('woodland', '1.2.3'), allowMultipleApplications: enabled !== true }
    const metadata = enabled === undefined ? {} : { allowMultipleApplications: enabled }
    const definition = { ...localDefinition('Woodland'), metadata }
    const mongo = memoryMongo({ [definitions]: [base] })

    mongo.run(buildEnableScript(overrides, { definitionsByGrant: { woodland: definition } }))

    const [repo, override] = mongo.rows(definitions)
    expect(repo).toEqual(base)
    expect(override).toMatchObject({
      grantCode: 'woodland',
      version: '1.2.4',
      major: 1,
      minor: 2,
      patch: 4,
      definition,
      allowMultipleApplications: enabled === true
    })
    expect(override.updatedAt.getTime()).toBeGreaterThan(base.updatedAt.getTime())
  })

  it('publishes above an already occupied patch without overwriting its broker definition', () => {
    const base = formDoc('woodland', '1.2.3')
    const broker = formDoc('woodland', '1.2.4')
    const definition = localDefinition('Local Woodland')
    const mongo = memoryMongo({ [definitions]: [base, broker] })

    mongo.run(buildEnableScript(overrides, { definitionsByGrant: { woodland: definition } }))

    expect(mongo.rows(definitions)).toEqual([base, broker, expect.objectContaining({ version: '1.2.5', definition })])
  })

  it.each(['1.2.2', '2.0.0'])('waits for the selected repo version instead of using %s', (previousVersion) => {
    const previous = formDoc('woodland', previousVersion)
    const base = formDoc('woodland', '1.2.3')
    const mongo = memoryMongo({ [definitions]: [previous] })
    const definition = localDefinition('Woodland')
    const output = mongo.run(
      buildEnableScript(overrides, { definitionsByGrant: { woodland: definition }, waitMs: 5000, reconcile: true }),
      () => mongo.rows(definitions).push(base)
    )

    expect(output).toContain('RESULT:woodland:OK:1.2.4')
    expect(mongo.rows(definitions)).toEqual([previous, base, expect.objectContaining({ version: '1.2.4', definition })])
  })

  it('reapplies an unchanged override without changing its version or timestamp', () => {
    const definition = localDefinition('Woodland')
    const base = formDoc('woodland', '1.2.3')
    const existing = formDoc('woodland', '1.2.4', definition)
    const mongo = memoryMongo({ [definitions]: [base, existing] })
    const script = buildEnableScript(overrides, { definitionsByGrant: { woodland: definition } })

    expect(mongo.run(script)).toContain('RESULT:woodland:OK:1.2.4')
    expect(mongo.rows(definitions)).toEqual([base, existing])
  })
})

describe('reconciling a worktree selection', () => {
  function reconcile(mongo, definitionsByGrant = {}) {
    const overrides = Object.keys(definitionsByGrant).map((grant) => ({ grant, repoVersion: '1.2.3' }))
    return mongo.run(buildEnableScript(overrides, { definitionsByGrant, reconcile: true, waitMs: 0 }))
  }

  it('keeps saved data and exact definitions while switching overrides and cleaning up orphans', () => {
    const repo = formDoc('woodland', '1.2.3')
    const previousWoodland = formDoc('woodland', '1.2.4', localDefinition('Woodland on old worktree'))
    const meadowRepo = formDoc('meadow', '1.2.3')
    const unchanged = formDoc('meadow', '1.2.4', localDefinition('Meadow'))
    const orphan = formDoc('grassland', '1.2.4', localDefinition('Removed grassland override'))
    const grasslandRepo = formDoc('grassland', '1.2.3')
    const unreferenced = formDoc('empty', '1.2.4', localDefinition('Removed unused override'))
    const pending = formDoc('marsh', '1.2.4', localDefinition('Pending application override'))
    const marshRepo = formDoc('marsh', '1.2.3')
    const draft = {
      grantCode: 'woodland',
      grantVersion: '1.2.4',
      pinnedMajor: 1,
      state: { name: 'Draft answer' }
    }
    const lock = { grantCode: 'woodland', grantVersion: '1.2.4', ownerId: 'user' }
    const pendingLock = { grantCode: 'marsh', grantVersion: '1.2.4', ownerId: 'another-user' }
    const submitted = { grantCode: 'grassland', grantVersion: '1.2.4', referenceNumber: 'EX-001' }
    const mongo = memoryMongo({
      [definitions]: [
        repo,
        previousWoodland,
        meadowRepo,
        unchanged,
        orphan,
        grasslandRepo,
        unreferenced,
        pending,
        marshRepo
      ],
      [applications]: [draft],
      [locks]: [lock, pendingLock],
      [submissions]: [submitted]
    })
    const woodland = localDefinition('Woodland on new worktree')

    reconcile(mongo, { woodland, meadow: unchanged.definition })

    expect(mongo.rows(applications)).toEqual([draft])
    expect(mongo.rows(locks)).toEqual([lock, pendingLock])
    expect(mongo.rows(submissions)).toEqual([submitted])
    expect(mongo.rows(definitions)).toEqual([
      repo,
      { ...previousWoodland, status: 'draft' },
      meadowRepo,
      unchanged,
      { ...orphan, status: 'draft' },
      grasslandRepo,
      { ...pending, status: 'draft' },
      marshRepo,
      expect.objectContaining({ grantCode: 'woodland', version: '1.2.5', status: 'active', definition: woodland })
    ])
  })

  it('keeps a resumable definition for a pinned major even when no override is selected', () => {
    const olderOverride = formDoc('woodland', '1.2.4', localDefinition('Older override'))
    const latestOverride = formDoc('woodland', '1.2.5', localDefinition('Latest override in pinned major'))
    const activeRepo = formDoc('woodland', '2.0.0')
    const draft = { grantCode: 'woodland', grantVersion: '1.2.4', pinnedMajor: 1, state: { name: 'Draft answer' } }
    const mongo = memoryMongo({ [definitions]: [activeRepo, latestOverride, olderOverride], [applications]: [draft] })

    reconcile(mongo)

    expect(mongo.rows(definitions)).toEqual([activeRepo, latestOverride, { ...olderOverride, status: 'draft' }])
    expect(mongo.rows(applications)).toEqual([draft])
  })

  it('keeps the previous override active if a selected grant cannot be published', () => {
    const previous = formDoc('woodland', '1.2.4', localDefinition('Previous worktree'))
    const mongo = memoryMongo({ [definitions]: [previous] })

    reconcile(mongo, { grassland: localDefinition('Not yet ingested') })

    expect(mongo.rows(definitions)).toEqual([previous])
  })
})

describe('mongoExecArgs', () => {
  it('targets the compose file that defines the mongodb service', () => {
    // The stack no longer ships a default `compose.yml` (split into
    // `compose.infra.yml` + `compose.grants-ui.yml` in the floci migration), so
    // `docker compose exec` must be pointed at the file that defines `mongodb`
    // explicitly — otherwise it cannot resolve the service and enabling
    // overrides fails with "Cannot reach the mongodb service".
    const args = mongoExecArgs()
    expect(args.slice(0, 4)).toEqual(['compose', '-f', 'compose.infra.yml', 'exec'])
    expect(args).toContain('mongodb')
    expect(args).toContain('mongosh')
  })
})

describe('explicitly disabling overrides', () => {
  it('purges data for actual override versions, not broker definitions or other grants', () => {
    const broker = formDoc('woodland', '1.2.4')
    const override = formDoc('woodland', '1.2.5', localDefinition('Woodland'))
    const archived = { ...formDoc('woodland', '1.2.6', localDefinition('Archived Woodland')), status: 'draft' }
    const other = formDoc('grassland', '1.2.4', localDefinition('Grassland'))
    const ownedRecord = { grantCode: 'woodland', grantVersion: '1.2.4' }
    const unrelatedRecord = { grantCode: 'grassland', grantVersion: '1.2.4' }
    const saved = [
      ownedRecord,
      { grantCode: 'woodland', grantVersion: '1.2.5' },
      { grantCode: 'woodland', grantVersion: '1.2.6' },
      unrelatedRecord
    ]
    const mongo = memoryMongo({
      [definitions]: [broker, override, archived, other],
      [applications]: saved,
      [locks]: structuredClone(saved),
      [submissions]: structuredClone(saved)
    })

    mongo.run(buildDisableScript([{ grant: 'woodland' }], { sweepOrphans: false }))

    expect(mongo.rows(definitions)).toEqual([broker, other])
    for (const collection of [applications, locks, submissions]) {
      expect(mongo.rows(collection)).toEqual([ownedRecord, unrelatedRecord])
    }
  })

  it('purges orphan overrides and their data even when no source files remain', () => {
    const broker = formDoc('woodland', '1.2.3')
    const orphan = formDoc('woodland', '1.2.4', localDefinition('Removed override'))
    const draft = { grantCode: 'woodland', grantVersion: '1.2.4' }
    const mongo = memoryMongo({ [definitions]: [broker, orphan], [applications]: [draft] })

    mongo.run(buildDisableScript([]))

    expect(mongo.rows(definitions)).toEqual([broker])
    expect(mongo.rows(applications)).toEqual([])
  })
})
