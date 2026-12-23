#!/usr/bin/env node
/* eslint-disable no-console */

import { spawnSync } from 'node:child_process'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parse } from 'yaml'
import {
  compareVersions,
  discoverRealGrantSources,
  EXAMPLES_DIRECTORY,
  nextVersion,
  prepareExampleGrants,
  prepareRealGrants,
  REAL_STATE_FILE,
  ROOT
} from './prepare-example-grants.js'

const COMPOSE_ARGS = ['compose', '-f', 'compose.infra.yml', '-f', 'compose.grants-ui.yml']
const PUBLICATION_RECEIPTS = 'local__example_grant_publications'

function docker(args, input) {
  const result = spawnSync('docker', [...COMPOSE_ARGS, ...args], {
    cwd: ROOT,
    input,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30000
  })
  if (result.error || result.status !== 0) {
    throw new Error(result.error?.message ?? result.stderr ?? `Docker exited ${result.status}`)
  }
  return result.stdout
}

function mongo(script) {
  const output = docker([
    'exec',
    '-T',
    'mongodb',
    'mongosh',
    '--quiet',
    '--norc',
    'mongodb://localhost:27017/grants-ui-backend',
    '--eval',
    script
  ])
  const line = output.split('\n').find((line) => line.startsWith('EXAMPLES:'))
  if (!line) {
    throw new Error('No result returned from Mongo; are the local containers running?')
  }
  return JSON.parse(line.slice('EXAMPLES:'.length))
}

function aws(args, input) {
  return docker(['exec', '-T', 'floci', 'aws', '--endpoint-url=http://localhost:4566', ...args], input)
}

export function publicationStateScript(grants, realGrants = []) {
  return `
const grants = ${JSON.stringify(grants)};
const realGrants = ${JSON.stringify(realGrants)};
const activeBrokerVersions = {};
const seen = new Set();
const versions = {};
const broker = db.getSiblingDB('grants-config-broker').getCollection('config-versions');
for (const doc of broker.find({ grant: { $in: grants } }).sort({ lastUpdated: -1 })) {
  (versions[doc.grant] ??= []).push(doc.version);
  const key = doc.grant + '@' + doc.version;
  if (realGrants.includes(doc.grant) && !seen.has(key) && doc.status === 'active' && !doc.archived) {
    (activeBrokerVersions[doc.grant] ??= []).push(doc.version);
  }
  seen.add(key);
}
// Local form-definition overrides can occupy patch versions unknown to the broker.
for (const doc of db.getCollection('config__form_definitions').find({ grantCode: { $in: grants } })) {
  (versions[doc.grantCode] ??= []).push([doc.major, doc.minor, doc.patch].join('.'));
}
const publicationReceipts = {};
for (const { _id, version, digest } of db.getCollection('${PUBLICATION_RECEIPTS}').find({ _id: { $in: grants } })) {
  publicationReceipts[_id] = { version, digest };
}
print('EXAMPLES:' + JSON.stringify({ publishedVersions: versions, publicationReceipts, activeBrokerVersions }));
`
}

export function resetApplicationsScript(grants) {
  return `
const grants = ${JSON.stringify(grants)};
const removed = {};
for (const collection of ['state__grant_application_state', 'state__grant_application_stages', 'state__grant_application_locks', 'state__grant_application_submissions', 'grant_application_submissions', 'submissions']) {
  removed[collection] = db.getCollection(collection).deleteMany({ grantCode: { $in: grants } }).deletedCount;
}
print('EXAMPLES:' + JSON.stringify(removed));
`
}

export function readinessScript(bundles) {
  return `
const entries = ${JSON.stringify(bundles.map(({ grant, version, digest, allowlist }) => ({ grant, version, digest, allowlist })))};
const ready = entries.every(({ grant, version, allowlist }) => {
  const [major, minor, patch] = version.split('.').map(Number);
  if (!db.getCollection('config__form_definitions').findOne({ grantCode: grant, major, minor, patch, status: 'active' })) {
    return false;
  }
  if (!allowlist) {
    return true;
  }
  const rows = db.getCollection('config__allowlist_entries').find({ grantCode: grant }).toArray();
  if (allowlist.allowAll) {
    return rows.length === 1 && rows[0].type === 'allowAll' && rows[0].value === 'true';
  }
  const sbis = new Set(allowlist.sbis);
  return rows.length === sbis.size && rows.every(({ type, value }) => type === 'sbi' && sbis.has(value));
});
if (ready && entries.length) {
  db.getCollection('${PUBLICATION_RECEIPTS}').bulkWrite(entries.map(({ grant, version, digest }) => ({
    replaceOne: { filter: { _id: grant }, replacement: { _id: grant, version, digest }, upsert: true }
  })));
}
print('EXAMPLES:' + JSON.stringify(ready));
`
}

