#!/usr/bin/env node
/* eslint-disable no-console */

/**
 * Apply or remove local form-definition overrides against the running
 * grants-ui-backend Mongo database.
 *
 * Usage:
 *   node tools/apply-local-form-defs.mjs <enable|disable|reconcile>
 *
 * enable    - publish the selected overrides as active patch versions.
 * disable   - remove overrides and purge dependent applications, locks and submissions.
 * reconcile - publish the selected overrides and retire stale ones without deleting
 *             or changing applications, locks or submissions.
 *
 * Mongo is reached through the already-running `mongodb` compose service via a
 * SINGLE `docker compose exec -T mongodb mongosh` invocation (mongosh ships in
 * the mongo image), so no new runtime dependency is required. All grants — and,
 * for enable, all waiting/retrying — are handled inside that one mongosh process
 * (server-side polling), instead of re-spawning docker for every grant/attempt.
 * This is both far faster and more reliable than one exec per grant per retry.
 */

import * as fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import semver from 'semver'
import { parse as parseYaml } from 'yaml'
import { REAL_STATE_FILE } from './prepare-example-grants.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')

// Directory scanned for sibling config-repo checkouts (e.g. grants-config-grasslands).
// Defaults to the folder grants-ui itself lives in, so a checkout placed next to
// grants-ui is picked up automatically. Overridable for tests / bespoke layouts.
const SIBLING_REPOS_DIR = process.env.GRANTS_UI_SIBLING_CONFIG_DIR || resolve(ROOT, '..')
// Only directories named `grants-config-*` are treated as candidate config repos.
const SIBLING_REPO_PREFIX = 'grants-config-'
// Source key / label used for the in-repo local-form-definitions folder overrides.
const LOCAL_SOURCE = 'local-form-definitions'
// YAML files that live alongside a grant's grants-ui form definition but are NOT
// form definitions themselves and must never be published as one. `allowlist.yaml`
// (access control) sorts alphabetically before `<grant>.yaml`, so a naive
// first-YAML pick would wrongly publish it as the form def — its top-level
// `dev/test/perf-test/ext-test/prod` keys then fail form-definition schema
// validation in grants-ui.
const NON_FORM_DEF_YAML = new Set(['allowlist.yaml', 'allowlist.yml'])
// Comma-separated override ids. Unset selects all discovered overrides.
const SELECTION_ENV = 'GRANTS_UI_FORMDEF_SELECTION'

// Compose service that runs Mongo, and the physical database the backend uses.
const MONGO_SERVICE = process.env.GRANTS_UI_MONGO_SERVICE || 'mongodb'
const MONGO_DB = process.env.GRANTS_UI_BACKEND_DB || 'grants-ui-backend'

// Compose file that defines the `mongodb` service. The stack no longer ships a
// single default `compose.yml` (it was split into `compose.infra.yml` +
// `compose.grants-ui.yml` when localstack was migrated to floci), so a bare
// `docker compose exec` finds no configuration and cannot resolve the service.
// The `mongodb` service lives in `compose.infra.yml`, so target it explicitly.
const MONGO_COMPOSE_FILE = process.env.GRANTS_UI_MONGO_COMPOSE_FILE || 'compose.infra.yml'

// Backend collections. Form definitions live in the mongoConfig logical DB;
// application state/locks/submissions share the same physical database.
const FORM_DEFS_COLLECTION = 'config__form_definitions'
const STATE_COLLECTION = 'state__grant_application_state'
const LOCKS_COLLECTION = 'state__grant_application_locks'
// Submissions collection name has varied; try the known candidates on purge.
const SUBMISSION_COLLECTIONS = ['submissions', 'state__grant_application_submissions', 'grant_application_submissions']

// How long enable polls (server-side, inside a single mongosh process) for the
// repo definition to be ingested after a fresh `up` — the base document must
// exist before it can be cloned. When the stack is already healthy the very
// first poll succeeds, so this only costs time on a cold start.
const ENABLE_WAIT_MS = Number(process.env.GRANTS_UI_FORMDEF_WAIT_MS || 30000)
const ENABLE_POLL_MS = Number(process.env.GRANTS_UI_FORMDEF_POLL_MS || 500)

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit testing)
// ---------------------------------------------------------------------------

