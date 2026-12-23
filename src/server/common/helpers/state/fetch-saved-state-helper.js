import Jwt from '@hapi/jwt'
import { statusCodes } from '~/src/server/common/constants/status-codes.js'
import 'dotenv/config'
import { config } from '~/src/config/config.js'
import { parseSessionKey, REFERENCE_NUMBER_PATTERN } from './get-cache-key-helper.js'
import { createApiHeadersForGrantsUiBackend } from '../auth/backend-auth-helper.js'
import { log, LogCodes } from '../logging/log.js'
import { createBoomError } from '../errors.js'
import { getGrantVersion } from '../grant-version.js'
import { SessionError } from '../../utils/errors/SessionError.js'

const GRANTS_UI_BACKEND_ENDPOINT = config.get('session.cache.apiEndpoint')
const GRANTS_UI_BACKEND_JWT_SECRET = config.get('session.cache.jwtSecret')

/**
 * Logging function for API errors
 * @param {LogCodeEntry} [logCode] - The log code entry to bind the returned logger to
 * @returns {(request: AnyRequest, messageOptions?: Record<string, unknown>) => void} A logger bound to the given log code
 */
function logApiError(logCode = LogCodes.SYSTEM.EXTERNAL_API_ERROR) {
  /**
   * Logs API errors with the specified log code
   * @param {AnyRequest} request - The request object
   * @param {Record<string, unknown>} messageOptions - Additional message options
   */
  return (request, messageOptions = {}) => log(logCode, messageOptions, request)
}

/**
 * Constructs the endpoint URL for the state API based on the session key
 * @param {string} key - The session key (`sbi:grantCode` or `sbi:grantCode:referenceNumber`)
 * @param {string | number} grantVersion - The grant definition version
 * @returns {string}
 */
function getEndpoint(key, grantVersion) {
  const { sbi, grantCode, referenceNumber } = parseSessionKey(key)
  const url = new URL('/state/', GRANTS_UI_BACKEND_ENDPOINT)
  url.searchParams.set('sbi', sbi)
  url.searchParams.set('grantCode', grantCode)
  url.searchParams.set('grantVersion', /** @type {string} */ (grantVersion))
  if (referenceNumber) {
    url.searchParams.set('applicationRef', referenceNumber)
  }
  return url.href
}

/**
 * Makes an API call to the state endpoint with the specified HTTP method
 * @param {string} key - The session key
 * @param {string} method - HTTP method (GET or DELETE)
 * @param {AnyRequest} request - The request object
 * @param {{lockToken?: string, grantVersion?: string | number}} [options]
 * @returns {Promise<Record<string, unknown>|null>} The response JSON or null
 */
async function callStateApi(key, method, request, { lockToken, grantVersion } = {}) {
  const logDebug = logApiError(LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG)
  const logError = logApiError()
  // Prefer an explicitly resolved version (e.g. the backend-resolved active
  // version used to clear state); otherwise resolve from the current request.
  const resolvedVersion = /** @type {string | number} */ (grantVersion ?? getGrantVersion(request))
  if (!GRANTS_UI_BACKEND_ENDPOINT?.length) {
    return null
  }

  let response
  const endpoint = getEndpoint(key, resolvedVersion)

  logDebug(request, {
    method,
    endpoint,
    identity: key
  })

  try {
    response = await fetch(endpoint, {
      method,
      headers: await createApiHeadersForGrantsUiBackend({ lockToken })
    })
  } catch (err) {
    logError(request, { method, endpoint, identity: key, errorMessage: /** @type {Error} */ (err).message })
    throw err
  }

  if (!response.ok) {
    if (response.status === statusCodes.notFound) {
      logDebug(request, { method, endpoint, identity: key, summary: 'No state found in backend' })
      return null
    }

    const errorMessage = `Failed to ${method === 'DELETE' ? 'clear' : 'fetch'} saved state: ${response.status}`
    logError(request, { method, endpoint, identity: key, error: errorMessage })
    throw createBoomError(response.status, errorMessage)
  }

  const json = await response.json()

  if (!json || typeof json !== 'object') {
    const errorMessage = `Unexpected or empty state format: ${json}`
    logError(request, { method, endpoint, identity: key, error: errorMessage })
    throw new Error(errorMessage)
  }

  return json
}

