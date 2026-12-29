import { readFileSync } from 'node:fs'
import { findContractOperation, validateLandGrantsResponse } from '../services/land-grants-contract.js'

/**
 * The mockserver stands in for the Land Grants API in local runs and in the
 * acceptance tests, so its canned responses must stay within the published
 * contract. Runs against the pinned schemas in `npm test` and against the
 * latest published schemas in the Land Grants contract workflow.
 */

const LAND_GRANTS_EXPECTATION_PREFIX = 'land-grants-api-'

// Legacy unversioned endpoint, not in the published contract and never called by
// Grants UI (it calls /api/v2/payments/calculate). Kept for other services that
// share this mockserver.
const NOT_GRANTS_UI_PATHS = new Set(['/payments/calculate'])

/** @type {Array<{ id: string, httpRequest: { method: string, path: string }, httpResponse: { statusCode?: number, body?: unknown } }>} */
const expectations = JSON.parse(
  readFileSync(new URL('../../../../mockserver/expectations.json', import.meta.url), 'utf8')
)

const landGrantsExpectations = expectations.filter(
  ({ id, httpRequest }) => id.startsWith(LAND_GRANTS_EXPECTATION_PREFIX) && !NOT_GRANTS_UI_PATHS.has(httpRequest.path)
)

describe('mockserver Land Grants API expectations', () => {
  it('includes Land Grants API expectations', () => {
    expect(landGrantsExpectations.length).toBeGreaterThan(0)
  })

  describe.each(landGrantsExpectations.map((expectation) => [expectation.id, expectation]))(
    '%s',
    (_id, expectation) => {
      const { method, path } = expectation.httpRequest
      const status = expectation.httpResponse.statusCode ?? 200

      it('mocks an endpoint in the published contract', () => {
        expect(findContractOperation(path, method.toLowerCase())?.template).toBe(path)
      })

      it('returns a response that matches the published contract', () => {
        const { errors } = validateLandGrantsResponse(path, status, expectation.httpResponse.body, method.toLowerCase())
        expect(errors).toEqual([])
      })
    }
  )
})
