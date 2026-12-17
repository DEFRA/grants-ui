import { withTraceId } from '@defra/hapi-tracing'
import { config } from '~/src/config/config.js'
import { retry } from '~/src/server/common/helpers/retry.js'
import { getSfdCognitoToken } from '~/src/server/common/helpers/auth/sfd-cognito-token.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'

const SERVICE = 'fcp-sfd-object-processor'
const API_PREFIX = '/api/v2'
const NOT_FOUND = 404

/**
 * Makes a JSON request to the SFD object processor v2 API.
 * @param {'GET' | 'POST' | 'DELETE'} method
 * @param {string} path - absolute API path, e.g. `/api/v2/uploader/initiate`
 * @param {{ body?: unknown, attempts?: number, allowedStatuses?: number[] }} [options]
 * - `allowedStatuses`: non-2xx statuses returned to the caller instead of thrown
 * @returns {Promise<{ status: number, json: any }>}
 * @throws {SfdDocumentsServiceError} carrying the upstream `status` and contract error `code`
 */
async function sfdRequest(method, path, { body, attempts = 3, allowedStatuses = [] } = {}) {
  const endpoint = `${config.get('sfdDocuments.apiUrl')}${path}`

  try {
    const token = await getSfdCognitoToken()

    /** @type {Record<string, string>} */
    const headers = { 'Content-Type': 'application/json' }
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }

    const response = await retry(
      () =>
        fetch(endpoint, {
          method,
          headers: withTraceId(config.get('tracing.header'), headers),
          ...(body !== undefined && { body: JSON.stringify(body) })
        }),
      {
        maxAttempts: attempts,
        timeout: config.get('sfdDocuments.requestTimeoutMs'),
        checkFetchResponse: true,
        // 4xx responses (bad request, refused, conflict) will not succeed on retry.
        shouldRetry: (error) => !/^HTTP 4\d\d$/.test(error.message),
        serviceName: `SfdDocumentsService.${method} ${path}`
      }
    )

    if (response.ok || allowedStatuses.includes(response.status)) {
      return { status: response.status, json: await response.json().catch(() => null) }
    }

    const errorBody = await response.json().catch(() => ({}))
    /** @type {Error & { upstreamStatus?: number, upstreamCode?: string }} */
    const upstreamError = new Error(
      `${response.status} ${response.statusText}${errorBody?.message ? ` - ${errorBody.message}` : ''}`
    )
    upstreamError.upstreamStatus = response.status
    upstreamError.upstreamCode = errorBody?.code
    throw upstreamError
  } catch (error) {
    if (error instanceof SfdDocumentsServiceError) {
      throw error
    }
    const { upstreamStatus, upstreamCode } = /** @type {{ upstreamStatus?: number, upstreamCode?: string }} */ (error)
    throw new SfdDocumentsServiceError({
      message: `SFD object processor request failed: ${method} ${path}`,
      source: 'SfdDocumentsService.sfdRequest',
      reason: 'sfd_object_processor_request_failure',
      status: 500,
      endpoint,
      service: SERVICE,
      upstreamStatus,
      upstreamCode
    }).from(/** @type {Error} */ (error))
  }
}

/**
 * Path of one file of an application. SFD checks the SBI and submissionId against the values
 * saved at initiate and answers a mismatch with the same 404 as an unknown file.
 * @param {SfdFileAddress} address
 */
const filePath = ({ sbi, submissionId, fileId }) =>
  `${API_PREFIX}/sbi/${encodeURIComponent(String(sbi))}/submissions/${encodeURIComponent(submissionId)}/files/${encodeURIComponent(fileId)}`

/**
 * Initiates a browser upload session. The object processor adds its own bucket, allowed MIME
 * types, max file size and callback URL, then proxies the request to CDP Uploader.
 * @param {SfdInitiateRequest} payload
 * @returns {Promise<SfdInitiateResponse>}
 */
export async function initiateSfdUpload(payload) {
  // Not retried: every initiate creates a new upload session, and an unused session blocks submission.
  const path = `${API_PREFIX}/uploader/initiate`
  const { json } = await sfdRequest('POST', path, { body: payload, attempts: 1 })

  if (!json?.data?.uploadId || !json.data.uploadUrl || !json.data.statusUrl) {
    throw new SfdDocumentsServiceError({
      message: 'SFD object processor initiate response missing uploadId, uploadUrl or statusUrl',
      source: 'SfdDocumentsService.initiateSfdUpload',
      reason: 'sfd_initiate_invalid_response',
      status: 500,
      endpoint: path,
      service: SERVICE
    })
  }

  return json.data
}

