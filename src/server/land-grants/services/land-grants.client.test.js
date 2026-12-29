import {
  LAND_GRANTS_ACTION_SIZE,
  LAND_GRANTS_ACTIONS,
  calculate,
  fetchParcelTile,
  locateParcelTiles,
  parcelsGroups,
  parcelsWithActions,
  parcelsWithGroups,
  parcelsWithFields,
  parcelsWithSize,
  postToLandGrantsApi,
  validate
} from './land-grants.client.js'
import { vi } from 'vitest'
import { retry } from '~/src/server/common/helpers/retry.js'
import { log } from '~/src/server/common/helpers/logging/log.js'
import { checkLandGrantsRequest, checkLandGrantsResponse } from './land-grants-contract.js'

vi.mock('~/src/server/common/helpers/retry.js')
vi.mock('./land-grants-contract.js')

/** @type {import('vitest').MockedFunction<any>} */
const mockFetch = vi.fn()

vi.mock('~/src/server/common/helpers/auth/backend-auth-helper.js', () => ({
  createApiHeadersForLandGrantsBackend: () => ({
    Authorization: 'Bearer token',
    'Content-Type': 'application/json'
  })
}))

global.fetch = mockFetch

const mockApiEndpoint = 'http://mock-land-grants-api'
const mockUserContext = {
  defraIdToken: 'defra-id-access-token',
  sbi: '123456789'
}
const expectedHeaders = {
  Authorization: 'Bearer token',
  'Content-Type': 'application/json',
  'x-forwarded-authorization': mockUserContext.defraIdToken
}