function expectedAllowlist(files) {
  const allowlist = files.find(({ relative }) => relative === join('grants-ui', 'allowlist.yaml'))
  const local = parse(allowlist.content.toString('utf8'))?.local
  if (local?.allowAll === true) {
    return { allowAll: true }
  }
  // The backend intentionally preserves entries when the local block is empty or absent.
  if (Array.isArray(local?.sbis) && local.sbis.length) {
    return { sbis: [...new Set(local.sbis.map(String))] }
  }
}

function selectRealRelease({ grant, baseVersion, files, digest }, publicationState) {
  const activeVersion = publicationState.activeBrokerVersions[grant]?.sort(compareVersions).at(-1)
  const receipt = publicationState.publicationReceipts[grant]
  const unchanged =
    receipt?.digest === digest && receipt.version === activeVersion && compareVersions(activeVersion, baseVersion) >= 0
  const occupied = (publicationState.publishedVersions[grant] ?? []).filter((version) =>
    /^\d+\.\d+\.\d+$/.test(version)
  )
  const version = unchanged ? activeVersion : nextVersion(occupied, baseVersion)
  return { version, publish: !unchanged, allowlist: expectedAllowlist(files) }
}

function publishBundle({ grant, version, files }) {
  console.log(`Publishing ${grant}@${version}…`)
  const manifest = []
  for (const { relative, content } of files) {
    const key = `${grant}/${version}/${relative.replaceAll('\\', '/')}`
    aws(['s3', 'cp', '-', `s3://configs-bucket/${key}`, '--only-show-errors'], content)
    manifest.push(key)
  }
  aws([
    'sqs',
    'send-message',
    '--queue-url',
    'http://localhost:4566/000000000000/gfr__sqs___config_input',
    '--message-body',
    JSON.stringify({ grant, version, status: 'active', files: manifest, user: 'local-development' })
  ])
}

/** Publish through the broker input queue, preserving its normal notifications to backend and GAS. */
export async function refreshExampleGrants({
  dryRun = false,
  resetApplications = false,
  includeRealGrants = false
} = {}) {
  if (dryRun) {
    console.log(
      `Would prepare and publish checked-in example grants${includeRealGrants ? ' and changed real grant configs' : ''}${resetApplications ? ' and reset example applications' : ''}`
    )
    return
  }
  const root = resolve(ROOT, process.env.GRANTS_UI_BUILD_ROOT || '.')
  const examples = (await readdir(join(root, EXAMPLES_DIRECTORY), { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
  const sources = includeRealGrants ? await discoverRealGrantSources(root, examples) : []
  const realGrants = sources.map(({ grant }) => grant)
  const grantNames = [...examples, ...realGrants]
  const publicationState = mongo(publicationStateScript(grantNames, realGrants))
  const { publishedVersions, publicationReceipts } = publicationState
  const bundles = await prepareExampleGrants({ root, publishedVersions, publicationReceipts })
  const realBundles = (await prepareRealGrants({ root, sources })).map((bundle) => ({
    ...bundle,
    ...selectRealRelease(bundle, publicationState)
  }))
  for (const bundle of bundles) {
    const files = []
    for (const relative of bundle.files) {
      files.push({ relative, content: await readFile(join(bundle.directory, relative)) })
    }
    publishBundle({ ...bundle, files })
  }
  for (const bundle of realBundles.filter(({ publish }) => publish)) {
    publishBundle(bundle)
  }
  const deadline = Date.now() + 60000
  const ready = readinessScript([...bundles, ...realBundles])
  while (!mongo(ready)) {
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for local grant configs to be ingested; check broker/backend logs')
    }
    await setTimeout(500)
  }
  if (realBundles.length) {
    const versions = Object.fromEntries(
      realBundles.map(({ grant, baseVersion, version }) => [grant, { baseVersion, version }])
    )
    await writeFile(
      join(root, 'compose/config-broker-local', REAL_STATE_FILE),
      JSON.stringify(versions, null, 2) + '\n'
    )
  }
  if (resetApplications) {
    console.log('Reset example application state, locks and submissions:', mongo(resetApplicationsScript(examples)))
  }
  console.log('Example grants refreshed. Reload the browser to use the updated definitions.')
  if (includeRealGrants) {
    console.log('Real grant configs refreshed. Existing real grant applications were kept.')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await refreshExampleGrants({
      dryRun: process.argv.includes('--dry-run'),
      resetApplications: process.argv.includes('--reset-applications'),
      includeRealGrants: process.argv.includes('--include-real-grants')
    })
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
