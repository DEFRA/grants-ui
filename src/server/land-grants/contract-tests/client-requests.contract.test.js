import { vi } from 'vitest'
import { config } from '~/src/config/config.js'
import {
  fetchParcelTile,
  locateParcelTiles,
  parcelsGroups,
  parcelsWithActions,
  parcelsWithGroups,
  parcelsWithSize
} from '~/src/server/land-grants/services/land-grants.client.js'
import {
  calculateLandActionsPayment,
  validateApplication
} from '~/src/server/land-grants/services/land-grants.service.js'
import { paymentStrategies } from '~/src/server/payment/payment-strategies.js'
import { validateWoodlandHectares } from '~/src/server/woodland/woodland.service.js'
import { validateLandGrantsRequest } from '../services/land-grants-contract.js'

/**
 * Drives every outgoing Land Grants API call through the code that builds its
 * payload and checks the payload that would go over the wire against the
 * published contract. Runs against the pinned schemas in `npm test` and against
 * the latest published schemas in the Land Grants contract workflow.
 */

vi.mock('~/src/server/common/helpers/auth/backend-auth-helper.js', () => ({
  createApiHeadersForLandGrantsBackend: () => ({ 'Content-Type': 'application/json' })
}))

const userContext = { defraIdToken: 'defra-id-token', sbi: '106284736' }
const parcelId = 'SX0679-9238'
const plannedActions = [{ actionCode: 'CMOR1', quantity: 2.5, unit: 'ha' }]

const landParcelsState = {
  landParcels: {
    [parcelId]: { actionsObj: { CMOR1: { value: '2.5', unit: 'ha' }, UPL1: { value: '1.25', unit: 'ha' } } },
    'SX0679-9239': { actionsObj: { CMOR1: { value: '4', unit: 'ha' } } }
  }
}

/** Responses just complete enough for the calling code to carry on. */
const fetchResponseBody = {
  payment: { annualTotalPence: 1000, agreementTotalPence: 1000, parcelItems: {}, agreementLevelItems: {} },
  parcels: [],
  actions: [],
  result: { hasPassed: true, rules: [] },
  message: 'success'
}

const fetchMock = vi.fn()

/**
 * Contract violations in the requests sent so far, prefixed with their endpoint.
 * @returns {string[]}
 */
const contractErrors = () => {
  const requests = fetchMock.mock.calls.map(([url, init]) => ({
    endpoint: new URL(url, 'http://land-grants-api').pathname,
    payload: JSON.parse(init.body)
  }))
  if (requests.length === 0) {
    return ['No Land Grants API request was sent']
  }
  return requests.flatMap(({ endpoint, payload }) =>
    validateLandGrantsRequest(endpoint, payload).errors.map((error) => `${endpoint}: ${error}`)
  )
}

describe('Land Grants API requests match the published contract', () => {
  beforeEach(() => {
    fetchMock.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(fetchResponseBody),
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0))
      })
    )
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    config.set('landGrants.enableSSSIFeature', false)
    config.set('landGrants.enableHeferFeature', false)
  })

  describe.each([
    ['no consent features', false, false],
    ['all consent features', true, true]
  ])('parcels with %s', (_name, sssi, hefer) => {
    beforeEach(() => {
      config.set('landGrants.enableSSSIFeature', sssi)
      config.set('landGrants.enableHeferFeature', hefer)
    })

    it('POST /api/v2/parcels for sizes', async () => {
      await parcelsWithSize([parcelId], '', userContext)
      await parcelsWithSize([parcelId], '', userContext, ['size', 'actions'])
      expect(contractErrors()).toEqual([])
    })

    it('POST /api/v2/parcels for groups', async () => {
      await parcelsGroups([parcelId], '', userContext)
      expect(contractErrors()).toEqual([])
    })

    it('POST /api/v2/parcels for actions, with and without planned actions', async () => {
      await parcelsWithActions([parcelId], '', userContext)
      await parcelsWithActions([parcelId], '', userContext, plannedActions)
      await parcelsWithGroups([parcelId], '', userContext)
      await parcelsWithGroups([parcelId], '', userContext, plannedActions)
      expect(contractErrors()).toEqual([])
    })
  })

  it('POST /api/v2/payments/calculate', async () => {
    await calculateLandActionsPayment(landParcelsState, userContext)
    expect(contractErrors()).toEqual([])
  })

  it('POST /api/v2/application/validate', async () => {
    await validateApplication({ applicationId: 'ABC-123-DEF', crn: '1100014934', state: landParcelsState }, userContext)
    expect(contractErrors()).toEqual([])
  })

  it('POST /api/v1/parcel-tiles/locate', async () => {
    await locateParcelTiles([parcelId], '', userContext)
    expect(contractErrors()).toEqual([])
  })

  it('POST /api/v1/parcel-tiles/{z}/{x}/{y}', async () => {
    await fetchParcelTile([parcelId], '12', '2030', '1350', '', userContext)
    expect(contractErrors()).toEqual([])
  })

  it('POST /api/v1/wmp/validate', async () => {
    await validateWoodlandHectares(
      { parcelIds: [parcelId], hectaresTenOrOverYearsOld: 1.5, hectaresUnderTenYearsOld: 0.25 },
      userContext
    )
    expect(contractErrors()).toEqual([])
  })

  it('POST /api/v1/wmp/payments/calculate', async () => {
    await paymentStrategies.wmp.calculatePayment(
      { landParcels: [parcelId], hectaresTenOrOverYearsOld: 1.5, hectaresUnderTenYearsOld: 0.25 },
      userContext
    )
    expect(contractErrors()).toEqual([])
  })

  it('POST /api/v1/wmp/payments/calculate-by-total-area', async () => {
    await paymentStrategies['woodland-claim'].calculatePayment(
      {
        data: { totalHectares: { value: 1.75 }, originalTotalHectares: { value: 2 } },
        applicationId: 'WMP-123-456',
        sbi: userContext.sbi,
        crn: '1100014934'
      },
      userContext
    )
    expect(contractErrors()).toEqual([])
  })
})
