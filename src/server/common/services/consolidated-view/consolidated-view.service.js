import { config } from '~/src/config/config.js'
import { getValidToken } from '~/src/server/common/helpers/entra/token-manager.js'
import { escapeGraphQLString } from '~/src/server/common/helpers/graphql-utils.js'
import { retry } from '~/src/server/common/helpers/retry.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { ConsolidatedViewError } from '~/src/server/common/utils/errors/ConsolidatedViewError.js'
import { statusCodes } from '../../constants/status-codes.js'
import { cacheAccountBarNames, formatAccountBarNames, readAccountBarNames } from './account-bar-names.js'
import { logHandledError } from '../../helpers/logging/handled-error.js'

const SERVER_ERROR_RANGE_END = 600

/**
 * @param {GraphQLError[]} errors
 * @param {string[]} [toleratedPaths]
 * @returns {boolean}
 */
export function hasOnlyToleratedFailures(errors, toleratedPaths) {
  const paths = toleratedPaths ?? config.get('consolidatedView.toleratedFailurePaths')
  const allowedPaths = new Set(paths)
  return errors.every((/** @type {GraphQLError} */ error) =>
    error.path?.some((/** @type {string} */ segment) => allowedPaths.has(segment))
  )
}

/**
 * @param {unknown} status
 * @returns {boolean}
 */
function isServerError(status) {
  return typeof status === 'number' && status >= statusCodes.internalServerError && status < SERVER_ERROR_RANGE_END
}

/**
 * @param {Error} error
 * @returns {boolean}
 */
function isRetryableConsolidatedViewError(error) {
  if (!(error instanceof ConsolidatedViewError)) {
    return true
  }

  if (error.details.reason === 'graphql_errors') {
    return error.details.retryable === true
  }

  return error.details.reason !== 'invalid_response'
}

/**
 * @param {GraphQLResponse | undefined} parsed
 * @returns {parsed is GraphQLResponse}
 */
function hasUsableData(parsed) {
  const data = parsed?.data
  return Boolean(data && typeof data === 'object' && !Array.isArray(data) && Object.values(data).some((v) => v != null))
}

/**
 * @typedef {object} LandParcel
 * @property {string} [parcelId] - The parcel identifier
 * @property {string} [sheetId] - The sheet identifier
 */

/**
 * @typedef {object} BusinessResponse
 * @property {object} [data] - The response data object
 * @property {object} [data.business] - Business information
 * @property {object} [data.business.land] - Land information
 * @property {LandParcel[]}  [data.business.land.parcels] - parcels information
 * @property {string} [data.business.sbi] - Standard Business Identifier
 * @property {string} [data.business.organisationId] - Organisation identifier
 * @property {object} [data.business.customer] - Customer details
 * @property {string} [data.business.customer.firstName] - Customer's first name
 * @property {string} [data.business.customer.lastName] - Customer's last name
 * @property {string} [data.business.customer.role] - Customer's role
 */

/**
 * Creates request options for Consolidated View API calls
 * @param {AnyRequest} request
 * @param {object} params - Request parameters
 * @param {string} [params.method] - HTTP method
 * @param {string} params.query - GraphQL query string
 * @returns {Promise<object>} Request options object
 */
async function getConsolidatedViewRequestOptions(request, { method = 'POST', query }) {
  const { credentials: { token } = {} } = request.auth ?? {}

  const developerKey = config.get('consolidatedView.developerKey')
  // False only when pointing at grants-platform-dal-stub, which ignores auth;
  // skipping the token fetch lets a local grants-ui run with no Entra config.
  const authEnabled = config.get('consolidatedView.authEnabled')

  const isLocal = config.get('cdpEnvironment') === 'local'

  const headers = {
    'Content-Type': 'application/json',
    ...(isLocal && { 'Accept-Encoding': 'identity' }),
    'gateway-type': 'external',
    'x-forwarded-authorization': token,
    ...(authEnabled && { Authorization: `Bearer ${await getValidToken()}` }),
    ...(isLocal && developerKey && { 'x-api-key': developerKey })
  }

  return {
    method,
    headers,
    body: JSON.stringify({
      query
    })
  }
}

