import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'

/**
 * CDP Uploader status values understood by the forms engine FileUploadPageController.
 */
export const EngineUploadStatus = /** @type {const} */ ({
  initiated: 'initiated',
  pending: 'pending',
  ready: 'ready'
})

/** The only `service` value the v2 initiate accepts. */
export const SFD_SERVICE = 'grants-ui'

/** v2 limit on the application reference sent at initiate. */
const MAX_REFERENCE_LENGTH = 170

/** Stage meaning the files passed the virus scan but SFD's callback validation failed. */
const PROCESSOR_REJECTED_STAGE = 'rejected-by-processor'

export const PROCESSOR_REJECTED_MESSAGE = 'The selected file could not be processed - try again'
export const UNKNOWN_REJECTED_MESSAGE = 'The selected file could not be uploaded - try again'

const DIGITS = /^\d+$/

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
 * Builds the v2 initiate fields other than `redirect`. SFD stores them with each file; the
 * FRN, reference and type of the application's first upload go on every CRM event, so they
 * are fixed per application, not per page.
 * @param {object} params
 * @param {string | number | undefined} params.sbi
 * @param {string | number | undefined} params.crn
 * @param {string | number | undefined} params.frn
 * @param {string | undefined} params.submissionId - UUID v4 minted once per application
 * @param {string | undefined} params.documentType - one of SFD's configured document types
 * @param {string | undefined} params.reference - the application reference number
 * @returns {SfdUploadMetadata}
 */
export function buildSfdUploadMetadata({ sbi, crn, frn, submissionId, documentType, reference }) {
  const sbiNumber = toIdentifier('sbi', sbi, 9)
  const crnNumber = toIdentifier('crn', crn, 10)
  const frnNumber = toIdentifier('frn', frn, 10)

  if (!submissionId || !documentType || !reference || reference.length > MAX_REFERENCE_LENGTH) {
    throw new SfdDocumentsServiceError({
      message: `Cannot initiate SFD upload: submissionId, documentType and a reference of at most ${MAX_REFERENCE_LENGTH} characters are required`,
      source: 'sfdUploadMapper.buildSfdUploadMetadata',
      reason: 'sfd_invalid_upload_metadata',
      status: 500,
      endpoint: '/uploader/initiate',
      service: 'fcp-sfd-object-processor'
    })
  }

  return {
    submissionId,
    sbi: sbiNumber,
    crn: crnNumber,
    frn: frnNumber,
    reference,
    service: SFD_SERVICE,
    uosr: `${sbiNumber}_${submissionId}`,
    type: documentType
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
  const { pathname, search } = new URL(uploadUrl, 'http://placeholder.invalid')
  return `${pathname}${search}`
}

/**
 * Collects every uploaded file entry from the multipart form echoed in the status response.
 * v2 leaves `fileId` out of each entry until the upload is held, so entries are recognised by
 * their file name.
 * @param {Record<string, unknown> | undefined} form
 * @returns {Array<import('./sfd-documents.service.js').SfdUploadedFile>}
 */
export function getFilesFromSfdForm(form) {
  return Object.values(form ?? {})
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .filter((value) => typeof value === 'object' && value !== null && typeof value.filename === 'string')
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

  const processorRejected = sfdStatus.stage === PROCESSOR_REJECTED_STAGE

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
    // Present once the upload has left `scanning` / `awaiting-callback`, the only stages
    // in which the engine does not validate the files.
    fileId: /** @type {string} */ (file.fileId),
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
 * Builds the slim document references kept in state for held files and later sent to GAS,
 * so caseworking can retrieve each file from the object processor by `fileId`.
 * @param {import('./sfd-documents.service.js').SfdUploadStatus} sfdStatus
 * @param {object} params
 * @param {string} params.uploadId
 * @param {SfdUploadMetadata} params.metadata
 * @param {string} [params.description]
 * @returns {Array<SfdDocumentReference>}
 */
export function buildSfdDocumentReferences(sfdStatus, { uploadId, metadata, description }) {
  if (sfdStatus.uploadStatus !== 'held') {
    return []
  }

  return getFilesFromSfdForm(sfdStatus.form)
    .filter((file) => (file.fileStatus ?? 'complete') === 'complete')
    .map((file) => ({
      fileId: /** @type {string} */ (file.fileId),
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
 * The v2 initiate body without `redirect`, kept on the stored upload session.
 * @typedef {Omit<import('./sfd-documents.service.js').SfdInitiateRequest, 'redirect'>} SfdUploadMetadata
 */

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
 * @property {boolean} [removalPending] - SFD has not confirmed the farmer's removal; Grants UI only
 * learns it has from a repeat removal returning `200`
 */
