import { randomUUID } from 'node:crypto'
import { FileUploadPageController } from '@defra/forms-engine-plugin/controllers/FileUploadPageController.js'
import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { tempItemSchema } from '@defra/forms-engine-plugin/engine/components/FileUploadField.js'
import { metadata as defaultFormMetadata } from '~/src/server/common/forms/config.js'
import { getFormsCacheService } from '~/src/server/common/helpers/forms-cache/forms-cache.js'
import { logHandledError } from '~/src/server/common/helpers/logging/handled-error.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import {
  getSfdDownloadUrl,
  getSfdUploadStatus,
  initiateSfdUpload,
  removeSfdDocument
} from '~/src/server/common/services/sfd-documents/sfd-documents.service.js'
import {
  buildSfdDocumentReferences,
  buildSfdUploadMetadata,
  EngineUploadStatus,
  getFilesFromSfdForm,
  mapSfdStatusToEngineStatus,
  toRelativeUploadUrl
} from '~/src/server/common/services/sfd-documents/sfd-upload-mapper.js'
import { SfdDocumentAccessError } from '~/src/server/common/utils/errors/SfdDocumentAccessError.js'

/** Server-side polling delays while a file is scanned, before handing back to the browser. */
export const SFD_POLL_DELAYS_MS = [1000, 2000, 3000, 4000]
/** Seconds before the "still checking" page refreshes itself (no-JS polling). */
export const SFD_PROCESSING_REFRESH_SECONDS = 5
const MAX_UPLOADS = 25
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CONFLICT = 409
const SERVICE_UNAVAILABLE = 503
export const REMOVAL_FAILED_MESSAGE = 'The selected file could not be removed - try again'
export const REMOVAL_PENDING_MESSAGE = 'The selected file is still being removed - try again in a few minutes'
export const REMOVAL_SUBMITTED_MESSAGE = 'The selected file has already been sent and cannot be removed'

/** @param {number} ms */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The engine declares the upload lifecycle methods this PoC overrides (`checkUploadStatus`,
 * `processUploadedFiles`, `checkRemovedFiles`) as private in its type declarations, so the
 * base class is typed loosely here. A production integration needs a supported extension
 * point (e.g. a pluggable upload service) in forms-engine-plugin instead.
 * @type {any}
 */
const EngineFileUploadPageController = FileUploadPageController

/**
 * Proof of concept: a forms engine file upload page backed by the Single Front Door (SFD)
 * fcp-sfd-object-processor instead of calling CDP Uploader directly.
 *
 * It reuses the engine FileUploadPageController for multi-file state, validation (min/max
 * files) and the remove-file confirmation route, and replaces the two CDP-specific steps:
 * initiating an upload session and checking its status. SFD specific metadata is kept on
 * the stored upload session and as slim document references in `state.sfdDocuments[path]`.
 *
 * Page `config:` options (hoisted to `metadata.pageConfig[path]`):
 * - `documentType` (required): one of the object processor's configured document types
 * - `documentTypeLabel`: user facing name for the document type
 *
 * Every upload of the application shares one SFD `submissionId` (UUID v4), minted on the first
 * initiate and kept in `state.sfdSubmissionId`.
 *
 * `GET {page}?view={fileId}` issues a short-lived pre-signed URL for a file that belongs to
 * this page's state, so documents can be previewed or downloaded before submission.
 */
export default class SfdFileUploadPageController extends EngineFileUploadPageController {
  /**
   * @param {any} model
   * @param {any} pageDef
   */
  constructor(model, pageDef) {
    super(model, pageDef)
    this.viewName = 'sfd-file-upload'
  }

  /**
   * @returns {Record<string, unknown>}
   */
  getPageConfig() {
    const metadata = /** @type {Record<string, unknown>} */ (this.model?.def?.metadata ?? {})
    return (
      /** @type {Record<string, Record<string, unknown>> | undefined} */ (metadata.pageConfig)?.[this.pageDef.path] ??
      {}
    )
  }

  get documentType() {
    return /** @type {string | undefined} */ (this.getPageConfig().documentType)
  }

  get documentTypeLabel() {
    return /** @type {string} */ (this.getPageConfig().documentTypeLabel ?? this.documentType ?? 'Supporting document')
  }

  /**
   * Skip the upload refresh (initiate / poll) when the request only asks for a document link.
   * @param {AnyFormRequest} request
   */
  async getState(request) {
    if (this.getRequestedFileId(request)) {
      return QuestionPageController.prototype.getState.call(this, request)
    }
    return super.getState(request)
  }