/**
 * Resolve the highest repo version pulled for a grant from the
 * `config-broker-local/<grant>@<version>` folder names.
 * @param {string} configBrokerLocalDir
 * @param {string} grant
 * @returns {string | null}
 */
export function findRepoVersion(configBrokerLocalDir, grant) {
  let entries
  try {
    entries = fs.readdirSync(configBrokerLocalDir, { withFileTypes: true })
  } catch {
    return null
  }
  const prefix = `${grant}@`
  const versions = entries
    .filter((e) => e.isDirectory() && e.name.startsWith(prefix))
    .map((e) => e.name.slice(prefix.length))
    .filter((v) => semver.valid(v))
  if (!versions.length) {
    return null
  }
  versions.sort(semver.compare)
  return versions[versions.length - 1]
}

/**
 * Find the first YAML file in a directory (optionally recursing).
 * @param {string} dir
 * @param {boolean} [recursive]
 * @returns {string | null}
 */
function firstYamlFile(dir, recursive = false) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
      return join(dir, entry.name)
    }
  }
  if (recursive) {
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const found = firstYamlFile(join(dir, entry.name), true)
        if (found) {
          return found
        }
      }
    }
  }
  return null
}

/**
 * Pick the form-definition YAML for a grant from a grants-ui service folder.
 * Prefers the conventional `<grant>.yaml`, otherwise falls back to the first
 * YAML that is not a known non-form-def file (e.g. `allowlist.yaml`). Returns
 * null when the folder has no usable form-definition YAML.
 * @param {string} dir - the grants-ui service folder to scan
 * @param {string} grant - grant code, used to prefer `<grant>.yaml`
 * @returns {string | null}
 */
function pickFormDefYaml(dir, grant) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  const yamls = entries
    .filter((e) => e.isFile() && /\.ya?ml$/i.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b))
  // Prefer the conventional <grant>.yaml form definition.
  const named = yamls.find((n) => n === `${grant}.yaml` || n === `${grant}.yml`)
  if (named) {
    return join(dir, named)
  }
  // Otherwise the first YAML that is not a known non-form-def file (allowlist etc.).
  const candidate = yamls.find((n) => !NON_FORM_DEF_YAML.has(n.toLowerCase()))
  return candidate ? join(dir, candidate) : null
}

/**
 * Locate the override definition file for a grant, preferring the grants-ui
 * service folder and falling back to any YAML under the grant folder.
 * @param {string} grantDir
 * @param {string} grant
 * @returns {string | null}
 */
function findOverrideFile(grantDir, grant) {
  const preferred = pickFormDefYaml(join(grantDir, 'grants-ui'), grant)
  if (preferred) {
    return preferred
  }
  return firstYamlFile(grantDir, true)
}

/**
 * @typedef {object} OverrideEntry
 * @property {string} id - Stable identifier `<grant>::<sourceKey>` (selection key)
 * @property {string} grant - Grant code / folder name
 * @property {string} source - Human-readable source (folder name or sibling repo dir name)
 * @property {string} file - Absolute path to the override YAML file
 * @property {string} repoVersion - Published base version for the pulled repository definition
 */

/**
 * Build an override entry for a grant, resolving its pulled repo version.
 * Returns null when no repository definition has been pulled for the grant.
 * @param {string} grant
 * @param {string} file
 * @param {string} source
 * @param {string} sourceKey
 * @param {string} configBrokerLocalDir
 * @param {string[]} warnings
 * @returns {OverrideEntry | null}
 */
function makeOverrideEntry(grant, file, source, sourceKey, configBrokerLocalDir, warnings) {
  const repoVersion = findRepoVersion(configBrokerLocalDir, grant)
  if (!repoVersion) {
    warnings.push(`Grant "${grant}" (${source}) has an override but was not pulled into config-broker-local — skipping`)
    return null
  }
  return { id: `${grant}::${sourceKey}`, grant, source, file, repoVersion }
}

