import { fetchLatestDefinitionFromApi } from '../../common/helpers/state/fetch-saved-state-helper.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import { logHandledError } from '../../common/helpers/logging/handled-error.js'

/**
 * The name of each given phase, as its own definition gives it (short name first), read from the backend once per
 * distinct phase, in parallel. A phase without a readable definition is named by its phase code, logged.
 *
 * @param {AnyRequest} request
 * @param {string} grantCode
 * @param {string[]} phaseCodes
 * @returns {Promise<Map<string, string>>} Name by phase code
 */
export async function readPhaseNames(request, grantCode, phaseCodes) {
  const distinctPhaseCodes = [...new Set(phaseCodes)]
  const names = await Promise.all(distinctPhaseCodes.map((phaseCode) => readPhaseName(request, grantCode, phaseCode)))
  return new Map(distinctPhaseCodes.map((phaseCode, index) => [phaseCode, names[index]]))
}

/**
 * @param {AnyRequest} request @param {string} grantCode @param {string} phaseCode
 * @returns {Promise<string>}
 */
async function readPhaseName(request, grantCode, phaseCode) {
  try {
    const document = await fetchLatestDefinitionFromApi(grantCode, { phaseCode })
    const definition = document?.definition
    if (definition) {
      return /** @type {string | undefined} */ (definition.metadata?.shortName) ?? definition.name ?? phaseCode
    }
    const errorMessage = document ? 'Definition has no content' : 'No active definition'
    log(LogCodes.APPLICATIONS.PHASE_DEFINITION_UNAVAILABLE, { grantCode, phaseCode, errorMessage }, request)
  } catch (error) {
    logHandledError(error, request, {
      fallbackCode: LogCodes.APPLICATIONS.PHASE_DEFINITION_UNAVAILABLE,
      fallbackDetails: { grantCode, phaseCode }
    })
  }
  return phaseCode
}

/**
 * @import { AnyRequest } from '@defra/forms-engine-plugin/engine/types.js'
 */
