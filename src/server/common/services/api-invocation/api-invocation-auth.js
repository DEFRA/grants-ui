import { config } from '~/src/config/config.js'
import { getServiceToken, getWebIdentityTokenProvider } from '~/src/server/common/helpers/auth/service-token.js'
import { isCdpHttpsUrl } from '~/src/server/common/helpers/http/cdp-url.js'
import { ExternalApiError } from '~/src/server/common/utils/errors/ExternalApiError.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'

/**
 * Auth for API calls configured by a page's `apiInvocation` block only. Other
 * outbound clients keep their own auth helpers in helpers/auth.
 */

/**
 * @typedef {import('./api-invocation-config.js').ApiInvocationAuth} ApiInvocationAuth
 * @typedef {(auth: ApiInvocationAuth, baseUrl: string) => Promise<Record<string, string>>} AuthStrategy
 */

const REFRESH_MS = 20_000

/** @type {Map<string, ReturnType<typeof getWebIdentityTokenProvider>>} */
const webIdentityTokenProviders = new Map()

/**
 * Resets the cached token providers. Test-only.
 * @returns {void}
 */
export function clearCachedApiAuthProviders() {
  webIdentityTokenProviders.clear()
}

/**
 * AWS STS Web Identity token, sent as a Bearer token. One cached provider per audience.
 * Outside local the token is only ever sent to a CDP-hosted https URL.
 * @type {AuthStrategy}
 */
async function awsSts(auth, baseUrl) {
  const audience = /** @type {string} */ (auth.audience)
  if (config.get('cdpEnvironment') !== 'local' && !isCdpHttpsUrl(baseUrl)) {
    throw authError(`aws-sts token refused for a host outside *.cdp-int.defra.cloud: ${new URL(baseUrl).host}`)
  }

  let provider = webIdentityTokenProviders.get(audience)
  if (!provider) {
    provider = getWebIdentityTokenProvider(audience, REFRESH_MS)
    webIdentityTokenProviders.set(audience, provider)
  }

  const token = await getServiceToken(provider, audience, audience)
  if (!token) {
    throw new ExternalApiError({
      message: `No Web Identity token available for audience ${audience}`,
      source: 'resolveAuthHeaders.awsSts',
      reason: 'service_token_unavailable',
      status: 500,
      service: audience,
      endpoint: baseUrl
    })
  }
  return { Authorization: `Bearer ${token}` }
}

/**
 * Basic auth from two named API_CREDENTIALS_* environment variables, read at call time.
 * @type {AuthStrategy}
 */
async function apiKey(auth) {
  const clientIdEnv = /** @type {string} */ (auth.clientIdEnv)
  const clientSecretEnv = /** @type {string} */ (auth.clientSecretEnv)
  const clientId = process.env[clientIdEnv]
  const clientSecret = process.env[clientSecretEnv]
  if (!clientId || !clientSecret) {
    const missing = [!clientId && clientIdEnv, !clientSecret && clientSecretEnv].filter(Boolean).join(', ')
    throw authError(`api-key credentials are not set: ${missing}`)
  }
  const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
  return { Authorization: `Basic ${credentials}` }
}

/** @type {AuthStrategy} */
async function none() {
  return {}
}

/** @type {Readonly<Record<string, AuthStrategy>>} */
const AUTH_STRATEGIES = Object.freeze({
  'aws-sts': awsSts,
  'api-key': apiKey,
  none
})

/**
 * Builds the auth headers for a configured API call.
 * @param {ApiInvocationAuth} auth
 * @param {string} baseUrl - The resolved origin the request will be sent to.
 * @returns {Promise<Record<string, string>>}
 */
export async function resolveAuthHeaders(auth, baseUrl) {
  const strategy = Object.hasOwn(AUTH_STRATEGIES, auth.strategy) ? AUTH_STRATEGIES[auth.strategy] : undefined
  if (!strategy) {
    throw authError(`unknown auth strategy ${auth.strategy}`)
  }
  return strategy(auth, baseUrl)
}

/** @param {string} detail */
function authError(detail) {
  return new SystemError({
    message: `Cannot authenticate the API call: ${detail}`,
    source: 'resolveAuthHeaders',
    reason: 'api_auth_invalid',
    status: 500
  })
}
