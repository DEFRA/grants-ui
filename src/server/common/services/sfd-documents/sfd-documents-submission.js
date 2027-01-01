/**
 * Answer key used to send SFD document references to GAS. The grant's GAS schema must
 * declare it (the example grants use `additionalProperties: false`).
 */
export const SUPPORTING_DOCUMENTS_KEY = 'supportingDocuments'

/**
 * Whether a value is the forms engine's raw FileUploadField state (CDP upload status objects).
 * @param {unknown} value
 * @returns {boolean}
 */
function isEngineUploadValue(value) {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'object' && item !== null && 'uploadId' in item && 'status' in item)
  )
}

/**
 * Replaces the engine's raw upload state in the submission answers with slim references to
 * the documents held by the SFD object processor, so GAS (and caseworking downstream) can
 * retrieve each file by `fileId`. Journeys without SFD upload pages are returned unchanged.
 * @param {Record<string, unknown>} submissionState - answers about to be sent to GAS
 * @param {Record<string, any>} state - full journey state
 * @returns {Record<string, unknown>}
 */
export function applySfdDocumentReferences(submissionState, state) {
  const pages = state?.sfdDocuments
  if (!pages || typeof pages !== 'object') {
    return submissionState
  }

  /** @type {Array<import('./sfd-upload-mapper.js').SfdDocumentReference>} */
  const references = Object.values(pages).flatMap((page) => page?.documents ?? [])

  const answers = Object.fromEntries(Object.entries(submissionState).filter(([, value]) => !isEngineUploadValue(value)))

  return {
    ...answers,
    [SUPPORTING_DOCUMENTS_KEY]: references.map(
      ({ fileId, filename, contentType, contentLength, documentType, description, submissionId, uosr }) => ({
        fileId,
        filename,
        contentType,
        contentLength,
        documentType,
        description,
        submissionId,
        uosr
      })
    )
  }
}
