import { createApiHeadersForLandGrantsBackend } from '~/src/server/common/helpers/auth/backend-auth-helper.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { logUpstreamError } from '~/src/server/common/helpers/logging/upstream-error.js'
import { retry } from '~/src/server/common/helpers/retry.js'
import { statusCodes } from '~/src/server/common/constants/status-codes.js'
import { getConsentTypes } from '~/src/server/land-grants/utils/consent-types.js'
import { validateLandGrantsUserContext } from './land-grants-user-context.js'
import { checkLandGrantsRequest, checkLandGrantsResponse } from './land-grants-contract.js'

const LAND_GRANTS_SERVICE = 'grants-ui-backend'

/**
 * @param {unknown} error
 * @returns {boolean}
 */
function isResponseContractMismatch(error) {
  return /** @type {{ reason?: string }} */ (error)?.reason === 'response-contract-mismatch'
}

export const LAND_GRANTS_ACTION_SIZE = 'size'
export const LAND_GRANTS_ACTIONS = 'actions'

/**
 * Performs a POST request to the Land Grants API and returns the raw Response
 * (with its body unread) after retry, error mapping and structured logging.
 * Callers that want JSON use `postToLandGrantsApi`; callers that want binary
 * (e.g. vector tiles) read the body themselves.
 * @param {string} endpoint
 * @param {Record<string, unknown>} body
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @returns {Promise<Response>}
 * @throws {Error & {code?: number, status?: number}}
 */
export async function postToLandGrantsApiRaw(endpoint, body, baseUrl, userContext) {
  const { defraIdToken } = validateLandGrantsUserContext(userContext)
  const url = `${baseUrl}${endpoint}`
  checkLandGrantsRequest(endpoint, body)
  log(LogCodes.LAND_GRANTS.API_REQUEST, { endpoint, url })

  let attempts = 0
  /** @type {number | null} */
  let lastUpstreamStatus = null

  const apiOperation = async () => {
    attempts += 1
    const response = await fetch(url, {
      method: 'POST',
      headers: /** @type {HeadersInit} */ ({
        ...createApiHeadersForLandGrantsBackend(),
        'x-forwarded-authorization': defraIdToken
      }),
      body: JSON.stringify(body)
    })

    if (!response.ok) {
      lastUpstreamStatus = response.status
      let message = response.statusText
      /** @type {unknown} */
      let responseBody
      let hasJsonBody = false
      try {
        responseBody = await response.json()
        hasJsonBody = true
        message = /** @type {{ message?: string }} */ (responseBody)?.message ?? message
      } catch {
        // no json found
      }
      if (hasJsonBody) {
        checkLandGrantsResponse(endpoint, response.status, responseBody)
      }
      logUpstreamError({
        endpoint,
        service: LAND_GRANTS_SERVICE,
        upstreamStatus: response.status,
        errorMessage: message
      })
      /**
       * @type {Error & {code?: number, status?: number}}
       */
      const error = new Error(message)
      error.code = response.status
      error.status = response.status
      throw error
    }

    return response
  }

  return retry(apiOperation, {
    timeout: 30000,
    serviceName: `LandGrantsApi.postTo ${endpoint}`,
    shouldRetry: (error) => {
      if (isResponseContractMismatch(error)) {
        return false
      }
      const status =
        /** @type {{ code?: number, status?: number }} */ (error)?.code ??
        /** @type {{ code?: number, status?: number }} */ (error)?.status
      return typeof status !== 'number' || status >= statusCodes.internalServerError
    }
  }).catch((error) => {
    if (!isResponseContractMismatch(error)) {
      logUpstreamError({
        endpoint,
        service: LAND_GRANTS_SERVICE,
        upstreamStatus: error.status ?? error.code ?? lastUpstreamStatus,
        errorMessage: error.message,
        attempts
      })
    }
    throw error
  })
}

/**
 * Performs a POST request to the Land Grants API and parses the JSON body.
 * @template T
 * @param {string} endpoint
 * @param {Record<string, unknown>} body
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @returns {Promise<T>}
 * @throws {Error}
 */
export async function postToLandGrantsApi(endpoint, body, baseUrl, userContext) {
  const response = await postToLandGrantsApiRaw(endpoint, body, baseUrl, userContext)
  const json = await response.json()
  checkLandGrantsResponse(endpoint, response.status, json)
  return json
}

/**
 * Fetches one MapLibre vector tile ({z}/{x}/{y}) for the given parcels.
 * @param {string[]} parcelIds
 * @param {string | number} z
 * @param {string | number} x
 * @param {string | number} y
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @returns {Promise<Buffer>}
 * @throws {Error & {code?: number, status?: number}}
 */
