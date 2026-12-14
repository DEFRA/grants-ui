import { config } from '~/src/config/config.js'
import { logger } from '~/src/server/common/helpers/logging/log.js'
import { metadata } from '../config.js'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'
import { notFound } from '@hapi/boom'
import agreements from '~/src/config/agreements.js'
import {
  currentRequest,
  getStateWithDefinition,
  resolveVersion
} from '~/src/server/common/helpers/state/state-with-definition-context.js'
import { validateNumberFormats } from '../validate-number-formats.js'
import { validatePhaseConfig } from '../validate-phase-config.js'
import { DEFAULT_PHASE } from '~/src/server/common/helpers/phases/phase-application.js'

/** @type {Promise<SharedRedirectRules> | null} */
let sharedRedirectRules = null

/**
 * The shared redirect rules, read from YAML once per process.
 * @returns {Promise<SharedRedirectRules>}
 */
export function loadSharedRedirectRules() {
  sharedRedirectRules ??= readSharedRedirectRules().catch((error) => {
    // A failed read is not kept: the next call tries the file again.
    sharedRedirectRules = null
    throw error
  })
  return sharedRedirectRules
}

/**
 * A grant's own `grantRedirectRules` (`null`, or a partial override) layered over the shared rules.
 * @param {object | null | undefined} grantRedirectRules
 * @param {SharedRedirectRules} sharedRules
 * @returns {SharedRedirectRules}
 */
export function mergeGrantRedirectRules(grantRedirectRules, sharedRules) {
  return { ...sharedRules, ...grantRedirectRules }
}

/**
 * @returns {Promise<SharedRedirectRules>}
 */
async function readSharedRedirectRules() {
  const filePath = path.resolve(process.cwd(), 'src/server/common/forms/shared-redirect-rules.yaml')
  const raw = await readFile(filePath, 'utf8')
  const parsed = parseYaml(raw)
  const rules = parsed.sharedRedirectRules ?? {}

  if (rules.postSubmission) {
    rules.postSubmission = rules.postSubmission.map((/** @type {PostSubmissionRule} */ rule) => ({
      ...rule,
      toPath: rule.toPath === '__AGREEMENTS_BASE_URL__' ? agreements.get('baseUrl') : rule.toPath
    }))
  }

  return rules
}

/**
 * @param {FormDefinition} definition
 * @returns {FormDefinition}
 */
export function configureFormDefinition(definition) {
  validateNumberFormats(definition)
  const environment = config.get('cdpEnvironment')

  for (const page of definition.pages ?? []) {
    // Backend definitions can also contain custom controller names.
    const pageWithController = /** @type {{ controller?: string }} */ (page)
    // Engine built-ins take precedence over the custom controller registry.
    if (pageWithController.controller === 'SummaryPageController') {
      pageWithController.controller = 'GrantsSummaryPageController'
    }
    const url = page.events?.onLoad?.options?.url
    if (url) {
      if (environment !== 'local') {
        const opts = /** @type {{ url: string }} */ (page.events?.onLoad?.options)
        opts.url = url.replace('cdpEnvironment', environment)
      } else {
        logger.warn(`Unexpected environment value: ${environment}`)
      }
    }
  }

  return definition
}

/**
 * Hoists the `config` key from each page into `definition.metadata.pageConfig[path]`
 * so it is accessible in controllers via `model.def.metadata.pageConfig[pageDef.path]`
 * without triggering DXT Joi schema validation errors (which don't allow unknown page keys).
 *
 * YAML usage:
 *   - path: /my-page
 *     controller: MyController
 *     config:
 *       myCustomParam: true
 */
/**
 * @param {FormDefinition} definition
 * @returns {FormDefinition}
 */
export function hoistPageConfig(definition) {
  if (!definition.pages?.length) {
    return definition
  }

  definition.metadata ??= {}
  definition.metadata.pageConfig ??= {}
  const pageConfig = /** @type {Record<string, unknown>} */ (definition.metadata.pageConfig)

  for (const page of definition.pages) {
    const p = /** @type {typeof page & { config?: Record<string, unknown> }} */ (page)
    if (p.config) {
      pageConfig[p.path] = p.config
      delete p.config
    }
  }

  return definition
}

/**
 * Resolves a backend-sourced form definition from the per-request combined
 * response (stashed on `request.app` and recovered here via AsyncLocalStorage).
 * Throws clearly if there is no active request context, so a background or
 * unscoped call fails fast rather than fetching without a user.
 *
 * A form's own `grantRedirectRules` (e.g. `null`, or a partial override) is
 * layered over `sharedRules` so backend-sourced forms inherit the same
 * defaults instead of being served whatever the backend stored verbatim.
 *
 * @param {string} slug
 * @param {SharedRedirectRules} sharedRules
 * @returns {Promise<FormDefinition>}
 */
