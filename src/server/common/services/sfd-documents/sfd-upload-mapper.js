import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'

/**
 * CDP Uploader status values understood by the forms engine FileUploadPageController.
 */
export const EngineUploadStatus = /** @type {const} */ ({
  initiated: 'initiated',
  pending: 'pending',
  ready: 'ready'
})

/**
 * SFD object processor stages that mean the files were rejected after virus scanning
 * (the object processor rejected the callback or could not deliver the event).
 */
const PROCESSOR_REJECTED_STAGES = new Set(['rejected-by-processor', 'delivery-failed'])

export const PROCESSOR_REJECTED_MESSAGE = 'The selected file could not be processed - try again'
export const UNKNOWN_REJECTED_MESSAGE = 'The selected file could not be uploaded - try again'

const DIGITS = /^\d+$/
const SBI_LENGTH = 9
const CRN_LENGTH = 10
const FRN_LENGTH = 10

/**
 * Converts a digit-only identifier into the integer the object processor schema requires.
 * @param {string} name
 * @param {unknown} value
 * @param {number} length - the required number of digits
 * @returns {number}
 */
function toIdentifier(name, value, length) {
  const text = typeof value === 'number' ? String(value) : value
  if (typeof text !== 'string' || !DIGITS.test(text) || text.length !== length) {
    throw new SfdDocumentsServiceError({
      message: `Cannot initiate SFD upload: ${name} must be a ${length} digit number`,
      source: 'sfdUploadMapper.buildSfdUploadMetadata',
      reason: 'sfd_invalid_upload_metadata',
      status: 500,
      endpoint: '/uploader/initiate',
      service: 'fcp-sfd-object-processor',
      field: name
    })
  }
  return Number(text)
}

/**
 * Builds the eight mandatory metadata fields sent to the object processor when an upload
 * session is initiated. The object processor echoes these on every file and publishes
 * them to CRM, so they are fixed per upload session, not per file.
 * @param {object} params
 * @param {string | number | undefined} params.sbi
 * @param {string | number | undefined} params.crn
 * @param {string | number | undefined} params.frn
 * @param {string | undefined} params.submissionId - the application reference number
 * @param {string | undefined} params.documentType - one of the object processor's document types
 * @param {string | undefined} params.reference - user facing reference
 * @param {string} params.serviceName
 * @returns {import('./sfd-documents.service.js').SfdUploadMetadata}
 */
export function buildSfdUploadMetadata({ sbi, crn, frn, submissionId, documentType, reference, serviceName }) {
  const sbiNumber = toIdentifier('sbi', sbi, SBI_LENGTH)
  const crnNumber = toIdentifier('crn', crn, CRN_LENGTH)
  const frnNumber = toIdentifier('frn', frn, FRN_LENGTH)

  if (!submissionId || !documentType) {
    throw new SfdDocumentsServiceError({
      message: 'Cannot initiate SFD upload: submissionId and documentType are required',
      source: 'sfdUploadMapper.buildSfdUploadMetadata',
      reason: 'sfd_invalid_upload_metadata',
      status: 500,
      endpoint: '/uploader/initiate',
      service: 'fcp-sfd-object-processor'
    })
  }

  return {
    sbi: sbiNumber,
    crn: crnNumber,
    frn: frnNumber,
    submissionId,
    type: documentType,
    reference: reference || submissionId,
    service: serviceName,
    uosr: `${sbiNumber}_${submissionId}`
  }
}

/**
 * The object processor returns an absolute CDP Uploader URL built from a single configured
 * external host. The browser must post to the Grants UI domain instead, so the relative
 * `redirect` resolves back to Grants UI: in CDP environments the platform routes
 * `/upload-and-scan/*` on the service domain to CDP Uploader, and locally the upload proxy
 * does the same.
 * @param {string} uploadUrl
 * @returns {string}
 */
export function toRelativeUploadUrl(uploadUrl) {
  const { pathname, search } = new URL(uploadUrl, 'https://placeholder.invalid')
  return `${pathname}${search}`
}

/**
 * Collects every uploaded file object from the multipart form echoed in the status response.
 * @param {Record<string, unknown> | undefined} form
 * @returns {Array<import('./sfd-documents.service.js').SfdUploadedFile>}
 */
export function getFilesFromSfdForm(form) {
  return Object.values(form ?? {})
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .filter((value) => typeof value === 'object' && value !== null && typeof value.fileId === 'string')
}

