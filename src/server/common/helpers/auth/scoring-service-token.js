import { getCachedWebIdentityTokenProvider, getServiceToken } from '~/src/server/common/helpers/auth/service-token.js'
import { config } from '~/src/config/config.js'

/**
 * Returns a valid AWS STS Web Identity token for grants-scoring-api,
 * refreshing it if expired. Sent as the raw Bearer token - no second
 * exchange with an identity provider, unlike the Entra flow.
 * @returns {Promise<string | undefined>} A valid Web Identity token
 */
export async function getScoringServiceToken() {
  const audience = config.get('scoring.serviceAuth.audience')
  const provider = getCachedWebIdentityTokenProvider(audience)
  return getServiceToken(provider, audience, 'grants-scoring-api')
}
