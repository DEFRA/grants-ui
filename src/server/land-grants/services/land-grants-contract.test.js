import { vi } from 'vitest'
import { config } from '~/src/config/config.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import {
  checkLandGrantsRequest,
  checkLandGrantsResponse,
  findContractOperation,
  LandGrantsContractError,
  validateLandGrantsRequest,
  validateLandGrantsResponse
} from './land-grants-contract.js'

vi.mock('~/src/config/config.js', () => ({ config: { get: vi.fn() } }))

const validParcelsRequest = {
  sbi: '106284736',
  parcelIds: ['SX0679-9238'],
  fields: ['size'],
  plannedActions: []
}

const validParcelsResponse = {
  message: 'success',
  parcels: [{ parcelId: '9238', sheetId: 'SX0679', size: { unit: 'ha', value: 1.5 } }]
}

const validationResponse = {
  id: 1,
  message: 'Validation complete',
  valid: false,
  actions: [{ actionCode: 'CMOR1', version: '1.0.0', sheetId: 'SD6843', parcelId: '7039', hasPassed: false, rules: [] }]
}

describe('land-grants-contract', () => {
  beforeEach(() => {
    config.get.mockReturnValue('log')
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('findContractOperation', () => {
    it('finds a literal path', () => {
      expect(findContractOperation('/api/v2/parcels')?.template).toBe('/api/v2/parcels')
    })

    it('finds a templated path', () => {
      expect(findContractOperation('/api/v1/parcel-tiles/10/511/340')?.template).toBe(
        '/api/v1/parcel-tiles/{z}/{x}/{y}'
      )
    })

    it('captures path parameters', () => {
      expect(findContractOperation('/api/v1/parcel-tiles/10/511/340')?.params).toEqual({ z: '10', x: '511', y: '340' })
    })

    it('ignores the query string', () => {
      expect(findContractOperation('/api/v2/parcels?x=1')?.template).toBe('/api/v2/parcels')
    })

    it('does not treat a literal segment as a template parameter', () => {
      expect(findContractOperation('/api/v1/parcel-tiles/locate')?.template).toBe('/api/v1/parcel-tiles/locate')
    })

    it('returns null for an unknown path or method', () => {
      expect(findContractOperation('/api/v9/unknown')).toBeNull()
      expect(findContractOperation('/api/v2/parcels', 'get')).toBeNull()
    })
  })

  describe('validateLandGrantsRequest', () => {
    it('accepts a valid request', () => {
      expect(validateLandGrantsRequest('/api/v2/parcels', validParcelsRequest)).toEqual({
        template: '/api/v2/parcels',
        errors: []
      })
    })

    it('reports every violation, including unknown keys', () => {
      const { errors } = validateLandGrantsRequest('/api/v2/parcels', {
        ...validParcelsRequest,
        parcelIds: ['not-a-parcel'],
        fields: ['colour'],
        extra: true
      })

      expect(errors).toHaveLength(3)
      expect(errors.join('\n')).toMatch(/extra/)
    })

    it('validates path parameters', () => {
      const payload = { parcelIds: ['SX0679-9238'] }
      expect(validateLandGrantsRequest('/api/v1/parcel-tiles/1/0/1', payload).errors).toEqual([])
      expect(validateLandGrantsRequest('/api/v1/parcel-tiles/1/5/0', payload).errors).toHaveLength(1)
      expect(validateLandGrantsRequest('/api/v1/parcel-tiles/99/0/0', payload).errors).toHaveLength(1)
    })

    it('reports an endpoint missing from the contract', () => {
      expect(validateLandGrantsRequest('/api/v9/unknown', {})).toEqual({
        template: null,
        errors: ['No published contract for POST /api/v9/unknown']
      })
    })
  })

  describe('validateLandGrantsResponse', () => {
    it('accepts a valid response', () => {
      expect(validateLandGrantsResponse('/api/v2/parcels', 200, validParcelsResponse).errors).toEqual([])
    })

    it('rejects a string boolean in an application validation response', () => {
      const endpoint = '/api/v2/application/validate'
      expect(validateLandGrantsResponse(endpoint, 200, validationResponse).errors).toEqual([])

      const response = { ...validationResponse, actions: [{ ...validationResponse.actions[0], hasPassed: 'false' }] }
      expect(validateLandGrantsResponse(endpoint, 200, response).errors).toEqual([expect.stringContaining('hasPassed')])
      checkLandGrantsResponse(endpoint, 200, response)
      expect(log).toHaveBeenCalledWith(
        LogCodes.LAND_GRANTS.CONTRACT_MISMATCH,
        expect.objectContaining({ direction: 'response', errors: [expect.stringContaining('hasPassed')] })
      )

      config.get.mockReturnValue('strict')
      expect(() => checkLandGrantsResponse(endpoint, 200, response)).toThrow(LandGrantsContractError)
    })

    it('allows extra fields', () => {
      const response = {
        ...validParcelsResponse,
        somethingNew: 1,
        parcels: [{ ...validParcelsResponse.parcels[0], alsoNew: 'x' }]
      }
      expect(validateLandGrantsResponse('/api/v2/parcels', 200, response).errors).toEqual([])
    })

    it('reports missing required fields and wrong types', () => {
      const { errors } = validateLandGrantsResponse('/api/v2/parcels', 200, {
        message: 'success',
        parcels: [{ parcelId: 9238 }]
      })
      expect(errors.length).toBeGreaterThanOrEqual(2)
    })

    it('skips statuses without a published schema', () => {
      expect(validateLandGrantsResponse('/api/v1/parcel-tiles/1/2/3', 200, 'binary').errors).toEqual([])
    })

    it('reports an endpoint missing from the contract', () => {
      expect(validateLandGrantsResponse('/api/v9/unknown', 200, {}).template).toBeNull()
    })
  })

  describe('checkLandGrantsRequest / checkLandGrantsResponse', () => {
    it('does not log valid traffic', () => {
      checkLandGrantsRequest('/api/v2/parcels', validParcelsRequest)
      checkLandGrantsResponse('/api/v2/parcels', 200, validParcelsResponse)
      expect(log).not.toHaveBeenCalled()
    })

    it('logs a request mismatch at error level in log mode', () => {
      checkLandGrantsRequest('/api/v2/parcels', { ...validParcelsRequest, sbi: 106284736 })

      expect(LogCodes.LAND_GRANTS.CONTRACT_MISMATCH.level).toBe('error')
      expect(log).toHaveBeenCalledWith(
        LogCodes.LAND_GRANTS.CONTRACT_MISMATCH,
        expect.objectContaining({
          direction: 'request',
          endpoint: '/api/v2/parcels',
          template: '/api/v2/parcels',
          errorCount: 1,
          errors: [expect.stringContaining('sbi')]
        })
      )
    })

    it('logs a response mismatch with its status', () => {
      checkLandGrantsResponse('/api/v2/parcels', 200, { message: 'success' })

      expect(log).toHaveBeenCalledWith(
        LogCodes.LAND_GRANTS.CONTRACT_MISMATCH,
        expect.objectContaining({ direction: 'response', upstreamStatus: 200 })
      )
    })

    it('caps the number of reported errors', () => {
      const parcelIds = Array.from({ length: 20 }, () => 'bad')
      checkLandGrantsRequest('/api/v2/parcels', { ...validParcelsRequest, parcelIds })

      const details = log.mock.calls[0][1]
      expect(details.errorCount).toBe(20)
      expect(details.errors).toHaveLength(10)
    })

    it('throws instead of logging in strict mode', () => {
      config.get.mockReturnValue('strict')

      expect(() => checkLandGrantsResponse('/api/v2/parcels', 200, {})).toThrow(LandGrantsContractError)
      expect(() => checkLandGrantsRequest('/api/v2/parcels', {})).toThrow(
        'Land Grants API request does not match the published contract'
      )
      expect(log).not.toHaveBeenCalled()
    })

    it('does nothing when off', () => {
      config.get.mockReturnValue('off')

      checkLandGrantsRequest('/api/v2/parcels', {})
      checkLandGrantsResponse('/api/v2/parcels', 200, {})
      expect(log).not.toHaveBeenCalled()
    })

    it('defaults to log mode when unset', () => {
      config.get.mockReturnValue(undefined)

      checkLandGrantsRequest('/api/v2/parcels', {})
      expect(log).toHaveBeenCalledTimes(1)
    })
  })
})