export async function fetchParcelTile(parcelIds, z, x, y, baseUrl, userContext) {
  const endpoint = `/api/v1/parcel-tiles/${z}/${x}/${y}`
  const response = await postToLandGrantsApiRaw(endpoint, { parcelIds }, baseUrl, userContext)
  const buffer = await response.arrayBuffer()
  return Buffer.from(buffer)
}

/**
 * Calls the Land Grants API calculate endpoint.
 * @param {{parcel: LandActions[], startDate?: string}} payload
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @returns {Promise<PaymentCalculationResponse>} - Payment calculation result
 * @throws {Error}
 */
export async function calculate(payload, baseUrl, userContext) {
  return postToLandGrantsApi('/api/v2/payments/calculate', payload, baseUrl, userContext)
}

/**
 *
 * @param {string[]} parcelIds
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @param {string[]} [fields] - Parcel fields requested by the caller.
 * @returns {Promise<ParcelResponse>}
 */
export async function parcelsWithSize(parcelIds, baseUrl, userContext, fields = [LAND_GRANTS_ACTION_SIZE]) {
  return parcelsWithFields(fields, parcelIds, baseUrl, userContext)
}

/**
 *
 * @param {string[]} parcelIds
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @returns {Promise<ParcelResponse>}
 */
export async function parcelsGroups(parcelIds, baseUrl, userContext) {
  return parcelsWithFields(['groups'], parcelIds, baseUrl, userContext)
}

/**
 *
 * @param {string[]} fields
 * @param {string[]} parcelIds
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @param {PlannedAction[]} [plannedActions] - When given, the API recomputes each
 *   action's availability against these in-progress selections merged with existing
 *   agreements, rather than existing agreements alone.
 * @returns {Promise<ParcelResponse>}
 */
export async function parcelsWithFields(fields, parcelIds, baseUrl, userContext, plannedActions = []) {
  const { sbi } = validateLandGrantsUserContext(userContext)
  const endpoint = '/api/v2/parcels'
  return postToLandGrantsApi(endpoint, { parcelIds, fields, sbi, plannedActions }, baseUrl, userContext)
}

/**
 * Fetches parcels with their actions plus the API's own action groupings -
 * for callers that render a grouped view. See parcelsWithActions for the
 * flat-only sibling.
 * @param {string[]} parcelIds
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @param {PlannedAction[]} [plannedActions] - See parcelsWithFields
 * @returns {Promise<ParcelResponse>}
 */
export async function parcelsWithGroups(parcelIds, baseUrl, userContext, plannedActions) {
  const consentTypes = getConsentTypes()
  const fields = ['actions', 'size', 'groups', ...consentTypes.map((ct) => `actions.${ct.apiField}`)]

  return parcelsWithFields(fields, parcelIds, baseUrl, userContext, plannedActions)
}

/**
 * Fetches parcels with their actions, with no group-membership data - for
 * callers that only ever want a flat action list and never group them.
 * @param {string[]} parcelIds
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @param {PlannedAction[]} [plannedActions] - See parcelsWithFields
 * @returns {Promise<ParcelResponse>}
 */
export async function parcelsWithActions(parcelIds, baseUrl, userContext, plannedActions) {
  const consentTypes = getConsentTypes()
  const fields = ['actions', 'size', ...consentTypes.map((ct) => `actions.${ct.apiField}`)]

  return parcelsWithFields(fields, parcelIds, baseUrl, userContext, plannedActions)
}

/**
 * Calls the Land Grants API validate application endpoint.
 * @param {Omit<ValidateApplicationRequest, 'sbi'>} request
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @returns {Promise<ValidateApplicationResponse>} - Validation result
 * @throws {Error}
 */
export async function validate(request, baseUrl, userContext) {
  const { sbi } = validateLandGrantsUserContext(userContext)
  const endpoint = '/api/v2/application/validate'
  return postToLandGrantsApi(endpoint, { ...request, sbi }, baseUrl, userContext)
}

/**
 * Returns the bounding box covering the given parcel IDs.
 * @param {string[]} parcelIds
 * @param {string} baseUrl
 * @param {LandGrantsUserContext} userContext
 * @returns {Promise<{ bbox: { minLng: number, minLat: number, maxLng: number, maxLat: number }, parcels: { id: string, bounds: { minLng: number, minLat: number, maxLng: number, maxLat: number } }[] }>}
 * @throws {Error}
 */
export async function locateParcelTiles(parcelIds, baseUrl, userContext) {
  return postToLandGrantsApi('/api/v1/parcel-tiles/locate', { parcelIds }, baseUrl, userContext)
}

/**
 * @import { LandActions, PlannedAction, ValidateApplicationRequest, ParcelResponse, ValidateApplicationResponse } from '~/src/server/land-grants/types/land-grants.client.d.js'
 * @import {  PaymentCalculationResponse } from '~/src/server/land-grants/types/payment.d.js'
 * @import { LandGrantsUserContext } from './land-grants-user-context.js'
 */
