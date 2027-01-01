import { config } from '~/src/config/config.js'
import { retry } from '~/src/server/common/helpers/retry.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'

const EARLY_REFRESH_MS = 60_000
const DEFAULT_TOKEN_LIFETIME_SECONDS = 3600

/** @type {{ token: string | null, expiresAt: number, inFlight: Promise<string> | null }} */
let tokenState = { token: null, expiresAt: 0, inFlight: null }

/**
 * Resets the cached Cognito token. Test-only.
 * @returns {void}
 */
export function clearSfdCognitoToken() {
  tokenState = { token: null, expiresAt: 0, inFlight: null }
}

/**
 * Requests a new access token from the AWS Cognito token endpoint using the OAuth2
 * client-credentials grant. The SFD object processor validates the token against the
 * Cognito User Pool JWKS and checks the token's `client_id` against its allowlist.
 * @returns {Promise<string>}
 */
async function requestToken() {
  const tokenUrl = config.get('sfdDocuments.auth.tokenUrl')
  const clientId = config.get('sfdDocuments.auth.clientId')
  const clientSecret = config.get('sfdDocuments.auth.clientSecret')
  const scope = config.get('sfdDocuments.auth.scope')

  try {
    if (!tokenUrl || !clientId || !clientSecret) {
      throw new Error('Cognito tokenUrl, clientId and clientSecret must be configured')
    }

    const body = new URLSearchParams({ grant_type: 'client_credentials' })
    if (scope) {
      body.set('scope', scope)
    }

    const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
    const response = await retry(
      () =>
        fetch(tokenUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: `Basic ${credentials}`
          },
          body
        }),
      {
        timeout: 10000,
        checkFetchResponse: true,
        // A 4xx means the client credentials are wrong; retrying will not help.
        shouldRetry: (error) => !/^HTTP 4\d\d$/.test(error.message),
        serviceName: 'SfdCognitoToken.requestToken'
      }
    )

    if (!response.ok) {
      /** @type {Error & { status?: number }} */
      const error = new Error(`Cognito token request failed: ${response.status} ${response.statusText}`)
      error.status = response.status
      throw error
    }

    const data = await response.json()
    if (typeof data.access_token !== 'string') {
      throw new TypeError('Invalid Cognito token response: missing access_token')
    }

    tokenState.token = data.access_token
    tokenState.expiresAt = Date.now() + Number(data.expires_in ?? DEFAULT_TOKEN_LIFETIME_SECONDS) * 1000
    return data.access_token
  } catch (error) {
    throw new SfdDocumentsServiceError({
      message: 'Failed to obtain Cognito token for the SFD object processor',
      source: 'SfdCognitoToken.requestToken',
      reason: 'sfd_cognito_token_failure',
      status: 500,
      endpoint: 'Cognito token endpoint',
      service: 'fcp-sfd-object-processor',
      upstreamStatus: /** @type {{ status?: number }} */ (error).status
    }).from(/** @type {Error} */ (error))
  }
}

/**
 * Returns a cached Cognito access token for the SFD object processor, refreshing it shortly
 * before expiry. Concurrent callers share a single in-flight token request.
 * Returns undefined when auth is disabled (local development).
 * @returns {Promise<string | undefined>}
 */
export async function getSfdCognitoToken() {
  if (!config.get('sfdDocuments.auth.enabled')) {
    return undefined
  }

  if (tokenState.token && Date.now() < tokenState.expiresAt - EARLY_REFRESH_MS) {
    return tokenState.token
  }

  if (!tokenState.inFlight) {
    tokenState.inFlight = requestToken().finally(() => {
      tokenState.inFlight = null
    })
  }

  return tokenState.inFlight
}