/**
 * Discover overrides in the in-repo local-form-definitions folder.
 * @param {string} formDefsDir
 * @param {string} configBrokerLocalDir
 * @param {string[]} warnings
 * @returns {OverrideEntry[]}
 */
function discoverFolderOverrides(formDefsDir, configBrokerLocalDir, warnings) {
  /** @type {OverrideEntry[]} */
  const overrides = []
  let grantEntries
  try {
    grantEntries = fs.readdirSync(formDefsDir, { withFileTypes: true })
  } catch {
    return overrides
  }

  grantEntries.sort((a, b) => a.name.localeCompare(b.name))

  for (const entry of grantEntries) {
    if (!entry.isDirectory()) {
      continue
    }
    const grant = entry.name
    const file = findOverrideFile(join(formDefsDir, grant), grant)
    if (!file) {
      warnings.push(`No form-definition file found under ${grant}/ (expected e.g. ${grant}/grants-ui/${grant}.yaml)`)
      continue
    }
    const entryObj = makeOverrideEntry(grant, file, LOCAL_SOURCE, 'local', configBrokerLocalDir, warnings)
    if (entryObj) {
      overrides.push(entryObj)
    }
  }

  return overrides
}

/**
 * Discover overrides in sibling config-repo checkouts (`grants-config-*`) placed
 * next to grants-ui, mirroring the config-repo layout
 * `configurations/<grant>/grants-ui/<file>.yaml`. This lets a developer edit
 * "the real form definition" in its own repo (with diffs, history, etc.) and
 * pull it straight into grants-ui without copying it into the local folder.
 *
 * Sibling repos also hold non-grants-ui services (e.g. allowlists, land-grants
 * actions); those are silently ignored — only grants that expose a grants-ui
 * form definition become selectable overrides.
 * @param {string} siblingReposDir
 * @param {string} configBrokerLocalDir
 * @param {string[]} warnings
 * @returns {OverrideEntry[]}
 */
function discoverSiblingOverrides(siblingReposDir, configBrokerLocalDir, warnings) {
  /** @type {OverrideEntry[]} */
  const overrides = []
  let repoEntries
  try {
    repoEntries = fs.readdirSync(siblingReposDir, { withFileTypes: true })
  } catch {
    return overrides
  }

  repoEntries.sort((a, b) => a.name.localeCompare(b.name))

  for (const repo of repoEntries) {
    if (
      !repo.isDirectory() ||
      !repo.name.startsWith(SIBLING_REPO_PREFIX) ||
      repo.name === 'grants-config-example-grants'
    ) {
      continue
    }
    const configurationsDir = join(siblingReposDir, repo.name, 'configurations')
    let grantEntries
    try {
      grantEntries = fs.readdirSync(configurationsDir, { withFileTypes: true })
    } catch {
      continue
    }
    grantEntries.sort((a, b) => a.name.localeCompare(b.name))

    for (const grantEntry of grantEntries) {
      if (!grantEntry.isDirectory()) {
        continue
      }
      const grant = grantEntry.name
      const file = pickFormDefYaml(join(configurationsDir, grant, 'grants-ui'), grant)
      if (!file) {
        // Sibling repos legitimately contain non-grants-ui services, or a
        // grants-ui folder that only holds non-form-def YAML (e.g. an
        // allowlist) — skip quietly.
        continue
      }
      const entryObj = makeOverrideEntry(grant, file, repo.name, repo.name, configBrokerLocalDir, warnings)
      if (entryObj) {
        overrides.push(entryObj)
      }
    }
  }

  return overrides
}

function readRealGrantPublications(configBrokerLocalDir) {
  try {
    return JSON.parse(fs.readFileSync(join(configBrokerLocalDir, REAL_STATE_FILE), 'utf8'))
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw err
    }
  }
}

