import { SystemError } from '~/src/server/common/utils/errors/SystemError.js'
import { ApplicationStatus } from '../constants/application-status.js'
import { DEFAULT_PHASE } from '../helpers/phases/phase-application.js'

/** Phase codes travel in backend paths and model ids, so they are single, plain path segments. */
const PHASE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

/** Path segments that would reach an object's prototype instead of its own properties. */
const UNSAFE_PATH_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor'])

/** State keys the journey owns, which a phase initialisation mapping must not write as answers. */
const RESERVED_ANSWER_KEYS = new Set(['$$__referenceNumber', 'applicationStatus', 'additionalAnswers'])

/**
 * Checks a definition's phase configuration, so a misconfigured grant fails when its definition loads rather than
 * part-way through a journey:
 *
 * - a post-submission rule with `toPhase` belongs to the default phase of a grant allowing multiple applications.
 *   It applies to a `SUBMITTED` application, has no `toPath` and changes no status: it only sends the business on
 *   to start (or continue) the phase.
 * - `phaseInitialisation` belongs to a non-default phase, and each of its mappings copies one answer or additional
 *   answer of a named phase into one answer or additional answer of the new phase's state.
 *
 * @param {FormDefinition} definition - The DXT form definition
 * @param {string | null | undefined} phaseCode - The code of the phase the definition serves; absent for the default phase
 * @throws {SystemError} When the configuration is invalid
 */
export function validatePhaseConfig(definition, phaseCode) {
  const metadata = /** @type {Record<string, any>} */ (definition.metadata ?? {})

  for (const rule of metadata.grantRedirectRules?.postSubmission ?? []) {
    if (rule?.toPhase !== undefined) {
      validateToPhaseRule(rule, metadata, phaseCode)
    }
  }

  if (metadata.phaseInitialisation !== undefined) {
    validatePhaseInitialisation(metadata.phaseInitialisation, phaseCode)
  }
}

/**
 * @param {Record<string, unknown>} rule
 * @param {Record<string, any>} metadata
 * @param {string | null | undefined} phaseCode
 */
function validateToPhaseRule(rule, metadata, phaseCode) {
  if (phaseCode) {
    throwConfigError(
      `Phase ${phaseCode} has a toPhase rule`,
      "toPhase is allowed in the default phase's post-submission rules only"
    )
  }
  if (!isPhaseName(rule.toPhase)) {
    throwConfigError(`Invalid toPhase ${String(rule.toPhase)}`, 'toPhase must name a non-default phase')
  }
  if (rule.toPath !== undefined || rule.toGrantsStatus !== undefined) {
    throwConfigError(
      `The rule starting phase ${rule.toPhase} has toPath or toGrantsStatus`,
      'a toPhase rule has no toPath and changes no status'
    )
  }
  if (rule.fromGrantsStatus !== ApplicationStatus.SUBMITTED) {
    throwConfigError(
      `The rule starting phase ${rule.toPhase} applies from ${String(rule.fromGrantsStatus)}`,
      'a toPhase rule applies to a SUBMITTED application only'
    )
  }
  if (metadata.allowMultipleApplications !== true) {
    throwConfigError(
      `Phase ${rule.toPhase} is started by a grant without multiple applications`,
      'phases need allowMultipleApplications'
    )
  }
}

/**
 * @param {any} initialisation
 * @param {string | null | undefined} phaseCode
 */
function validatePhaseInitialisation(initialisation, phaseCode) {
  if (!phaseCode) {
    throwConfigError('The default phase has phaseInitialisation', 'phaseInitialisation belongs to a non-default phase')
  }
  if (!Array.isArray(initialisation?.mappings)) {
    throwConfigError(
      `Phase ${phaseCode} has no phaseInitialisation mappings`,
      'phaseInitialisation.mappings must be a list'
    )
  }

  initialisation.mappings.forEach((/** @type {any} */ mapping, /** @type {number} */ index) =>
    validateMapping(mapping, `Phase ${phaseCode} phaseInitialisation mapping ${index}`)
  )
}

/**
 * @param {any} mapping
 * @param {string} label
 */
function validateMapping(mapping, label) {
  if (!isPhaseName(mapping?.from?.phase) && mapping?.from?.phase !== DEFAULT_PHASE) {
    throwConfigError(`${label} names no source phase`, 'from.phase must name a phase, or default')
  }
  validateMappingEnd(mapping.from, `${label} source`)
  const target = validateMappingEnd(mapping.to, `${label} target`)
  if (mapping.to.answer !== undefined && RESERVED_ANSWER_KEYS.has(target.split('.')[0])) {
    throwConfigError(`${label} writes ${target}`, `to.answer must not write ${[...RESERVED_ANSWER_KEYS].join(', ')}`)
  }
}

/**
 * The one answer or additional answer a mapping end names, as a dot path.
 * @param {any} location
 * @param {string} label
 * @returns {string}
 */
function validateMappingEnd(location, label) {
  const paths = [location?.answer, location?.additionalAnswer].filter((path) => path !== undefined)
  if (paths.length !== 1) {
    throwConfigError(
      `${label} names ${paths.length} answers`,
      'a mapping end has exactly one of answer or additionalAnswer'
    )
  }
  if (!isStatePath(paths[0])) {
    throwConfigError(`${label} has the invalid path ${String(paths[0])}`, 'a path is dot-separated property names')
  }
  return paths[0]
}

/**
 * @param {unknown} path
 * @returns {path is string}
 */
function isStatePath(path) {
  return (
    typeof path === 'string' &&
    path.split('.').every((segment) => segment.length > 0 && !UNSAFE_PATH_SEGMENTS.has(segment))
  )
}

/**
 * @param {unknown} name
 * @returns {name is string}
 */
function isPhaseName(name) {
  return typeof name === 'string' && PHASE_NAME_PATTERN.test(name) && name !== DEFAULT_PHASE
}

/**
 * @param {string} message
 * @param {string} reason
 * @returns {never}
 */
function throwConfigError(message, reason) {
  throw new SystemError({
    message: `Invalid phase configuration: ${message}`,
    source: 'validatePhaseConfig',
    reason,
    status: 500
  })
}

/**
 * @import { FormDefinition } from '@defra/forms-model'
 */