/**
 * Parses the response body while preserving non-JSON HTTP failures.
 * @param {Response} response
 * @param {unknown} sbi
 * @returns {Promise<{ parsed?: GraphQLResponse, responseText?: string }>}
 */
async function parseConsolidatedViewResponse(response, sbi) {
  let parsed
  let responseText

  if (response.ok) {
    try {
      parsed = await response.json()
    } catch (error) {
      throw new ConsolidatedViewError({
        message: 'Failed to fetch business data: invalid JSON response',
        status: statusCodes.badGateway,
        statusCode: response.status,
        sbi,
        source: 'makeConsolidatedViewRequest',
        reason: 'invalid_response'
      }).from(/** @type {Error} */ (error))
    }
  } else {
    responseText = await response.text()
    try {
      parsed = JSON.parse(responseText)
    } catch {
      // Non-JSON HTTP failures retain their status and response body below.
    }
  }

  return { parsed, responseText }
}

/**
 * Makes a request to the Consolidated View API
 * @param {AnyRequest} request
 * @param {string} query - GraphQL query
 * @param {object} [options] - Options
 * @param {string[]} [options.toleratedPaths] - GraphQL paths tolerated as partial failures
 * @param {(response: GraphQLResponse | undefined) => boolean} [options.hasUsablePartialData] - Required data for partial success
 * @param {{ maxAttempts: number, timeout: number }} [options.retryOptions]
 * @returns {Promise<GraphQLResponse>} API response JSON
 * @throws {ConsolidatedViewError} - If the API request fails
 */
async function makeConsolidatedViewRequest(
  request,
  query,
  { toleratedPaths, hasUsablePartialData = hasUsableData, retryOptions } = {}
) {
  const sbi = request.auth.credentials.sbi
  const CV_API_ENDPOINT = config.get('consolidatedView.apiEndpoint')

  const fetchOperation = async () => {
    const response = await fetch(CV_API_ENDPOINT, await getConsolidatedViewRequestOptions(request, { query }))
    const { parsed, responseText } = await parseConsolidatedViewResponse(response, sbi)

    // DAL query failures can arrive with either HTTP 200 or a legacy error status.
    // Inspect the GraphQL envelope before deciding whether the request succeeded.
    if (Array.isArray(parsed?.errors) && parsed.errors.length) {
      if (hasUsablePartialData(parsed) && hasOnlyToleratedFailures(parsed.errors, toleratedPaths)) {
        const failedPaths = parsed.errors.map((/** @type {GraphQLError} */ e) => e.path?.join('.')).join(', ')
        log(
          LogCodes.SYSTEM.CONSOLIDATED_VIEW_PARTIAL_SUCCESS,
          { sbi, failedPaths, statusCode: response.status },
          request
        )
        return parsed
      }

      throw new ConsolidatedViewError({
        message: `Failed to fetch business data: ${parsed.errors.map((/** @type {GraphQLError} */ e) => e.message || 'Unknown DAL error').join('; ')}`,
        status: statusCodes.badGateway,
        statusCode: response.status,
        responseBody: JSON.stringify({ errors: parsed.errors }),
        sbi,
        source: 'makeConsolidatedViewRequest',
        reason: 'graphql_errors',
        // DAL can report transient upstream failures inside a GraphQL envelope, including HTTP 200 responses.
        retryable:
          isServerError(response.status) || parsed.errors.some((error) => isServerError(error.extensions?.http?.status))
      })
    }

    if (!response.ok) {
      throw new ConsolidatedViewError({
        message: `Failed to fetch business data: ${response.status} ${response.statusText}`,
        status: response.status,
        statusCode: response.status,
        responseBody: responseText,
        sbi,
        source: 'makeConsolidatedViewRequest',
        reason: 'api_response_not_ok'
      })
    }

    if (!hasUsableData(parsed) || (parsed.errors !== undefined && !Array.isArray(parsed.errors))) {
      throw new ConsolidatedViewError({
        message: 'Failed to fetch business data: missing data or invalid GraphQL response',
        status: statusCodes.badGateway,
        statusCode: response.status,
        sbi,
        source: 'makeConsolidatedViewRequest',
        reason: 'invalid_response'
      })
    }

    return parsed
  }

  return retry(fetchOperation, {
    timeout: 30000,
    shouldRetry: isRetryableConsolidatedViewError,
    serviceName: 'ConsolidatedView.fetchBusinessData',
    ...retryOptions
  })
}

