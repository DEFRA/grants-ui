import { vi } from 'vitest'
import { retry } from '../../helpers/retry.js'
import { log } from '../../helpers/logging/log.js'
import { mockFetch } from '~/src/__mocks__'
import {
  fetchBusinessAndCustomerInformation,
  fetchParcelsFromDal,
  fetchBusinessAndCPH,
  getAccountBarNames
} from './consolidated-view.service.js'
import { cacheAccountBarNames, clearAccountBarNames } from './account-bar-names.js'
import {
  mockSbi,
  mockCrn,
  mockToken,
  mockDefraIdToken,
  mockRequest,
  mockParcelsResponse,
  mockBusinessCustomerResponse,
  resetConsolidatedViewMocks
} from './consolidated-view.service.test-helpers.js'

vi.mock('~/src/server/common/helpers/retry.js')

vi.mock('~/src/server/common/helpers/entra/token-manager.js', () => ({
  getValidToken: vi.fn()
}))
vi.mock('~/src/server/common/helpers/logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__')
  return mockLogHelper()
})

vi.mock('fs/promises')

const mockFetchInstance = mockFetch()

describe('Consolidated View Service - Parcels and business', () => {
  beforeEach(() => resetConsolidatedViewMocks(mockFetchInstance))

  describe('getAccountBarNames', () => {
    function signedInRequest(cache = new Map(), credentials = {}) {
      return {
        auth: {
          isAuthenticated: true,
          credentials: { ...mockRequest.auth.credentials, sessionId: 'session-1', ...credentials }
        },
        app: {},
        server: {
          app: {
            cache: {
              get: (key) => {
                const entry = cache.get(key)
                return entry && entry.expiresAt > Date.now() ? entry.value : undefined
              },
              set: vi.fn((key, value, ttl = 3_600_000) => cache.set(key, { value, expiresAt: Date.now() + ttl })),
              drop: (key) => cache.delete(key)
            }
          }
        }
      }
    }

    const originalNames = { organisationName: 'Original Farm', name: 'Jane Test' }
    const updatedNames = { organisationName: 'Test Business Ltd', name: 'John Doe' }
    const respondWithNames = () =>
      mockFetchInstance.mockResolvedValueOnce({ ok: true, json: async () => mockBusinessCustomerResponse })

    afterEach(() => vi.useRealTimers())

    it.each([
      ['unauthenticated', false, {}],
      ['missing an SBI', true, { sbi: undefined }],
      ['missing a CRN', true, { crn: undefined }],
      ['missing a session ID', true, { sessionId: undefined }]
    ])('skips the lookup when %s', async (_scenario, isAuthenticated, credentials) => {
      const request = signedInRequest(new Map(), credentials)
      request.auth.isAuthenticated = isAuthenticated

      await expect(getAccountBarNames(request)).resolves.toBeUndefined()
      expect(mockFetchInstance).not.toHaveBeenCalled()
      expect(request.server.app.cache.set).not.toHaveBeenCalled()
    })

    it('fetches only names and reuses one entry across requests', async () => {
      const cache = new Map()
      respondWithNames()
      const request = signedInRequest(cache)

      await expect(getAccountBarNames(request)).resolves.toEqual(updatedNames)
      await expect(getAccountBarNames(request)).resolves.toEqual(updatedNames)
      await expect(getAccountBarNames(signedInRequest(cache))).resolves.toEqual(updatedNames)
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
      expect(cache.size).toBe(1)

      const [[, options]] = mockFetchInstance.mock.calls
      const { query } = JSON.parse(options.body)
      expect(query).toContain(`business(sbi: "${mockSbi}")`)
      expect(query).toContain(`customer(crn: "${mockCrn}")`)
      expect(query).toContain('info { name { first last } }')
      expect(query).not.toMatch(/title|middle|address|phone|land|permission/)
    })

    it.each([{ sessionId: 'session-2' }, { sbi: 800000603 }, { crn: 'another-customer' }])(
      'isolates names when credentials change: %j',
      async (credentials) => {
        const cache = new Map()
        await cacheAccountBarNames(signedInRequest(cache), originalNames)
        respondWithNames()

        await expect(getAccountBarNames(signedInRequest(cache, credentials))).resolves.toEqual(updatedNames)
        await expect(getAccountBarNames(signedInRequest(cache))).resolves.toEqual(originalNames)
        expect(mockFetchInstance).toHaveBeenCalledTimes(1)
      }
    )

    it.each([
      ['business and customer', fetchBusinessAndCustomerInformation],
      ['business and CPH', fetchBusinessAndCPH]
    ])('leaves cached names alone when fetching %s data', async (_description, fetchDetails) => {
      const cache = new Map()
      await cacheAccountBarNames(signedInRequest(cache), originalNames)
      respondWithNames()

      await fetchDetails(signedInRequest(cache))

      await expect(getAccountBarNames(signedInRequest(cache))).resolves.toEqual(originalNames)
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
    })

    it('overwrites the whole entry on an explicit refresh', async () => {
      const request = signedInRequest()
      await cacheAccountBarNames(request, originalNames)
      respondWithNames()

      await expect(getAccountBarNames(request, { refresh: true })).resolves.toEqual(updatedNames)
      await expect(getAccountBarNames(request)).resolves.toEqual(updatedNames)
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
    })

    it('reloads names after SFD invalidation', async () => {
      const cache = new Map()
      const request = signedInRequest(cache)
      await cacheAccountBarNames(request, originalNames)
      await clearAccountBarNames(request)
      respondWithNames()

      await expect(getAccountBarNames(request)).resolves.toEqual(updatedNames)
      await expect(getAccountBarNames(signedInRequest(cache))).resolves.toEqual(updatedNames)
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
    })

    it('renders SBI-only after a failure without repeated lookups or logs until the cooldown expires', async () => {
      vi.useFakeTimers()
      const cache = new Map()
      const request = signedInRequest(cache)
      mockFetchInstance.mockRejectedValueOnce(new Error('DAL unavailable'))

      await expect(getAccountBarNames(request)).resolves.toBeUndefined()
      // A structured error and its cause can each produce a log entry.
      const failureLogCount = log.mock.calls.length
      expect(failureLogCount).toBeGreaterThan(0)
      await expect(getAccountBarNames(request)).resolves.toBeUndefined()
      await expect(getAccountBarNames(signedInRequest(cache))).resolves.toBeUndefined()
      await expect(getAccountBarNames(signedInRequest(cache), { refresh: true })).resolves.toBeUndefined()
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
      expect(log).toHaveBeenCalledTimes(failureLogCount)
      expect(request.server.app.cache.set).toHaveBeenCalledWith(expect.any(String), { names: null }, 30_000)

      await vi.advanceTimersByTimeAsync(30_000)
      respondWithNames()
      await expect(getAccountBarNames(signedInRequest(cache))).resolves.toEqual(updatedNames)
      expect(mockFetchInstance).toHaveBeenCalledTimes(2)
    })

    it('limits a slow names lookup to one second without retrying', async () => {
      vi.useFakeTimers()
      const { retry: actualRetry } = await vi.importActual('../../helpers/retry.js')
      retry.mockImplementationOnce(actualRetry)
      mockFetchInstance.mockImplementationOnce(() => new Promise(() => {}))
      const request = signedInRequest()
      const result = getAccountBarNames(request)

      await vi.advanceTimersByTimeAsync(1000)

      await expect(result).resolves.toBeUndefined()
      await expect(getAccountBarNames(request)).resolves.toBeUndefined()
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
    })

    it('does not cache a partial GraphQL failure as successful names', async () => {
      mockFetchInstance.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: { business: { info: { name: 'Farm' } }, customer: null },
          errors: [{ path: ['customer'], message: 'Unavailable' }]
        })
      })
      const request = signedInRequest()

      await expect(getAccountBarNames(request)).resolves.toBeUndefined()
      await expect(getAccountBarNames(request)).resolves.toBeUndefined()
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
    })

    it.each([
      [
        { business: { info: { name: null } }, customer: { info: { name: null } } },
        { organisationName: null, name: null }
      ],
      [
        { business: { info: { name: ' Farm ' } }, customer: { info: { name: { first: ' Jane ', last: ' Test ' } } } },
        { organisationName: 'Farm', name: 'Jane Test' }
      ]
    ])('normalises names and caches explicit nulls: %j', async (data, expected) => {
      const request = signedInRequest()
      mockFetchInstance.mockResolvedValueOnce({ ok: true, json: async () => ({ data }) })

      await expect(getAccountBarNames(request)).resolves.toEqual(expected)
      await expect(getAccountBarNames(request)).resolves.toEqual(expected)
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
    })
  })

  describe('fetchParcelsFromDal', () => {
    it('should fetch land parcels successfully', async () => {
      mockFetchInstance.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockParcelsResponse)
      })

      const result = await fetchParcelsFromDal(mockRequest)

      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
      expect(result).toEqual(mockParcelsResponse.data.business.land.parcels)

      const [[, calledOptions]] = mockFetchInstance.mock.calls
      expect(calledOptions.headers.Authorization).toBe(`Bearer ${mockToken}`)
      expect(calledOptions.headers['Content-Type']).toBe(`application/json`)
      expect(calledOptions.headers['gateway-type']).toBe(`external`)
      expect(calledOptions.headers['x-forwarded-authorization']).toBe(mockDefraIdToken)
    })

    it('should return empty array when parcels data is missing', async () => {
      const emptyResponse = { data: { business: { land: {} } } }
      mockFetchInstance.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(emptyResponse)
      })

      const result = await fetchParcelsFromDal(mockRequest)

      expect(result).toEqual([])
    })
  })

  describe('fetchBusinessAndCPH', () => {
    it('should fetch business and CPH information successfully', async () => {
      const mockCPHResponse = {
        data: {
          business: {
            info: {
              reference: 'REF123',
              email: { address: 'test@business.com' },
              phone: { mobile: '07123456789' },
              name: 'Test Business Ltd',
              address: {
                line1: '123 Test Street',
                line2: 'Suite 1',
                line3: '',
                line4: '',
                line5: '',
                street: 'Test Street',
                city: 'Test City',
                postalCode: 'TC1 2AB'
              },
              vat: 'GB123456789',
              type: {
                code: 'LTD',
                type: 'Limited Company'
              }
            },
            countyParishHoldings: [{ cphNumber: 'CPH12345' }]
          },
          customer: {
            info: {
              name: {
                title: 'Mr',
                first: 'John',
                middle: 'William',
                last: 'Doe'
              }
            }
          }
        }
      }

      mockFetchInstance.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockCPHResponse)
      })

      const result = await fetchBusinessAndCPH(mockRequest)

      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
      expect(result).toEqual({
        business: mockCPHResponse.data.business.info,
        countyParishHoldings: 'CPH12345',
        customer: mockCPHResponse.data.customer.info
      })

      const [[, calledOptions]] = mockFetchInstance.mock.calls
      const body = JSON.parse(calledOptions.body)
      expect(body.query).toContain(`business(sbi: "${mockSbi}")`)
      expect(body.query).toContain(`customer(crn: "${mockCrn}")`)
      expect(body.query).toContain('countyParishHoldings')
      expect(body.query).toContain('vat')
      expect(body.query).toContain('type')
    })

    it('should handle missing countyParishHoldings array', async () => {
      const responseWithoutCPH = {
        data: {
          business: {
            info: {
              name: 'Test Business',
              vat: 'GB123456789'
            }
          },
          customer: {
            info: {
              name: {
                first: 'John',
                last: 'Doe'
              }
            }
          }
        }
      }
      mockFetchInstance.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(responseWithoutCPH)
      })

      await expect(fetchBusinessAndCPH(mockRequest)).resolves.toEqual({
        business: responseWithoutCPH.data.business.info,
        customer: responseWithoutCPH.data.customer.info,
        countyParishHoldings: undefined
      })
    })
  })

  describe('fetchBusinessAndCustomerInformation', () => {
    it('should fetch business and customer information successfully', async () => {
      mockFetchInstance.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockBusinessCustomerResponse)
      })

      const result = await fetchBusinessAndCustomerInformation(mockRequest)

      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
      expect(result).toEqual({
        business: {
          name: 'Test Business Ltd',
          reference: 'REF123',
          address: {
            line1: '123 Test Street',
            city: 'Test City',
            postalCode: 'TC1 2AB'
          },
          landlinePhoneNumber: '01234567890',
          mobilePhoneNumber: '07123456789',
          email: 'test@business.com'
        },
        customer: mockBusinessCustomerResponse.data.customer.info
      })

      const [[, calledOptions]] = mockFetchInstance.mock.calls
      const body = JSON.parse(calledOptions.body)
      expect(body.query).toContain(`business(sbi: "${mockSbi}")`)
      expect(body.query).toContain(`customer(crn: "${mockCrn}")`)
      expect(body.query).toContain('landline')
      expect(body.query).toContain('mobile')
    })

    it('should handle missing business or customer data gracefully', async () => {
      const partialResponse = {
        data: {
          business: { info: null },
          customer: { info: null }
        }
      }
      mockFetchInstance.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(partialResponse)
      })

      const result = await fetchBusinessAndCustomerInformation(mockRequest)

      expect(result).toEqual({
        business: {},
        customer: null
      })
    })

    it('should handle missing phone and email fields', async () => {
      const responseWithoutContact = {
        data: {
          business: {
            info: {
              name: 'Test Business Ltd',
              reference: 'REF123',
              address: {
                line1: '123 Test Street',
                city: 'Test City',
                postalCode: 'TC1 2AB'
              }
            }
          },
          customer: {
            info: {
              name: {
                title: 'Mr',
                first: 'John',
                last: 'Doe'
              }
            }
          }
        }
      }
      mockFetchInstance.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(responseWithoutContact)
      })

      const result = await fetchBusinessAndCustomerInformation(mockRequest)

      expect(result).toEqual({
        business: {
          name: 'Test Business Ltd',
          reference: 'REF123',
          address: {
            line1: '123 Test Street',
            city: 'Test City',
            postalCode: 'TC1 2AB'
          },
          landlinePhoneNumber: undefined,
          mobilePhoneNumber: undefined,
          email: undefined
        },
        customer: responseWithoutContact.data.customer.info
      })
    })

    it('should throw error when API call fails', async () => {
      mockFetchInstance.mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        text: () => Promise.resolve('Server error')
      })

      try {
        await fetchBusinessAndCustomerInformation(mockRequest)
        throw new Error('should have thrown')
      } catch (error) {
        expect(error.message).toBe('Failed to fetch business data: 500 Internal Server Error')
        expect(error.details.status).toBe(500)
        expect(error.details.responseBody).toBe('Server error')
      }
    })
  })
})
