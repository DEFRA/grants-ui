import { vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { getCachedWebIdentityTokenProvider, getServiceToken } from './service-token.js'
import { getScoringServiceToken } from './scoring-service-token.js'

vi.mock('~/src/config/config.js', () => ({
  config: {
    get: vi.fn()
  }
}))

vi.mock('./service-token.js', () => ({
  getCachedWebIdentityTokenProvider: vi.fn(),
  getServiceToken: vi.fn()
}))

describe('scoring-service-token', () => {
  beforeEach(() => {
    config.get.mockReturnValue('grants-scoring-api')
    getCachedWebIdentityTokenProvider.mockClear()
    getServiceToken.mockClear()
  })

  describe('getScoringServiceToken', () => {
    test('uses the cached provider for the configured audience', async () => {
      const mockProvider = { getCredentials: vi.fn() }
      getCachedWebIdentityTokenProvider.mockReturnValue(mockProvider)
      getServiceToken.mockResolvedValue('a-token')

      const token = await getScoringServiceToken()

      expect(token).toBe('a-token')
      expect(config.get).toHaveBeenCalledWith('scoring.serviceAuth.audience')
      expect(getCachedWebIdentityTokenProvider).toHaveBeenCalledWith('grants-scoring-api')
      expect(getServiceToken).toHaveBeenCalledWith(mockProvider, 'grants-scoring-api', 'grants-scoring-api')
    })
  })
})
