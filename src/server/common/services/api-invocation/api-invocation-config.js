import Joi from 'joi'
import { isSafeStatePath } from '~/src/server/common/helpers/state/with-derived-state.js'
import { DANGEROUS_KEYS } from '~/src/server/common/utils/objects.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'

/**
 * @typedef {object} ApiInvocationService
 * @property {string} [cdpService] - CDP service name, resolved to its CDP URL.
 * @property {string} [baseUrlEnv] - Environment variable holding a base URL (scheme, host, optional port).
 */

/**
 * @typedef {object} ApiInvocationAuth
 * @property {'aws-sts' | 'api-key' | 'none'} strategy
 * @property {string} [audience] - aws-sts only.
 * @property {string} [clientIdEnv] - api-key only.
 * @property {string} [clientSecretEnv] - api-key only.
 */

/**
 * @typedef {object} ApiInvocationConfig
 * @property {'GET' | 'POST'} method
 * @property {ApiInvocationService} service
 * @property {string} path
 * @property {ApiInvocationAuth} auth
 * @property {Record<string, string>} [query] - Request parameter -> state path.
 * @property {Record<string, string>} [body] - POST only: JSON field -> state path.
 * @property {Record<string, string>} response - State key -> response field path.
 */

const CDP_SERVICE_PATTERN = /^[a-z0-9][a-z0-9-]*$/
const BASE_URL_ENV_PATTERN = /^[A-Z0-9_]+_(SERVICE|API)_URL$/
const CREDENTIALS_ENV_PATTERN = /^API_CREDENTIALS_[A-Z0-9_]+$/

const PATH_CHECK_BASE = 'https://path-check.invalid'

const INVALID = 'any.invalid'

const statePathSchema = Joi.string().custom((path, helpers) => (isSafeStatePath(path) ? path : helpers.error(INVALID)))

/**
 * Whether resolvePath can read a response field path: dot-separated keys, each
 * optionally followed by numeric indices, such as `data.items[0].value`.
 * resolvePath ignores keys starting with '-', so those are rejected too.
 * @param {string} path
 * @returns {boolean}
 */
function isResponseFieldPath(path) {
  return path.split('.').every((segment) => {
    const [key, ...indices] = segment.split('[')
    const isSafeKey = key !== '' && !key.includes(']') && !key.startsWith('-') && !DANGEROUS_KEYS.has(key)
    return isSafeKey && indices.every((index) => /^\d+\]$/.test(index))
  })
}
const responsePathSchema = Joi.string().custom((path, helpers) =>
  isResponseFieldPath(path) ? path : helpers.error(INVALID)
)

const mappingKeySchema = Joi.string().invalid(...DANGEROUS_KEYS)
const mappingSchema = Joi.object().pattern(mappingKeySchema, statePathSchema).min(1)
const credentialEnvSchema = Joi.string().pattern(CREDENTIALS_ENV_PATTERN)

const requestPathSchema = Joi.string()
  .pattern(/^\/[^#]*$/)
  .custom((path, helpers) =>
    new URL(path, PATH_CHECK_BASE).origin === PATH_CHECK_BASE ? path : helpers.error(INVALID)
  )

const apiInvocationSchema = Joi.object({
  method: Joi.string().valid('GET', 'POST').required(),
  service: Joi.object({
    cdpService: Joi.string().pattern(CDP_SERVICE_PATTERN),
    baseUrlEnv: Joi.string().pattern(BASE_URL_ENV_PATTERN)
  })
    .or('cdpService', 'baseUrlEnv')
    .required(),
  path: requestPathSchema.required(),
  auth: Joi.object({
    strategy: Joi.string().valid('aws-sts', 'api-key', 'none').required(),
    audience: Joi.when('strategy', {
      is: 'aws-sts',
      then: Joi.string().pattern(CDP_SERVICE_PATTERN).required(),
      otherwise: Joi.forbidden()
    }),
    clientIdEnv: Joi.when('strategy', {
      is: 'api-key',
      then: credentialEnvSchema.required(),
      otherwise: Joi.forbidden()
    }),
    clientSecretEnv: Joi.when('strategy', {
      is: 'api-key',
      then: credentialEnvSchema.required(),
      otherwise: Joi.forbidden()
    })
  }).required(),
  query: mappingSchema,
  body: Joi.when('method', { is: 'POST', then: mappingSchema, otherwise: Joi.forbidden() }),
  response: Joi.object().pattern(mappingKeySchema, responsePathSchema).min(1).required()
}).required()

/**
 * Validates a page's apiInvocation config against its derived-state contract.
 * Throws at controller construction (form load), never at request time.
 * @param {unknown} config - The page's `config.apiInvocation` block.
 * @param {{ stateKeys: readonly string[], calculationInputs?: readonly string[] }} derivedState - The validated derived-state options.
 * @param {string} [pagePath] - Page path, for the error message.
 * @returns {Readonly<ApiInvocationConfig>}
 * @throws {SystemError}
 */
export function validateApiInvocationConfig(config, derivedState, pagePath = 'unknown page') {
  const { error, value } = apiInvocationSchema.validate(config, { abortEarly: false })
  if (error) {
    throw configError(pagePath, error.details.map((detail) => detail.message).join('; '))
  }

  /** @type {ApiInvocationConfig} */
  const apiInvocation = value

  if (apiInvocation.auth.strategy === 'aws-sts' && !apiInvocation.service.cdpService) {
    throw configError(pagePath, 'aws-sts authentication requires service.cdpService')
  }

  const responseKeys = Object.keys(apiInvocation.response)
  const { stateKeys } = derivedState
  if (
    responseKeys.length !== stateKeys.length ||
    stateKeys.some((key) => !Object.hasOwn(apiInvocation.response, key))
  ) {
    throw configError(pagePath, 'response keys must exactly equal derivedState.stateKeys')
  }

  const mappedPaths = mappedStatePaths(apiInvocation)
  if (!derivedState.calculationInputs && !mappedPaths.length) {
    throw configError(pagePath, 'derivedState.calculationInputs is required when no query or body is mapped')
  }
  if (derivedState.calculationInputs) {
    const inputs = new Set(derivedState.calculationInputs)
    const unlisted = mappedPaths.filter((path) => !inputs.has(path))
    if (unlisted.length) {
      throw configError(pagePath, `derivedState.calculationInputs must include ${unlisted.join(', ')}`)
    }
  }

  return deepFreeze(structuredClone(apiInvocation))
}

/**
 * The state paths a configured API call reads, in mapping order.
 * @param {Readonly<ApiInvocationConfig>} apiInvocation
 * @returns {string[]}
 */
export function mappedStatePaths(apiInvocation) {
  const paths = [...Object.values(apiInvocation.query ?? {}), ...Object.values(apiInvocation.body ?? {})]
  return [...new Set(paths)]
}

/**
 * @template T
 * @param {T} value
 * @returns {Readonly<T>}
 */
function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze)
    Object.freeze(value)
  }
  return value
}

/**
 * @param {string} pagePath
 * @param {string} detail
 */
function configError(pagePath, detail) {
  return new SystemError({
    message: `Invalid apiInvocation config for ${pagePath}: ${detail}`,
    source: 'validateApiInvocationConfig',
    reason: 'api_invocation_config_invalid',
    status: 500
  })
}