/**
 * Discover all available overrides, pairing each with its repo version. Overrides
 * come from two sources: the in-repo `local-form-definitions` folder and any
 * sibling `grants-config-*` repo checkouts placed next to grants-ui.
 * @param {{ buildRoot?: string, formDefsDir?: string, configBrokerLocalDir?: string, siblingReposDir?: string }} [opts]
 * @returns {{ overrides: OverrideEntry[], warnings: string[] }}
 */
export function discoverOverrides({
  buildRoot = ROOT,
  formDefsDir = resolve(buildRoot, 'compose/config-broker/local-form-definitions'),
  configBrokerLocalDir = resolve(buildRoot, 'compose/config-broker-local'),
  siblingReposDir = SIBLING_REPOS_DIR
} = {}) {
  /** @type {string[]} */
  const warnings = []
  const overrides = [
    ...discoverFolderOverrides(formDefsDir, configBrokerLocalDir, warnings),
    ...discoverSiblingOverrides(siblingReposDir, configBrokerLocalDir, warnings)
  ]
  const publications = overrides.length ? readRealGrantPublications(configBrokerLocalDir) : undefined
  for (const override of overrides) {
    const publication = publications?.[override.grant]
    if (publication?.baseVersion === override.repoVersion && semver.valid(publication.version)) {
      override.repoVersion = publication.version
    }
  }
  return { overrides, warnings }
}

/**
 * Parse the selection env var into an array of override ids, or null when unset
 * (null = act on every discovered override — the legacy behaviour).
 * @param {string | undefined} value
 * @returns {string[] | null}
 */
