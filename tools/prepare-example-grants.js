#!/usr/bin/env node
/* eslint-disable no-console */

import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
export const EXAMPLES_DIRECTORY = 'compose/config-broker/example-grants'
const STATE_FILE = '.example-grants.json'
export const REAL_STATE_FILE = '.real-grants.json'
const VERSIONED_GRANT = /^([a-z0-9-]+)@(\d+\.\d+\.\d+)$/
const SERVICE_ALLOWLIST = /^[^/\\]+[/\\]allowlist\.yaml$/
// Initial technical version from the imported main branch. Developers never
// bump this: changed bundles receive a local patch version automatically.
const INITIAL_VERSION = '3.27.1'

export function compareVersions(a, b) {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

export function nextVersion(versions, minimum = INITIAL_VERSION) {
  const latest = [minimum, ...versions].sort(compareVersions).at(-1)
  const [major, minor, patch] = latest.split('.').map(Number)
  return `${major}.${minor}.${patch + 1}`
}

async function readDirectory(directory) {
  try {
    return await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return []
  }
}

async function readOptionalFile(path) {
  try {
    return await readFile(path)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
    }
  }
}

async function readState(directory) {
  const content = await readOptionalFile(join(directory, STATE_FILE))
  return content ? JSON.parse(content.toString('utf8')) : {}
}

async function filesIn(directory, prefix = '') {
  const files = []
  for (const entry of await readdir(join(directory, prefix), { withFileTypes: true })) {
    const relative = join(prefix, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await filesIn(directory, relative)))
    } else if (entry.isFile()) {
      files.push(relative)
    } else {
      throw new Error(`Grant configs must contain regular files: ${relative}`)
    }
  }
  return files.sort()
}

function digestFiles(files) {
  const hash = createHash('sha256')
  for (const { relative, content } of files) {
    hash.update(relative).update('\0').update(content).update('\0')
  }
  return hash.digest('hex')
}

async function writeBundle(directory, files) {
  for (const { relative, content } of files) {
    await mkdir(join(directory, relative, '..'), { recursive: true })
    await writeFile(join(directory, relative), content)
  }
}

export async function discoverRealGrantSources(root, examples) {
  const cache = join(root, 'compose/config-broker-local')
  const sources = new Map()
  for (const entry of await readDirectory(cache)) {
    const match = entry.isDirectory() && VERSIONED_GRANT.exec(entry.name)
    if (!match) {
      continue
    }
    const [, grant, version] = match
    if (examples.includes(grant)) {
      continue
    }
    const directory = join(cache, entry.name)
    const serviceFiles = (await readDirectory(join(directory, 'grants-ui'))).map((file) => file.name)
    if (!serviceFiles.includes(`${grant}.yaml`) || !serviceFiles.includes('allowlist.yaml')) {
      continue
    }
    const current = sources.get(grant)
    if (!current || compareVersions(version, current.baseVersion) > 0) {
      sources.set(grant, { grant, baseVersion: version, directory })
    }
  }
  return [...sources.values()]
}

export async function prepareRealGrants({ root, sources }) {
  const cache = join(root, 'compose/config-broker-local')
  const bundles = []
  for (const { grant, baseVersion, directory } of sources) {
    const override = await readOptionalFile(join(root, 'compose/config-broker/local-allowlists', `${grant}.yaml`))
    const originals = join(cache, '.upstream-allowlists', `${grant}@${baseVersion}`)
    const files = []
    for (const relative of await filesIn(directory)) {
      const effective = SERVICE_ALLOWLIST.test(relative)
        ? (override ?? (await readOptionalFile(join(originals, relative))))
        : undefined
      files.push({ relative, content: effective ?? (await readFile(join(directory, relative))) })
    }
    bundles.push({ grant, baseVersion, files, digest: digestFiles(files) })
  }
  return bundles
}

export async function prepareAcceptanceSchemas(root = ROOT) {
  const directory = join(root, 'acceptance/schemas')
  await mkdir(directory, { recursive: true })
  const gas = JSON.parse(await readFile(join(root, EXAMPLES_DIRECTORY, 'example-grant-with-auth/gas/gas.json'), 'utf8'))
  const schema = gas.phases?.find((phase) => phase.code === 'PRE_AWARD')?.questions
  if (!schema?.$schema) {
    throw new Error('Example grant GAS config must contain the PRE_AWARD questions schema')
  }
  await writeFile(
    join(directory, 'example-grant-with-auth-submission.schema.json'),
    JSON.stringify(schema, null, 2) + '\n'
  )
}

