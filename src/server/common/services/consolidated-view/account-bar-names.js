import { logHandledError } from '../../helpers/logging/handled-error.js'
import { LogCodes } from '../../helpers/logging/log.js'

const fields = /** @type {const} */ (['organisationName', 'first', 'last'])

/** @param {AnyRequest} request */
function cacheKey(request) {
  const { sessionId, sbi, crn } = request.auth?.credentials ?? {}
  if (request.auth?.isAuthenticated && sessionId && sbi && crn) {
    // Keep these writes independent of the auth cache entry and token refresh.
    return `account-bar:${sessionId}:${sbi}:${crn}`
  }
  return undefined
}

/**
 * @param {AnyRequest} request
 * @returns {Promise<AccountBarNames | undefined>}
 */
export async function readAccountBarNames(request) {
  const key = cacheKey(request)
  if (!key) {
    return undefined
  }

  return request.app.accountBarNames ?? readSharedNames(request, key)
}

/**
 * @param {AnyRequest} request
 * @param {string} key
 * @returns {Promise<AccountBarNames | undefined>}
 */
async function readSharedNames(request, key) {
  try {
    const entries = await Promise.all(
      fields.map(async (field) => {
        const cached = /** @type {{ value: string | null } | null | undefined} */ (
          await request.server.app.cache.get(`${key}:${field}`)
        )
        // Wrap values so an explicit null is distinct from a cache miss.
        return cached ? /** @type {const} */ ([field, cached.value]) : undefined
      })
    )
    const names = Object.fromEntries(entries.filter((entry) => entry !== undefined))
    return Object.keys(names).length ? names : undefined
  } catch (error) {
    logCacheError(error, request)
    return undefined
  }
}

/**
 * @param {AccountBarNameParts | null | undefined} customerName
 * @param {(path: string[]) => boolean} failed
 * @returns {AccountBarNameParts}
 */
function getCustomerNameParts(customerName, failed) {
  const names = /** @type {AccountBarNameParts} */ ({})
  const failedName = customerName === null && failed(['customer', 'info', 'name'])
  for (const part of /** @type {const} */ (['first', 'last'])) {
    const value = customerName === null ? null : customerName?.[part]
    if (value !== undefined && !failedName && !failed(['customer', 'info', 'name', part])) {
      names[part] = typeof value === 'string' ? value.trim() || null : null
    }
  }
  return names
}

/**
 * @param {AnyRequest} request
 * @param {{ business?: { info?: { name?: string | null } }, customer?: { info?: { name?: AccountBarNameParts | null } } } | undefined} data
 * @param {{ fillMissingOnly?: boolean, errors?: GraphQLError[] }} [options]
 * @returns {Promise<AccountBarNames | undefined>}
 */
export async function cacheAccountBarNames(request, data, { fillMissingOnly = false, errors = [] } = {}) {
  const key = cacheKey(request)
  if (!key) {
    return undefined
  }

  const businessName = data?.business?.info?.name
  const customerName = data?.customer?.info?.name
  // A failed field (or its parent) must not clear a previously resolved value.
  /** @param {string[]} path */
  const failed = (path) =>
    errors.some(
      ({ path: errorPath }) =>
        errorPath &&
        (errorPath.every((part, index) => path[index] === part) ||
          path.every((part, index) => errorPath[index] === part))
    )

  const fresh = /** @type {AccountBarNames} */ (getCustomerNameParts(customerName, failed))
  if (businessName !== undefined && !failed(['business', 'info', 'name'])) {
    fresh.organisationName = typeof businessName === 'string' ? businessName.trim() || null : null
  }

  if (!Object.keys(fresh).length) {
    return undefined
  }

  // Use the current shared values for merging, rather than an older request snapshot.
  const cached = { ...request.app.accountBarNames, ...(await readSharedNames(request, key)) }
  const names = fillMissingOnly ? { ...fresh, ...cached } : { ...cached, ...fresh }
  request.app.accountBarNames = names

  try {
    // Each field is independent: never write a value absent from this DAL response.
    await Promise.all(
      fields
        .filter((field) => fresh[field] !== undefined && (!fillMissingOnly || cached[field] === undefined))
        .map((field) => request.server.app.cache.set(`${key}:${field}`, { value: fresh[field] }))
    )
  } catch (error) {
    logCacheError(error, request)
  }
  return names
}

/**
 * The account bar always displays first and last, independently of a scheme's query.
 * @param {AccountBarNames | undefined} names
 * @returns {AccountBarDisplayNames | undefined}
 */
export function formatAccountBarNames(names) {
  if (!names) {
    return undefined
  }
  return {
    organisationName: names.organisationName,
    name:
      names.first !== undefined || names.last !== undefined
        ? [names.first, names.last].filter(Boolean).join(' ') || null
        : undefined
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
    await Promise.all(fields.map((field) => request.server.app.cache.drop(`${key}:${field}`)))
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
/** @import { GraphQLError } from './consolidated-view.service.js' */
/** @typedef {{ first?: string | null, last?: string | null }} AccountBarNameParts */
/** @typedef {AccountBarNameParts & { organisationName?: string | null }} AccountBarNames */
/** @typedef {{ name?: string | null, organisationName?: string | null }} AccountBarDisplayNames */
