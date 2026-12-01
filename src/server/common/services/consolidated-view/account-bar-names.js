import { logHandledError } from '../../helpers/logging/handled-error.js'
import { LogCodes } from '../../helpers/logging/log.js'

const FAILURE_CACHE_TTL = 30_000

/** @param {AnyRequest} request */
function cacheKey(request) {
  const { sessionId, sbi, crn } = request.auth?.credentials ?? {}
  if (request.auth?.isAuthenticated && sessionId && sbi && crn) {
    return `account-bar:${sessionId}:${sbi}:${crn}`
  }
  return undefined
}

/**
 * Undefined is a cache miss; null is a recent failed lookup.
 * @param {AnyRequest} request
 * @returns {Promise<AccountBarNames | null | undefined>}
 */
export async function readAccountBarNames(request) {
  const key = cacheKey(request)
  if (!key) {
    return undefined
  }
  if (request.app.accountBarNames !== undefined) {
    return request.app.accountBarNames
  }
  try {
    const cached = /** @type {{ names: AccountBarNames | null } | null | undefined} */ (
      await request.server.app.cache.get(key)
    )
    request.app.accountBarNames = cached?.names
    return request.app.accountBarNames
  } catch (error) {
    logCacheError(error, request)
    return undefined
  }
}

/**
 * Only the dedicated names query writes this entry. Cache failures briefly so
 * subsequent pages can render SBI-only without waiting for another DAL lookup.
 * @param {AnyRequest} request
 * @param {AccountBarNames | null} names
 */
export async function cacheAccountBarNames(request, names) {
  const key = cacheKey(request)
  if (!key) {
    return
  }
  request.app.accountBarNames = names
  try {
    // Wrap null to distinguish a failed lookup from a Catbox cache miss.
    await request.server.app.cache.set(key, { names }, names === null ? FAILURE_CACHE_TTL : undefined)
  } catch (error) {
    logCacheError(error, request)
  }
}

/** @param {AnyRequest} request */
export async function clearAccountBarNames(request) {
  const key = cacheKey(request)
  if (!key) {
    return
  }
  delete request.app.accountBarNames
  try {
    await request.server.app.cache.drop(key)
  } catch (error) {
    logCacheError(error, request)
  }
}

/**
 * @param {unknown} error
 * @param {AnyRequest} request
 */
function logCacheError(error, request) {
  logHandledError(error, request, {
    fallbackCode: LogCodes.SYSTEM.ACCOUNT_BAR_CACHE_ERROR
  })
}

/** @import { AnyRequest } from '@defra/forms-engine-plugin/engine/types.js' */
/** @typedef {{ name: string | null, organisationName: string | null }} AccountBarNames */