describe('Land Grants client', () => {
  beforeEach(() => {
    retry.mockImplementation(async (operation, options) => {
      try {
        return await operation()
      } catch (error) {
        if (options?.onRetry) {
          options.onRetry(error, 1)
        }
        throw error
      }
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('postToLandGrantsApi', () => {
    it('should make successful POST request', async () => {
      const mockResponse = { id: 1, status: 'success' }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      const result = await postToLandGrantsApi('/submit', { data: 'test' }, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(`${mockApiEndpoint}/submit`, {
        method: 'POST',
        headers: expectedHeaders,
        body: JSON.stringify({ data: 'test' })
      })
      expect(mockFetch.mock.calls[0][1].headers).not.toHaveProperty('gateway-type')
      expect(result).toEqual(mockResponse)
    })

    it('checks the request and the parsed response against the contract', async () => {
      const mockResponse = { message: 'success', parcels: [] }
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => mockResponse })

      await postToLandGrantsApi('/api/v2/parcels', { data: 'test' }, mockApiEndpoint, mockUserContext)

      expect(checkLandGrantsRequest).toHaveBeenCalledWith('/api/v2/parcels', { data: 'test' })
      expect(checkLandGrantsResponse).toHaveBeenCalledWith('/api/v2/parcels', 200, mockResponse)
    })

    it('does not call fetch when the request fails a strict contract check', async () => {
      checkLandGrantsRequest.mockImplementationOnce(() => {
        throw new Error('contract mismatch')
      })

      await expect(postToLandGrantsApi('/api/v2/parcels', {}, mockApiEndpoint, mockUserContext)).rejects.toThrow(
        'contract mismatch'
      )
      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('rejects when the response fails a strict contract check', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => ({}) })
      checkLandGrantsResponse.mockImplementationOnce(() => {
        throw new Error('contract mismatch')
      })

      await expect(postToLandGrantsApi('/api/v2/parcels', {}, mockApiEndpoint, mockUserContext)).rejects.toThrow(
        'contract mismatch'
      )
    })

    it('does not call fetch when user context is missing', async () => {
      await expect(postToLandGrantsApi('/submit', {}, mockApiEndpoint)).rejects.toThrow(
        'Missing Defra ID token in Land Grants user context'
      )

      expect(mockFetch).not.toHaveBeenCalled()
    })

    it('preserves an endpoint-owned SBI', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => ({ ok: true }) })

      await postToLandGrantsApi('/submit', { sbi: 987654321 }, mockApiEndpoint, mockUserContext)

      const [, options] = mockFetch.mock.calls[0]
      expect(JSON.parse(options.body)).toEqual({ sbi: 987654321 })
    })

    it('should handle 404 error', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: vi.fn().mockResolvedValue({ message: 'Resource not found' })
      })

      await expect(postToLandGrantsApi('/invalid', {}, mockApiEndpoint, mockUserContext)).rejects.toThrow(
        'Resource not found'
      )

      let code, message
      try {
        await postToLandGrantsApi('/invalid', {}, mockApiEndpoint, mockUserContext)
      } catch (error) {
        code = error.code
        message = error.message
      }
      expect(code).toBe(404)
      expect(message).toBe('Resource not found')
    })

    it('checks parsed error responses against the contract in log mode', async () => {
      const responseBody = { message: 'Invalid request' }
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 422,
        statusText: 'Unprocessable Entity',
        json: vi.fn().mockResolvedValue(responseBody)
      })

      await expect(postToLandGrantsApi('/api/v2/parcels', {}, mockApiEndpoint, mockUserContext)).rejects.toMatchObject({
        status: 422
      })

      expect(checkLandGrantsResponse).toHaveBeenCalledWith('/api/v2/parcels', 422, responseBody)
    })

    it('rejects parsed error responses that fail a strict contract check', async () => {
      const responseBody = { message: 'Invalid request' }
      const contractError = Object.assign(new Error('contract mismatch'), {
        reason: 'response-contract-mismatch',
        status: 500
      })
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 422,
        statusText: 'Unprocessable Entity',
        json: vi.fn().mockResolvedValue(responseBody)
      })
      checkLandGrantsResponse.mockImplementationOnce(() => {
        throw contractError
      })

      await expect(postToLandGrantsApi('/api/v2/parcels', {}, mockApiEndpoint, mockUserContext)).rejects.toBe(
        contractError
      )

      expect(checkLandGrantsResponse).toHaveBeenCalledWith('/api/v2/parcels', 422, responseBody)
    })

    it('should handle empty endpoint', async () => {
      const mockResponse = { success: true }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      await postToLandGrantsApi('', { test: 'data' }, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(mockApiEndpoint, expect.any(Object))
    })

    it('should verify error has status property set to same value as code', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: vi.fn().mockResolvedValue({ message: 'Internal error' })
      })

      try {
        await postToLandGrantsApi('/error', {}, mockApiEndpoint, mockUserContext)
        expect.fail('Should have thrown an error')
      } catch (error) {
        expect(error.code).toBe(500)
        expect(error.status).toBe(500)
        expect(error.code).toBe(error.status)
      }
    })

    it('should call response.json() when response is ok', async () => {
      const mockJson = vi.fn().mockResolvedValue({ data: 'test' })
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: mockJson
      })

      await postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)

      expect(mockJson).toHaveBeenCalledTimes(1)
    })

    it('should use backend message as error message when response is not ok', async () => {
      const backendMessage = 'The land parcel has insufficient coverage'
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 422,
        statusText: 'Unprocessable Entity',
        json: vi.fn().mockResolvedValue({ message: backendMessage })
      })

      try {
        await postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)
        expect.fail('Should have thrown an error')
      } catch (error) {
        expect(error.status).toBe(422)
        expect(error.message).toBe(backendMessage)
      }
    })

    it('should fall back to status text when response body is not JSON', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: vi.fn().mockRejectedValue(new TypeError('Body is unusable'))
      })

      try {
        await postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)
        expect.fail('Should have thrown an error')
      } catch (error) {
        expect(error.status).toBe(500)
        expect(error.message).toBe('Internal Server Error')
      }
    })

    it('should fall back to status text when response body has no message field', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        json: vi.fn().mockResolvedValue({ error: 'some other shape' })
      })

      try {
        await postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)
        expect.fail('Should have thrown an error')
      } catch (error) {
        expect(error.status).toBe(400)
        expect(error.message).toBe('Bad Request')
      }
    })

    it('should construct URL correctly with baseUrl and endpoint', async () => {
      const mockResponse = { success: true }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      await postToLandGrantsApi('/api/test', {}, 'http://example.com', mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith('http://example.com/api/test', expect.any(Object))
    })

    it('should stringify body correctly', async () => {
      const mockResponse = { success: true }
      const testBody = { foo: 'bar', nested: { value: 123 } }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      await postToLandGrantsApi('/test', testBody, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: JSON.stringify(testBody)
        })
      )
    })

    it('should set POST method in fetch options', async () => {
      const mockResponse = { success: true }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      await postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          method: 'POST'
        })
      )
    })

    it('should verify retry is called with correct parameters', async () => {
      const mockResponse = { success: true }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      await postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)

      expect(retry).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({
          timeout: 30000,
          serviceName: 'LandGrantsApi.postTo /test'
        })
      )
    })

    it.each([
      { status: 400, expected: false },
      { status: 404, expected: false },
      { status: 422, expected: false },
      { status: 499, expected: false },
      { status: 500, expected: true },
      { status: 502, expected: true },
      { status: 503, expected: true }
    ])('shouldRetry returns $expected for status $status', async ({ status, expected }) => {
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => ({}) })
      await postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)

      const { shouldRetry } = retry.mock.calls[0][1]
      const error = Object.assign(new Error('error'), { code: status })
      expect(shouldRetry(error)).toBe(expected)
    })

    it('shouldRetry returns true when error has no status code', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => ({}) })
      await postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)

      const { shouldRetry } = retry.mock.calls[0][1]
      expect(shouldRetry(new Error('network failure'))).toBe(true)
    })

    it.each([400, 401, 403, 500, 502, 503])(
      'propagates upstream status %i as both error.code and error.status',
      async (status) => {
        mockFetch.mockResolvedValueOnce({
          ok: false,
          status,
          statusText: `Error ${status}`,
          json: vi.fn().mockResolvedValue({ message: `Error message for ${status}` })
        })

        await expect(postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)).rejects.toMatchObject({
          code: status,
          status
        })
      }
    )

    it('should log EXTERNAL_API_ERROR with upstreamStatus and service when BE returns 502', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        arrayBuffer: vi.fn().mockResolvedValue(undefined)
      })

      await expect(postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)).rejects.toThrow('Bad Gateway')

      // Call-site log: fired before the error is rethrown, capturing upstream status
      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'error' }),
        expect.objectContaining({
          endpoint: '/test',
          service: 'grants-ui-backend',
          upstreamStatus: 502,
          errorMessage: 'Bad Gateway'
        }),
        undefined
      )
    })

    it('should log EXTERNAL_API_ERROR with attempts after retry exhaustion', async () => {
      // Make retry behave as if it tried multiple times before giving up.
      retry.mockImplementationOnce(async (operation) => {
        await operation().catch(() => {})
        await operation().catch(() => {})
        return operation()
      })
      mockFetch.mockResolvedValue({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        arrayBuffer: vi.fn().mockResolvedValue(undefined)
      })

      await expect(postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)).rejects.toThrow('Bad Gateway')

      const exhaustionLogCall = log.mock.calls.find(
        ([code, opts]) => code?.level === 'error' && opts?.attempts !== undefined
      )
      expect(exhaustionLogCall).toBeDefined()
      expect(exhaustionLogCall[1]).toEqual(
        expect.objectContaining({
          endpoint: '/test',
          service: 'grants-ui-backend',
          upstreamStatus: 502,
          attempts: 3,
          errorMessage: 'Bad Gateway'
        })
      )
      for (const [, options] of mockFetch.mock.calls) {
        expect(options.headers['x-forwarded-authorization']).toBe(mockUserContext.defraIdToken)
        expect(JSON.parse(options.body)).not.toHaveProperty('sbi')
      }
      expect(JSON.stringify(log.mock.calls)).not.toContain(mockUserContext.defraIdToken)
    })

    it('should fall back to lastUpstreamStatus when retry error has no status or code', async () => {
      // Simulate a retry-level failure (e.g. timeout) where the rejected error has no status/code,
      // but the inner operation already captured an upstream status via lastUpstreamStatus.
      retry.mockImplementationOnce(async (operation) => {
        await operation().catch(() => {})
        const timeoutError = new Error('Operation timed out')
        throw timeoutError
      })
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        arrayBuffer: vi.fn().mockResolvedValue(undefined)
      })

      await expect(postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)).rejects.toThrow(
        'Operation timed out'
      )

      const exhaustionLogCall = log.mock.calls.find(
        ([code, opts]) => code?.level === 'error' && opts?.errorMessage === 'Operation timed out'
      )
      expect(exhaustionLogCall).toBeDefined()
      expect(exhaustionLogCall[1]).toEqual(
        expect.objectContaining({
          endpoint: '/test',
          service: 'grants-ui-backend',
          upstreamStatus: 502,
          errorMessage: 'Operation timed out'
        })
      )
    })

    it('should pass null upstreamStatus when no upstream response was received', async () => {
      // Network-level failure: fetch rejects before any HTTP response arrives.
      retry.mockImplementationOnce(async () => {
        throw new Error('Network down')
      })

      await expect(postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)).rejects.toThrow('Network down')

      const exhaustionLogCall = log.mock.calls.find(
        ([code, opts]) => code?.level === 'error' && opts?.errorMessage === 'Network down'
      )
      expect(exhaustionLogCall).toBeDefined()
      expect(exhaustionLogCall[1]).toEqual(
        expect.objectContaining({
          endpoint: '/test',
          service: 'grants-ui-backend',
          upstreamStatus: null,
          errorMessage: 'Network down'
        })
      )
    })

    it('should use error.code when error.status is missing', async () => {
      retry.mockImplementationOnce(async () => {
        const err = /** @type {Error & {code?: number}} */ (new Error('Forbidden'))
        err.code = 403
        throw err
      })

      await expect(postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)).rejects.toThrow('Forbidden')

      const exhaustionLogCall = log.mock.calls.find(
        ([code, opts]) => code?.level === 'error' && opts?.errorMessage === 'Forbidden'
      )
      expect(exhaustionLogCall).toBeDefined()
      expect(exhaustionLogCall[1]).toEqual(
        expect.objectContaining({
          endpoint: '/test',
          service: 'grants-ui-backend',
          upstreamStatus: 403,
          errorMessage: 'Forbidden'
        })
      )
    })

    it('should return the exact response from json()', async () => {
      const expectedResponse = {
        id: 123,
        data: 'complex data',
        nested: { value: true },
        array: [1, 2, 3]
      }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => expectedResponse
      })

      const result = await postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext)

      expect(result).toEqual(expectedResponse)
      expect(result).toBe(expectedResponse)
    })
  })

  describe('timeout handling', () => {
    describe('postToLandGrantsApi', () => {
      it('should timeout when fetch hangs', async () => {
        mockFetch.mockImplementation(() => new Promise(() => {}))

        const timeoutPromise = new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Operation timed out after 100ms')), 100)
        )

        await expect(
          Promise.race([postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext), timeoutPromise])
        ).rejects.toThrow('Operation timed out')
      }, 10000)

      it('should timeout when fetch is slow', async () => {
        mockFetch.mockImplementation(
          () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, json: () => ({ success: true }) }), 5000))
        )

        const timeoutPromise = new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Operation timed out after 50ms')), 50)
        )

        await expect(
          Promise.race([postToLandGrantsApi('/test', {}, mockApiEndpoint, mockUserContext), timeoutPromise])
        ).rejects.toThrow('Operation timed out after 50ms')
      }, 10000)
    })

    describe('calculate', () => {
      it('should timeout when fetch hangs', async () => {
        mockFetch.mockImplementation(() => new Promise(() => {}))

        const timeoutPromise = new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Operation timed out after 100ms')), 100)
        )

        await expect(
          Promise.race([calculate({ data: 'test' }, mockApiEndpoint, mockUserContext), timeoutPromise])
        ).rejects.toThrow('Operation timed out')
      }, 10000)
    })

    describe('validate', () => {
      it('should timeout when fetch hangs', async () => {
        mockFetch.mockImplementation(() => new Promise(() => {}))

        const timeoutPromise = new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Operation timed out after 100ms')), 100)
        )

        await expect(
          Promise.race([validate({ data: 'test' }, mockApiEndpoint, mockUserContext), timeoutPromise])
        ).rejects.toThrow('Operation timed out')
      }, 10000)
    })

    describe('parcelsWithFields', () => {
      it('should timeout when fetch hangs', async () => {
        mockFetch.mockImplementation(() => new Promise(() => {}))

        const timeoutPromise = new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Operation timed out after 100ms')), 100)
        )

        await expect(
          Promise.race([parcelsWithFields(['field'], ['parcel1'], mockApiEndpoint, mockUserContext), timeoutPromise])
        ).rejects.toThrow('Operation timed out')
      }, 10000)
    })

    describe('parcelsWithSize', () => {
      it('should timeout when fetch hangs', async () => {
        mockFetch.mockImplementation(() => new Promise(() => {}))

        const timeoutPromise = new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Operation timed out after 100ms')), 100)
        )

        await expect(
          Promise.race([parcelsWithSize(['parcel1'], mockApiEndpoint, mockUserContext), timeoutPromise])
        ).rejects.toThrow('Operation timed out')
      }, 10000)
    })

    describe('parcelsWithGroups', () => {
      it('should timeout when fetch hangs', async () => {
        mockFetch.mockImplementation(() => new Promise(() => {}))

        const timeoutPromise = new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('Operation timed out after 100ms')), 100)
        )

        await expect(
          Promise.race([parcelsWithGroups(['parcel1'], mockApiEndpoint, mockUserContext), timeoutPromise])
        ).rejects.toThrow('Operation timed out')
      }, 10000)
    })
  })

  describe('calculate', () => {
    it('should trigger a POST request to /payments/calculate', async () => {
      const mockResponse = { id: 1, status: 'success' }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      const result = await calculate({ data: 'test' }, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(`${mockApiEndpoint}/api/v2/payments/calculate`, {
        method: 'POST',
        headers: expectedHeaders,
        body: JSON.stringify({ data: 'test' })
      })
      expect(result).toEqual(mockResponse)
    })
  })

  describe('validate', () => {
    it('should trigger a POST request to /api/v2/application/validate', async () => {
      const mockResponse = { id: 1, status: 'success' }
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      const result = await validate({ data: 'test' }, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(`${mockApiEndpoint}/api/v2/application/validate`, {
        method: 'POST',
        headers: expectedHeaders,
        body: JSON.stringify({ data: 'test', sbi: mockUserContext.sbi })
      })
      expect(result).toEqual(mockResponse)
    })
  })

  describe('parcelsWithFields', () => {
    it('should trigger a POST request to /api/v2/parcels with specific fields', async () => {
      const mockResponse = { id: 1, status: 'success' }
      const fields = ['specific-field']
      const parcelIds = ['parcel1']
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      const result = await parcelsWithFields(fields, parcelIds, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(`${mockApiEndpoint}/api/v2/parcels`, {
        method: 'POST',
        headers: expectedHeaders,
        body: JSON.stringify({ parcelIds, fields, sbi: mockUserContext.sbi, plannedActions: [] })
      })
      expect(result).toEqual(mockResponse)
    })

    it('should include plannedActions in the request body when given', async () => {
      const mockResponse = { id: 1, status: 'success' }
      const fields = ['actions']
      const parcelIds = ['parcel1']
      const plannedActions = [{ actionCode: 'CSAM3', quantity: 1.5, unit: 'ha' }]
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      await parcelsWithFields(fields, parcelIds, mockApiEndpoint, mockUserContext, plannedActions)

      expect(mockFetch).toHaveBeenCalledWith(
        `${mockApiEndpoint}/api/v2/parcels`,
        expect.objectContaining({
          body: JSON.stringify({ parcelIds, fields, sbi: mockUserContext.sbi, plannedActions })
        })
      )
    })

    it('should default plannedActions to an empty array when not given', async () => {
      const mockResponse = { id: 1, status: 'success' }
      const fields = ['actions']
      const parcelIds = ['parcel1']
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      await parcelsWithFields(fields, parcelIds, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(
        `${mockApiEndpoint}/api/v2/parcels`,
        expect.objectContaining({
          body: JSON.stringify({ parcelIds, fields, sbi: mockUserContext.sbi, plannedActions: [] })
        })
      )
    })
  })

  describe('parcelsWithSize', () => {
    it.each([
      [undefined, ['size']],
      [
        [LAND_GRANTS_ACTION_SIZE, LAND_GRANTS_ACTIONS],
        ['size', 'actions']
      ]
    ])('requests the supplied parcel fields %s', async (requestedFields, fields) => {
      const mockResponse = { parcels: [], status: 'success' }
      const parcelIds = ['parcel1']
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      const result = await parcelsWithSize(parcelIds, mockApiEndpoint, mockUserContext, requestedFields)

      expect(mockFetch).toHaveBeenCalledWith(`${mockApiEndpoint}/api/v2/parcels`, {
        method: 'POST',
        headers: expectedHeaders,
        body: JSON.stringify({ parcelIds, fields, sbi: mockUserContext.sbi, plannedActions: [] })
      })
      expect(result).toEqual(mockResponse)
    })
  })

  describe('parcelsGroups', () => {
    it('should trigger a POST request to /api/v2/parcels with groups filtering', async () => {
      const mockResponse = { groups: [{ name: 'Test', actions: ['T1'] }] }
      const fields = ['groups']
      const parcelIds = ['parcel1']
      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      const result = await parcelsGroups(parcelIds, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(`${mockApiEndpoint}/api/v2/parcels`, {
        method: 'POST',
        headers: expectedHeaders,
        body: JSON.stringify({ parcelIds, fields, sbi: mockUserContext.sbi, plannedActions: [] })
      })
      expect(result).toEqual(mockResponse)
    })
  })

  describe('locateParcelTiles', () => {
    it('should POST to /api/v1/parcel-tiles/locate with parcel IDs', async () => {
      const mockResponse = { bbox: { minLng: -2.5, minLat: 51.4, maxLng: -2.3, maxLat: 51.6 } }
      mockFetch.mockResolvedValueOnce({ ok: true, json: () => mockResponse })

      const result = await locateParcelTiles(['SD7148-9160'], mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(
        `${mockApiEndpoint}/api/v1/parcel-tiles/locate`,
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ parcelIds: ['SD7148-9160'] })
        })
      )
      expect(result).toEqual(mockResponse)
    })
  })

  describe('parcelsWithGroups', () => {
    it('should trigger a POST request to /api/v2/parcels with actions, size, and groups', async () => {
      const mockResponse = { id: 1, status: 'success' }
      const fields = ['actions', 'size', 'groups']
      const parcelIds = ['parcel1']

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      const result = await parcelsWithGroups(parcelIds, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(`${mockApiEndpoint}/api/v2/parcels`, {
        method: 'POST',
        headers: expectedHeaders,
        body: JSON.stringify({ parcelIds, fields, sbi: mockUserContext.sbi, plannedActions: [] })
      })
      expect(result).toEqual(mockResponse)
    })

    it('should include consent type fields from getConsentTypes', async () => {
      const mockResponse = { id: 1, status: 'success' }
      const parcelIds = ['parcel1']

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      const result = await parcelsWithGroups(parcelIds, mockApiEndpoint, mockUserContext)

      // The actual fields depend on what getConsentTypes returns
      const callBody = JSON.parse(mockFetch.mock.calls[0][1].body)
      expect(callBody.parcelIds).toEqual(parcelIds)
      expect(callBody.fields).toContain('actions')
      expect(callBody.fields).toContain('size')
      expect(callBody.fields).toContain('groups')
      expect(result).toEqual(mockResponse)
    })
  })

  describe('parcelsWithActions', () => {
    it('should trigger a POST request to /api/v2/parcels with actions and size', async () => {
      const mockResponse = { id: 1, status: 'success' }
      const fields = ['actions', 'size']
      const parcelIds = ['parcel1']

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      const result = await parcelsWithActions(parcelIds, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(`${mockApiEndpoint}/api/v2/parcels`, {
        method: 'POST',
        headers: expectedHeaders,
        body: JSON.stringify({ parcelIds, fields, sbi: mockUserContext.sbi, plannedActions: [] })
      })
      expect(result).toEqual(mockResponse)
    })

    it('should include consent type fields from getConsentTypes', async () => {
      const mockResponse = { id: 1, status: 'success' }
      const parcelIds = ['parcel1']

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => mockResponse
      })

      const result = await parcelsWithActions(parcelIds, mockApiEndpoint, mockUserContext)

      const callBody = JSON.parse(mockFetch.mock.calls[0][1].body)
      expect(callBody.parcelIds).toEqual(parcelIds)
      expect(callBody.fields).toContain('actions')
      expect(callBody.fields).toContain('size')
      expect(result).toEqual(mockResponse)
    })
  })

  describe('fetchParcelTile', () => {
    it('POSTs parcel IDs to the ZXY tile endpoint and returns the body as a Buffer', async () => {
      const bytes = new Uint8Array([1, 2, 3, 4])
      mockFetch.mockResolvedValueOnce({
        ok: true,
        arrayBuffer: () => Promise.resolve(bytes.buffer)
      })

      const result = await fetchParcelTile(['SD7148-9160'], 12, 100, 200, mockApiEndpoint, mockUserContext)

      expect(mockFetch).toHaveBeenCalledWith(
        `${mockApiEndpoint}/api/v1/parcel-tiles/12/100/200`,
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ parcelIds: ['SD7148-9160'] })
        })
      )
      expect(Buffer.isBuffer(result)).toBe(true)
      expect([...result]).toEqual([1, 2, 3, 4])
      expect(checkLandGrantsRequest).toHaveBeenCalledWith('/api/v1/parcel-tiles/12/100/200', {
        parcelIds: ['SD7148-9160']
      })
      expect(checkLandGrantsResponse).not.toHaveBeenCalled()
    })

    it('throws with the upstream status when the tile request fails', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: () => Promise.resolve({ message: 'tile not found' })
      })

      await expect(fetchParcelTile([], 12, 100, 200, mockApiEndpoint, mockUserContext)).rejects.toMatchObject({
        code: 404,
        status: 404
      })
    })
  })
})
