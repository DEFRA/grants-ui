import { getFormsCacheService } from '../../common/helpers/forms-cache/forms-cache.js'
import { resolveFormDefinition } from '../utils/index.js'
import { clearParcelCache } from '~/src/server/land-grants/services/parcel-cache.js'
import { clearSavedStateFromApiByContext } from '~/src/server/common/helpers/state/fetch-saved-state-helper.js'
import { mintLockToken } from '~/src/server/common/helpers/lock/lock-token.js'
import { log, LogCodes } from '../../common/helpers/logging/log.js'
import { YarKeys } from '~/src/server/common/constants/session-keys.js'
import { getReferenceNumber, setReferenceNumber } from '~/src/server/common/helpers/state/get-cache-key-helper.js'
import { recallPhaseApplication } from '~/src/server/common/helpers/phases/phase-application.js'

/**
 * @typedef {import('@hapi/hapi').Request & {
 *   app: { model?: { def?: object } },
 *   server: import('@hapi/hapi').Request['server'] & { methods: { getFormService?: () => any } }
 * }} ClearStateRequest
 */

/**
 * Clears the current application state
 * @param {ClearStateRequest} request - Hapi request object
 * @param {import('@hapi/hapi').ResponseToolkit} h - Hapi response toolkit
 * @returns {Promise<import('@hapi/hapi').ResponseObject>} Hapi response
 */
export async function clearApplicationStateHandler(request, h) {
  const slug = request.params?.slug || ''

  if (slug) {
    await clearStateWithSlug(request)
  } else {
    await clearStateWithoutSlug(request)
  }

  await clearParcelCache(/** @type {{ sbi?: string }} */ (request.auth?.credentials)?.sbi)

  // The deleted application's ref must not follow the user: the multi-application plugin
  // re-attaches the request's ref to same-grant redirects, which would 404 on the grant root.
  setReferenceNumber(request, undefined)

  return h.redirect(`/${slug}`)
}

/**
 * @param {ClearStateRequest} request
 */
async function clearStateWithSlug(request) {
  if (!request.app.model) {
    const definition = await resolveFormDefinition(request)
    if (definition) {
      request.app.model = /** @type {any} */ ({ def: definition })
    }
  }

  const cacheService = getFormsCacheService(request.server)
  let clearError
  try {
    await cacheService.clearState(request, true)
  } catch (error) {
    clearError = /** @type {Error} */ (error)
  }

  if (clearError) {
    log(LogCodes.SYSTEM.SERVER_ERROR, { errorMessage: clearError.message }, request)
  }
}

/**
 * @param {ClearStateRequest} request
 */
async function clearStateWithoutSlug(request) {
  const credentials = /** @type {{ sbi?: string, contactId?: string }} */ (request.auth?.credentials)
  const sbi = credentials?.sbi
  const contactId = credentials?.contactId
  const grantApplicationContext =
    /** @type {{ grantCode?: string, grantVersion?: string | number, applicationRef?: string } | null} */ (
      request.yar?.get(YarKeys.GRANT_APPLICATION_CONTEXT)
    )
  const grantCode = grantApplicationContext?.grantCode
  const grantVersion = grantApplicationContext?.grantVersion
  // Scopes the delete to one application. The ref on the URL names this tab's application;
  // the session context is shared by every tab, so it is only the fallback. A phase application's
  // state is deleted in its phase, which the session remembers for every phase application it opened.
  const applicationRef = getReferenceNumber(request) ?? grantApplicationContext?.applicationRef
  const phaseCode = applicationRef ? recallPhaseApplication(request, applicationRef)?.phaseCode : undefined

  if (!sbi || !grantCode || !grantVersion || !contactId) {
    log(
      LogCodes.SYSTEM.SERVER_ERROR,
      {
        errorMessage: `clearStateWithoutSlug: missing required values — sbi=${sbi}, grantCode=${grantCode}, grantVersion=${grantVersion}, contactId=${contactId}`
      },
      request
    )
    return
  }

  const lockToken = mintLockToken({ userId: String(contactId), sbi, grantCode, grantVersion })

  let clearError
  try {
    await clearSavedStateFromApiByContext({ sbi, grantCode, grantVersion, lockToken, applicationRef, phaseCode })
  } catch (err) {
    clearError = /** @type {Error} */ (err)
  }

  if (clearError) {
    log(LogCodes.SYSTEM.SERVER_ERROR, { errorMessage: clearError.message }, request)
    return
  }

  request.yar?.clear(YarKeys.GRANT_APPLICATION_CONTEXT)
}
