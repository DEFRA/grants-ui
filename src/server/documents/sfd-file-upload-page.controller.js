import { FileUploadPageController } from '@defra/forms-engine-plugin/controllers/FileUploadPageController.js'
import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { tempItemSchema } from '@defra/forms-engine-plugin/engine/components/FileUploadField.js'
import { config } from '~/src/config/config.js'
import { metadata as defaultFormMetadata } from '~/src/server/common/forms/config.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import {
  getSfdDownloadUrl,
  getSfdUploadStatus,
  initiateSfdUpload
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

const SFD_POLL_ATTEMPTS = 4
const SFD_POLL_STEP_MS = 1000
/** Server-side polling delays (1s, 2s, 3s, 4s) while a file is scanned, before handing back to the browser. */
export const SFD_POLL_DELAYS_MS = Array.from(
  { length: SFD_POLL_ATTEMPTS },
  (_, index) => (index + 1) * SFD_POLL_STEP_MS
)
/** Seconds before the "still checking" page reloads itself. */
export const SFD_PROCESSING_REFRESH_SECONDS = 5
const MAX_UPLOADS = 25
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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
 * - `documentType` (required): one of the object processor's CDP_UPLOADER_DOCUMENT_TYPES
 * - `documentTypeLabel`: user facing name for the document type
 * - `reference`: user facing reference sent to SFD (defaults to the application reference number)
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
    const view = /** @type {Record<string, unknown> | undefined} */ (request.query)?.view
    return typeof view === 'string' && view !== '' ? view : undefined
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
   * Redirects to a pre-signed S3 URL for one of this page's accepted documents. The object
   * processor looks files up by ID only and performs no ownership check, so Grants UI must
   * only issue links for files recorded in the user's own application state.
   * @param {AnyFormRequest} request
   * @param {FormContext} context
   * @param {FormResponseToolkit} h
   * @param {string} fileId
   */
  async redirectToDocument(request, context, h, fileId) {
    const owned = UUID.test(fileId) && this.getSfdDocuments(context.state).some((doc) => doc.fileId === fileId)
    const url = owned ? await getSfdDownloadUrl(fileId) : null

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
   * @returns {import('~/src/server/common/services/sfd-documents/sfd-upload-mapper.js').SfdDocumentReference[]}
   */
  getSfdDocuments(state) {
    return state.sfdDocuments?.[this.path]?.documents ?? []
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
    const sfdStatus = await getSfdUploadStatus(uploadId)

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
    if (sfdStatus.uploadStatus === 'success') {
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
   * Replaces the engine's CDP initiate call with the SFD object processor, sending the
   * mandatory metadata. The upload URL is made relative so the browser posts to the Grants
   * UI domain and the relative redirect comes back to this page.
   * @param {AnyFormRequest} request
   * @param {Record<string, any>} state
   */
  async initiateAndStoreNewUpload(request, state) {
    const { fileUpload, href, path } = this
    const files = this.getFilesFromState(state)

    let upload
    const max = Math.min(fileUpload.schema.max ?? MAX_UPLOADS, MAX_UPLOADS)

    if (files.length < max) {
      const metadata = this.buildUploadMetadata(request, state)
      const initiated = await initiateSfdUpload({ redirect: href, metadata })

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
   */
  buildUploadMetadata(request, state) {
    const credentials = /** @type {Record<string, unknown>} */ (request.auth?.credentials ?? {})
    const referenceNumber = /** @type {string | undefined} */ (state.$$__referenceNumber)

    return buildSfdUploadMetadata({
      sbi: /** @type {string | undefined} */ (credentials.sbi),
      crn: /** @type {string | undefined} */ (credentials.crn),
      frn: state.additionalAnswers?.applicant?.business?.reference,
      submissionId: referenceNumber,
      documentType: this.documentType,
      reference: /** @type {string | undefined} */ (this.getPageConfig().reference) ?? referenceNumber,
      serviceName: config.get('sfdDocuments.serviceName')
    })
  }

  /**
   * Removes the document reference as well as the engine's upload entry. The object
   * processor has no delete endpoint, so the file itself stays in the SFD bucket.
   * @param {AnyFormRequest} request
   * @param {Record<string, any>} state
   */
  async checkRemovedFiles(request, state) {
    const fileId = /** @type {Record<string, string>} */ (request.params).itemId
    const documents = this.getSfdDocuments(state)
    const remaining = documents.filter((doc) => doc.fileId !== fileId)

    if (remaining.length !== documents.length) {
      await this.mergeState(request, state, {
        sfdDocuments: { [this.path]: { documents: remaining } }
      })
    }

    return super.checkRemovedFiles(request, state)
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
      sfdUploadProcessing: Boolean(
        /** @type {Record<string, unknown> | undefined} */ (request.app)?.sfdUploadProcessing
      ),
      sfdProcessingRefreshSeconds: SFD_PROCESSING_REFRESH_SECONDS
    }
  }

  /**
   * @param {import('~/src/server/common/services/sfd-documents/sfd-upload-mapper.js').SfdDocumentReference} doc
   * @param {number} index
   */
  buildDocumentRow(doc, index) {
    const href = this.href
    return {
      key: { text: doc.filename },
      value: { html: `<strong class="govuk-tag govuk-tag--green">Uploaded</strong> ${escapeText(doc.description)}` },
      actions: {
        items: [
          {
            href: `${href}?view=${encodeURIComponent(doc.fileId)}`,
            text: 'View',
            classes: 'govuk-link--no-visited-state',
            visuallyHiddenText: doc.filename,
            attributes: { target: '_blank', rel: 'noopener noreferrer', id: `sfd-view-${index}` }
          },
          {
            href: `${href}/${encodeURIComponent(doc.fileId)}/confirm-delete`,
            text: 'Remove',
            classes: 'govuk-link--no-visited-state',
            visuallyHiddenText: doc.filename,
            attributes: { id: `sfd-remove-${index}` }
          }
        ]
      }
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
 */
