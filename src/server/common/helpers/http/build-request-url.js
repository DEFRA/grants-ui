/**
 * Query string values: primitives only, serialised with toString().
 * Arrays are also accepted and serialise comma-joined, as Array.prototype.toString does.
 * @typedef {Record<string, unknown>} QueryParams
 */

/**
 * Builds a full request URL including query parameters (if provided).
 * Null and undefined values are omitted.
 *
 * @param {string} url - Base API URL
 * @param {QueryParams} [queryParams] - Optional query parameters
 * @returns {string} Fully constructed URL
 */
export function buildRequestUrl(url, queryParams) {
  if (!queryParams) {
    return url
  }

  const searchParams = new URLSearchParams()

  Object.entries(queryParams).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      searchParams.append(key, value.toString())
    }
  })

  const query = searchParams.toString()
  return query ? `${url}?${query}` : url
}