  /**
   * @param {AnyFormRequest} request
   * @returns {string | undefined}
   */
  getRequestedFileId(request) {
    const view = /** @type {Record<string, unknown>} */ (request.query ?? {}).view
    return typeof view === 'string' && view.length ? view : undefined
  }

  makeGetRouteHandler() {
    const baseHandler = super.makeGetRouteHandler()

    /**
     * @param {AnyFormRequest} request
     * @param {FormContext} context
     * @param {FormResponseToolkit} h
     */
    return async (request, context, h) => {
      const fileId = this.getRequestedFileId(request)
      if (fileId) {
        return this.redirectToDocument(request, context, h, fileId)
      }
      return baseHandler(request, context, h)
    }
  }

  /**
   * Redirects to a pre-signed S3 URL for one of this page's held documents. SFD checks the file
   * belongs to the SBI and submissionId in the path but trusts Grants UI for the person, so
   * Grants UI only issues links for files recorded in the user's own application state.
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @param {FormResponseToolkit} h
   * @param {string} fileId
   */
  async redirectToDocument(request, context, h, fileId) {
    const document = UUID.test(fileId)
      ? this.getSfdDocuments(context.state).find((doc) => doc.fileId === fileId)
      : undefined
    const owned = Boolean(document)
    // SFD answers 404 for a file being removed, so its link is not offered or requested.
    const url =
      document && !document.removalPending
        ? await getSfdDownloadUrl({ sbi: this.getSbi(request), submissionId: document.submissionId, fileId })
        : null

    if (!url) {
      throw new SfdDocumentAccessError({
        message: 'Document not found for this application',
        source: 'SfdFileUploadPageController.redirectToDocument',
        reason: owned ? 'sfd_document_not_available' : 'sfd_document_not_owned',
        status: 404,
        fileId,
        path: this.path
      })
    }

    log(LogCodes.SYSTEM.SFD_DOCUMENT_DOWNLOAD_ISSUED, { fileId }, request)
    return h.redirect(url).header('Cache-Control', 'no-store')
  }

  /**
   * @param {Record<string, any>} state
   * @returns {SfdDocumentReference[]}
   */
  getSfdDocuments(state) {
    return state.sfdDocuments?.[this.path]?.documents ?? []
  }

  /**
   * SBI of the signed in business; SFD answers 404 if it is not the SBI the file was uploaded under.
   * @param {AnyFormRequest} request
   * @returns {string}
   */
  getSbi(request) {
    return /** @type {Record<string, string>} */ (request.auth?.credentials ?? {}).sbi
  }

  /**
   * Replaces the engine's CDP status check with the SFD object processor. Polls briefly on
   * the server; if the file is still being scanned, keeps the upload session and lets the
   * page tell the user (and refresh itself) rather than blocking the request for a minute.
   * @param {AnyFormRequest} request
   * @param {Record<string, any>} state
   * @param {number} [depth]
   */
  async checkUploadStatus(request, state, depth = 0) {
    const upload = this.getUploadFromState(state)
    const files = this.getFilesFromState(state)

    if (!upload?.uploadId) {
      return this.initiateAndStoreNewUpload(request, state)
    }

    const { uploadId } = upload
    const sfdStatus = await getSfdUploadStatus(upload.statusUrl)

    // Unknown or expired upload session: start a fresh one.
    if (!sfdStatus) {
      return this.initiateAndStoreNewUpload(request, state)
    }

    const status = mapSfdStatusToEngineStatus(sfdStatus, defaultFormMetadata.notificationEmail)

    if (status.uploadStatus === EngineUploadStatus.initiated) {
      return state
    }

    if (status.uploadStatus === EngineUploadStatus.pending) {
      if (depth < SFD_POLL_DELAYS_MS.length) {
        await wait(SFD_POLL_DELAYS_MS[depth])
        return this.checkUploadStatus(request, state, depth + 1)
      }

      log(
        LogCodes.SYSTEM.SFD_DOCUMENT_UPLOAD_TIMEOUT,
        { uploadId, stage: sfdStatus.stage, attempts: depth + 1 },
        request
      )
      const requestApp = /** @type {Record<string, unknown>} */ (request.app)
      requestApp.sfdUploadProcessing = true
      return state
    }

    const validationResult = tempItemSchema.validate({ uploadId, status }, { stripUnknown: true })
    if (validationResult.error) {
      return this.initiateAndStoreNewUpload(request, state)
    }

    this.logUploadOutcome(request, uploadId, sfdStatus)

    const references = buildSfdDocumentReferences(sfdStatus, {
      uploadId,
      metadata: upload.metadata,
      description: this.documentTypeLabel
    })

    if (references.length) {
      await this.mergeState(request, state, {
        sfdDocuments: {
          [this.path]: {
            documents: [...references, ...this.getSfdDocuments(state)]
          }
        }
      })
    }

    // Engine helper: adds complete files to `upload[path].files` and flashes rejections.
    await this.processUploadedFiles(request, state, validationResult.value, files, upload)
    return this.initiateAndStoreNewUpload(request, state)
  }