/**
 * Fetches the combined form-definition + saved-state envelope from the backend
 * via `POST /state/with-definition`.
 *
 * The backend resolves the active grant version itself, so this read does not
 * need a `grantVersion` (the lock token is minted without one).
 *
 * @param {string} key - The session key (`sbi:grantCode` or `sbi:grantCode:referenceNumber`)
 * @param {AnyRequest} request - The request object
 * @param {{lockToken?: string, stageCode?: string, stageRef?: string}} [options]
 * @returns {Promise<StateWithDefinitionEnvelope | null>} The envelope, or `null` on 404 / unconfigured backend
 */
export async function fetchStateWithDefinitionFromApi(key, request, { lockToken, stageCode, stageRef } = {}) {
  if (!GRANTS_UI_BACKEND_ENDPOINT?.length) {
    return null
  }

  const logDebug = logApiError(LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG)
  const logError = logApiError()
  const { sbi, grantCode, referenceNumber } = parseSessionKey(key)
  const method = 'POST'
  const endpoint = new URL('/state/with-definition', GRANTS_UI_BACKEND_ENDPOINT).href

  logDebug(request, { method, endpoint, identity: key })

  let response
  try {
    response = await fetch(endpoint, {
      method,
      headers: await createApiHeadersForGrantsUiBackend({ lockToken }),
      body: JSON.stringify({
        sbi,
        grantCode,
        includeDefinition: true,
        ...(stageRef ? { stageRef } : { applicationRef: referenceNumber }),
        ...(stageCode && { stageCode })
      })
    })
  } catch (err) {
    logError(request, { method, endpoint, identity: key, errorMessage: /** @type {Error} */ (err).message })
    throw err
  }

  if (!response.ok) {
    if (response.status === statusCodes.notFound) {
      logDebug(request, { method, endpoint, identity: key, summary: 'No form definition found' })
      return null
    }

    const errorMessage = `Failed to fetch state with definition: ${response.status}`
    logError(request, { method, endpoint, identity: key, error: errorMessage })
    throw createBoomError(response.status, errorMessage)
  }

  const json = await response.json()

  if (!json || typeof json !== 'object') {
    const errorMessage = `Unexpected or empty state-with-definition format: ${json}`
    logError(request, { method, endpoint, identity: key, error: errorMessage })
    throw new Error(errorMessage)
  }

  return /** @type {StateWithDefinitionEnvelope} */ (json)
}

/**
 * @param {string} key - The session key (`sbi:grantCode` or `sbi:grantCode:referenceNumber`)
 * @param {AnyRequest} request
 * @param {{lockToken?: string, grantVersion?: string | number}} [options]
 */
export async function clearSavedStateFromApi(key, request, { lockToken, grantVersion } = {}) {
  return callStateApi(key, 'DELETE', request, { lockToken, grantVersion })
}

/**
 * Clears the stage's saved state and returns its newly allocated reference.
 * @param {{ sbi: string, grantCode: string, grantVersion: string | number, stageRef: string, lockToken: string }} params
 * @returns {Promise<string>}
 */
