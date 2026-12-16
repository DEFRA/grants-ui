import { getGrantCode } from '../grant-code.js'
import { BaseError } from '../../utils/errors/BaseError.js'
import { getAuthenticatedCrn, getAuthenticatedSbi } from '../auth/get-auth-identifiers.js'

/**
 * Generates a cache key from a Hapi request by extracting user, business, and grant identifiers.
 *
 * The reference comes from the request so applications and stages opened in
 * separate tabs have distinct cache keys.
 *
 * @param {import('@defra/forms-engine-plugin/engine/types.js').AnyRequest} request - The Hapi request object containing authentication credentials and route parameters.
 * @returns {{ sbi: string, grantCode: string, referenceNumber?: string }} An object containing identifiers to be used as a cache key.
 * @throws {Error} If authentication credentials, user ID, business relationship, or grant ID are missing or malformed.
 */
export const getCacheKey = (request) => {
  getAuthenticatedCrn(request)
  const sbi = getAuthenticatedSbi(request)

  const grantCode = getGrantCode(request)

  if (!grantCode) {
    throw BaseError.wrap(new Error('Missing grantCode'))
  }

  const referenceNumber = getJourneyReference(request)?.value

  return { sbi, grantCode, referenceNumber }
}

/**
 * The application reference this request is for. The multi-application
 * plugin moves it from `request.query.ref` to `request.app.referenceNumber`
 * in `onPreHandler`, so both places are checked.
 *
 * @param {{ app?: unknown, query?: unknown }} request
 * @returns {string | undefined}
 */
export function getReferenceNumber(request) {
  const app = /** @type {{ referenceNumber?: string } | undefined} */ (request.app)

  if (app?.referenceNumber) {
    return app.referenceNumber
  }

  // Hapi gives an array for a repeated query parameter; that is not a usable ref. Nor is
  // anything outside the reference format (a colon would corrupt the `sbi:grant:ref` key).
  const query = /** @type {{ ref?: string | string[] } | undefined} */ (request.query)

  return typeof query?.ref === 'string' && REFERENCE_NUMBER_PATTERN.test(query.ref) ? query.ref : undefined
}

/** Reference numbers as the forms engine mints them: `PREFIX-XXX-XXX`, letters, digits and hyphens only. */
export const REFERENCE_NUMBER_PATTERN = /^[A-Z0-9-]+$/i
const STAGE_REFERENCE_PATTERN = /^[A-Za-z0-9-]+-[ABCDEFHJKLMNPRSTUVWXYZ23456789]{3}$/

/**
 * Reads a valid stage reference from the URL before the backend resolves it.
 * @param {{ query?: unknown }} request
 */
export function getRequestedStageReference(request) {
  const query = /** @type {{ stageRef?: string | string[] } | undefined} */ (request.query)
  const stageRef = query?.stageRef
  return typeof stageRef === 'string' && STAGE_REFERENCE_PATTERN.test(stageRef) ? stageRef : undefined
}

/**
 * Returns the stage reference resolved by Grants UI Backend for this request.
 * @param {{ app?: unknown }} request
 */
export function getStageReference(request) {
  return /** @type {{ stageReference?: string } | undefined} */ (request.app)?.stageReference
}

/**
 * Gives the selected journey's URL parameter and reference.
 * @param {{ app?: unknown, query?: unknown }} request
 */
export function getJourneyReference(request) {
  const stageRef = getStageReference(request) ?? getRequestedStageReference(request)
  if (stageRef) {
    return { name: 'stageRef', value: stageRef }
  }

  const ref = getReferenceNumber(request)
  return ref ? { name: 'ref', value: ref } : null
}

/**
 * Re-scopes the request to another application (or none): updates the stash,
 * drops `ref` from the query and forgets the memoised state envelope.
 *
 * @param {{ app?: unknown, query?: unknown }} request
 * @param {string} [ref]
 */
export function setReferenceNumber(request, ref) {
  const mutableRequest = /** @type {{ query?: Record<string, unknown>, app: Record<string, unknown> }} */ (
    /** @type {unknown} */ (request)
  )
  mutableRequest.app ??= {}

  if (ref) {
    mutableRequest.app.referenceNumber = ref
  } else {
    delete mutableRequest.app.referenceNumber
  }

  if (mutableRequest.query) {
    mutableRequest.query = { ...mutableRequest.query }
    delete mutableRequest.query.ref
    delete mutableRequest.query.stageRef
  }

  delete mutableRequest.app.stateWithDefinition
  delete mutableRequest.app.stageReference
  delete mutableRequest.app.stageGrantAllowsMultipleApplications
}

/**
 * Appends the application or stage reference to a URL, preserving the query
 * and fragment. An explicit reference on the destination takes precedence.
 *
 * @param {Parameters<typeof getReferenceNumber>[0]} request
 * @param {string} url
 * @returns {string}
 */
export function withReferenceNumber(request, url) {
  const reference = getJourneyReference(request)
  if (!reference) {
    return url
  }

  const hashIndex = url.indexOf('#')
  const hash = hashIndex === -1 ? '' : url.slice(hashIndex)
  const beforeHash = hashIndex === -1 ? url : url.slice(0, hashIndex)

  const queryIndex = beforeHash.indexOf('?')
  const path = queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex)
  const query = queryIndex === -1 ? '' : beforeHash.slice(queryIndex + 1)

  const target = new URLSearchParams(query)
  if (target.has('ref') || target.has('stageRef')) {
    return url
  }

  const params = query ? `${query}&` : ''
  const refParam = new URLSearchParams({ [reference.name]: reference.value }).toString()

  return `${path}?${params}${refParam}${hash}`
}

/**
 * Builds the colon-separated session key string from its components.
 *
 * The single place that decides the wire format `parseSessionKey` reverses -
 * every construction site should go through this rather than interpolating
 * the string directly, so the two stay in lockstep.
 *
 * @param {{ sbi: string, grantCode: string, referenceNumber?: string }} params
 * @returns {string}
 */
export function buildSessionKey({ sbi, grantCode, referenceNumber }) {
  return referenceNumber ? `${sbi}:${grantCode}:${referenceNumber}` : `${sbi}:${grantCode}`
}

/**
 * Parses a session key into its components.
 *
 * Accepts two shapes: `sbi:grantCode` for the standard single-application
 * flow, and `sbi:grantCode:referenceNumber` for a multi-application grant
 * opened via `?ref=`. Any other segment count is rejected rather than
 * silently truncated, since a caller-supplied `referenceNumber` could
 * otherwise be mistaken for (or mask) a malformed key.
 *
 * @param {string} sessionKey - Colon-separated key (`sbi:grantCode` or `sbi:grantCode:referenceNumber`)
 * @returns {{ sbi: string, grantCode: string, referenceNumber?: string }} Parsed values
 * @throws {Error} If sessionKey is invalid or missing parts
 */
export function parseSessionKey(sessionKey) {
  if (!sessionKey || typeof sessionKey !== 'string') {
    throw BaseError.wrap(new Error('Invalid session key: must be a non-empty string'))
  }

  const MIN_SESSION_KEY_PARTS = 2
  const MAX_SESSION_KEY_PARTS = 3
  const parts = sessionKey.split(':')

  if (parts.length < MIN_SESSION_KEY_PARTS || parts.length > MAX_SESSION_KEY_PARTS || parts.some((part) => !part)) {
    throw BaseError.wrap(new Error(`Invalid session key format: ${sessionKey}`))
  }

  const [sbi, grantCode, referenceNumber] = parts

  return referenceNumber ? { sbi, grantCode, referenceNumber } : { sbi, grantCode }
}
