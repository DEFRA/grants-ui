import 'dotenv/config'
import { SessionError } from '../../utils/errors/SessionError.js'
import { statusCodes } from '../../constants/status-codes.js'
import { config } from '~/src/config/config.js'
import { parseSessionKey } from './get-cache-key-helper.js'
import { createApiHeadersForGrantsUiBackend } from '../auth/backend-auth-helper.js'
import { debug, log, LogCodes } from '../logging/log.js'

// @ts-ignore - TS2589: Type instantiation excessively deep (convict type complexity)
const GRANTS_UI_BACKEND_ENDPOINT = config.get('session.cache.apiEndpoint')
// @ts-ignore - TS2589: Type instantiation excessively deep (convict type complexity)
const MAX_DB_STATE_SIZE_BYTES = config.get('session.cache.maxDbStateSizeBytes')
const SAVE_APPLICATION_ERROR_MESSAGE = 'Unable to save the application'

/** @param {Record<string, unknown>} payload @param {string} key */
function buildStateRequestBody(payload, key) {
  const body = JSON.stringify(payload)
  const bodySize = Buffer.byteLength(body)
  if (bodySize > MAX_DB_STATE_SIZE_BYTES) {
    log(LogCodes.SYSTEM.STATE_SIZE_EXCEEDED, {
      size: bodySize,
      limit: MAX_DB_STATE_SIZE_BYTES,
      sessionKey: key
    })
    throw new Error(`State payload size (${bodySize} bytes) exceeds limit (${MAX_DB_STATE_SIZE_BYTES} bytes)`)
  }
  return body
}

/** @param {string} reason @param {number} status */
function createPersistenceError(reason, status) {
  return new SessionError({
    message: SAVE_APPLICATION_ERROR_MESSAGE,
    source: 'persistStateToApi',
    reason,
    status
  })
}

/**
 * Persists a given state object to the Grants UI backend API.
 *
 * @param {Record<string, unknown>} state - The state object to persist. Can include form/session data.
 * @param {string} key - The cache/session key to identify this state.
 * @param {{grantVersion?: unknown, lockToken?: string, failOnError?: boolean, createdAt?: string, phaseApplication?: PhaseApplication | null}} [options] - Optional grant version, lock token to identify who is locking the state, the creation date to record if this save creates the document, and for a phase application the phase it is saved in and the application it continues.
 * @returns {Promise<boolean>} True only when the backend confirms a successful save; false for a handled failure.
 */
export async function persistStateToApi(
  state,
  key,
  { lockToken, grantVersion, failOnError = false, createdAt, phaseApplication } = {}
) {
  if (!GRANTS_UI_BACKEND_ENDPOINT?.length) {
    if (failOnError) {
      throw createPersistenceError('Backend endpoint is not configured', statusCodes.serviceUnavailable)
    }
    return false
  }

  const url = new URL('/state/', GRANTS_UI_BACKEND_ENDPOINT)

  const { sbi, grantCode } = parseSessionKey(key)

  log(LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG, {
    method: 'POST',
    endpoint: url.href,
    identity: key,
    summary: {
      hasReference: Boolean(state?.$$__referenceNumber),
      keyCount: Object.keys(state || {}).length
    }
  })

  const body = buildStateRequestBody(
    { sbi, grantCode, grantVersion, state, ...(createdAt && { createdAt }), ...phaseApplication },
    key
  )

  try {
    const response = await fetch(url.href, {
      method: 'POST',
      headers: await createApiHeadersForGrantsUiBackend({ lockToken }),
      body
    })

    if (!response.ok) {
      if (failOnError) {
        throw createPersistenceError(`Backend returned HTTP ${response.status}`, statusCodes.badGateway)
      }
      log(LogCodes.SYSTEM.EXTERNAL_API_ERROR, {
        method: 'POST',
        endpoint: url.href,
        identity: key,
        errorMessage: `${response.status} - ${response.statusText}`
      })
      return false
    }
    return true
  } catch (err) {
    if (failOnError) {
      if (err instanceof SessionError) {
        throw err
      }
      throw createPersistenceError('Backend request failed', statusCodes.badGateway).from(/** @type {Error} */ (err))
    }
    debug(LogCodes.SYSTEM.EXTERNAL_API_ERROR, {
      method: 'POST',
      endpoint: url.href,
      identity: key,
      errorMessage: /** @type {Error} */ (err).message
    })
    return false
  }
}

/**
 * @import { PhaseApplication } from '../phases/phase-application.js'
 */
