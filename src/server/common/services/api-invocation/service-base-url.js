import { config } from '~/src/config/config.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { CDP_HOST_SUFFIX } from '~/src/server/common/helpers/http/cdp-url.js'

/**
 * Resolves the base URL (origin) of a configured API.
 *
 * 1. `baseUrlEnv`, when allowed and that environment variable is set.
 * 2. Otherwise `cdpService`: `https://<cdpService>.<cdpEnvironment>.cdp-int.defra.cloud`,
 *    or the `apiInvocation.localCdpServiceUrl` setting (the mockserver) when running locally.
 *
 * Outside local the result must be https.
 * @param {import('./api-invocation-config.js').ApiInvocationService} service
 * @param {{ allowEnvOverride?: boolean }} [options] - false makes the CDP URL win, so an env var cannot redirect the call.
 * @returns {string} The origin, without a trailing slash
 * @throws {SystemError}
 */
export function resolveServiceBaseUrl(service, { allowEnvOverride = true } = {}) {
  const cdpEnvironment = config.get('cdpEnvironment')
  const isLocal = cdpEnvironment === 'local'
  const fromEnv = allowEnvOverride && service.baseUrlEnv ? process.env[service.baseUrlEnv] : undefined

  let baseUrl
  if (fromEnv) {
    baseUrl = fromEnv
  } else if (service.cdpService) {
    baseUrl = isLocal ? localServiceUrl() : `https://${service.cdpService}.${cdpEnvironment}${CDP_HOST_SUFFIX}`
  } else {
    throw baseUrlError(`environment variable ${service.baseUrlEnv} is not set and no cdpService is configured`)
  }

  const origin = toOrigin(baseUrl)
  if (!isLocal && !origin.startsWith('https://')) {
    throw baseUrlError(`base URL must use https outside local, got ${origin}`)
  }
  return origin
}

/**
 * @returns {string}
 */
function localServiceUrl() {
  const value = config.get('apiInvocation.localCdpServiceUrl')
  if (!value) {
    throw baseUrlError('LOCAL_CDP_SERVICE_URL is not set, so cdpService cannot resolve locally')
  }
  return value
}

/**
 * @param {string} baseUrl
 * @returns {string}
 */
function toOrigin(baseUrl) {
  let url
  try {
    url = new URL(baseUrl)
  } catch {
    throw baseUrlError('base URL is not a valid URL')
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw baseUrlError('base URL must be a scheme and host with an optional port, and no path')
  }
  return url.origin
}

/** @param {string} detail */
function baseUrlError(detail) {
  return new SystemError({
    message: `Cannot resolve the API base URL: ${detail}`,
    source: 'resolveServiceBaseUrl',
    reason: 'api_base_url_invalid',
    status: 500
  })
}
