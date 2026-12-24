import { withTraceId } from '@defra/hapi-tracing'
import { config } from '~/src/config/config.js'
import { retry } from '~/src/server/common/helpers/retry.js'
import { getSfdCognitoToken } from '~/src/server/common/helpers/auth/sfd-cognito-token.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'

const SERVICE = 'fcp-sfd-object-processor'
const API_PREFIX = '/api/v1'
const NOT_FOUND = 404

/**
 * Makes a JSON request to the SFD object processor.
 * @param {'GET' | 'POST'} method
 * @param {string} path - path below /api/v1
 * @param {{ body?: unknown, attempts?: number }} [options]
 * @returns {Promise<{ status: number, json: any }>} upstream status and parsed body (null for 404)
 * @throws {SfdDocumentsServiceError}
 */
async function sfdRequest(method, path, { body, attempts = 3 } = {}) {
  const endpoint = `${config.get('sfdDocuments.apiUrl')}${API_PREFIX}${path}`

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
        // 4xx responses (bad metadata, unauthorised client) will not succeed on retry.
        shouldRetry: (error) => !/^HTTP 4\d\d$/.test(error.message),
        serviceName: `SfdDocumentsService.${method} ${path.split('/')[1]}`
      }
    )

    if (response.status === NOT_FOUND) {
      return { status: NOT_FOUND, json: null }
    }

    if (!response.ok) {
      const errorBody = await response.json().catch(() => ({}))
      const detail = errorBody?.message ? ` - ${errorBody.message}` : ''
      /** @type {Error & { upstreamStatus?: number }} */
      const error = new Error(`${response.status} ${response.statusText}${detail}`)
      error.upstreamStatus = response.status
      throw error
    }

    return { status: response.status, json: await response.json() }
  } catch (error) {
    if (error instanceof SfdDocumentsServiceError) {
      throw error
    }
    throw new SfdDocumentsServiceError({
      message: `SFD object processor request failed: ${method} ${path}`,
      source: 'SfdDocumentsService.sfdRequest',
      reason: 'sfd_object_processor_request_failure',
      status: 500,
      endpoint,
      service: SERVICE,
      upstreamStatus: /** @type {{ upstreamStatus?: number }} */ (error).upstreamStatus
    }).from(/** @type {Error} */ (error))
  }
}

/**
 * Initiates a browser upload session. The object processor enriches the request with its
 * own bucket, allowed MIME types, max file size and callback URL, then proxies it to
 * CDP Uploader.
 * @param {{ redirect: string, metadata: SfdUploadMetadata }} payload
 * @returns {Promise<SfdInitiateResponse>}
 */
export async function initiateSfdUpload(payload) {
  // Not retried: every initiate creates a new upload session.
  const { json } = await sfdRequest('POST', '/uploader/initiate', { body: payload, attempts: 1 })

  if (!json?.data?.uploadId || !json.data.uploadUrl) {
    throw new SfdDocumentsServiceError({
      message: 'SFD object processor initiate response missing uploadId or uploadUrl',
      source: 'SfdDocumentsService.initiateSfdUpload',
      reason: 'sfd_initiate_invalid_response',
      status: 500,
      endpoint: '/uploader/initiate',
      service: SERVICE
    })
  }

  return json.data
}

/**
 * Gets the merged CDP Uploader scan status and object processor verdict for an upload.
 * @param {string} uploadId
 * @returns {Promise<SfdUploadStatus | null>} null when the upload is unknown or expired
 */
export async function getSfdUploadStatus(uploadId) {
  const { json } = await sfdRequest('GET', `/uploader/status/${encodeURIComponent(uploadId)}`)
  return json?.data ?? null
}

/**
 * Gets a short-lived (default 5 minutes) pre-signed S3 URL for an accepted document.
 * @param {string} fileId
 * @returns {Promise<string | null>} null when the file is unknown to the object processor
 */
export async function getSfdDownloadUrl(fileId) {
  const { json } = await sfdRequest('GET', `/blob/${encodeURIComponent(fileId)}`)
  return json?.data?.url ?? null
}

/**
 * Lists the metadata of every document the object processor holds for an SBI.
 * @param {string | number} sbi
 * @returns {Promise<Array<SfdDocumentMetadata>>}
 */
export async function getSfdDocumentsBySbi(sbi) {
  const { json } = await sfdRequest('GET', `/metadata/sbi/${encodeURIComponent(String(sbi))}`)
  return json?.data ?? []
}

/**
 * @typedef {object} SfdUploadMetadata
 * @property {number} sbi - 9 digit Single Business Identifier
 * @property {number} crn - 10 digit Customer Reference Number
 * @property {number} frn - 10 digit Firm Reference Number
 * @property {string} submissionId - identifier shared by every file in the submission
 * @property {string} type - document type, one of the object processor's CDP_UPLOADER_DOCUMENT_TYPES (drives the CRM queue)
 * @property {string} reference - user facing reference for the upload
 * @property {string} service - source system, currently only "fcp-sfd-frontend" or "rps-portal"
 * @property {string} uosr - unique object storage reference, `${sbi}_${submissionId}`
 */

/**
 * @typedef {object} SfdInitiateResponse
 * @property {string} uploadId
 * @property {string} uploadUrl - absolute CDP Uploader URL the browser posts the multipart form to
 * @property {string} statusUrl
 */

/**
 * @typedef {object} SfdUploadedFile
 * @property {string} fileId
 * @property {string} filename
 * @property {string} contentType
 * @property {string} [detectedContentType]
 * @property {number} [contentLength]
 * @property {'pending' | 'complete' | 'rejected'} [fileStatus]
 * @property {boolean} [hasError]
 * @property {string} [errorMessage]
 * @property {string} [errorCode]
 * @property {string} [checksumSha256]
 * @property {string} [s3Key]
 * @property {string} [s3Bucket]
 */

/**
 * @typedef {object} SfdUploadStatus
 * @property {'pending' | 'success' | 'failure'} uploadStatus
 * @property {'scanning' | 'rejected-by-scanner' | 'awaiting-callback' | 'rejected-by-processor' | 'delivery-failed' | 'accepted'} stage
 * @property {Array<{ field: string, errorType: string }> | null} errors
 * @property {Record<string, unknown>} metadata
 * @property {Record<string, SfdUploadedFile | SfdUploadedFile[] | string>} form
 */

/**
 * @typedef {object} SfdDocumentMetadata
 * @property {SfdUploadMetadata} metadata
 * @property {{ fileId: string, filename: string, contentType: string, fileStatus: string }} file
 */
