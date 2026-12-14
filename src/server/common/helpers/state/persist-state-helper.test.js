import { vi } from 'vitest'
import {
  createCustomMockConfig,
  createMockConfig,
  createMockConfigWithoutEndpoint,
  ERROR_MESSAGES,
  HTTP_STATUS,
  MOCK_STATE_DATA,
  TEST_USER_IDS
} from './test-helpers/auth-test-helpers.js'
import { createMockFetchResponse } from '~/src/__mocks__/hapi-mocks.js'
import { createApiHeadersForGrantsUiBackend } from '../auth/backend-auth-helper.js'

vi.mock('../auth/backend-auth-helper.js', () => ({
  createApiHeadersForGrantsUiBackend: vi.fn(({ lockToken }) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${Buffer.from('test').toString('base64')}`
  }))
}))

const mockParseSessionKey = vi.fn()
vi.mock('./get-cache-key-helper.js', () => ({
  parseSessionKey: mockParseSessionKey
}))

global.fetch = vi.fn()

vi.doMock('../logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__')
  return mockLogHelper()
})

let persistStateToApi
let log
let debug
let LogCodes

describe('persistStateToApi', () => {
  const key = `${TEST_USER_IDS.BUSINESS_ID}:${TEST_USER_IDS.GRANT_ID}`
  const testState = MOCK_STATE_DATA.WITH_STEP

  beforeEach(() => {
    mockParseSessionKey.mockReturnValue({
      sbi: TEST_USER_IDS.ORGANISATION_ID,
      grantCode: TEST_USER_IDS.GRANT_ID
    })
  })

  describe('With backend configured correctly', () => {
    beforeEach(async () => {
      vi.resetModules()
      vi.doMock('~/src/config/config.js', createMockConfig)
      const helper = await import('~/src/server/common/helpers/state/persist-state-helper.js')
      persistStateToApi = helper.persistStateToApi
      const logModule = await import('../logging/log.js')
      log = logModule.log
      debug = logModule.debug
      LogCodes = logModule.LogCodes
      vi.clearAllMocks()
    })

    afterEach(() => {
      vi.doUnmock('~/src/config/config.js')
    })

    it('persists state successfully when response is ok', async () => {
      fetch.mockResolvedValue(createMockFetchResponse())

      await expect(persistStateToApi(testState, key)).resolves.toBe(true)

      const expectedBody = JSON.stringify({
        sbi: TEST_USER_IDS.ORGANISATION_ID,
        grantCode: TEST_USER_IDS.GRANT_ID,
        state: testState
      })

      expect(fetch).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledWith(
        expect.stringMatching(/\/state\/$/),
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            Authorization: expect.stringMatching(/^Bearer [A-Za-z0-9+/]+=*$/)
          }),
          body: expectedBody
        })
      )

      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG,
        expect.objectContaining({
          endpoint: expect.stringContaining('/state/'),
          identity: `${TEST_USER_IDS.BUSINESS_ID}:${TEST_USER_IDS.GRANT_ID}`,
          summary: {
            hasReference: Boolean(testState?.$$__referenceNumber),
            keyCount: Object.keys(testState).length
          }
        })
      )
    })

    it.each([401, 423, 500])('rejects HTTP %s when creation requires a successful save', async (status) => {
      fetch.mockResolvedValue(createMockFetchResponse({ ok: false, status }))
      await expect(persistStateToApi(testState, key, { failOnError: true })).rejects.toMatchObject({
        details: { status: 502, reason: `Backend returned HTTP ${status}` }
      })
      expect(log).not.toHaveBeenCalledWith(LogCodes.SYSTEM.EXTERNAL_API_ERROR, expect.anything())
    })

    it('preserves the network failure when creation requires a successful save', async () => {
      const cause = new Error('Connection refused')
      fetch.mockRejectedValue(cause)
      try {
        await persistStateToApi(testState, key, { failOnError: true })
        expect.fail('Expected save to fail')
      } catch (error) {
        expect(error.details).toMatchObject({ status: 502, reason: 'Backend request failed' })
        expect(error.causeErrors.size).toBe(1)
      }
      expect(debug).not.toHaveBeenCalled()
    })

    it('resolves a successful strict save', async () => {
      fetch.mockResolvedValue(createMockFetchResponse())
      await expect(persistStateToApi(testState, key, { failOnError: true })).resolves.toBe(true)
    })

    it('logs error when response is not ok', async () => {
      const failedResponse = createMockFetchResponse({ ok: false, status: 500, statusText: 'Internal Server Error' })
      fetch.mockResolvedValue(failedResponse)

      await expect(persistStateToApi(testState, key)).resolves.toBe(false)

      expect(fetch).toHaveBeenCalledTimes(1)
      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.EXTERNAL_API_ERROR,
        expect.objectContaining({
          endpoint: expect.stringContaining('/state/'),
          identity: `${TEST_USER_IDS.BUSINESS_ID}:${TEST_USER_IDS.GRANT_ID}`,
          errorMessage: `${failedResponse.status} - ${failedResponse.statusText}`
        })
      )
    })

    it('logs error when fetch fails', async () => {
      const networkError = new Error(ERROR_MESSAGES.NETWORK_ERROR)
      fetch.mockRejectedValue(networkError)

      await expect(persistStateToApi(testState, key)).resolves.toBe(false)

      expect(fetch).toHaveBeenCalledTimes(1)
      expect(debug).toHaveBeenCalledWith(
        LogCodes.SYSTEM.EXTERNAL_API_ERROR,
        expect.objectContaining({
          endpoint: expect.stringContaining('/state/'),
          identity: `${TEST_USER_IDS.BUSINESS_ID}:${TEST_USER_IDS.GRANT_ID}`,
          errorMessage: networkError.message
        })
      )
    })

    it('handles null state and logs keyCount as 0', async () => {
      fetch.mockResolvedValue({ ok: true, status: HTTP_STATUS.OK })

      await persistStateToApi(null, key)

      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG,
        expect.objectContaining({
          summary: {
            hasReference: false,
            keyCount: 0
          }
        })
      )
    })

    it('records the creation date in the body only when one is given', async () => {
      fetch.mockResolvedValue(createMockFetchResponse())

      await persistStateToApi(testState, key, { createdAt: '2026-01-02T00:00:00.000Z' })
      await persistStateToApi(testState, key)

      expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ createdAt: '2026-01-02T00:00:00.000Z' })
      expect(JSON.parse(fetch.mock.calls[1][1].body)).not.toHaveProperty('createdAt')
    })

    it('saves a phase application in its phase, under the application it continues, and a default-phase one in no phase', async () => {
      fetch.mockResolvedValue(createMockFetchResponse())

      await persistStateToApi(testState, key, {
        phaseApplication: { phaseCode: 'claim', originalApplicationRef: 'APP-1' }
      })
      await persistStateToApi(testState, key, { phaseApplication: null })

      expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({
        phaseCode: 'claim',
        originalApplicationRef: 'APP-1'
      })
      expect(JSON.parse(fetch.mock.calls[1][1].body)).not.toHaveProperty('phaseCode')
      expect(JSON.parse(fetch.mock.calls[1][1].body)).not.toHaveProperty('originalApplicationRef')
    })

    it('passes the lockToken to createApiHeadersForGrantsUiBackend', async () => {
      const lockToken = 'LOCK-TOKEN-123'
      fetch.mockResolvedValue({ ok: true, status: 200 })

      await persistStateToApi(testState, key, { lockToken })

      expect(createApiHeadersForGrantsUiBackend).toHaveBeenCalledWith({ lockToken })
    })
  })

  describe('State size validation', () => {
    const smallLimit = 100

    beforeEach(async () => {
      vi.resetModules()
      vi.doMock('~/src/config/config.js', () =>
        createCustomMockConfig({ 'session.cache.maxDbStateSizeBytes': smallLimit })
      )
      const helper = await import('~/src/server/common/helpers/state/persist-state-helper.js')
      persistStateToApi = helper.persistStateToApi
      const logModule = await import('../logging/log.js')
      log = logModule.log
      LogCodes = logModule.LogCodes
      vi.clearAllMocks()
    })

    afterEach(() => {
      vi.doUnmock('~/src/config/config.js')
    })

    it('throws an error and does not call fetch when state exceeds size limit', async () => {
      const largeState = { data: 'x'.repeat(200) }

      await expect(persistStateToApi(largeState, key)).rejects.toThrow(
        /State payload size \(\d+ bytes\) exceeds limit \(\d+ bytes\)/
      )

      expect(fetch).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.STATE_SIZE_EXCEEDED,
        expect.objectContaining({
          size: expect.any(Number),
          limit: smallLimit,
          sessionKey: key
        })
      )
    })

    it('persists state normally when within size limit', async () => {
      fetch.mockResolvedValue(createMockFetchResponse())
      const smallState = { a: 1 }

      await persistStateToApi(smallState, key)

      expect(fetch).toHaveBeenCalledTimes(1)
    })
  })

  describe('With backend not configured', () => {
    beforeEach(async () => {
      vi.clearAllMocks()
      vi.resetModules()
      vi.doMock('~/src/config/config.js', createMockConfigWithoutEndpoint)
      const helper = await import('~/src/server/common/helpers/state/persist-state-helper.js')
      persistStateToApi = helper.persistStateToApi
      const logModule = await import('../logging/log.js')
      log = logModule.log
      vi.clearAllMocks()
    })

    afterEach(() => {
      vi.doUnmock('~/src/config/config.js')
    })

    it('rejects a strict save when the backend endpoint is not configured', async () => {
      await expect(persistStateToApi(testState, key, { failOnError: true })).rejects.toMatchObject({
        details: { status: 503 }
      })
      expect(fetch).not.toHaveBeenCalled()
    })

    it('should return early when backend endpoint is not configured', async () => {
      const testState = MOCK_STATE_DATA.WITH_STEP

      await expect(persistStateToApi(testState, key)).resolves.toBe(false)

      expect(fetch).not.toHaveBeenCalled()
      expect(log).not.toHaveBeenCalled()
    })
  })
})