export function parseSelectionEnv(value) {
  if (value == null) {
    return null
  }
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * Restrict overrides to a selection of ids. A null selection returns every
 * override unchanged.
 * @template {{ id: string }} T
 * @param {T[]} overrides
 * @param {string[] | null} selection
 * @returns {T[]}
 */
export function filterOverridesBySelection(overrides, selection) {
  if (!selection) {
    return overrides
  }
  const set = new Set(selection)
  return overrides.filter((o) => set.has(o.id))
}

/**
 * Collapse overrides so at most one source is active per grant — two sources for
 * the same grant would resolve to the same bumped version document, so the second
 * is ignored with a warning. The first occurrence (folder overrides are
 * discovered before sibling repos) wins deterministically.
 * @template {{ grant: string, source: string }} T
 * @param {T[]} overrides
 * @returns {{ overrides: T[], warnings: string[] }}
 */
export function dedupeByGrant(overrides) {
  /** @type {Map<string, T>} */
  const byGrant = new Map()
  /** @type {string[]} */
  const warnings = []
  for (const o of overrides) {
    const existing = byGrant.get(o.grant)
    if (existing) {
      warnings.push(
        `Multiple overrides selected for grant "${o.grant}" — using ${existing.source}, ignoring ${o.source}`
      )
      continue
    }
    byGrant.set(o.grant, o)
  }
  return { overrides: [...byGrant.values()], warnings }
}

/**
 * Identifies locally published versions independently of their source files,
 * which may be absent when another worktree is selected.
 * @type {string}
 */
export const LOCAL_OVERRIDE_NAME_SUFFIX = ' (local override active)'

const LOCAL_OVERRIDE_FILTER = {
  'definition.name': { $regex: `${LOCAL_OVERRIDE_NAME_SUFFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$` }
}

/**
 * Append the ` (local override active)` suffix to the form definition's
 * `name`, so a locally-overridden definition is obviously distinguishable from
 * the real repo version wherever the name is surfaced (frontend, backend docs).
 * Idempotent: re-applying does not stack the suffix. The definition is mutated
 * in place and returned for convenience.
 * @template {{ name?: string }} T
 * @param {T} definition
 * @returns {T}
 */
export function applyLocalOverrideNameSuffix(definition) {
  const suffix = LOCAL_OVERRIDE_NAME_SUFFIX
  if (typeof definition.name === 'string' && !definition.name.endsWith(suffix)) {
    definition.name = `${definition.name}${suffix}`
  }
  return definition
}

// ---------------------------------------------------------------------------
// mongosh script builders (exported for unit testing)
// ---------------------------------------------------------------------------

/**
 * Apply overrides after the backend has ingested the repository definitions.
 * Reconciliation also retires stale overrides once every selection is applied.
 * @param {Array<Pick<OverrideEntry, 'grant' | 'repoVersion'>>} overrides
 * @param {{ definitionsByGrant: Record<string, object>, waitMs?: number, pollMs?: number, reconcile?: boolean }} opts
 * @returns {string}
 */
export function buildEnableScript(
  overrides,
  { definitionsByGrant, waitMs = ENABLE_WAIT_MS, pollMs = ENABLE_POLL_MS, reconcile = false }
) {
  const entries = overrides.map(({ grant, repoVersion }) => {
    const { major, minor, patch } = new semver.SemVer(repoVersion)
    return { grant, repoVersion: `${major}.${minor}.${patch}`, repoMajor: major, definition: definitionsByGrant[grant] }
  })

  const config = {
    collection: FORM_DEFS_COLLECTION,
    waitMs,
    pollMs,
    entries,
    marker: LOCAL_OVERRIDE_NAME_SUFFIX,
    localOverrides: LOCAL_OVERRIDE_FILTER,
    state: STATE_COLLECTION,
    dependents: [STATE_COLLECTION, LOCKS_COLLECTION, ...SUBMISSION_COLLECTIONS]
  }

  return `
const CONFIG = ${JSON.stringify(config)};
const coll = db.getCollection(CONFIG.collection);
const version = (doc) => [doc.major, doc.minor, doc.patch].join('.');
const compareVersions = (a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch;
const isOverride = (doc) =>
  typeof doc.definition?.name === 'string' && doc.definition.name.endsWith(CONFIG.marker);

function apply(e) {
  const versions = coll.find({ grantCode: e.grant, major: e.repoMajor }).toArray();
  const base = versions.find((d) => d.status === 'active' && version(d) === e.repoVersion && !isOverride(d));
  if (!base) { return null; }

  const newest = versions.reduce((latest, candidate) => compareVersions(candidate, latest) > 0 ? candidate : latest, base);
  const allowMultipleApplications = e.definition?.metadata?.allowMultipleApplications === true;
  if (isOverride(newest) && newest.allowMultipleApplications === allowMultipleApplications &&
      JSON.stringify(newest.definition) === JSON.stringify(e.definition)) {
    if (newest.status !== 'active') {
      coll.updateOne({ _id: newest._id }, { $set: { status: 'active', updatedAt: new Date() } });
    }
    return version(newest);
  }

  // A changed override must not reuse a version already referenced by an application.
  const doc = { ...base };
  delete doc._id;
  doc.minor = newest.minor;
  doc.patch = newest.patch + 1;
  if ('version' in doc) { doc.version = version(doc); }
  doc.definition = e.definition;
  doc.allowMultipleApplications = allowMultipleApplications;
  doc.updatedAt = new Date();
  coll.insertOne(doc);
  return version(doc);
}

const results = Object.create(null);
let pending = CONFIG.entries.slice();
const deadline = Date.now() + CONFIG.waitMs;
while (pending.length) {
  const stillPending = [];
  for (const e of pending) {
    try {
      const applied = apply(e);
      if (applied) { results[e.grant] = 'OK:' + applied; }
      else { stillPending.push(e); }
    } catch (err) {
      results[e.grant] = 'ERR:' + (err && err.message ? err.message : err);
    }
  }
  pending = stillPending;
  if (!pending.length || Date.now() >= deadline) { break; }
  sleep(CONFIG.pollMs);
}
for (const e of pending) {
  results[e.grant] = 'SKIP:repository definition ' + e.repoVersion + ' is not active in the backend';
}
for (const e of CONFIG.entries) { print('RESULT:' + e.grant + ':' + results[e.grant]); }
${reconcile ? reconcileOverridesScript : ''}
`
}

const reconcileOverridesScript = `
function retireStaleOverrides() {
  const state = db.getCollection(CONFIG.state);
  const dependents = CONFIG.dependents.map((name) => db.getCollection(name));
  let retired = 0;
  let keptActive = 0;
  // Retire lower patches first so a pinned major keeps its latest active fallback.
  for (const doc of coll.find(CONFIG.localOverrides).toArray().sort(compareVersions)) {
    const { _id, grantCode, major, status } = doc;
    const grantVersion = version(doc);
    if (results[grantCode] === 'OK:' + grantVersion) { continue; }

    const hasVersionReferences = dependents.some((collection) => collection.findOne({ grantCode, grantVersion }));
    // Resuming an application needs an active definition in its pinned major.
    if (status === 'active' &&
        !coll.findOne({ grantCode, major, status: 'active', _id: { $ne: _id } }) &&
        (hasVersionReferences || state.findOne({ grantCode, $or: [{ pinnedMajor: major }, { pinnedMajor: null, major }] }))) {
      keptActive++;
    } else if (hasVersionReferences) {
      if (status === 'active') {
        coll.updateOne({ _id }, { $set: { status: 'draft' } });
        retired++;
      }
    } else {
      coll.deleteOne({ _id });
      retired++;
    }
  }
  print('RESULT:*:OK:retired ' + retired + ' stale override(s); kept ' + keptActive + ' active for saved applications');
}

if (CONFIG.entries.every(({ grant }) => results[grant].startsWith('OK:'))) {
  retireStaleOverrides();
}
`

/**
 * Explicit disable purges saved data for the removed override versions.
 * Targeted disable only removes overrides of the selected grants.
 * @param {Array<Pick<OverrideEntry, 'grant'>>} overrides
 * @param {{ sweepOrphans?: boolean }} [opts]
 * @returns {string}
 */
export function buildDisableScript(overrides, { sweepOrphans = true } = {}) {
  const config = {
    filter: {
      ...LOCAL_OVERRIDE_FILTER,
      ...(sweepOrphans ? {} : { grantCode: { $in: overrides.map(({ grant }) => grant) } })
    },
    defs: FORM_DEFS_COLLECTION,
    state: STATE_COLLECTION,
    locks: LOCKS_COLLECTION,
    submissions: SUBMISSION_COLLECTIONS
  }

  return `
const CONFIG = ${JSON.stringify(config)};
const defs = db.getCollection(CONFIG.defs);
const results = new Map();
for (const { _id, grantCode, major, minor, patch } of defs.find(CONFIG.filter)) {
  const filter = { grantCode, grantVersion: [major, minor, patch].join('.') };
  const counts = results.get(grantCode) ?? { defs: 0, state: 0, locks: 0, submissions: 0 };
  counts.defs += defs.deleteOne({ _id }).deletedCount;
  counts.state += db.getCollection(CONFIG.state).deleteMany(filter).deletedCount;
  counts.locks += db.getCollection(CONFIG.locks).deleteMany(filter).deletedCount;
  for (const name of CONFIG.submissions) {
    counts.submissions += db.getCollection(name).deleteMany(filter).deletedCount;
  }
  results.set(grantCode, counts);
}
for (const [grant, counts] of results) {
  const detail = Object.entries(counts).map(([name, count]) => name + '=' + count).join(' ');
  print('RESULT:' + grant + ':OK:' + detail);
}
`
}

// ---------------------------------------------------------------------------
// Mongo execution (via a single docker compose exec -T mongodb mongosh)
// ---------------------------------------------------------------------------

/**
 * Build the `docker compose … exec` argument list used to run a mongosh script
 * against the backend database.
 *
 * The stack no longer ships a single default `compose.yml` (it was split into
 * `compose.infra.yml` + `compose.grants-ui.yml` when localstack was migrated to
 * floci), so a bare `docker compose exec` finds no configuration file and cannot
 * resolve the `mongodb` service. The `-f ${MONGO_COMPOSE_FILE}` flag targets the
 * compose file that defines `mongodb` explicitly, so the applier keeps working
 * regardless of which compose files (if any) are auto-discovered.
 * @returns {string[]}
 */
export function mongoExecArgs() {
  return [
    'compose',
    '-f',
    MONGO_COMPOSE_FILE,
    'exec',
    '-T',
    MONGO_SERVICE,
    'mongosh',
    MONGO_DB,
    '--quiet',
    '--file',
    '/dev/stdin'
  ]
}

/**
 * Run a mongosh script against the backend database, passing the script on stdin
 * to avoid argv size and shell-quoting limits.
 *
 * The script is fed as a FILE (`--file /dev/stdin`) rather than piped into the
 * REPL. When mongosh consumes a piped script as REPL input it echoes its prompt
 * (`… grants-ui-backend> `) in front of every output line, which corrupts the
 * `RESULT:` markers the parser relies on and turns successful runs into false
 * failures. `--file /dev/stdin` runs the script non-interactively with clean,
 * prompt-free output. `/dev/stdin` resolves inside the Linux mongo container, so
 * this is independent of the host OS.
 * @param {string} script
 * @returns {{ status: number, stdout: string, stderr: string, error?: Error }}
 */
function runMongo(script) {
  const result = spawnSync('docker', mongoExecArgs(), { cwd: ROOT, input: script, encoding: 'utf8' })
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error
  }
}

