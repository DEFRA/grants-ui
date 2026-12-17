import Joi from 'joi'
import { isSafeStatePath, readStatePath } from '~/src/server/common/helpers/state/with-derived-state.js'
import { findPageByPath } from '~/src/server/common/helpers/additional-answers.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'

/**
 * @typedef {object} ConditionalRedirect
 * @property {string} stateValue - Dot path into form state, e.g. `additionalAnswers.eligibilityStatus`
 * @property {unknown} [equals] - Matches when the value is strictly equal
 * @property {unknown} [notEquals] - Matches when the value differs, including when it is missing
 * @property {unknown[]} [in] - Matches when the value is one of these
 * @property {string} redirectTo - Path of a page in this form definition
 */

const ruleSchema = Joi.object({
  stateValue: Joi.string()
    .custom((path, helpers) => (isSafeStatePath(path) ? path : helpers.error('any.invalid')))
    .required(),
  equals: Joi.any(),
  notEquals: Joi.any(),
  in: Joi.array().min(1),
  redirectTo: Joi.string().pattern(/^\//).required()
}).xor('equals', 'notEquals', 'in')

const rulesSchema = Joi.array().items(ruleSchema).default([])

/**
 * @param {ConditionalRedirect} rule
 * @param {Record<string, unknown>} state
 */
function ruleMatches(rule, state) {
  const value = readStatePath(state, rule.stateValue)
  if ('equals' in rule) {
    return value === rule.equals
  }
  if ('notEquals' in rule) {
    return value !== rule.notEquals
  }
  return /** @type {unknown[]} */ (rule.in).includes(value)
}

/**
 * Validates `config.conditionalRedirects` at form load, so a bad rule fails then, never at request time.
 * @param {unknown} configured
 * @param {any} model
 * @param {string} pagePath
 * @returns {readonly ConditionalRedirect[]}
 */
export function validateConditionalRedirects(configured, model, pagePath) {
  const { error, value } = rulesSchema.validate(configured, { abortEarly: false })
  const unknownTargets = (value ?? [])
    .filter((/** @type {ConditionalRedirect} */ rule) => !findPageByPath(model?.def?.pages, rule.redirectTo))
    .map((/** @type {ConditionalRedirect} */ rule) => `redirectTo ${rule.redirectTo} is not a page in this form`)
  const problems = [...(error?.details.map((detail) => detail.message) ?? []), ...unknownTargets]
  if (problems.length) {
    throw new SystemError({
      message: `Invalid conditionalRedirects config for ${pagePath}: ${problems.join('; ')}`,
      source: 'withConditionalRedirects',
      reason: 'conditional_redirects_config_invalid',
      status: 500
    })
  }
  return Object.freeze(value)
}

/**
 * Adds state-driven redirects, configured on the page as `config.conditionalRedirects`.
 * The first matching rule replaces the page's next path, both for navigation and for the
 * engine's page walk, so the target page is reachable. Without rules, navigation is unchanged.
 * Callers that change state in a handler (for example by calling an API) can also check
 * `getConditionalRedirectPath` before rendering.
 * @template {new (...args: any[]) => any} TBase
 * @param {TBase} Base
 */
export function withConditionalRedirects(Base) {
  return class ConditionalRedirectsMixin extends Base {
    /** @param {any[]} args */
    constructor(...args) {
      super(...args)
      const [model, pageDef] = args
      this.conditionalRedirects = validateConditionalRedirects(
        model?.def?.metadata?.pageConfig?.[pageDef?.path]?.conditionalRedirects,
        model,
        pageDef?.path
      )
    }

    /**
     * @param {Record<string, unknown>} state
     * @returns {string | undefined} The first matching rule's page path
     */
    getConditionalRedirectPath(state) {
      return this.conditionalRedirects.find((/** @type {ConditionalRedirect} */ rule) => ruleMatches(rule, state))
        ?.redirectTo
    }

    /** @param {FormContext} context */
    getNextPath(context) {
      return this.getConditionalRedirectPath(context.state) ?? super.getNextPath(context)
    }
  }
}

/**
 * @import { FormContext } from '@defra/forms-engine-plugin/types'
 */
