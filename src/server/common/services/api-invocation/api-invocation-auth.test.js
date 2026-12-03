import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { getServiceToken, getWebIdentityTokenProvider } from '~/src/server/common/helpers/auth/service-token.js'
import { clearCachedApiAuthProviders, resolveAuthHeaders } from './api-invocation-auth.js'
import { ExternalApiError } from '~/src/server/common/utils/errors/ExternalApiError.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'

vi.mock('~/src/server/common/helpers/auth/service-token.js', () => ({
  getWebIdentityTokenProvider: vi.fn(),
  getServiceToken: vi.fn()
}))

const CDP_URL = 'https://grants-scoring-api.dev.cdp-int.defra.cloud'
const STS = { strategy: 'aws-sts', audience: 'grants-scoring-api' }

describe('resolveAuthHeaders', () => {
  /** @type {Record<string, unknown>} */
  let settings

  beforeEach(() => {
    clearCachedApiAuthProviders()
    vi.mocked(getWebIdentityTokenProvider).mockReset()
    vi.mocked(getServiceToken).mockReset()
    settings = { cdpEnvironment: 'dev' }
    const originalGet = config.get.bind(config)
    vi.spyOn(config, 'get').mockImplementation((key) => (key in settings ? settings[key] : originalGet(key)))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  describe('aws-sts', () => {
    it('sends the Web Identity token as a Bearer token to a CDP host', async () => {
      const provider = { getCredentials: vi.fn() }
      vi.mocked(getWebIdentityTokenProvider).mockReturnValue(/** @type {any} */ (provider))
      vi.mocked(getServiceToken).mockResolvedValue('sts-token')

      await expect(resolveAuthHeaders(STS, CDP_URL)).resolves.toEqual({ Authorization: 'Bearer sts-token' })
      expect(getWebIdentityTokenProvider).toHaveBeenCalledWith('grants-scoring-api', 20_000)
      expect(getServiceToken).toHaveBeenCalledWith(provider, 'grants-scoring-api', 'grants-scoring-api')
    })

    it('caches one provider per audience', async () => {
      vi.mocked(getWebIdentityTokenProvider).mockImplementation(() => /** @type {any} */ ({}))
      vi.mocked(getServiceToken).mockResolvedValue('sts-token')

      await resolveAuthHeaders(STS, CDP_URL)
      await resolveAuthHeaders(STS, CDP_URL)
      await resolveAuthHeaders(
        { strategy: 'aws-sts', audience: 'other-api' },
        'https://other-api.dev.cdp-int.defra.cloud'
      )

      expect(getWebIdentityTokenProvider).toHaveBeenCalledTimes(2)
      expect(getWebIdentityTokenProvider).toHaveBeenNthCalledWith(1, 'grants-scoring-api', 20_000)
      expect(getWebIdentityTokenProvider).toHaveBeenNthCalledWith(2, 'other-api', 20_000)
      expect(getServiceToken).toHaveBeenCalledTimes(3)
    })

    it.each([
      'https://scoring.example.com',
      'https://evil.cdp-int.defra.cloud.example.com',
      'http://grants-scoring-api.dev.cdp-int.defra.cloud'
    ])('refuses %s outside local before fetching a token', async (baseUrl) => {
      const error = await resolveAuthHeaders(STS, baseUrl).catch((caught) => caught)

      expect(error).toBeInstanceOf(SystemError)
      expect(error.message).toContain('aws-sts token refused for a host outside *.cdp-int.defra.cloud')
      expect(getWebIdentityTokenProvider).not.toHaveBeenCalled()
      expect(getServiceToken).not.toHaveBeenCalled()
    })

    it('allows the mockserver in local, where the MockProvider issues a fake token', async () => {
      settings.cdpEnvironment = 'local'
      vi.mocked(getWebIdentityTokenProvider).mockReturnValue(/** @type {any} */ ({}))
      vi.mocked(getServiceToken).mockResolvedValue('mock-token')

      await expect(resolveAuthHeaders(STS, 'http://mockserver:1080')).resolves.toEqual({
        Authorization: 'Bearer mock-token'
      })
    })

    it('throws an ExternalApiError rather than sending a request without a token', async () => {
      vi.mocked(getWebIdentityTokenProvider).mockReturnValue(/** @type {any} */ ({}))
      vi.mocked(getServiceToken).mockResolvedValue(undefined)

      const error = await resolveAuthHeaders(STS, CDP_URL).catch((caught) => caught)

      expect(error).toBeInstanceOf(ExternalApiError)
      expect(error.details).toMatchObject({ reason: 'service_token_unavailable', endpoint: CDP_URL })
    })
  })

  describe('api-key', () => {
    const API_KEY = {
      strategy: 'api-key',
      clientIdEnv: 'API_CREDENTIALS_FOO_CLIENT_ID',
      clientSecretEnv: 'API_CREDENTIALS_FOO_CLIENT_SECRET'
    }

    it('sends a Basic header built from the named environment variables', async () => {
      vi.stubEnv('API_CREDENTIALS_FOO_CLIENT_ID', 'client-id')
      vi.stubEnv('API_CREDENTIALS_FOO_CLIENT_SECRET', 's3cr3t:with-colon')

      const headers = await resolveAuthHeaders(API_KEY, 'https://api.example.com')

      expect(headers).toEqual({
        Authorization: `Basic ${Buffer.from('client-id:s3cr3t:with-colon').toString('base64')}`
      })
      expect(Buffer.from(headers.Authorization.replace('Basic ', ''), 'base64').toString()).toBe(
        'client-id:s3cr3t:with-colon'
      )
    })

    it('reads the credentials at call time', async () => {
      vi.stubEnv('API_CREDENTIALS_FOO_CLIENT_ID', 'first')
      vi.stubEnv('API_CREDENTIALS_FOO_CLIENT_SECRET', 'secret')
      await resolveAuthHeaders(API_KEY, 'https://api.example.com')
      vi.stubEnv('API_CREDENTIALS_FOO_CLIENT_ID', 'second')

      const headers = await resolveAuthHeaders(API_KEY, 'https://api.example.com')

      expect(headers.Authorization).toBe(`Basic ${Buffer.from('second:secret').toString('base64')}`)
    })

    it('throws a SystemError naming, but not revealing, missing credentials', async () => {
      vi.stubEnv('API_CREDENTIALS_FOO_CLIENT_ID', 'client-id')
      vi.stubEnv('API_CREDENTIALS_FOO_CLIENT_SECRET', '')

      const error = await resolveAuthHeaders(API_KEY, 'https://api.example.com').catch((caught) => caught)

      expect(error).toBeInstanceOf(SystemError)
      expect(error.message).toBe(
        'Cannot authenticate the API call: api-key credentials are not set: API_CREDENTIALS_FOO_CLIENT_SECRET'
      )
    })
  })

  it('sends no auth header for none', async () => {
    await expect(resolveAuthHeaders({ strategy: 'none' }, 'https://api.example.com')).resolves.toEqual({})
  })

  it('rejects an unknown strategy', async () => {
    await expect(
      resolveAuthHeaders(/** @type {any} */ ({ strategy: 'toString' }), 'https://api.example.com')
    ).rejects.toThrow('unknown auth strategy toString')
  })
})
