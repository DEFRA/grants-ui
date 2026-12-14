import { YarKeys } from '../../constants/session-keys.js'

/**
 * The phase of every application the backend stores without a phase code. Phase initialisation mappings name it as
 * a source; the backend never stores it.
 */
export const DEFAULT_PHASE = 'default'

/**
 * The phase a backend state document or listed application belongs to, with the reference of the application it
 * continues; null for a default-phase application.
 *
 * @param {{ phaseCode?: string | null, originalApplicationRef?: string | null } | null | undefined} document
 * @returns {PhaseApplication | null}
 */
export function resolvePhaseApplication(document) {
  const phaseCode = document?.phaseCode
  const originalApplicationRef = document?.originalApplicationRef

  return phaseCode && originalApplicationRef ? { phaseCode, originalApplicationRef } : null
}

/**
 * Remembers for the session the phase application a reference names. A reference names one application for good, so
 * a later request naming it can read that phase's state straight away rather than look the application up again.
 *
 * @param {{ yar: { get: (key: string) => unknown, set: (key: string, value: unknown) => unknown } }} request
 * @param {string} referenceNumber
 * @param {PhaseApplication} phaseApplication
 */
export function rememberPhaseApplication(request, referenceNumber, phaseApplication) {
  const remembered = /** @type {Record<string, PhaseApplication> | undefined} */ (
    request.yar.get(YarKeys.PHASE_APPLICATIONS)
  )
  request.yar.set(YarKeys.PHASE_APPLICATIONS, { ...remembered, [referenceNumber]: phaseApplication })
}

/**
 * The phase application this session remembers a reference naming; null when it remembers none.
 *
 * @param {{ yar?: { get: (key: string) => unknown } }} request
 * @param {string} referenceNumber
 * @returns {PhaseApplication | null}
 */
export function recallPhaseApplication(request, referenceNumber) {
  const remembered = /** @type {Record<string, PhaseApplication> | undefined} */ (
    request.yar?.get(YarKeys.PHASE_APPLICATIONS)
  )
  return resolvePhaseApplication(remembered?.[referenceNumber])
}

/**
 * @typedef {object} PhaseApplication
 * @property {string} phaseCode - The non-default phase the application belongs to
 * @property {string} originalApplicationRef - The reference of the submitted default-phase application it continues
 */
