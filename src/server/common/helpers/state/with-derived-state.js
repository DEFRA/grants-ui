import { isDeepStrictEqual } from 'node:util'
import Joi from 'joi'
import { mergeAdditionalAnswers } from './additional-answers-helper.js'
import { BaseError } from '~/src/server/common/utils/errors/BaseError.js'
import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { DANGEROUS_KEYS } from '~/src/server/common/utils/objects.js'

/**
 * @typedef {object} DerivedStateOptions
 * @property {string[]} stateKeys - Exclusive top-level keys owned in state.additionalAnswers.
 * @property {boolean} requiresAcknowledgement - Visit the result page when stale; false permits an automatic refresh.
 * @property {string[]} [calculationInputs] - State paths whose values determine calculation freshness.
 */

// A state key is a single top-level key; a calculation input is a dot-path of such keys.
const stateKeySchema = Joi.string()
  .invalid(...DANGEROUS_KEYS)
  .pattern(/^[^.]+$/)
const inputPathSchema = Joi.string().custom((path, helpers) =>
  isSafeStatePath(path) ? path : helpers.error('any.invalid')
)

/**
 * Whether a state path is a plain dot-path of safe keys. Bracket syntax is rejected
 * because readStatePath walks keys literally and never resolves array indices.
 * @param {string} path
 * @returns {boolean}
 */
export function isSafeStatePath(path) {
  return path.split('.').every((key) => key && !/[[\]]/.test(key) && !DANGEROUS_KEYS.has(key))
}

/**
 * Reads a dot-path from state using own properties only. This is the walk the
 * freshness snapshot uses, so anything sent from state must be read with it too.
 * @param {any} state
 * @param {string} path
 * @returns {any}
 */
export function readStatePath(state, path) {
  return path.split('.').reduce((current, key) => {
    return current != null && Object.hasOwn(current, key) ? current[key] : undefined
  }, state)
}

const optionsSchema = Joi.object({
  stateKeys: Joi.array().items(stateKeySchema).min(1).unique().required(),
  requiresAcknowledgement: Joi.boolean().strict().required(),
  calculationInputs: Joi.array().items(inputPathSchema).min(1).unique()
})
  .unknown(true)
  .required()

/**
 * Adds derived-answer freshness and persistence without changing navigation or task counting.
 * The controller implements getCalculatedAnswers(request, state), returning all owned keys
 * using local calculations by default. With calculationInputs configured, freshness
 * compares saved inputs locally and calculation (including API calls) happens only on refresh.
 * A controller may expose a JSON-safe `calculationConfig` (for example its API call config);
 * it is saved with the input snapshot, so changing it also makes saved results stale.
 * Invoke the asynchronous methods in handlers, never in getRelevantPath.
 * See docs/DERIVED-STATE-PAGES.md for the complete contract and acknowledgement semantics.
 * @template {new (...args: any[]) => any} T
 * @param {T} Base
 * @param {DerivedStateOptions} [options]
 */