export async function resetStageStateFromApi({ sbi, grantCode, grantVersion, stageRef, lockToken }) {
  try {
    const url = new URL('/state/stages/reset', GRANTS_UI_BACKEND_ENDPOINT)
    const response = await fetch(url.href, {
      method: 'POST',
      headers: await createApiHeadersForGrantsUiBackend({ lockToken }),
      body: JSON.stringify({ sbi, grantCode, grantVersion, stageRef })
    })

    if (!response.ok) {
      throw new SessionError({
        message: 'Unable to clear the application stage',
        source: 'resetStageStateFromApi',
        reason: `Backend returned HTTP ${response.status}`,
        status: response.status
      })
    }

    const { stageRef: newStageRef } = await response.json()
    if (typeof newStageRef !== 'string' || !REFERENCE_NUMBER_PATTERN.test(newStageRef) || newStageRef === stageRef) {
      throw new Error('Backend did not return a new stage reference')
    }
    return newStageRef
  } catch (error) {
    if (error instanceof SessionError) {
      throw error
    }
    throw new SessionError({
      message: 'Unable to clear the application stage',
      source: 'resetStageStateFromApi',
      reason: 'Backend stage reset failed',
      status: statusCodes.badGateway
    }).from(/** @type {Error} */ (error))
  }
}

/**
 * Lists the applications the authenticated business holds for a grant, via
 * `GET /applications`. Used to resolve `?ref=` routing (0/1/many
 * applications) for multi-application grants.
 *
 * The SBI is not sent as a query param - the backend derives it from the
 * signed `x-user-context` JWT (same pattern as `fetchAllowedGrantDetails` in
 * `allowlist.client.js`) and rejects a caller-supplied `sbi` with a 400.
 *
 * @param {{ crn: string, sbi: string, grantCode: string }} params
 * @returns {Promise<{ applicationRef: string, grantVersion: string, createdAt: string, updatedAt: string, applicationStatus: string | null, submittedAt: string | null, previousReferenceNumber: string | null, pinnedMajor?: number | null }[]>}
 *   An empty array when the backend is unconfigured or returns no applications.
 */
export async function listApplicationsFromApi({ crn, sbi, grantCode }) {
  if (!GRANTS_UI_BACKEND_ENDPOINT?.length) {
    return []
  }

  const url = new URL('/applications', GRANTS_UI_BACKEND_ENDPOINT)
  url.searchParams.set('grantCode', grantCode)

  const userContext = Jwt.token.generate({ crn, sbi }, GRANTS_UI_BACKEND_JWT_SECRET)

  const response = await fetch(url.href, {
    method: 'GET',
    headers: {
      ...(await createApiHeadersForGrantsUiBackend({})),
      'x-user-context': userContext
    }
  })

  if (!response.ok) {
    throw createBoomError(response.status, `Failed to list applications: ${response.status}`)
  }

  const json = await response.json()
  return /** @type {{ applications: { applicationRef: string, grantVersion: string, createdAt: string, updatedAt: string, applicationStatus: string | null, submittedAt: string | null, previousReferenceNumber: string | null, pinnedMajor?: number | null }[] }} */ (
    json
  ).applications
}

/**
 * Deletes the state document for a specific grant by sbi, grantCode and grantVersion.
 * Used when the request has no form model (e.g. clearing state from the agreements proxy page).
 *
 * `applicationRef` scopes the delete to one application.
 *
 * @param {{ sbi: string, grantCode: string, grantVersion: string | number, lockToken: string, applicationRef?: string }} params
 * @returns {Promise<void>}
 */
export async function clearSavedStateFromApiByContext({ sbi, grantCode, grantVersion, lockToken, applicationRef }) {
  if (!GRANTS_UI_BACKEND_ENDPOINT?.length) {
    return
  }

  const url = new URL('/state/', GRANTS_UI_BACKEND_ENDPOINT)
  url.searchParams.set('sbi', sbi)
  url.searchParams.set('grantCode', grantCode)
  url.searchParams.set('grantVersion', String(grantVersion))
  if (applicationRef) {
    url.searchParams.set('applicationRef', applicationRef)
  }

  const response = await fetch(url.href, {
    method: 'DELETE',
    headers: await createApiHeadersForGrantsUiBackend({ lockToken })
  })

  if (!response.ok && response.status !== statusCodes.notFound) {
    throw createBoomError(response.status, `Failed to clear state: ${response.status}`)
  }
}