  /**
   * @param {AnyFormRequest} request
   * @param {string} uploadId
   * @param {import('~/src/server/common/services/sfd-documents/sfd-documents.service.js').SfdUploadStatus} sfdStatus
   */
  logUploadOutcome(request, uploadId, sfdStatus) {
    if (sfdStatus.uploadStatus === 'held') {
      log(
        LogCodes.SYSTEM.SFD_DOCUMENT_UPLOAD_ACCEPTED,
        { uploadId, fileCount: getFilesFromSfdForm(sfdStatus.form).length },
        request
      )
      return
    }

    const [firstError] = sfdStatus.errors ?? []
    const rejectedFile = getFilesFromSfdForm(sfdStatus.form).find((file) => file.errorMessage)
    log(
      LogCodes.SYSTEM.SFD_DOCUMENT_UPLOAD_REJECTED,
      {
        uploadId,
        stage: sfdStatus.stage,
        errorMessage: rejectedFile?.errorMessage ?? firstError?.errorType ?? 'unknown'
      },
      request
    )
  }

  /**
   * Replaces the engine's CDP initiate call with the SFD object processor. The upload URL is
   * made relative so the browser posts to the Grants UI domain and the relative redirect
   * comes back to this page.
   * @param {AnyFormRequest} request
   * @param {Record<string, any>} state
   */
  async initiateAndStoreNewUpload(request, state) {
    const { fileUpload, href, path } = this
    const files = this.getFilesFromState(state)
    const submissionId = /** @type {string | undefined} */ (state.sfdSubmissionId) ?? randomUUID()

    let upload
    const max = Math.min(fileUpload.schema.max ?? MAX_UPLOADS, MAX_UPLOADS)

    if (files.length < max) {
      const metadata = this.buildUploadMetadata(request, state, submissionId)
      const initiated = await initiateSfdUpload({ ...metadata, redirect: href })

      upload = {
        uploadId: initiated.uploadId,
        uploadUrl: toRelativeUploadUrl(initiated.uploadUrl),
        statusUrl: initiated.statusUrl,
        metadata
      }

      log(
        LogCodes.SYSTEM.SFD_DOCUMENT_UPLOAD_INITIATED,
        { uploadId: initiated.uploadId, documentType: metadata.type, path },
        request
      )
    }

    return this.mergeState(request, state, {
      sfdSubmissionId: submissionId,
      upload: {
        [path]: {
          files,
          upload
        }
      }
    })
  }

  /**
   * @param {AnyFormRequest} request
   * @param {Record<string, any>} state
   * @param {string} submissionId
   */
  buildUploadMetadata(request, state, submissionId) {
    const credentials = /** @type {Record<string, unknown>} */ (request.auth?.credentials ?? {})

    return buildSfdUploadMetadata({
      sbi: /** @type {string | undefined} */ (credentials.sbi),
      crn: /** @type {string | undefined} */ (credentials.crn),
      frn: state.additionalAnswers?.applicant?.business?.reference,
      submissionId,
      documentType: this.documentType,
      reference: /** @type {string | undefined} */ (state.$$__referenceNumber)
    })
  }

  /**
   * Deletes the file in SFD before dropping it from the page. The contract keeps a document
   * on the farmer's list until SFD confirms the removal, so on any failure the file stays and
   * the page shows an error; repeating the removal is safe and is the only way Grants UI
   * learns that a pending removal has completed.
   * @param {AnyFormRequest} request
   * @param {Record<string, any>} state
   */
  async checkRemovedFiles(request, state) {
    const fileId = /** @type {Record<string, string>} */ (request.params).itemId
    const documents = this.getSfdDocuments(state)
    const document = documents.find((doc) => doc.fileId === fileId)

    if (document) {
      try {
        await removeSfdDocument({ sbi: this.getSbi(request), submissionId: document.submissionId, fileId })
      } catch (error) {
        logHandledError(error, request, {
          fallbackCode: LogCodes.SYSTEM.EXTERNAL_API_ERROR,
          fallbackDetails: { endpoint: 'DELETE files/{fileId}', service: 'fcp-sfd-object-processor' }
        })
        await this.recordRemovalFailure(request, state, document, /** @type {SfdDocumentsServiceError} */ (error))
        return undefined
      }

      log(LogCodes.SYSTEM.SFD_DOCUMENT_REMOVED, { fileId, path: this.path }, request)
      await this.mergeState(request, state, {
        sfdDocuments: { [this.path]: { documents: documents.filter((doc) => doc !== document) } }
      })
    }

    return super.checkRemovedFiles(request, state)
  }

