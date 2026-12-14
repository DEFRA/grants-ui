import { vi } from 'vitest'
import {
  createMockConfig,
  createMockConfigWithoutEndpoint,
  TEST_BACKEND_URL,
  TEST_USER_IDS
} from '../state/test-helpers/auth-test-helpers.js'
import { createMockFetchResponse } from '~/src/__mocks__/hapi-mocks.js'

global.fetch = vi.fn()

vi.doMock('../logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__')
  return mockLogHelper()
})

const mockCreateApiHeaders = vi.fn().mockReturnValue({
  'Content-Type': 'application/json',
  Authorization: 'Bearer test-token'
})
vi.doMock('../auth/backend-auth-helper.js', () => ({
  createApiHeadersForGrantsUiBackend: mockCreateApiHeaders
}))

const mockParseSessionKey = vi.fn()
vi.doMock('../state/get-cache-key-helper.js', () => ({
  parseSessionKey: mockParseSessionKey
}))

let updateApplicationStatus
let log
let debug
let LogCodes

const APPLICATION_STATUS = 'SUBMITTED'
const KEY = `${TEST_USER_IDS.ORGANISATION_ID}:${TEST_USER_IDS.GRANT_ID}`

const importHelperAndDeps = async () => {
  const helper = await import('~/src/server/common/helpers/status/update-application-status-helper.js')
  updateApplicationStatus = helper.updateApplicationStatus
  const logModule = await import('../logging/log.js')
  log = logModule.log
  debug = logModule.debug
  LogCodes = logModule.LogCodes
}