/**
 * Generic function to fetch data from Consolidated View
 * @param {AnyRequest} request
 * @param {object} params - Request parameters
 * @param {string} params.query - GraphQL query
 * @param {Function} params.formatResponse - Function to format the response
 * @param {string[]} [params.toleratedPaths] - GraphQL paths tolerated as partial failures
 * @param {(response: GraphQLResponse | undefined) => boolean} [params.hasUsablePartialData] - Required data for partial success
 * @param {{ maxAttempts: number, timeout: number }} [params.retryOptions]
 * @param {boolean} [params.refreshAccountBar]
 * @returns {Promise<any>} Formatted response data
 * @throws {ConsolidatedViewError} - If the API request fails
 */
async function fetchFromConsolidatedView(
  request,
  { query, formatResponse, toleratedPaths, hasUsablePartialData, retryOptions, refreshAccountBar }
) {
  const { credentials: { sbi } = {} } = request.auth ?? {}

  try {
    const responseJson = await makeConsolidatedViewRequest(request, query, {
      toleratedPaths,
      hasUsablePartialData,
      retryOptions
    })

    if (!responseJson.errors?.length) {
      log(LogCodes.SYSTEM.CONSOLIDATED_VIEW_SUCCESS, { sbi }, request)
    }

    const result = formatResponse(responseJson)
    if (refreshAccountBar) {
      await cacheAccountBarNames(request, responseJson.data, { errors: responseJson.errors })
    }
    return result
  } catch (error) {
    if (error instanceof ConsolidatedViewError) {
      throw error
    } else {
      throw new ConsolidatedViewError({
        message: /** @type {Error} */ (error).message,
        status: statusCodes.internalServerError,
        responseBody: /** @type {Error} */ (error).message,
        sbi,
        source: 'fetchFromConsolidatedView',
        reason: 'api_error'
      }).from(/** @type {Error} */ (error))
    }
  }
}

/**
 * @param {import('./account-bar-names.js').AccountBarNames | undefined} names
 * @returns {boolean}
 */
function hasCompleteAccountBarNames(names) {
  return names?.first !== undefined && names?.last !== undefined && names?.organisationName !== undefined
}

/**
 * Load the account bar names on the first signed-in page, then reuse the session's DAL data.
 * @param {import('@hapi/hapi').Request} request
 * @param {{ refresh?: boolean }} [options]
 * @returns {Promise<import('./account-bar-names.js').AccountBarDisplayNames | undefined>}
 */
export async function getAccountBarNames(request, { refresh = false } = {}) {
  const { crn, sbi, sessionId } = request.auth?.credentials ?? {}
  if (!request.auth?.isAuthenticated || !sbi || !crn || !sessionId) {
    return undefined
  }

  const cached = await readAccountBarNames(request)
  const isComplete = hasCompleteAccountBarNames(cached)
  if ((!refresh && isComplete) || !config.get('consolidatedView.apiEndpoint')) {
    return formatAccountBarNames(cached)
  }

  const query = `
    query Business {
      customer(crn: "${escapeGraphQLString(crn)}") {
        info { name { first last } }
      }
      business(sbi: "${escapeGraphQLString(sbi)}") {
        info { name }
      }
    }`

  try {
    const response = await fetchFromConsolidatedView(request, {
      query,
      formatResponse: (/** @type {GraphQLResponse} */ result) => result,
      retryOptions: { maxAttempts: 1, timeout: 5000 }
    })
    const names = await cacheAccountBarNames(request, response.data, {
      fillMissingOnly: !refresh,
      errors: response.errors
    })
    return formatAccountBarNames(names ?? cached)
  } catch (error) {
    logHandledError(error, request, {
      fallbackCode: LogCodes.SYSTEM.EXTERNAL_API_ERROR,
      fallbackDetails: { endpoint: 'ConsolidatedView account bar names' }
    })
    return formatAccountBarNames(cached)
  }
}

/**
 * Fetches permission groups for a customer/business relationship from DAL.
 *
 * @param {AnyFormRequest} request
 * @returns {Promise<{ role?: string, permissionGroups: Array<{ id: string, level: string, functions: string[] }> }>}
 */