async function resolveBackendDefinition(slug, sharedRules) {
  const request = currentRequest()
  if (!request) {
    throw new Error(`No request context available to resolve backend form definition for '${slug}'`)
  }

  const body = await getStateWithDefinition(request)
  // `body.definition` is the full definition document; the DXT form definition
  // is the nested `definition.definition`.
  const definition = body?.definition?.definition
  if (!definition) {
    throw notFound(`Form definition for '${slug}' not found`)
  }

  hoistPageConfig(definition)
  configureFormDefinition(definition)
  validatePhaseConfig(definition, body.definition?.phaseCode)

  const meta = /** @type {Record<string, unknown>} */ (definition.metadata ??= {})
  meta.grantRedirectRules = mergeGrantRedirectRules(
    /** @type {object | null | undefined} */ (meta.grantRedirectRules),
    sharedRules
  )

  return definition
}

/**
 * The id the forms engine caches the model it builds from a definition document under. The engine keys its model
 * cache by this id (with the form state) and only rebuilds an entry when `updatedAt` changes, so every definition
 * one slug serves - the default phase and each other phase, in each version - needs an id of its own: two
 * definitions sharing one would be served for each other.
 *
 * @param {string} slug
 * @param {DefinitionDocument | undefined} document
 * @returns {string}
 */
function definitionModelId(slug, document) {
  const phaseCode = document?.phaseCode ?? DEFAULT_PHASE
  const version = [document?.major, document?.minor, document?.patch]
  return version.every(Number.isInteger) ? `${slug}~${phaseCode}~${version.join('.')}` : `${slug}~${phaseCode}`
}

/**
 * @param {SharedRedirectRules} sharedRules
 */
function buildServiceInterface(sharedRules) {
  return {
    /**
     * @param {string} slug
     */
    getFormMetadata: async (slug) => {
      const definition = await resolveBackendDefinition(slug, sharedRules)

      // The backend definition document carries its own `updatedAt` (which
      // changes when a new version is published) and a `status`
      // (`active`/`draft`). Stamp the real `updatedAt` onto the metadata so
      // the forms-engine model cache (keyed by `id + state + isPreview`, and
      // invalidated only when `metadata[state].updatedAt` changes) rebuilds
      // the model whenever the version changes. Map `status` to the form
      // state the engine resolves (`active` → live, `draft` → draft) so
      // applicants are never served a draft on the live route, and clear the
      // unused slot.
      const request = currentRequest()
      const body = request ? await getStateWithDefinition(request) : null
      const version = resolveVersion(body)
      const definitionDoc = body?.definition
      const updatedAt = new Date(/** @type {string} */ (definitionDoc?.updatedAt))
      const isActive = definitionDoc?.status !== 'draft'
      const stamped = { ...(metadata.live ?? {}), updatedAt }

      return {
        ...metadata,
        id: definitionModelId(slug, definitionDoc),
        slug,
        title: definition.name ?? slug,
        metadata: { ...definition.metadata, version },
        updatedAt,
        live: isActive ? stamped : undefined,
        draft: isActive ? undefined : stamped
      }
    },

    /**
     * The engine calls this with the `id` it got from `getFormMetadata`. The
     * definition for that id is the one the request's combined backend read
     * returned, so it is resolved from the request, with no lookup by id.
     * @param {string} id
     * @param {import('@defra/forms-engine-plugin/types').FormStatus} _state
     */
    getFormDefinition: async (id, _state) => {
      return resolveBackendDefinition(id, sharedRules)
    },

    /**
     * Used by the dev-tools helpers (`resolve-form-definition.js`).
     * @param {string} slug
     */
    getFormDefinitionBySlug: async (slug) => {
      return resolveBackendDefinition(slug, sharedRules)
    }
  }
}

export const formsService = async () => {
  const sharedRules = await loadSharedRedirectRules()

  return buildServiceInterface(sharedRules)
}

/**
 * @import { FormDefinition } from '@defra/forms-model'
 * @import { DefinitionDocument } from '~/src/server/common/helpers/state/fetch-saved-state-helper.js'
 */

/**
 * @typedef {object} PostSubmissionRule
 * @property {string} fromGrantsStatus
 * @property {string} gasStatus
 * @property {string} toGrantsStatus
 * @property {string} toPath
 */

/**
 * @typedef {object} PreSubmissionRule
 * @property {string} toPath
 */

/**
 * @typedef {object} SharedRedirectRules
 * @property {PreSubmissionRule[]} [preSubmission]
 * @property {PostSubmissionRule[]} [postSubmission]
 */