/** Prepare complete bundles, including effective local allowlists, without npm dependencies. */
export async function prepareExampleGrants({
  root = ROOT,
  target = join(root, 'compose/config-broker-local'),
  publishedVersions = {},
  publicationReceipts = {}
} = {}) {
  const cache = join(root, 'compose/config-broker-local')
  if (resolve(target) !== resolve(cache) && !resolve(target).startsWith(`${resolve(cache)}.staging.`)) {
    throw new Error('Example config target must be config-broker-local or its staging directory')
  }
  const previous = await readState(cache)
  const cachedEntries = (await readDirectory(cache)).map((entry) => entry.name)
  const source = join(root, EXAMPLES_DIRECTORY)
  const grants = (await readdir(source, { withFileTypes: true })).filter((entry) => entry.isDirectory())
  const state = {}
  const bundles = []
  await mkdir(target, { recursive: true })

  // Retire only bundles this tool generated. Other versions may belong to an
  // external config repo, so leave those (and all application data) untouched.
  const currentGrants = new Set(grants.map((entry) => entry.name))
  const managed = resolve(target) === resolve(cache) ? previous : await readState(target)
  for (const [grant, record] of Object.entries(managed)) {
    if (!currentGrants.has(grant) && /^[a-z0-9-]+$/.test(grant) && /^\d+\.\d+\.\d+$/.test(record.version)) {
      await rm(join(target, `${grant}@${record.version}`), { recursive: true, force: true })
    }
  }

  for (const { name: grant } of grants) {
    if (!/^[a-z0-9-]+$/.test(grant)) {
      throw new Error(`Invalid example grant directory: ${grant}`)
    }
    const files = []
    for (const relative of await filesIn(join(source, grant))) {
      let content = await readFile(join(source, grant, relative))
      if (relative === join('grants-ui', 'allowlist.yaml')) {
        const allowlist = join(root, 'compose/config-broker/local-allowlists', `${grant}.yaml`)
        content = await readFile(allowlist).catch((error) => {
          if (error.code !== 'ENOENT') {
            throw error
          }
          return content
        })
      }
      files.push({ relative, content })
    }
    const digest = digestFiles(files)
    const receipt = publicationReceipts[grant]
    const occupied = [...(publishedVersions[grant] ?? []), ...(receipt ? [receipt.version] : [])]
    const versions = [
      ...cachedEntries.filter((entry) => entry.startsWith(`${grant}@`)).map((entry) => entry.split('@')[1]),
      ...occupied
    ].filter((version) => /^\d+\.\d+\.\d+$/.test(version))
    const latest = versions.sort(compareVersions).at(-1)
    const old = previous[grant]
    const canReuseCached =
      old?.digest === digest &&
      !occupied.includes(old.version) &&
      (!latest || compareVersions(old.version, latest) >= 0)
    const canReusePublished = receipt?.digest === digest && receipt.version === latest
    const reusable = canReuseCached ? old.version : canReusePublished ? latest : undefined
    const version = reusable ?? (latest ? nextVersion([latest]) : INITIAL_VERSION)
    const directory = join(target, `${grant}@${version}`)
    // Remove only this example's generated folders, retaining the mount root.
    for (const entry of await readdir(target)) {
      if (entry.startsWith(`${grant}@`) && /^\d+\.\d+\.\d+$/.test(entry.split('@')[1])) {
        await rm(join(target, entry), { recursive: true, force: true })
      }
    }
    await writeBundle(directory, files)
    state[grant] = { version, digest }
    bundles.push({ grant, version, digest, directory, files: files.map((file) => file.relative) })
  }
  await writeFile(join(target, STATE_FILE), JSON.stringify(state, null, 2) + '\n')
  await writeReleaseFile(target)
  await prepareAcceptanceSchemas(root)
  return bundles
}

async function writeReleaseFile(directory) {
  const versions = new Map()
  for (const entry of await readdir(directory)) {
    const match = VERSIONED_GRANT.exec(entry)
    if (match && (!versions.has(match[1]) || compareVersions(match[2], versions.get(match[1])) > 0)) {
      versions.set(match[1], match[2])
    }
  }
  const releases = [...versions].sort(([a], [b]) => a.localeCompare(b))
  const body = releases.map(
    ([grant, version]) =>
      `  - name: ${grant}\n    version: ${version}\n    notes: Local development\n    environments:\n      - name: local\n        status: active\n`
  )
  await writeFile(join(directory, 'release.yml'), 'releases:\n' + body.join(''))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--schemas') {
    await prepareAcceptanceSchemas()
  } else {
    const bundles = await prepareExampleGrants({ target: process.argv[2] ? resolve(process.argv[2]) : undefined })
    for (const { grant, version } of bundles) {
      console.log(`Prepared ${grant}@${version} from checked-in example configs`)
    }
  }
}
