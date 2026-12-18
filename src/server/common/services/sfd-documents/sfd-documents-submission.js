import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'
import { submitSfdDocuments } from './sfd-documents.service.js'

const CONFLICT = 409

/** Submission refusals the farmer resolves by waiting and trying again, by SFD `409` code. */
const RETRY_MESSAGES = new Map([
  ['REMOVAL_IN_PROGRESS', 'A file you removed is still being deleted - try again in a few minutes'],
  ['UPLOADS_INCOMPLETE', 'A file you uploaded is still being checked - try again in a few minutes']
])

/**
 * Answer key used to send SFD document references to GAS. The grant's GAS schema must
 * declare it (the example grants use `additionalProperties: false`).
 */
export const SUPPORTING_DOCUMENTS_KEY = 'supportingDocuments'

/**
 * @param {Record<string, any>} state - full journey state
 * @returns {Array<import('./sfd-upload-mapper.js').SfdDocumentReference>}
 */
function getSfdDocumentReferences(state) {
  const pages = state?.sfdDocuments
  if (!pages || typeof pages !== 'object') {
    return []
  }
  return Object.values(pages).flatMap((page) => page?.documents ?? [])
}

/**
 * Pages holding a document whose removal SFD has not confirmed, with that document's label.
 * SFD refuses submission until the removal returns `200`, and only a repeat removal on the
 * page tells Grants UI that it has, so the farmer is sent back to remove the file again.
 * Confirming it here instead would drop the file without the page's file count validation.
 * @param {Record<string, any>} state - full journey state
 * @returns {Array<{ path: string, description: string }>}
 */
export function getPagesWithUnconfirmedRemovals(state) {
  const pages = /** @type {Record<string, { documents?: SfdDocumentReference[] }>} */ (state?.sfdDocuments ?? {})
  return Object.entries(pages).flatMap(([path, page]) => {
    const pending = page?.documents?.find((doc) => doc.removalPending)
    return pending ? [{ path, description: pending.description }] : []
  })
}

/**
 * User-facing message for an SFD submission refusal that resolves itself, or undefined when
 * the failure is not one the farmer can retry.
 * @param {unknown} error
 * @returns {string | undefined}
 */
export function getSfdSubmissionRetryMessage(error) {
  if (!(error instanceof SfdDocumentsServiceError)) {
    return undefined
  }
  const { upstreamStatus, upstreamCode } = error.details
  return upstreamStatus === CONFLICT ? RETRY_MESSAGES.get(upstreamCode) : undefined
}

/**
 * Submits the application to SFD, which releases every held file of its `submissionId` to CRM.
 * Runs before the GAS submission: a repeat returns the first response, so retrying after a GAS
 * failure is safe. An application with no documents is never submitted to SFD (contract rule).
 *
 * SFD takes no file list, so it also releases held files Grants UI never recorded, e.g. an
 * upload the user left before it was processed. Any difference from the documents in state is
 * logged; it cannot be undone once SFD has committed.
 * @param {AnyFormRequest} request
 * @param {Record<string, any>} state - full journey state
 * @throws {import('~/src/server/common/utils/errors/SfdDocumentsServiceError.js').SfdDocumentsServiceError}
 */
export async function releaseSfdDocuments(request, state) {
  const documents = getSfdDocumentReferences(state)
  if (!documents.length) {
    return
  }

  const { sbi, crn } = /** @type {Record<string, string>} */ (request.auth.credentials)
  const submissionId = /** @type {string} */ (state.sfdSubmissionId)
  const { alreadySubmitted, filesReleased } = await submitSfdDocuments({
    sbi: Number(sbi),
    submissionId,
    crn: Number(crn)
  })

  log(
    LogCodes.SYSTEM.SFD_DOCUMENTS_SUBMITTED,
    { submissionId, filesReleased: filesReleased.length, alreadySubmitted },
    request
  )

  const expected = new Set(documents.map((doc) => doc.fileId))
  const released = new Set(filesReleased.map((file) => file.fileId))
  const unexpected = [...released].filter((fileId) => !expected.has(fileId))
  const missing = [...expected].filter((fileId) => !released.has(fileId))

  if (unexpected.length || missing.length) {
    log(
      LogCodes.SYSTEM.SFD_DOCUMENTS_RELEASE_MISMATCH,
      { submissionId, unexpected: unexpected.join(','), missing: missing.join(',') },
      request
    )
  }
}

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
  if (!state?.sfdDocuments || typeof state.sfdDocuments !== 'object') {
    return submissionState
  }

  const references = getSfdDocumentReferences(state)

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

/**
 * @import { AnyFormRequest } from '@defra/forms-engine-plugin/types'
 * @import { SfdDocumentReference } from './sfd-upload-mapper.js'
 */
