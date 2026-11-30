import { vi } from 'vitest'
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
    function signedInRequest(sessionId = 'session-1', cache = new Map()) {
      return {
        auth: {
          isAuthenticated: true,
          credentials: { ...mockRequest.auth.credentials, sessionId }
        },
        app: {},
        server: {
          app: {
            cache: {
              get: (key) => cache.get(key),
              set: (key, value) => cache.set(key, value),
              drop: (key) => cache.delete(key)
            }
          }
        }
      }
    }

    it('fetches only names and reuses them across requests', async () => {
      const cache = new Map()
      mockFetchInstance.mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: {
            business: { info: { name: 'Original Farm' } },
            customer: { info: { name: { first: 'Jane', last: 'Test' } } }
          }
        })
      })
      const request = signedInRequest('session-1', cache)

      const names = { organisationName: 'Original Farm', name: 'Jane Test' }
      await expect(getAccountBarNames(request)).resolves.toEqual(names)
      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual(names)
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)

      const [[, options]] = mockFetchInstance.mock.calls
      const { query } = JSON.parse(options.body)
      expect(query).toContain(`business(sbi: "${mockSbi}")`)
      expect(query).toContain(`customer(crn: "${mockCrn}")`)
      expect(query).toContain('info { name { first last } }')
      expect(query).not.toMatch(/title|middle|address|phone|land|permission/)
    })

    it('refreshes cached names from business details', async () => {
      const cache = new Map()
      await cacheAccountBarNames(signedInRequest('session-1', cache), {
        business: { info: { name: 'Original Farm' } },
        customer: { info: { name: { first: 'Jane', last: 'Test' } } }
      })
      mockFetchInstance.mockResolvedValueOnce({ ok: true, json: async () => mockBusinessCustomerResponse })
      await fetchBusinessAndCustomerInformation(signedInRequest('session-1', cache))

      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual({
        organisationName: 'Test Business Ltd',
        name: 'John Doe'
      })
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
    })

    it('isolates cached names between sessions for the same customer and business', async () => {
      const cache = new Map()
      await cacheAccountBarNames(signedInRequest('session-1', cache), {
        business: { info: { name: 'Original Farm' } },
        customer: { info: { name: { first: 'Jane', last: 'Test' } } }
      })
      mockFetchInstance.mockResolvedValueOnce({ ok: true, json: async () => mockBusinessCustomerResponse })

      await expect(getAccountBarNames(signedInRequest('session-2', cache))).resolves.toEqual({
        organisationName: 'Test Business Ltd',
        name: 'John Doe'
      })
      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual({
        organisationName: 'Original Farm',
        name: 'Jane Test'
      })
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
    })

    it('retries on a subsequent request if the DAL lookup failed', async () => {
      const cache = new Map()
      mockFetchInstance.mockRejectedValueOnce(new Error('DAL unavailable'))
      const request = signedInRequest('session-1', cache)
      await expect(getAccountBarNames(request)).resolves.toBeUndefined()
      expect(cache.size).toBe(0)

      mockFetchInstance.mockResolvedValueOnce({ ok: true, json: async () => mockBusinessCustomerResponse })
      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual({
        organisationName: 'Test Business Ltd',
        name: 'John Doe'
      })
    })

    it.each([
      [{ business: { info: { name: 'Current Farm' } } }, { organisationName: 'Current Farm', name: 'John Doe' }],
      [
        { customer: { info: { name: { first: 'Jane', last: 'Test' } } } },
        { organisationName: 'Test Business Ltd', name: 'Jane Test' }
      ],
      [
        { business: { info: { name: 'Current Farm' } }, customer: { info: { name: { first: 'Jane' } } } },
        { organisationName: 'Current Farm', name: 'Jane Doe' }
      ]
    ])('fills missing names without replacing already resolved names: %j', async (data, expected) => {
      const cache = new Map()
      await cacheAccountBarNames(signedInRequest('session-1', cache), data)
      mockFetchInstance.mockResolvedValueOnce({ ok: true, json: async () => mockBusinessCustomerResponse })

      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual(expected)
      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual(expected)
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
    })

    it('reloads the full account bar after SFD invalidation even when check-details only fetches the business', async () => {
      const cache = new Map()
      const outgoingRequest = signedInRequest('session-1', cache)
      await cacheAccountBarNames(outgoingRequest, {
        business: { info: { name: 'Original Farm' } },
        customer: { info: { name: { first: 'Jane', last: 'Test' } } }
      })

      await clearAccountBarNames(outgoingRequest)

      const returningRequest = signedInRequest('session-1', cache)
      await cacheAccountBarNames(returningRequest, { business: { info: { name: 'Test Business Ltd' } } })
      mockFetchInstance.mockResolvedValueOnce({ ok: true, json: async () => mockBusinessCustomerResponse })

      await expect(getAccountBarNames(returningRequest)).resolves.toEqual({
        organisationName: 'Test Business Ltd',
        name: 'John Doe'
      })
      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual({
        organisationName: 'Test Business Ltd',
        name: 'John Doe'
      })
      expect(mockFetchInstance).toHaveBeenCalledTimes(1)
    })

    it('keeps partial cached names when loading the missing name fails, then retries', async () => {
      const cache = new Map()
      const partial = { organisationName: 'Current Farm' }
      await cacheAccountBarNames(signedInRequest('session-1', cache), { business: { info: { name: 'Current Farm' } } })
      mockFetchInstance.mockRejectedValueOnce(new Error('DAL unavailable'))

      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual(partial)

      mockFetchInstance.mockResolvedValueOnce({ ok: true, json: async () => mockBusinessCustomerResponse })
      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual({
        ...partial,
        name: 'John Doe'
      })
      expect(mockFetchInstance).toHaveBeenCalledTimes(2)
    })

    it('treats explicit null names as resolved instead of repeatedly fetching them', async () => {
      const cache = new Map()
      await cacheAccountBarNames(signedInRequest('session-1', cache), {
        business: { info: { name: null } },
        customer: { info: { name: null } }
      })

      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual({
        organisationName: null,
        name: null
      })
      expect(mockFetchInstance).not.toHaveBeenCalled()
    })

    it('isolates business names when switching SBI within the same session', async () => {
      const cache = new Map()
      const firstBusiness = { organisationName: 'First Farm', name: 'Jane Test' }
      await cacheAccountBarNames(signedInRequest('session-1', cache), {
        business: { info: { name: firstBusiness.organisationName } },
        customer: { info: { name: { first: 'Jane', last: 'Test' } } }
      })
      const secondBusinessRequest = signedInRequest('session-1', cache)
      secondBusinessRequest.auth.credentials.sbi = 800000603
      mockFetchInstance.mockResolvedValueOnce({ ok: true, json: async () => mockBusinessCustomerResponse })

      await expect(getAccountBarNames(secondBusinessRequest)).resolves.toEqual({
        organisationName: 'Test Business Ltd',
        name: 'John Doe'
      })
      const [[, options]] = mockFetchInstance.mock.calls
      expect(JSON.parse(options.body).query).toContain('business(sbi: "800000603")')
      await expect(getAccountBarNames(signedInRequest('session-1', cache))).resolves.toEqual(firstBusiness)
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
