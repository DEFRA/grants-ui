import { config } from '~/src/config/config.js'
import { retry } from '~/src/server/common/helpers/retry.js'
import { buildRequestUrl } from '~/src/server/common/helpers/http/build-request-url.js'
import { resolveAuthHeaders } from './api-invocation-auth.js'
import { readStatePath } from '~/src/server/common/helpers/state/with-derived-state.js'
import { resolvePath } from '~/src/server/common/helpers/path-utils.js'
import { ExternalApiError } from '~/src/server/common/utils/errors/ExternalApiError.js'
import { resolveServiceBaseUrl } from './service-base-url.js'

/**
 * @typedef {import('./api-invocation-config.js').ApiInvocationConfig} ApiInvocationConfig
 * @typedef {{ url: string, method: 'GET' | 'POST', body?: Record<string, unknown> }} ApiRequest
 */

const TIMEOUT_MS = 30_000

/**
 * Builds the request for a configured API call. State values are read with the
 * same walk as the derived-state input snapshot, so what is sent is exactly
 * what freshness checks compare. Absent (undefined) values are omitted; query
 * parameters also omit null and join arrays with commas.
 * @param {Readonly<ApiInvocationConfig>} apiInvocation
 * @param {Record<string, unknown>} state
 * @param {string} baseUrl - The resolved origin.
 * @returns {ApiRequest}
 */
export function buildApiRequest(apiInvocation, state, baseUrl) {
  const endpoint = new URL(apiInvocation.path, baseUrl).href
  const url = buildRequestUrl(endpoint, mapFromState(apiInvocation.query, state))

  if (apiInvocation.method === 'GET') {
    return { url, method: 'GET' }
  }
  return { url, method: 'POST', body: mapFromState(apiInvocation.body, state) }
}

/**
 * Calls a configured API and maps its response to the page's derived-state keys.
 * Upstream and network failures throw ExternalApiError; nothing is logged here,
 * the global error handler logs and renders the error page.
 * @param {Readonly<ApiInvocationConfig>} apiInvocation
 * @param {Record<string, unknown>} state
 * @returns {Promise<Record<string, unknown>>}
 * @throws {ExternalApiError}
 */
export async function callConfiguredApi(apiInvocation, state) {
  // Outside local an env var must never redirect an STS token: the CDP URL always wins.
  const allowEnvOverride = apiInvocation.auth.strategy !== 'aws-sts' || config.get('cdpEnvironment') === 'local'
  const baseUrl = resolveServiceBaseUrl(apiInvocation.service, { allowEnvOverride })
  const request = buildApiRequest(apiInvocation, state, baseUrl)
  const { origin, pathname } = new URL(apiInvocation.path, baseUrl)
  const context = {
    // Origin and path only: the query string carries user answers and must not be logged.
    endpoint: `${origin}${pathname}`,
    service: apiInvocation.service.cdpService ?? apiInvocation.service.baseUrlEnv
  }

  const headers = {
    ...(await resolveAuthHeaders(apiInvocation.auth, baseUrl)),
    'Content-Type': 'application/json'
  }

  let response
  try {
    response = await retry(
      () =>
        fetch(request.url, {
          method: request.method,
          headers,
          // A redirect would forward user answers to a host that passed none of the checks.
          redirect: 'error',
          ...(request.body ? { body: JSON.stringify(request.body) } : {})
        }),
      { timeout: TIMEOUT_MS, checkFetchResponse: true, serviceName: 'callConfiguredApi' }
    )
  } catch (error) {
    throw new ExternalApiError({
      message: 'Configured API request failed',
      source: 'callConfiguredApi',
      reason: 'api_request_failure',
      status: 500,
      ...context
    }).from(error)
  }

  if (!response.ok) {
    const upstream = await response.json().catch(() => undefined)
    const upstreamMessage = upstream?.message ? ` - ${upstream.message}` : ''
    throw new ExternalApiError({
      message: `${response.status} ${response.statusText}${upstreamMessage}`,
      source: 'callConfiguredApi',
      reason: 'api_http_failure',
      status: 500,
      upstreamStatus: response.status,
      ...context
    })
  }

  let payload
  try {
    payload = await response.json()
  } catch (error) {
    throw new ExternalApiError({
      message: 'Configured API returned an invalid JSON response',
      source: 'callConfiguredApi',
      reason: 'api_invalid_response',
      status: 500,
      ...context
    }).from(error)
  }

  return mapResponse(apiInvocation.response, payload, context)
}

/**
 * @param {Readonly<Record<string, string>> | undefined} mapping - field -> state path
 * @param {Record<string, unknown>} state
 * @returns {Record<string, unknown>}
 */
function mapFromState(mapping, state) {
  /** @type {Record<string, unknown>} */
  const values = {}
  for (const [field, path] of Object.entries(mapping ?? {})) {
    const value = readStatePath(state, path)
    if (value !== undefined) {
      values[field] = value
    }
  }
  return values
}

/**
 * @param {Readonly<Record<string, string>>} mapping - state key -> response field path
 * @param {unknown} payload
 * @param {{ endpoint: string, service?: string }} context
 * @returns {Record<string, unknown>}
 */
function mapResponse(mapping, payload, context) {
  /** @type {Record<string, unknown>} */
  const answers = {}
  for (const [stateKey, fieldPath] of Object.entries(mapping)) {
    const value = resolvePath(payload, fieldPath)
    if (value === undefined || value === null) {
      throw new ExternalApiError({
        message: `Configured API response is missing ${fieldPath}`,
        source: 'callConfiguredApi',
        reason: 'response_field_missing',
        status: 500,
        ...context
      })
    }
    answers[stateKey] = value
  }
  return answers
}