/**
 * @import { AnyRequest } from '@defra/forms-engine-plugin/engine/types.js'
 * @import { LogCodeEntry } from '../logging/log.js'
 * @import { FormDefinition } from '@defra/forms-model'
 */

/**
 * The saved-state document as persisted in grants-ui-backend (Mongo).
 *
 * This is the *full* document, not the bare form state: the actual form
 * submission state lives under the nested `state` property, while the
 * surrounding fields (`sbi`, `grantCode`, `grantVersion`, …) are document
 * metadata. Read the nested `state` when you need the answers the user has
 * entered; read the top-level fields when you need document context.
 *
 * @typedef {object} StateDocument
 * @property {string} [sbi]
 * @property {string} [grantCode]
 * @property {string} [grantVersion] - The grant version this state belongs to
 * @property {string} [stageRef] - The reference of a non-default stage
 * @property {string} [stageCode] - The code of a non-default stage
 * @property {string} [originalApplicationRef] - The default application's reference for a non-default stage
 * @property {string} [applicationRef] - The application's reference (stamped on every document)
 * @property {string} [createdAt] - When the document was created: the application's start date
 * @property {boolean} [allowMultipleApplications] - Whether the backend keys this document by `applicationRef` rather than version
 * @property {Record<string, unknown>} [state] - The actual saved form state
 */

/**
 * The form-definition document as stored in grants-ui-backend (Mongo).
 *
 * This is the *full* document, not the bare DXT definition: the actual form
 * definition lives under the nested `definition` property, while
 * `major`/`minor`/`patch` carry the document's semantic version. Read the
 * nested `definition` when you need the DXT form definition; read the
 * top-level fields when you need the version.
 *
 * @typedef {object} DefinitionDocument
 * @property {string} [grantCode]
 * @property {boolean} [allowMultipleApplications] - Hoisted by the backend from the definition's metadata
 * @property {number} [major]
 * @property {number} [minor]
 * @property {number} [patch]
 * @property {'active' | 'draft'} [status] - The publication status of this version
 * @property {string} [updatedAt] - When this version was last updated (changes on publish)
 * @property {FormDefinition} [definition] - The actual form definition
 */

/**
 * The combined response returned by `POST /state/with-definition`.
 *
 * Both `state` and `definition` are the *full* backend documents — the nested
 * form state is at `state.state` and the nested form definition is at
 * `definition.definition`. The surrounding document fields (version, ids) are
 * intentionally preserved for callers that need the extra context.
 *
 * @typedef {object} StateWithDefinitionEnvelope
 * @property {DefinitionDocument} [definition] - The form-definition document (omitted when `includeDefinition: false`)
 * @property {StateDocument | null} state - The saved-state document, or `null` when none exists
 * @property {boolean} upgraded - Whether the backend upgraded the state to a newer grant version
 * @property {string} [fromVersion] - The version the state was upgraded from (when `upgraded`)
 * @property {string} [toVersion] - The version the state was upgraded to (when `upgraded`)
 */

/**
 * Read the latest active definition without application state or a lock-owner token:
 * the grant's latest overall, or the latest within `major` when given.
 * @param {string} grantCode
 * @param {{ major?: number }} [options]
 * @returns {Promise<StateWithDefinitionEnvelope['definition']|null>}
 */
export async function fetchLatestDefinitionFromApi(grantCode, { major } = {}) {
  if (!GRANTS_UI_BACKEND_ENDPOINT?.length) {
    return null
  }
  const url = new URL(`/definitions/${encodeURIComponent(grantCode)}`, GRANTS_UI_BACKEND_ENDPOINT)
  if (major !== undefined) {
    url.searchParams.set('major', String(major))
  }
  const response = await fetch(url.href, { method: 'GET', headers: await createApiHeadersForGrantsUiBackend({}) })
  if (response.status === statusCodes.notFound) {
    return null
  }
  if (!response.ok) {
    throw createBoomError(response.status, `Failed to fetch grant definition: ${response.status}`)
  }
  return response.json()
}