/**
 * Maps an object processor status into the CDP Uploader status shape the forms engine
 * FileUploadPageController and FileUploadField validate against. The engine component is
 * coupled to that shape, including a `metadata.retrievalKey` email address.
 * @param {import('./sfd-documents.service.js').SfdUploadStatus} sfdStatus
 * @param {string} retrievalKey
 * @returns {EngineStatus}
 */
export function mapSfdStatusToEngineStatus(sfdStatus, retrievalKey) {
  const files = getFilesFromSfdForm(sfdStatus.form)

  if (sfdStatus.uploadStatus === 'pending') {
    // The object processor reports "pending" both before the browser has posted a file
    // (CDP "initiated") and while scanning / awaiting its callback.
    return {
      uploadStatus: files.length ? EngineUploadStatus.pending : EngineUploadStatus.initiated,
      metadata: { retrievalKey },
      form: { file: files.map((file) => toEngineFile(file, 'pending')) }
    }
  }

  const processorRejected = sfdStatus.uploadStatus === 'failure' && PROCESSOR_REJECTED_STAGES.has(sfdStatus.stage)

  const engineFiles = files.map((file) => {
    if (processorRejected) {
      return toEngineFile(file, 'rejected', PROCESSOR_REJECTED_MESSAGE)
    }
    if (sfdStatus.uploadStatus === 'failure' && file.fileStatus !== 'rejected') {
      return toEngineFile(file, 'rejected', file.errorMessage ?? UNKNOWN_REJECTED_MESSAGE)
    }
    return toEngineFile(file, file.fileStatus ?? 'complete')
  })

  return {
    uploadStatus: EngineUploadStatus.ready,
    metadata: { retrievalKey },
    form: { file: engineFiles },
    numberOfRejectedFiles: engineFiles.filter((file) => file.fileStatus !== 'complete').length
  }
}

/**
 * @param {import('./sfd-documents.service.js').SfdUploadedFile} file
 * @param {'pending' | 'complete' | 'rejected'} fileStatus
 * @param {string} [errorMessage]
 * @returns {EngineFile}
 */
function toEngineFile(file, fileStatus, errorMessage) {
  /** @type {EngineFile} */
  const engineFile = {
    fileId: file.fileId,
    filename: file.filename,
    contentLength: file.contentLength ?? 0,
    fileStatus
  }
  const message = errorMessage ?? file.errorMessage
  if (fileStatus === 'rejected') {
    engineFile.errorMessage = message ?? UNKNOWN_REJECTED_MESSAGE
  }
  return engineFile
}

/**
 * Builds the slim document references kept in state for accepted files and later sent to
 * GAS, so caseworking can retrieve each file from the object processor by `fileId`.
 * @param {import('./sfd-documents.service.js').SfdUploadStatus} sfdStatus
 * @param {object} params
 * @param {string} params.uploadId
 * @param {import('./sfd-documents.service.js').SfdUploadMetadata} params.metadata
 * @param {string} [params.description]
 * @returns {Array<SfdDocumentReference>}
 */
export function buildSfdDocumentReferences(sfdStatus, { uploadId, metadata, description }) {
  if (sfdStatus.uploadStatus !== 'success') {
    return []
  }

  return getFilesFromSfdForm(sfdStatus.form)
    .filter((file) => (file.fileStatus ?? 'complete') === 'complete')
    .map((file) => ({
      fileId: file.fileId,
      filename: file.filename,
      contentType: file.detectedContentType ?? file.contentType,
      contentLength: file.contentLength ?? 0,
      uploadId,
      documentType: metadata.type,
      description: description ?? metadata.reference,
      submissionId: metadata.submissionId,
      uosr: metadata.uosr
    }))
}

/**
 * @typedef {object} EngineFile
 * @property {string} fileId
 * @property {string} filename
 * @property {number} contentLength
 * @property {'pending' | 'complete' | 'rejected'} fileStatus
 * @property {string} [errorMessage]
 */

/**
 * @typedef {object} EngineStatus
 * @property {'initiated' | 'pending' | 'ready'} uploadStatus
 * @property {{ retrievalKey: string }} metadata
 * @property {{ file: EngineFile[] }} form
 * @property {number} [numberOfRejectedFiles]
 */

/**
 * @typedef {object} SfdDocumentReference
 * @property {string} fileId - object processor / CDP Uploader file identifier
 * @property {string} filename
 * @property {string} contentType
 * @property {number} contentLength
 * @property {string} uploadId
 * @property {string} documentType
 * @property {string} description
 * @property {string} submissionId
 * @property {string} uosr
 */