describe('updateApplicationStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockParseSessionKey.mockReturnValue({ sbi: TEST_USER_IDS.ORGANISATION_ID, grantCode: TEST_USER_IDS.GRANT_ID })
  })

  describe('With backend configured correctly', () => {
    beforeEach(async () => {
      vi.resetModules()
      vi.doMock('../logging/log.js', async () => {
        const { mockLogHelper } = await import('~/src/__mocks__')
        return mockLogHelper()
      })
      vi.doMock('../state/backend-auth-helper.js', () => ({
        createApiHeadersForGrantsUiBackend: mockCreateApiHeaders
      }))
      vi.doMock('../state/get-cache-key-helper.js', () => ({
        parseSessionKey: mockParseSessionKey
      }))
      vi.doMock('~/src/config/config.js', createMockConfig)
      await importHelperAndDeps()
      vi.clearAllMocks()
      mockParseSessionKey.mockReturnValue({ sbi: TEST_USER_IDS.ORGANISATION_ID, grantCode: TEST_USER_IDS.GRANT_ID })
    })

    afterEach(() => {
      vi.doUnmock('~/src/config/config.js')
    })

    it('throws when no grantVersion is provided', async () => {
      await expect(updateApplicationStatus(APPLICATION_STATUS, KEY)).rejects.toThrow(
        'Missing grantVersion for application status update'
      )
      expect(fetch).not.toHaveBeenCalled()
    })

    it('updates application status successfully when response is ok', async () => {
      fetch.mockResolvedValue(createMockFetchResponse())

      await updateApplicationStatus(APPLICATION_STATUS, KEY, { grantVersion: '1.0.0' })

      const expectedBody = JSON.stringify({
        state: {
          applicationStatus: APPLICATION_STATUS
        }
      })

      expect(fetch).toHaveBeenCalledTimes(1)
      const [calledUrl, options] = fetch.mock.calls[0]
      expect(calledUrl).toBe(
        new URL(`/state/${TEST_USER_IDS.ORGANISATION_ID}/${TEST_USER_IDS.GRANT_ID}/1.0.0`, TEST_BACKEND_URL).href
      )
      expect(options).toEqual(
        expect.objectContaining({
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer test-token'
          },
          body: expectedBody
        })
      )

      expect(mockCreateApiHeaders).toHaveBeenCalledTimes(1)
      expect(mockCreateApiHeaders).toHaveBeenCalledWith({ lockToken: undefined })

      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG,
        expect.objectContaining({
          method: 'PATCH',
          endpoint: expect.stringContaining('/state/'),
          identity: KEY,
          summary: {
            applicationStatus: APPLICATION_STATUS
          }
        })
      )

      expect(log).not.toHaveBeenCalledWith(LogCodes.SYSTEM.EXTERNAL_API_ERROR, expect.anything())
    })

    it('includes applicationRef (the backend field name) in the body when the session key carries a referenceNumber', async () => {
      mockParseSessionKey.mockReturnValue({
        sbi: TEST_USER_IDS.ORGANISATION_ID,
        grantCode: TEST_USER_IDS.GRANT_ID,
        referenceNumber: 'REF-1'
      })
      fetch.mockResolvedValue(createMockFetchResponse())

      await updateApplicationStatus(APPLICATION_STATUS, KEY, { grantVersion: '1.0.0' })

      const [calledUrl, options] = fetch.mock.calls[0]
      expect(calledUrl).toBe(
        new URL(`/state/${TEST_USER_IDS.ORGANISATION_ID}/${TEST_USER_IDS.GRANT_ID}/1.0.0`, TEST_BACKEND_URL).href
      )
      expect(options.body).toBe(
        JSON.stringify({ applicationRef: 'REF-1', state: { applicationStatus: APPLICATION_STATUS } })
      )
    })

    it("patches a phase application's status in its phase, the body unchanged", async () => {
      mockParseSessionKey.mockReturnValue({
        sbi: TEST_USER_IDS.ORGANISATION_ID,
        grantCode: TEST_USER_IDS.GRANT_ID,
        referenceNumber: 'CLM-1'
      })
      fetch.mockResolvedValue(createMockFetchResponse())

      await updateApplicationStatus(APPLICATION_STATUS, KEY, { grantVersion: '1.0.0', phaseCode: 'claim' })

      const [calledUrl, options] = fetch.mock.calls[0]
      expect(calledUrl).toBe(
        new URL(
          `/state/${TEST_USER_IDS.ORGANISATION_ID}/${TEST_USER_IDS.GRANT_ID}/1.0.0?phaseCode=claim`,
          TEST_BACKEND_URL
        ).href
      )
      expect(options.body).toBe(
        JSON.stringify({ applicationRef: 'CLM-1', state: { applicationStatus: APPLICATION_STATUS } })
      )
    })

    it('passes lockToken to createApiHeadersForGrantsUiBackend when provided', async () => {
      fetch.mockResolvedValue(createMockFetchResponse())
      const lockToken = 'test-lock-token-123'

      await updateApplicationStatus(APPLICATION_STATUS, KEY, { lockToken, grantVersion: '1.0.0' })

      expect(mockCreateApiHeaders).toHaveBeenCalledTimes(1)
      expect(mockCreateApiHeaders).toHaveBeenCalledWith({ lockToken })
    })

    it('logs error when response is not ok', async () => {
      const failedResponse = createMockFetchResponse({ ok: false, status: 500, statusText: 'Internal Server Error' })
      fetch.mockResolvedValue(failedResponse)

      await updateApplicationStatus(APPLICATION_STATUS, KEY, { grantVersion: '1.0.0' })

      expect(fetch).toHaveBeenCalledTimes(1)
      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.EXTERNAL_API_ERROR,
        expect.objectContaining({
          method: 'PATCH',
          endpoint: expect.stringContaining('/state/'),
          identity: KEY,
          errorMessage: `${failedResponse.status} - ${failedResponse.statusText}`
        })
      )
    })

    it('logs error when fetch throws', async () => {
      const networkError = new Error('Network error')
      fetch.mockRejectedValue(networkError)

      await updateApplicationStatus(APPLICATION_STATUS, KEY, { grantVersion: '1.0.0' })

      expect(fetch).toHaveBeenCalledTimes(1)
      expect(debug).toHaveBeenCalledWith(
        LogCodes.SYSTEM.EXTERNAL_API_ERROR,
        expect.objectContaining({
          method: 'PATCH',
          endpoint: expect.stringContaining('/state/'),
          identity: KEY,
          errorMessage: networkError.message
        })
      )
    })
  })

  describe('With backend not configured', () => {
    beforeEach(async () => {
      vi.clearAllMocks()
      vi.resetModules()
      vi.doMock('../logging/log.js', async () => {
        const { mockLogHelper } = await import('~/src/__mocks__')
        return mockLogHelper()
      })
      vi.doMock('../state/backend-auth-helper.js', () => ({
        createApiHeadersForGrantsUiBackend: mockCreateApiHeaders
      }))
      vi.doMock('../state/get-cache-key-helper.js', () => ({
        parseSessionKey: mockParseSessionKey
      }))
      vi.doMock('~/src/config/config.js', createMockConfigWithoutEndpoint)
      await importHelperAndDeps()
      vi.clearAllMocks()
    })

    afterEach(() => {
      vi.doUnmock('~/src/config/config.js')
    })

    it('should return early when backend endpoint is not configured', async () => {
      const result = await updateApplicationStatus(APPLICATION_STATUS, KEY)

      expect(result).toBeUndefined()
      expect(fetch).not.toHaveBeenCalled()
      expect(log).not.toHaveBeenCalled()
      expect(mockCreateApiHeaders).not.toHaveBeenCalled()
    })
  })
})
