import { vi } from 'vitest'
import {
  createMockConfig,
  createMockConfigWithoutEndpoint,
  ERROR_MESSAGES,
  HTTP_STATUS,
  MOCK_STATE_DATA,
  TEST_USER_IDS,
  TEST_BACKEND_URL
} from './test-helpers/auth-test-helpers.js'
import { mockSimpleRequest, createMockFetchResponse } from '~/src/__mocks__/hapi-mocks.js'
import { createApiHeadersForGrantsUiBackend } from '../auth/backend-auth-helper.js'
vi.mock('../auth/backend-auth-helper.js', () => ({
  createApiHeadersForGrantsUiBackend: vi.fn(({ lockToken }) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${Buffer.from('test').toString('base64')}`
  }))
}))

const mockFetch = vi.hoisted(() => vi.fn())
global.fetch = mockFetch

vi.mock('../logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__')
  return mockLogHelper()
})

// Mock parseSessionKey
const mockParseSessionKey = vi.fn()
vi.mock('./get-cache-key-helper.js', () => ({
  parseSessionKey: mockParseSessionKey
}))

let fetchLatestDefinitionFromApi
let fetchStateWithDefinitionFromApi
let clearSavedStateFromApi
let clearSavedStateFromApiByContext
let log
let LogCodes
let mockRequest

/**
 * Registers the beforeAll/beforeEach/afterAll lifecycle that (re)loads the state
 * helper module under a fresh config mock, then hands the loaded module to `onLoad`.
 * @param {(helper: object) => void} onLoad - Assigns the exports under test from the loaded module.
 * @param {() => object} [configFactory] - Config mock factory (with or without endpoint).
 */
function loadHelperModule(onLoad, configFactory = createMockConfig) {
  beforeAll(async () => {
    vi.resetModules()
    vi.doMock('~/src/config/config.js', configFactory)
    const helper = await import('~/src/server/common/helpers/state/fetch-saved-state-helper.js?t=' + Date.now())
    log = (await import('../logging/log.js')).log
    LogCodes = (await import('../logging/log.js')).LogCodes
    onLoad(helper)
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterAll(() => {
    vi.doUnmock('~/src/config/config.js')
  })
}

// Shared assertion for the structured API log calls (always tied to `mockRequest`).
const expectApiLog = (logCode, fields) =>
  expect(log).toHaveBeenCalledWith(logCode, expect.objectContaining(fields), mockRequest)

// The POST body sent to /state/with-definition only varies by `includeDefinition`.
const withDefinitionBody = (includeDefinition) =>
  JSON.stringify({
    sbi: TEST_USER_IDS.ORGANISATION_ID,
    grantCode: TEST_USER_IDS.GRANT_ID,
    includeDefinition
  })

// Default context payload for clearSavedStateFromApiByContext, overridable per test.
const byContextArgs = (overrides = {}) => ({
  sbi: '123456789',
  grantCode: 'farm-payments',
  grantVersion: '1.0.0',
  lockToken: 'tok',
  ...overrides
})

describe('State API helpers', () => {
  const key = `${TEST_USER_IDS.DEFAULT}:${TEST_USER_IDS.ORGANISATION_ID}:${TEST_USER_IDS.GRANT_ID}`

  beforeEach(() => {
    mockRequest = mockSimpleRequest({ app: { grantVersion: '1.0.0' } })

    mockParseSessionKey.mockReturnValue({
      sbi: TEST_USER_IDS.ORGANISATION_ID,
      grantCode: TEST_USER_IDS.GRANT_ID
    })
  })

  describe('fetchStateWithDefinitionFromApi', () => {
    describe('With backend configured correctly', () => {
      loadHelperModule((helper) => {
        fetchLatestDefinitionFromApi = helper.fetchLatestDefinitionFromApi
        fetchStateWithDefinitionFromApi = helper.fetchStateWithDefinitionFromApi
        clearSavedStateFromApi = helper.clearSavedStateFromApi
      })

      it('GETs the definition with service authentication and no lock token or state payload', async () => {
        const definition = { major: 1, minor: 0, patch: 0, definition: { pages: [] } }
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: definition }))
        expect(await fetchLatestDefinitionFromApi('test-grant')).toEqual(definition)
        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringMatching(/\/definitions\/test-grant$/),
          expect.objectContaining({ method: 'GET' })
        )
        expect(mockFetch.mock.calls[0][1].body).toBeUndefined()
        expect(createApiHeadersForGrantsUiBackend).toHaveBeenCalledWith({})
      })
      it.each([1, 0])('asks for the latest definition within major %s when one is given', async (major) => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: { major } }))
        expect(await fetchLatestDefinitionFromApi('test-grant', { major })).toEqual({ major })
        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringMatching(new RegExp(`/definitions/test-grant\\?major=${major}$`)),
          expect.objectContaining({ method: 'GET' })
        )
      })
      it("asks for a phase's definition at /definitions/{grantCode}/{phaseCode}", async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: { phaseCode: 'claim' } }))
        expect(await fetchLatestDefinitionFromApi('test-grant', { phaseCode: 'claim' })).toEqual({ phaseCode: 'claim' })
        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringMatching(/\/definitions\/test-grant\/claim$/),
          expect.objectContaining({ method: 'GET' })
        )
      })
      it('asks for the latest definition of a phase within a major when both are given', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: { phaseCode: 'claim', major: 2 } }))
        await fetchLatestDefinitionFromApi('test-grant', { phaseCode: 'claim', major: 2 })
        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringMatching(/\/definitions\/test-grant\/claim\?major=2$/),
          expect.objectContaining({ method: 'GET' })
        )
      })
      it('returns null when no active definition exists', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: false, status: 404 }))
        expect(await fetchLatestDefinitionFromApi('missing')).toBeNull()
      })
      it('propagates a definition API failure', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: false, status: 503 }))
        await expect(fetchLatestDefinitionFromApi('test-grant')).rejects.toMatchObject({
          message: 'Failed to fetch grant definition: 503',
          output: { statusCode: 500 }
        })
      })

      it('POSTs to /state/with-definition and returns the envelope', async () => {
        const envelope = { definition: { major: 1, minor: 0, patch: 0 }, state: { foo: 'bar' }, upgraded: false }
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: envelope }))

        const result = await fetchStateWithDefinitionFromApi(key, mockRequest, { lockToken: 'tok' })

        expect(result).toEqual(envelope)
        expect(mockFetch).toHaveBeenCalledTimes(1)
        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringContaining('/state/with-definition'),
          expect.objectContaining({
            method: 'POST',
            headers: expect.objectContaining({
              'Content-Type': 'application/json',
              Authorization: expect.any(String)
            }),
            body: withDefinitionBody(true)
          })
        )
        expectApiLog(LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG, {
          method: 'POST',
          endpoint: expect.stringContaining('/state/with-definition')
        })
      })

      it('returns null on 404', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: false, status: HTTP_STATUS.NOT_FOUND }))

        const result = await fetchStateWithDefinitionFromApi(key, mockRequest)

        expect(result).toBeNull()
        expectApiLog(LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG, {
          method: 'POST',
          endpoint: expect.stringContaining('/state/with-definition'),
          summary: 'No form definition found'
        })
      })

      it('throws a Boom error on 423 Locked', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: false, status: 423 }))

        const error = await fetchStateWithDefinitionFromApi(key, mockRequest).catch((e) => e)

        expect(error.isBoom).toBe(true)
        expect(error.output.statusCode).toBe(423)
      })

      it('throws error on non-200 (not 404)', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: false, status: HTTP_STATUS.INTERNAL_SERVER_ERROR }))

        await expect(fetchStateWithDefinitionFromApi(key, mockRequest)).rejects.toThrow()

        expectApiLog(LogCodes.SYSTEM.EXTERNAL_API_ERROR, {
          method: 'POST',
          endpoint: expect.stringContaining('/state/with-definition'),
          error: 'Failed to fetch state with definition: 500'
        })
      })

      it('throws error when response JSON is invalid', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: 123 }))

        await expect(fetchStateWithDefinitionFromApi(key, mockRequest)).rejects.toThrow()

        expectApiLog(LogCodes.SYSTEM.EXTERNAL_API_ERROR, {
          method: 'POST',
          endpoint: expect.stringContaining('/state/with-definition'),
          error: 'Unexpected or empty state-with-definition format: 123'
        })
      })

      it('throws and logs error on fetch failure', async () => {
        const networkError = new Error(ERROR_MESSAGES.NETWORK_ERROR)
        mockFetch.mockRejectedValue(networkError)

        await expect(fetchStateWithDefinitionFromApi(key, mockRequest)).rejects.toThrow()

        expectApiLog(LogCodes.SYSTEM.EXTERNAL_API_ERROR, {
          method: 'POST',
          endpoint: expect.stringContaining('/state/with-definition'),
          errorMessage: 'Network error'
        })
      })

      it('passes the lockToken to createApiHeadersForGrantsUiBackend', async () => {
        const lockToken = 'LOCK-TOKEN-123'
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: { state: null, upgraded: false } }))

        await fetchStateWithDefinitionFromApi(key, mockRequest, { lockToken })

        expect(createApiHeadersForGrantsUiBackend).toHaveBeenCalledWith({ lockToken })
      })

      it('includes applicationRef in the POST body when the session key carries one', async () => {
        mockParseSessionKey.mockReturnValue({
          sbi: TEST_USER_IDS.ORGANISATION_ID,
          grantCode: TEST_USER_IDS.GRANT_ID,
          referenceNumber: 'REF-1'
        })
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: { state: null, upgraded: false } }))

        await fetchStateWithDefinitionFromApi(key, mockRequest)

        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringContaining('/state/with-definition'),
          expect.objectContaining({
            body: JSON.stringify({
              sbi: TEST_USER_IDS.ORGANISATION_ID,
              grantCode: TEST_USER_IDS.GRANT_ID,
              includeDefinition: true,
              applicationRef: 'REF-1'
            })
          })
        )
      })

      it('omits applicationRef from the POST body when the session key has none', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: { state: null, upgraded: false } }))

        await fetchStateWithDefinitionFromApi(key, mockRequest)

        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringContaining('/state/with-definition'),
          expect.objectContaining({ body: withDefinitionBody(true) })
        )
      })

      it('reads the state alone when the definition is not wanted', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: { state: null, upgraded: false } }))

        await fetchStateWithDefinitionFromApi(key, mockRequest, { includeDefinition: false })

        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringContaining('/state/with-definition'),
          expect.objectContaining({ body: withDefinitionBody(false) })
        )
      })

      it("reads a phase application's state, and its phase's definition, by naming the phase on the query", async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: { state: null, upgraded: false } }))

        await fetchStateWithDefinitionFromApi(key, mockRequest, { phaseCode: 'claim' })

        expect(mockFetch).toHaveBeenCalledWith(
          `${TEST_BACKEND_URL}/state/with-definition?phaseCode=claim`,
          expect.objectContaining({ body: withDefinitionBody(true) })
        )
      })

      it('names no phase when reading a default-phase application', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: { state: null, upgraded: false } }))

        await fetchStateWithDefinitionFromApi(key, mockRequest)

        expect(mockFetch).toHaveBeenCalledWith(`${TEST_BACKEND_URL}/state/with-definition`, expect.anything())
      })
    })

    describe('Without backend endpoint configured', () => {
      loadHelperModule((helper) => {
        fetchStateWithDefinitionFromApi = helper.fetchStateWithDefinitionFromApi
      }, createMockConfigWithoutEndpoint)

      it('returns null when GRANTS_UI_BACKEND_ENDPOINT is not configured', async () => {
        const result = await fetchStateWithDefinitionFromApi(key, mockRequest)

        expect(result).toBeNull()
        expect(mockFetch).not.toHaveBeenCalled()
      })
    })
  })

  describe('clearSavedStateFromApi', () => {
    describe('With backend configured correctly', () => {
      loadHelperModule((helper) => {
        clearSavedStateFromApi = helper.clearSavedStateFromApi
      })

      it('returns state when response is valid', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: MOCK_STATE_DATA.DEFAULT }))

        const result = await clearSavedStateFromApi(key, mockRequest)

        expect(result).toHaveProperty('state')
        expect(mockFetch).toHaveBeenCalledTimes(1)
        expectApiLog(LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG, {
          method: 'DELETE',
          endpoint: expect.stringContaining('/state/'),
          identity: key
        })
      })

      it('includes authorization header in fetch request', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: MOCK_STATE_DATA.DEFAULT }))

        await clearSavedStateFromApi(key, mockRequest)

        expect(mockFetch).toHaveBeenCalledTimes(1)
        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringMatching(
            new RegExp(`/state/\\?sbi=${TEST_USER_IDS.ORGANISATION_ID}&grantCode=${TEST_USER_IDS.GRANT_ID}`)
          ),
          expect.objectContaining({
            method: 'DELETE',
            headers: expect.objectContaining({
              'Content-Type': 'application/json',
              Authorization: expect.any(String)
            })
          })
        )
      })

      it('returns null on 404', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: false, status: HTTP_STATUS.NOT_FOUND }))

        const result = await clearSavedStateFromApi(key, mockRequest)

        expect(result).toBeNull()
        expectApiLog(LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG, {
          method: 'DELETE',
          endpoint: expect.stringContaining('/state/'),
          identity: key,
          summary: 'No state found in backend'
        })
      })

      it('throws error on non-200 response (not 404)', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: false, status: HTTP_STATUS.INTERNAL_SERVER_ERROR }))

        await expect(clearSavedStateFromApi(key, mockRequest)).rejects.toThrow()

        expectApiLog(LogCodes.SYSTEM.EXTERNAL_API_ERROR, {
          method: 'DELETE',
          endpoint: expect.stringContaining('/state/'),
          identity: key,
          error: 'Failed to clear saved state: 500'
        })
      })

      it('throws error when response JSON is invalid or missing state', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: 123 }))

        await expect(clearSavedStateFromApi(key, mockRequest)).rejects.toThrow()

        expectApiLog(LogCodes.SYSTEM.EXTERNAL_API_ERROR, {
          method: 'DELETE',
          endpoint: expect.stringContaining('/state/'),
          identity: key,
          error: 'Unexpected or empty state format: 123'
        })
      })

      it('throws error and logs on fetch failure', async () => {
        const networkError = new Error(ERROR_MESSAGES.NETWORK_ERROR)
        mockFetch.mockRejectedValue(networkError)

        await expect(clearSavedStateFromApi(key, mockRequest)).rejects.toThrow()

        expectApiLog(LogCodes.SYSTEM.EXTERNAL_API_ERROR, {
          method: 'DELETE',
          endpoint: expect.stringContaining('/state/'),
          identity: key,
          errorMessage: 'Network error'
        })
      })

      it('passes the lockToken to createApiHeadersForGrantsUiBackend', async () => {
        const lockToken = 'LOCK-TOKEN-123'
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: MOCK_STATE_DATA.DEFAULT }))

        await clearSavedStateFromApi(key, mockRequest, { lockToken })

        expect(createApiHeadersForGrantsUiBackend).toHaveBeenCalledWith({ lockToken })
      })

      it('includes applicationRef in the query string when the session key carries one', async () => {
        mockParseSessionKey.mockReturnValue({
          sbi: TEST_USER_IDS.ORGANISATION_ID,
          grantCode: TEST_USER_IDS.GRANT_ID,
          referenceNumber: 'REF-1'
        })
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: MOCK_STATE_DATA.DEFAULT }))

        await clearSavedStateFromApi(key, mockRequest)

        expect(mockFetch).toHaveBeenCalledWith(expect.stringContaining('applicationRef=REF-1'), expect.anything())
      })

      it('omits applicationRef from the query string when the session key has none', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: MOCK_STATE_DATA.DEFAULT }))

        await clearSavedStateFromApi(key, mockRequest)

        expect(mockFetch).toHaveBeenCalledWith(expect.not.stringContaining('applicationRef'), expect.anything())
      })

      it("deletes a phase application's state in its phase", async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: MOCK_STATE_DATA.DEFAULT }))

        await clearSavedStateFromApi(key, mockRequest, { phaseCode: 'claim' })

        expect(mockFetch).toHaveBeenCalledWith(expect.stringContaining('phaseCode=claim'), expect.anything())
      })
    })

    describe('Without backend endpoint configured', () => {
      loadHelperModule((helper) => {
        clearSavedStateFromApi = helper.clearSavedStateFromApi
      }, createMockConfigWithoutEndpoint)

      it('returns null when GRANTS_UI_BACKEND_ENDPOINT is not configured', async () => {
        const result = await clearSavedStateFromApi(key, mockRequest)

        expect(result).toBeNull()
        expect(mockFetch).not.toHaveBeenCalled()
      })
    })
  })

  describe('clearSavedStateFromApiByContext', () => {
    describe('With backend configured correctly', () => {
      loadHelperModule((helper) => {
        clearSavedStateFromApiByContext = helper.clearSavedStateFromApiByContext
      })

      it('calls DELETE /state/ with sbi, grantCode, grantVersion and lock token', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: true, status: HTTP_STATUS.OK, data: {} }))

        await clearSavedStateFromApiByContext(byContextArgs({ grantVersion: '2.0.0', lockToken: 'test-lock-token' }))

        expect(mockFetch).toHaveBeenCalledWith(
          `${TEST_BACKEND_URL}/state/?sbi=123456789&grantCode=farm-payments&grantVersion=2.0.0`,
          expect.objectContaining({ method: 'DELETE' })
        )
        expect(createApiHeadersForGrantsUiBackend).toHaveBeenCalledWith({ lockToken: 'test-lock-token' })
      })

      it('scopes the DELETE to one application when an applicationRef is given', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: true, status: HTTP_STATUS.OK, data: {} }))

        await clearSavedStateFromApiByContext(byContextArgs({ applicationRef: 'REF-1' }))

        expect(mockFetch).toHaveBeenCalledWith(
          `${TEST_BACKEND_URL}/state/?sbi=123456789&grantCode=farm-payments&grantVersion=1.0.0&applicationRef=REF-1`,
          expect.objectContaining({ method: 'DELETE' })
        )
      })

      it("scopes the DELETE to a phase application's phase when a phaseCode is given", async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: true, status: HTTP_STATUS.OK, data: {} }))

        await clearSavedStateFromApiByContext(byContextArgs({ applicationRef: 'CLM-1', phaseCode: 'claim' }))

        expect(mockFetch).toHaveBeenCalledWith(
          `${TEST_BACKEND_URL}/state/?sbi=123456789&grantCode=farm-payments&grantVersion=1.0.0&applicationRef=CLM-1&phaseCode=claim`,
          expect.objectContaining({ method: 'DELETE' })
        )
      })

      it('resolves without throwing on 404', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: false, status: HTTP_STATUS.NOT_FOUND }))

        await expect(clearSavedStateFromApiByContext(byContextArgs())).resolves.toBeUndefined()
      })

      it('throws on non-404 error response', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: false, status: HTTP_STATUS.INTERNAL_SERVER_ERROR }))

        await expect(clearSavedStateFromApiByContext(byContextArgs())).rejects.toThrow()
      })
    })

    describe('Without backend endpoint configured', () => {
      loadHelperModule((helper) => {
        clearSavedStateFromApiByContext = helper.clearSavedStateFromApiByContext
      }, createMockConfigWithoutEndpoint)

      it('returns without calling fetch when endpoint is not configured', async () => {
        await expect(clearSavedStateFromApiByContext(byContextArgs())).resolves.toBeUndefined()

        expect(mockFetch).not.toHaveBeenCalled()
      })
    })
  })

  describe('listApplicationsFromApi', () => {
    let listApplicationsFromApi

    describe('With backend configured correctly', () => {
      loadHelperModule((helper) => {
        listApplicationsFromApi = helper.listApplicationsFromApi
      })

      it('GETs /applications and returns the applications array', async () => {
        const applications = [{ applicationRef: 'REF-1', grantVersion: '1.0.0', updatedAt: '2026-01-01' }]
        mockFetch.mockResolvedValue(createMockFetchResponse({ data: { applications } }))

        const result = await listApplicationsFromApi({ crn: 'crn-1', sbi: '123456789', grantCode: 'farm-payments' })

        expect(result).toEqual(applications)
        expect(mockFetch).toHaveBeenCalledWith(
          `${TEST_BACKEND_URL}/applications?grantCode=farm-payments`,
          expect.objectContaining({
            method: 'GET',
            headers: expect.objectContaining({ 'x-user-context': expect.any(String) })
          })
        )
      })

      it('throws a Boom error on a non-OK response', async () => {
        mockFetch.mockResolvedValue(createMockFetchResponse({ ok: false, status: HTTP_STATUS.INTERNAL_SERVER_ERROR }))

        const error = await listApplicationsFromApi({
          crn: 'crn-1',
          sbi: '123456789',
          grantCode: 'farm-payments'
        }).catch((e) => e)

        expect(error.isBoom).toBe(true)
        expect(error.output.statusCode).toBe(500)
      })
    })

    describe('Without backend endpoint configured', () => {
      loadHelperModule((helper) => {
        listApplicationsFromApi = helper.listApplicationsFromApi
      }, createMockConfigWithoutEndpoint)

      it('returns an empty array when GRANTS_UI_BACKEND_ENDPOINT is not configured', async () => {
        const result = await listApplicationsFromApi({ crn: 'crn-1', sbi: '123456789', grantCode: 'farm-payments' })

        expect(result).toEqual([])
        expect(mockFetch).not.toHaveBeenCalled()
      })
    })
  })
})