  /**
   * A `503`, or no answer, leaves the removal unconfirmed: SFD may already hold the file as
   * removal-pending, which blocks submission until a repeat removal returns `200`. Such a file
   * stays listed without its link. A `409` means SFD released the file first.
   * @param {AnyFormRequest} request
   * @param {Record<string, any>} state
   * @param {SfdDocumentReference} document
   * @param {SfdDocumentsServiceError} error
   */
  async recordRemovalFailure(request, state, document, error) {
    const { upstreamStatus } = error.details ?? {}
    const unconfirmed = upstreamStatus === undefined || upstreamStatus === SERVICE_UNAVAILABLE
    const submitted = upstreamStatus === CONFLICT
    const removalPending = unconfirmed || (!submitted && Boolean(document.removalPending))

    if (removalPending !== Boolean(document.removalPending)) {
      const documents = this.getSfdDocuments(state).map((doc) => (doc === document ? { ...doc, removalPending } : doc))
      await this.mergeState(request, state, { sfdDocuments: { [this.path]: { documents } } })
    }

    let text = REMOVAL_FAILED_MESSAGE
    if (submitted) {
      text = REMOVAL_SUBMITTED_MESSAGE
    } else if (unconfirmed) {
      text = REMOVAL_PENDING_MESSAGE
    }
    const { name } = this.fileUpload
    getFormsCacheService(request.server).setFlash(request, { errors: [{ path: [name], href: `#${name}`, name, text }] })
  }

  /**
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   */
  getViewModel(request, context) {
    const viewModel = super.getViewModel(request, context)
    const documents = this.getSfdDocuments(context.state)
    const upload = viewModel.formComponent?.model?.upload

    if (upload?.summaryList) {
      upload.summaryList.rows = documents.map((doc, index) => this.buildDocumentRow(doc, index))
      upload.count = documents.length
    }

    return {
      ...viewModel,
      documentTypeLabel: this.documentTypeLabel,
      sfdUploadProcessing: Boolean(/** @type {Record<string, unknown>} */ (request.app ?? {}).sfdUploadProcessing),
      sfdProcessingRefreshSeconds: SFD_PROCESSING_REFRESH_SECONDS
    }
  }

  /**
   * A file whose removal SFD has not confirmed has no view link (SFD answers 404); its remove
   * action repeats the removal.
   * @param {SfdDocumentReference} doc
   * @param {number} index
   */
  buildDocumentRow(doc, index) {
    const href = this.href
    const tag = doc.removalPending
      ? '<strong class="govuk-tag govuk-tag--yellow">Removing</strong>'
      : '<strong class="govuk-tag govuk-tag--green">Uploaded</strong>'
    const view = {
      href: `${href}?view=${encodeURIComponent(doc.fileId)}`,
      text: 'View',
      classes: 'govuk-link--no-visited-state',
      visuallyHiddenText: doc.filename,
      attributes: { target: '_blank', rel: 'noopener noreferrer', id: `sfd-view-${index}` }
    }
    const remove = {
      href: `${href}/${encodeURIComponent(doc.fileId)}/confirm-delete`,
      text: 'Remove',
      classes: 'govuk-link--no-visited-state',
      visuallyHiddenText: doc.filename,
      attributes: { id: `sfd-remove-${index}` }
    }

    return {
      key: { text: doc.filename },
      value: { html: `${tag} ${escapeText(doc.description)}` },
      actions: { items: doc.removalPending ? [remove] : [view, remove] }
    }
  }
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeText(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/**
 * @import { FormContext, AnyFormRequest, FormResponseToolkit } from '@defra/forms-engine-plugin/types'
 * @import { SfdDocumentReference } from '~/src/server/common/services/sfd-documents/sfd-upload-mapper.js'
 * @import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'
 */