/**
 * Gets the status of an upload. The contract has Grants UI call the `statusUrl` returned by
 * initiate rather than build the path.
 * @param {string} statusUrl - path returned by initiate
 * @returns {Promise<SfdUploadStatus | null>} null when SFD has no such upload under the application
 */
export async function getSfdUploadStatus(statusUrl) {
  const { status, json } = await sfdRequest('GET', statusUrl, { allowedStatuses: [NOT_FOUND] })
  return status === NOT_FOUND ? null : (json?.data ?? null)
}

/**
 * Gets a short-lived (default 5 minutes) pre-signed S3 URL for a held or released file.
 * @param {SfdFileAddress} address
 * @returns {Promise<string | null>} null when SFD will not serve the file under this application
 */
export async function getSfdDownloadUrl(address) {
  const { status, json } = await sfdRequest('GET', `${filePath(address)}/blob`, { allowedStatuses: [NOT_FOUND] })
  return status === NOT_FOUND ? null : (json?.data?.url ?? null)
}

/**
 * Removes a held file before submission. A repeat for a deleted file also answers 200, so the
 * request is safe to retry.
 * @param {SfdFileAddress} address
 * @throws {SfdDocumentsServiceError} 404 (not held), 409 (submitted) or 503 (not confirmed)
 */
export async function removeSfdDocument(address) {
  await sfdRequest('DELETE', filePath(address))
}

/**
 * Submits an application's documents. SFD releases every held file of the application to CRM;
 * a repeat returns the first response with `alreadySubmitted: true`, so the request is safe to retry.
 * @param {{ sbi: number, submissionId: string, crn: number }} params
 * @returns {Promise<SfdSubmissionResponse>}
 * @throws {SfdDocumentsServiceError} 404, 409 (`REMOVAL_IN_PROGRESS`, `UPLOADS_INCOMPLETE` or SBI conflict), 422 or 503
 */
export async function submitSfdDocuments({ sbi, submissionId, crn }) {
  const { json } = await sfdRequest('POST', `${API_PREFIX}/sbi/${encodeURIComponent(String(sbi))}/submissions`, {
    body: { submissionId, crn }
  })
  return json.data
}

/**
 * @typedef {object} SfdFileAddress
 * @property {number | string} sbi
 * @property {string} submissionId
 * @property {string} fileId
 */

/**
 * v2 initiate body. Flat: there is no `metadata` wrapper and unknown fields are rejected.
 * @typedef {object} SfdInitiateRequest
 * @property {string} submissionId - UUID v4, the same on every upload of the application
 * @property {number} sbi - 9 digit Single Business Identifier
 * @property {number} crn - 10 digit Customer Reference Number of the signed in user
 * @property {number} frn - 10 digit Firm Reference Number
 * @property {string} reference - application reference number, 1 to 170 characters
 * @property {'grants-ui'} service
 * @property {string} uosr - object storage reference, set once per application
 * @property {string} type - document type, validated against SFD's configured list
 * @property {string} redirect - relative path CDP Uploader redirects the browser to
 */

/**
 * @typedef {object} SfdInitiateResponse
 * @property {string} uploadId
 * @property {string} uploadUrl - absolute CDP Uploader URL the browser posts the multipart form to
 * @property {string} statusUrl - API path for this upload's status
 */

/**
 * @typedef {object} SfdUploadedFile
 * @property {string} [fileId] - absent while the upload is scanning or awaiting its callback
 * @property {string} filename
 * @property {string} contentType
 * @property {string} [detectedContentType]
 * @property {number} [contentLength]
 * @property {'pending' | 'complete' | 'rejected'} [fileStatus]
 * @property {boolean} [hasError]
 * @property {string} [errorMessage]
 * @property {string} [errorCode]
 */

/**
 * @typedef {object} SfdUploadStatus
 * @property {'pending' | 'held' | 'removed' | 'success' | 'failure'} uploadStatus
 * @property {'scanning' | 'awaiting-callback' | 'rejected-by-scanner' | 'rejected-by-processor' | 'held' | 'removal-pending' | 'removed' | 'accepted' | 'published' | 'delivery-failed'} stage
 * @property {Array<{ field: string, errorType: string }> | null} errors
 * @property {Record<string, unknown>} metadata
 * @property {Record<string, SfdUploadedFile | SfdUploadedFile[] | string>} form
 */

/**
 * @typedef {object} SfdSubmissionResponse
 * @property {string} submissionId
 * @property {boolean} alreadySubmitted
 * @property {Array<{ fileId: string, fileName: string }>} filesReleased
 */