/** @returns {boolean} True when Mongo is reachable through the compose service. */
function pingMongo() {
  const result = runMongo('db.runCommand({ ping: 1 }); print("PONG")')
  return result.status === 0 && /PONG/.test(result.stdout)
}

/**
 * Parse the `RESULT:<grant>:<STATUS>[:detail]` lines emitted by the scripts.
 * @param {string} stdout
 * @returns {Record<string, { status: 'OK' | 'SKIP' | 'ERR', detail: string }>}
 */
function parseResults(stdout) {
  /** @type {Record<string, { status: 'OK' | 'SKIP' | 'ERR', detail: string }>} */
  const map = {}
  for (const raw of stdout.split('\n')) {
    const line = raw.trim()
    // Match `RESULT:<grant>:<STATUS>[:detail]` even if some older mongosh build
    // prefixes the line with a REPL prompt — the marker is anchored to the end.
    const m = /RESULT:(.+?):(OK|SKIP|ERR)(?::(.*))?$/.exec(line)
    if (m) {
      map[m[1]] = { status: /** @type {'OK' | 'SKIP' | 'ERR'} */ (m[2]), detail: m[3] ?? '' }
    }
  }
  return map
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

/**
 * @param {OverrideEntry[]} overrides
 * @param {{ reconcile: boolean }} options
 * @returns {{ ok: boolean, messages: { ok: boolean, message: string }[] }}
 */
function enableAll(overrides, { reconcile }) {
  /** @type {Record<string, object>} */
  const definitionsByGrant = {}
  /** @type {{ ok: boolean, message: string }[]} */
  const messages = []
  /** @type {OverrideEntry[]} */
  const runnable = []

  for (const entry of overrides) {
    let definition
    try {
      definition = parseYaml(fs.readFileSync(entry.file, 'utf8'))
    } catch (err) {
      messages.push({
        ok: false,
        message: `${entry.grant}: invalid override YAML — ${/** @type {Error} */ (err).message}`
      })
      continue
    }
    if (typeof definition?.name !== 'string' || !definition.name.trim()) {
      messages.push({ ok: false, message: `${entry.grant}: override YAML is missing a form name` })
      continue
    }
    definitionsByGrant[entry.grant] = applyLocalOverrideNameSuffix(definition)
    runnable.push(entry)
  }

  if (reconcile && messages.length) {
    return { ok: false, messages }
  }

  if (runnable.length || reconcile) {
    const script = buildEnableScript(runnable, { definitionsByGrant, reconcile })
    const result = runMongo(script)
    const parsed = parseResults(result.stdout)
    for (const entry of runnable) {
      const r = parsed[entry.grant]
      if (r && r.status === 'OK') {
        messages.push({
          ok: true,
          message: `${entry.grant} (${entry.source}): applied override ${r.detail}`
        })
      } else if (r && r.status === 'SKIP') {
        messages.push({ ok: false, message: `${entry.grant}: ${r.detail}` })
      } else if (r && r.status === 'ERR') {
        messages.push({ ok: false, message: `${entry.grant}: mongosh error — ${r.detail}` })
      } else {
        const reason = result.error?.message || result.stderr.trim() || 'no result returned by mongosh'
        messages.push({ ok: false, message: `${entry.grant}: ${reason}` })
      }
    }
    if (result.status !== 0) {
      messages.push({ ok: false, message: result.error?.message || result.stderr.trim() || 'mongosh failed' })
    } else if (reconcile && messages.every((m) => m.ok)) {
      const summary = parsed['*']
      messages.push(
        summary?.status === 'OK'
          ? { ok: true, message: summary.detail }
          : { ok: false, message: 'No reconciliation result returned by mongosh' }
      )
    }
  }

  return { ok: messages.every((m) => m.ok), messages }
}

/**
 * @param {OverrideEntry[]} overrides
 * @param {{ sweepOrphans?: boolean }} [opts]
 * @returns {{ ok: boolean, messages: { ok: boolean, message: string }[] }}
 */
function disableAll(overrides, { sweepOrphans = true } = {}) {
  const script = buildDisableScript(overrides, { sweepOrphans })
  const result = runMongo(script)
  const parsed = parseResults(result.stdout)
  if (result.status !== 0) {
    return {
      ok: false,
      messages: [{ ok: false, message: result.error?.message || result.stderr.trim() || 'mongosh failed' }]
    }
  }
  const messages = Object.entries(parsed).map(([grant, { detail }]) => ({
    ok: true,
    message: `${grant}: removed overrides (${detail})`
  }))
  if (!messages.length) {
    messages.push({ ok: true, message: 'No matching local form-definition overrides found in Mongo.' })
  }
  return { ok: true, messages }
}

/**
 * @param {string} mode - 'enable' | 'disable' | 'reconcile'
 * @param {string} [buildRoot]
 * @returns {number} process exit code
 */
export function run(mode, buildRoot = process.env.GRANTS_UI_BUILD_ROOT || ROOT) {
  if (mode !== 'enable' && mode !== 'disable' && mode !== 'reconcile') {
    console.error('Usage: apply-local-form-defs.mjs <enable|disable|reconcile>')
    return 2
  }

  // A selection (comma-separated override ids in GRANTS_UI_FORMDEF_SELECTION)
  // restricts which overrides we act on. Unset = act on every discovered
  // override — the legacy all-grants behaviour used by a bare CLI invocation.
  const selection = parseSelectionEnv(process.env[SELECTION_ENV])

  const { overrides: discovered, warnings } = discoverOverrides({ buildRoot })
  for (const warning of warnings) {
    console.warn(`  ⚠  ${warning}`)
  }

  const { overrides: selected, warnings: dedupeWarnings } = dedupeByGrant(
    filterOverridesBySelection(discovered, selection)
  )
  for (const warning of dedupeWarnings) {
    console.warn(`  ⚠  ${warning}`)
  }

  // Reconciliation and full disable must also find overrides with no remaining source files.
  if (!selected.length && (mode === 'enable' || (mode === 'disable' && selection))) {
    console.log('  No local form-definition overrides selected — nothing to do.')
    return 0
  }

  if (!pingMongo()) {
    console.error('  ✖  Cannot reach the mongodb service — is the stack running (`gt up`)?')
    return 1
  }

  const { ok, messages } =
    mode === 'disable'
      ? disableAll(selected, { sweepOrphans: selection == null })
      : enableAll(selected, { reconcile: mode === 'reconcile' })
  for (const m of messages) {
    if (m.ok) {
      console.log(`  ✔  ${m.message}`)
    } else {
      console.error(`  ✖  ${m.message}`)
    }
  }

  return ok ? 0 : 1
}

// Only run when invoked directly (not when imported by tests).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(run(process.argv[2]))
}