export function withDerivedState(Base, options) {
  return class DerivedStateMixin extends Base {
    /**
     * Derived-state behaviour belongs to the page's form-definition `config`
     * block. Static options remain supported for reusable controllers whose
     * behaviour is intentionally fixed.
     * @param {any[]} args
     */
    constructor(...args) {
      super(...args)
      const [model, pageDef] = args
      const configured = model?.def?.metadata?.pageConfig?.[pageDef?.path]?.derivedState
      // A reusable controller with static options owns its contract. Omitting
      // them opts a controller into the individual page definition instead.
      const derivedState = validateOptions(options ?? configured)
      this.derivedState = Object.freeze(derivedState)
    }

    /** @param {FormContext} context */
    isDerivedStateApplicable(context) {
      return !context.isForceAccess && context.relevantPages.some((page) => page.path === this.path)
    }

    /**
     * @param {AnyFormRequest} request
     * @param {FormContext} context
     * @returns {Promise<boolean>}
     */
    async isStateStale(request, context) {
      if (!this.isDerivedStateApplicable(context)) {
        return false
      }
      try {
        const state = /** @type {Record<string, any>} */ (context.state)
        const saved = state.additionalAnswers ?? {}
        if (this.derivedState.stateKeys.some((key) => !Object.hasOwn(saved, key) || saved[key] === undefined)) {
          return true
        }
        if (this.derivedState.calculationInputs) {
          return !isDeepStrictEqual(
            state.derivedStateSnapshots?.[this.path],
            inputSnapshot(state, this.derivedState, this.calculationConfig)
          )
        }
        const calculated = await this.#calculate(request, state)
        return this.derivedState.stateKeys.some((key) => !isDeepStrictEqual(saved[key], calculated[key]))
      } catch (error) {
        throw operationError('check', error)
      }
    }

    /**
     * Returns persisted state without mutating the supplied context. Writes only
     * the owned answers.
     * @param {AnyFormRequest} request
     * @param {FormContext} context
     * @returns {Promise<FormContext['state']>}
     */
    async refreshState(request, context) {
      if (!this.isDerivedStateApplicable(context)) {
        return context.state
      }
      try {
        const state = /** @type {Record<string, any>} */ (context.state)
        const tracksInputs = Boolean(this.derivedState.calculationInputs)
        if (tracksInputs && !(await this.isStateStale(request, context))) {
          return context.state
        }
        // Capture the state used by the calculation before any asynchronous work.
        const calculationState = tracksInputs ? structuredClone(state) : state
        const snapshot = tracksInputs
          ? inputSnapshot(calculationState, this.derivedState, this.calculationConfig)
          : undefined
        const answers = await this.#calculate(request, calculationState)
        const updated = mergeAdditionalAnswers(context.state, answers)
        if (tracksInputs) {
          Object.assign(updated, {
            derivedStateSnapshots: {
              ...state.derivedStateSnapshots,
              [this.path]: snapshot
            }
          })
        }
        return await this.setState(request, updated)
      } catch (error) {
        throw operationError('refresh', error)
      }
    }

    async #calculate(request, state) {
      const answers = await this.getCalculatedAnswers(request, state)
      return validateCalculatedAnswers(answers, this.derivedState.stateKeys)
    }
  }
}

/**
 * @param {any} state
 * @param {{ stateKeys: readonly string[], calculationInputs?: readonly string[] }} derivedState
 * @param {unknown} [calculationConfig] - JSON-safe config the calculation depends on; a change makes saved results stale.
 */
function inputSnapshot(state, derivedState, calculationConfig) {
  return {
    stateKeys: derivedState.stateKeys,
    ...(calculationConfig === undefined ? {} : { calculationConfig: structuredClone(calculationConfig) }),
    inputs: derivedState.calculationInputs?.map((path) => {
      const value = readStatePath(state, path)
      // Empty and singleton arrays distinguish absent values from null after JSON persistence.
      return [path, value === undefined ? [] : [structuredClone(value)]]
    })
  }
}

function validateCalculatedAnswers(answers, stateKeys) {
  if (
    !answers ||
    Object.keys(answers).length !== stateKeys.length ||
    stateKeys.some((key) => !Object.hasOwn(answers, key) || answers[key] === undefined)
  ) {
    throw contractError('Calculation must return exactly its owned state keys')
  }
  return answers
}

/** @param {DerivedStateOptions | undefined} options */
function validateOptions(options) {
  const { error, value } = optionsSchema.validate(options)
  if (error) {
    const [key] = error.details[0].path
    throw contractError(
      key === 'calculationInputs' ? 'Invalid derived-state calculationInputs' : 'Invalid derived-state options'
    )
  }
  return {
    stateKeys: Object.freeze([...value.stateKeys]),
    requiresAcknowledgement: value.requiresAcknowledgement,
    ...(value.calculationInputs ? { calculationInputs: Object.freeze([...value.calculationInputs]) } : {})
  }
}

function contractError(message) {
  return new SystemError({ message, source: 'withDerivedState', reason: 'derived_state_contract_invalid', status: 500 })
}

function operationError(operation, error) {
  if (error instanceof BaseError) {
    return error
  }
  return new SystemError({
    message: `Failed to ${operation} derived answers`,
    source: `withDerivedState.${operation}`,
    reason: 'derived_state_failure',
    status: 500
  }).from(error)
}

/**
 * @import { AnyFormRequest, FormContext } from '@defra/forms-engine-plugin/types'
 */
