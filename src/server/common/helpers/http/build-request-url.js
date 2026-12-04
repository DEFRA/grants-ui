import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'

/**
 * Query string values: primitives, serialised with toString().
 * Arrays are also accepted and serialise comma-joined, as Array.prototype.toString does.
 * Any other object is rejected rather than sent as `[object Object]`.
 * @typedef {Record<string, unknown>} QueryParams
 */

const PRIMITIVE_TYPES = new Set(['string', 'number', 'boolean', 'bigint'])

/**
 * @param {unknown} value
 * @returns {value is string | number | boolean | bigint}
 */
const isPrimitive = (value) => PRIMITIVE_TYPES.has(typeof value)

/**
 * @param {string} key
 * @param {unknown} value - Neither null nor undefined.
 * @returns {string}
 */
function toQueryValue(key, value) {
  if (isPrimitive(value) || Array.isArray(value)) {
    return value.toString()
  }
  // The value may hold user answers, so only the parameter name is reported.
  throw new SystemError({
    message: `Query parameter ${key} is not a primitive or an array`,
    source: 'buildRequestUrl',
    reason: 'query_value_not_serialisable',
    status: 500
  })
}

/**
 * Builds a full request URL including query parameters (if provided).
 * Null and undefined values are omitted.
 *
 * @param {string} url - Base API URL
 * @param {QueryParams} [queryParams] - Optional query parameters
 * @returns {string} Fully constructed URL
 * @throws {SystemError} When a value is an object other than an array.
 */
export function buildRequestUrl(url, queryParams) {
  if (!queryParams) {
    return url
  }

  const searchParams = new URLSearchParams()

  Object.entries(queryParams).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      searchParams.append(key, toQueryValue(key, value))
    }
  })

  const query = searchParams.toString()
  if (!query) {
    return url
  }
  const separator = url.includes('?') ? '&' : '?'
  return `${url}${separator}${query}`
}