export const fetchBusinessPermissions = async (request) => {
  const { credentials: { sbi, crn } = {} } = request.auth ?? {}
  const query = `
    query GetBusinessPermissions {
      customer(crn: "${escapeGraphQLString(crn)}") {
        business(sbi: "${escapeGraphQLString(sbi)}") {
          role
          permissionGroups {
            id
            level
            functions
          }
        }
      }
    }
  `
  const formatResponse = (/** @type {GraphQLResponse} */ r) => {
    const business = r.data?.customer?.business
    return {
      role: !r.errors?.length && typeof business?.role === 'string' ? business.role : undefined,
      permissionGroups: business?.permissionGroups || []
    }
  }
  return fetchFromConsolidatedView(request, {
    query,
    formatResponse,
    toleratedPaths: ['role'],
    hasUsablePartialData: (response) => Array.isArray(response?.data?.customer?.business?.permissionGroups)
  })
}

/**
 * Fetches business parcels data from Consolidated View
 * @param {AnyFormRequest} request
 * @returns {Promise<any[]>} - Promise that resolves to the parcels array
 * @throws {ConsolidatedViewError} - If the API request fails
 * @throws {Error} - For other unexpected errors
 */
export async function fetchParcelsFromDal(request) {
  const { credentials: { sbi } = {} } = request.auth ?? {}
  const query = `
    query Business {
      business(sbi: "${escapeGraphQLString(sbi)}") {
        land {
          parcels(date: "${escapeGraphQLString(new Date().toISOString())}") {
            parcelId
            sheetId
          }
        }
      }
    }`

  const formatResponse = (/** @type {GraphQLResponse} */ r) => r.data?.business?.land?.parcels || []
  return fetchFromConsolidatedView(request, { query, formatResponse })
}

/**
 * @param {unknown} sbi
 * @param {AddressLike} address
 * @returns {{
 *   city: string | null | undefined,
 *   postalCode: string | null | undefined,
 *   line1: string | null | undefined,
 *   line2: string | null | undefined,
 *   line3: string | null | undefined,
 *   line4: string | null | undefined
 * }}
 */
function formatAddress(sbi, address) {
  const commonFields = {
    city: address.city,
    postalCode: address.postalCode
  }

  log(LogCodes.SYSTEM.CONSOLIDATED_VIEW_ADDRESS_FORMAT, {
    sbi,
    uprn: address.uprn
  })

  if (address.uprn) {
    const { flatName, buildingName, buildingNumberRange, street, dependentLocality, doubleDependentLocality } = address
    const buildingParts = [flatName, buildingName, buildingNumberRange, street].filter(Boolean)
    const buildingLine = buildingParts.length > 0 ? buildingParts.join(' ') : null

    const [line1, line2, line3, line4] = [
      address.pafOrganisationName,
      buildingLine,
      dependentLocality,
      doubleDependentLocality
    ].filter(Boolean)

    return {
      ...commonFields,
      line1,
      line2,
      line3,
      line4
    }
  }

  return {
    ...commonFields,
    line1: address.line1,
    line2: address.line2,
    line3: address.line3,
    line4: address.line4
  }
}

/**
 * Fetches business and customer information from Consolidated View
 * @param {AnyFormRequest} request
 * @returns {Promise<object>} - Promise that resolves to business and customer info
 * @throws {ConsolidatedViewError} - If the API request fails
 * @throws {Error} - For other unexpected errors
 */
export async function fetchBusinessAndCustomerInformation(request) {
  const { credentials: { sbi, crn } = {} } = request.auth ?? {}
  const query = `
    query Business {
      customer(crn: "${escapeGraphQLString(crn)}") {
        info {
          name {
            title
            first
            middle
            last
          }
        }
      }
      business(sbi: "${escapeGraphQLString(sbi)}") {
        info {
          reference
          email {
            address
          }
          phone {
            mobile
            landline
          }
          name
          address {
            line1
            line2
            line3
            line4
            line5
            street
            city
            postalCode
            uprn
            county
            buildingName
            buildingNumberRange
            dependentLocality
            doubleDependentLocality
            flatName
            pafOrganisationName
          }
        }
      }
    }`

  const formatResponse = (/** @type {GraphQLResponse} */ r) => {
    const { business, customer } = r.data ?? {}
    const businessInfo = business?.info
    const customerInfo = customer?.info
    const formattedResponse = { business: {}, customer: customerInfo }

    if (businessInfo) {
      formattedResponse.business = {
        name: businessInfo.name,
        reference: businessInfo.reference,
        address: formatAddress(sbi, businessInfo.address),
        landlinePhoneNumber: businessInfo.phone?.landline || undefined,
        mobilePhoneNumber: businessInfo.phone?.mobile || undefined,
        email: businessInfo.email?.address || undefined
      }
    }

    return formattedResponse
  }

  return fetchFromConsolidatedView(request, { query, formatResponse, refreshAccountBar: true })
}

