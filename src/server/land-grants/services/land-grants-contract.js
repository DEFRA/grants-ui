import { paths } from '@defra/land-grants-contract-schemas'
import { config } from '~/src/config/config.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { BaseError } from '~/src/server/common/utils/errors/BaseError.js'
import { statusCodes } from '~/src/server/common/constants/status-codes.js'

/**
 * Validates Land Grants API traffic against the contract schemas published by the
 * Land Grants API team (`@defra/land-grants-contract-schemas`).
 *
 * Requests are validated strictly, as the Land Grants API rejects unknown keys.
 * Responses are validated leniently: extra fields are allowed so the API can add
 * fields without breaking Grants UI.
 */

const MAX_REPORTED_ERRORS = 10

export const CONTRACT_VALIDATION_MODES = Object.freeze({
  OFF: 'off',
  LOG: 'log',
  STRICT: 'strict'
})

/** @type {import('joi').ValidationOptions} */
const REQUEST_OPTIONS = { abortEarly: false }

/** @type {import('joi').ValidationOptions} */
const RESPONSE_OPTIONS = { abortEarly: false, allowUnknown: true, convert: false }

/**
 * Published path templates (e.g. `/api/v1/parcel-tiles/{z}/{x}/{y}`) split into
 * segments. Literal paths are tried before templated ones.
 */
const pathTemplates = Object.keys(paths)
  .map((template) => ({
    template,
    isTemplated: template.includes('{'),
    segments: template.split('/')
  }))
  .sort((a, b) => Number(a.isTemplated) - Number(b.isTemplated))

/**
 * @param {string} templateSegment
 * @returns {boolean} Whether the segment is a path parameter, e.g. `{z}`
 */
function isParameterSegment(templateSegment) {
  return templateSegment.startsWith('{') && templateSegment.endsWith('}')
}

/**
 * Matches request path segments against template segments, where a `{name}`
 * segment captures any non-empty value.
 * @param {string[]} templateSegments
 * @param {string[]} pathSegments
 * @returns {Record<string, string> | null} Captured path parameters, or null if no match
 */
function matchSegments(templateSegments, pathSegments) {
  if (templateSegments.length !== pathSegments.length) {
    return null
  }
  /** @type {Record<string, string>} */
  const params = {}
  for (const [index, templateSegment] of templateSegments.entries()) {
    const pathSegment = pathSegments[index]
    const isParameter = isParameterSegment(templateSegment)
    const matches = isParameter ? pathSegment !== '' : templateSegment === pathSegment
    if (!matches) {
      return null
    }
    if (isParameter) {
      params[templateSegment.slice(1, -1)] = pathSegment
    }
  }
  return params
}

export class LandGrantsContractError extends BaseError {
  logCode = LogCodes.LAND_GRANTS.CONTRACT_MISMATCH
}

/**
 * @param {string} endpoint - Request path, e.g. `/api/v2/parcels`
 * @param {string} [method]
 * @returns {{ template: string, operation: ContractOperation, params: Record<string, string> } | null}
 */
export function findContractOperation(endpoint, method = 'post') {
  const pathSegments = endpoint.split('?')[0].split('/')
  for (const { template, segments } of pathTemplates) {
    const params = matchSegments(segments, pathSegments)
    const operation = params && /** @type {Record<string, ContractOperation>} */ (paths[template])[method]
    if (operation) {
      return { template, operation, params }
    }
  }
  return null
}

/**
 * @param {import('joi').Schema | undefined} schema
 * @param {unknown} value
 * @param {import('joi').ValidationOptions} options
 * @returns {string[]}
 */
function validateAgainst(schema, value, options) {
  if (!schema) {
    return []
  }
  const { error } = schema.validate(value, options)
  return error ? error.details.map((detail) => detail.message) : []
}

