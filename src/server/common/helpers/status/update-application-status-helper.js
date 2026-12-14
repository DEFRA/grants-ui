import 'dotenv/config'
import { config } from '~/src/config/config.js'
import { parseSessionKey } from '../state/get-cache-key-helper.js'
import { createApiHeadersForGrantsUiBackend } from '../auth/backend-auth-helper.js'
import { debug, log, LogCodes } from '../logging/log.js'

const GRANTS_UI_BACKEND_ENDPOINT = config.get('session.cache.apiEndpoint')

/**
 * Sends a PATCH to the Grants UI backend to update the stored application status.
 *
 * @param {string} applicationStatus - The new application status to persist.
 * @param {string} key - The session key in `sbi:grantCode` or `sbi:grantCode:referenceNumber` form.
 * @param {{ lockToken?: string, grantVersion?: string | number, phaseCode?: string }} options - Lock token, grant version and, for a phase application, its phase.
 * @returns {Promise<void>} Resolves once the update request completes.
 */
export async function updateApplicationStatus(
  applicationStatus,
  key,
  {
    lockToken,
    grantVersion,
    phaseCode
  } = /** @type {{ lockToken?: string, grantVersion?: string | number, phaseCode?: string }} */ ({})
) {
  if (!GRANTS_UI_BACKEND_ENDPOINT?.length) {
    return
  }

  if (!grantVersion) {
    throw new Error('Missing grantVersion for application status update')
  }

  const { sbi, grantCode, referenceNumber } = parseSessionKey(key)

  const url = new URL(`/state/${sbi}/${grantCode}/${grantVersion}`, GRANTS_UI_BACKEND_ENDPOINT)
  if (phaseCode) {
    url.searchParams.set('phaseCode', phaseCode)
  }

  log(LogCodes.SYSTEM.EXTERNAL_API_CALL_DEBUG, {
    method: 'PATCH',
    endpoint: url.href,
    identity: key,
    summary: {
      applicationStatus
    }
  })

  try {
    const response = await fetch(url.href, {
      method: 'PATCH',
      headers: await createApiHeadersForGrantsUiBackend({ lockToken }),
      body: JSON.stringify({
        // The backend's own field name for this is still applicationRef.
        ...(referenceNumber && { applicationRef: referenceNumber }),
        state: {
          applicationStatus
        }
      })
    })

    if (!response.ok) {
      log(LogCodes.SYSTEM.EXTERNAL_API_ERROR, {
        method: 'PATCH',
        endpoint: url.href,
        identity: key,
        errorMessage: `${response.status} - ${response.statusText}`
      })
    }
  } catch (err) {
    debug(LogCodes.SYSTEM.EXTERNAL_API_ERROR, {
      method: 'PATCH',
      endpoint: url.href,
      identity: key,
      errorMessage: /** @type {Error} */ (err).message
    })
    // NOSONAR TODO: See TGC-873
    // throw err
  }
}