/**
 * Executes a config-driven GraphQL query and returns the response with address fields formatted.
 * @param {AnyFormRequest} request
 * @param {string} query - GraphQL query string
 * @param {object} [options] - Options
 * @param {string[]} [options.toleratedPaths] - GraphQL paths tolerated as partial failures
 * @returns {Promise<object>} API response with formatted address fields
 * @throws {ConsolidatedViewError} - If the API request fails
 */
export async function executeConfigDrivenQuery(request, query, { toleratedPaths } = {}) {
  const { credentials: { sbi } = {} } = request.auth ?? {}
  return fetchFromConsolidatedView(request, {
    query,
    formatResponse: (/** @type {GraphQLResponse} */ r) => {
      const businessInfo = r.data?.business?.info
      if (!businessInfo?.address) {
        return r
      }

      const formattedBusinessInfo = { ...businessInfo, address: formatAddress(sbi, businessInfo.address) }
      return { ...r, data: { ...r.data, business: { ...r.data?.business, info: formattedBusinessInfo } } }
    },
    toleratedPaths
  })
}

/**
 * Fetches business and county parish holdings from Consolidated View
 * @param {AnyFormRequest} request
 * @param {object} [options] - Options
 * @param {string[]} [options.toleratedPaths] - GraphQL paths tolerated as partial failures
 * @returns {Promise<object>} Business and CPH data
 * @throws {ConsolidatedViewError} - If the API request fails
 */
export async function fetchBusinessAndCPH(request, { toleratedPaths } = {}) {
  const { credentials: { sbi, crn } = {} } = request.auth ?? {}

  const query = `
    query Business {
      customer(crn: "${escapeGraphQLString(crn)}") {
        info {
          name {
            title
            first
            middle
            last
          }
        }
      }
      business(sbi: "${escapeGraphQLString(sbi)}") {
        info {
          reference
          email {
            address
          }
          phone {
            mobile
            landline
          }
          name
          address {
            line1
            line2
            line3
            line4
            line5
            street
            city
            postalCode
          }
          vat
          type {
            code
            type
          }
        }
        countyParishHoldings {
            cphNumber
        }
      }
    }`

  const formatResponse = (/** @type {GraphQLResponse} */ r) => ({
    business: r.data?.business?.info,
    countyParishHoldings: r.data?.business?.countyParishHoldings?.[0]?.cphNumber,
    customer: r.data?.customer?.info
  })

  return fetchFromConsolidatedView(request, { query, formatResponse, toleratedPaths, refreshAccountBar: true })
}

/**
 * @import { AnyFormRequest, AnyRequest } from '@defra/forms-engine-plugin/engine/types.js'
 */

/**
 * @typedef {object} GraphQLError
 * @property {string} [message]
 * @property {string[]} [path]
 * @property {{ http?: { status?: number } }} [extensions]
 */

/**
 * @typedef {{ data?: Record<string, any>, errors?: GraphQLError[] } & Record<string, any>} GraphQLResponse
 */

/**
 * @typedef {{
 *   uprn?: string | number | null,
 *   line1?: string | null,
 *   line2?: string | null,
 *   line3?: string | null,
 *   line4?: string | null,
 *   street?: string | null,
 *   city?: string | null,
 *   postalCode?: string | null,
 *   flatName?: string | null,
 *   buildingName?: string | null,
 *   buildingNumberRange?: string | null,
 *   dependentLocality?: string | null,
 *   doubleDependentLocality?: string | null,
 *   pafOrganisationName?: string | null
 * }} AddressLike
 */