/**
 * Validates a request's path parameters and payload against the published contract.
 * An endpoint that is not in the published contract is reported as a mismatch.
 * @param {string} endpoint
 * @param {unknown} payload
 * @param {string} [method]
 * @returns {ContractValidationResult}
 */
export function validateLandGrantsRequest(endpoint, payload, method = 'post') {
  const found = findContractOperation(endpoint, method)
  if (!found) {
    return { template: null, errors: [`No published contract for ${method.toUpperCase()} ${endpoint}`] }
  }
  return {
    template: found.template,
    errors: [
      ...validateAgainst(found.operation.params, found.params, REQUEST_OPTIONS),
      ...validateAgainst(found.operation.payload, payload, REQUEST_OPTIONS)
    ]
  }
}

/**
 * Validates a response body against the published contract for its status code.
 * Responses with no published schema for their status (e.g. binary vector tiles)
 * are not checked.
 * @param {string} endpoint
 * @param {number} status
 * @param {unknown} body
 * @param {string} [method]
 * @returns {ContractValidationResult}
 */
export function validateLandGrantsResponse(endpoint, status, body, method = 'post') {
  const found = findContractOperation(endpoint, method)
  if (!found) {
    return { template: null, errors: [`No published contract for ${method.toUpperCase()} ${endpoint}`] }
  }
  return {
    template: found.template,
    errors: validateAgainst(found.operation.responses?.[String(status)], body, RESPONSE_OPTIONS)
  }
}

/**
 * @returns {string}
 */
function getMode() {
  return config.get('landGrants.contractValidation') ?? CONTRACT_VALIDATION_MODES.LOG
}

/**
 * Reports a contract mismatch according to `landGrants.contractValidation`:
 * `log` logs at error level and carries on, `strict` throws, `off` does nothing.
 * @param {'request' | 'response'} direction
 * @param {string} endpoint
 * @param {ContractValidationResult} result
 * @param {number} [status]
 */
function reportMismatch(direction, endpoint, { template, errors }, status) {
  if (errors.length === 0) {
    return
  }

  const details = {
    direction,
    endpoint,
    template,
    upstreamStatus: status,
    errorCount: errors.length,
    errors: errors.slice(0, MAX_REPORTED_ERRORS)
  }

  if (getMode() === CONTRACT_VALIDATION_MODES.STRICT) {
    throw new LandGrantsContractError({
      message: `Land Grants API ${direction} does not match the published contract`,
      source: 'land-grants-contract',
      reason: `${direction}-contract-mismatch`,
      status: statusCodes.internalServerError,
      ...details
    })
  }

  log(LogCodes.LAND_GRANTS.CONTRACT_MISMATCH, details)
}

/**
 * Checks an outgoing request against the published contract.
 * @param {string} endpoint
 * @param {unknown} payload
 * @throws {LandGrantsContractError} In strict mode, when the request does not match
 */
export function checkLandGrantsRequest(endpoint, payload) {
  if (getMode() === CONTRACT_VALIDATION_MODES.OFF) {
    return
  }
  reportMismatch('request', endpoint, validateLandGrantsRequest(endpoint, payload))
}

/**
 * Checks a parsed response against the published contract.
 * @param {string} endpoint
 * @param {number} status
 * @param {unknown} body
 * @throws {LandGrantsContractError} In strict mode, when the response does not match
 */
export function checkLandGrantsResponse(endpoint, status, body) {
  if (getMode() === CONTRACT_VALIDATION_MODES.OFF) {
    return
  }
  reportMismatch('response', endpoint, validateLandGrantsResponse(endpoint, status, body), status)
}

/**
 * @typedef {object} ContractOperation
 * @property {import('joi').Schema} [payload]
 * @property {import('joi').Schema} [params]
 * @property {import('joi').Schema} [query]
 * @property {Record<string, import('joi').Schema>} [responses]
 */

/**
 * @typedef {object} ContractValidationResult
 * @property {string | null} template - The matched published path template
 * @property {string[]} errors - Schema violations; empty when valid
 */
