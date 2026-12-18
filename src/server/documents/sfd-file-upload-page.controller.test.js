import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { getFormsCacheService } from '~/src/server/common/helpers/forms-cache/forms-cache.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import {
  getSfdDownloadUrl,
  getSfdUploadStatus,
  initiateSfdUpload,
  removeSfdDocument
} from '~/src/server/common/services/sfd-documents/sfd-documents.service.js'
import { SfdDocumentAccessError } from '~/src/server/common/utils/errors/SfdDocumentAccessError.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'
import SfdFileUploadPageController, {
  REMOVAL_FAILED_MESSAGE,
  REMOVAL_PENDING_MESSAGE,
  REMOVAL_SUBMITTED_MESSAGE,
  SFD_POLL_DELAYS_MS
} from './sfd-file-upload-page.controller.js'

vi.mock('@defra/forms-engine-plugin/controllers/FileUploadPageController.js', () => {
  class FileUploadPageController {
    constructor(model, pageDef) {
      this.model = model
      this.pageDef = pageDef
      this.path = pageDef.path
      this.href = `/example-grant${pageDef.path}`
      this.fileUpload = { name: 'invoices', schema: pageDef.schema ?? {} }
      this.viewName = 'file-upload'
    }

    async getState() {
      return { fromFileUploadGetState: true }
    }

    getFilesFromState(state) {
      return state.upload?.[this.path]?.files ?? []
    }

    getUploadFromState(state) {
      return state.upload?.[this.path]?.upload
    }

    async mergeState(_request, state, update) {
      for (const [key, value] of Object.entries(update)) {
        state[key] = typeof value === 'object' ? { ...(state[key] ?? {}), ...value } : value
      }
      return state
    }

    async processUploadedFiles() {}

    async checkRemovedFiles() {
      return 'engine-removed'
    }

    getViewModel() {
      return { formComponent: { model: { upload: { count: 0, summaryList: { rows: [] } } } }, formAction: '/x' }
    }

    makeGetRouteHandler() {
      return async () => 'base-get'
    }
  }
  return { FileUploadPageController }
})

vi.mock('@defra/forms-engine-plugin/engine/components/FileUploadField.js', () => ({
  tempItemSchema: { validate: (value) => ({ value }) }
}))

vi.mock('~/src/server/common/services/sfd-documents/sfd-documents.service.js', () => ({
  initiateSfdUpload: vi.fn(),
  getSfdUploadStatus: vi.fn(),
  getSfdDownloadUrl: vi.fn(),
  removeSfdDocument: vi.fn()
}))

vi.mock('~/src/server/common/helpers/forms-cache/forms-cache.js', () => {
  const cacheService = { setFlash: vi.fn() }
  return { getFormsCacheService: () => cacheService }
})

const uploadId = '11111111-2222-4333-8444-555555555555'
const fileId = '9fcaabe5-77ec-44db-8356-3a6e8dc51b13'
const submissionId = '550e8400-e29b-41d4-a716-446655440000'
const path = '/upload-invoices'
const statusUrl = `/api/v2/sbi/106284736/submissions/${submissionId}/uploads/${uploadId}/status`

const uploadMetadata = {
  submissionId,
  sbi: 106284736,
  crn: 1102838829,
  frn: 1102658375,
  reference: 'EGWA-1234-ABCD',
  service: 'grants-ui',
  uosr: `106284736_${submissionId}`,
  type: 'GS_Water_Management_Claim_Evidence'
}

const completeFile = {
  fileId,
  filename: 'invoice.pdf',
  contentType: 'application/pdf',
  contentLength: 100,
  fileStatus: 'complete'
}

const buildController = (
  pageConfig = { documentType: 'GS_Water_Management_Claim_Evidence', documentTypeLabel: 'Invoice' }
) =>
  new SfdFileUploadPageController(
    { def: { metadata: { pageConfig: { [path]: pageConfig } } } },
    { path, schema: { max: 3 } }
  )

const buildRequest = (overrides = {}) => ({
  app: {},
  query: {},
  params: {},
  auth: { credentials: { sbi: '106284736', crn: '1102838829' } },
  ...overrides
})

const baseState = () => ({
  $$__referenceNumber: 'EGWA-1234-ABCD',
  sfdSubmissionId: submissionId,
  additionalAnswers: { applicant: { business: { reference: '1102658375' } } }
})

describe('SfdFileUploadPageController', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(initiateSfdUpload).mockResolvedValue({
      uploadId,
      uploadUrl: `http://localhost:7337/upload-and-scan/${uploadId}`,
      statusUrl
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('uses its own view and reads document type from page config', () => {
    const controller = buildController()
    expect(controller.viewName).toBe('sfd-file-upload')
    expect(controller.documentType).toBe('GS_Water_Management_Claim_Evidence')
    expect(controller.documentTypeLabel).toBe('Invoice')
  })

  it('falls back to a generic label', () => {
    expect(buildController({}).documentTypeLabel).toBe('Supporting document')
  })

  describe('initiateAndStoreNewUpload', () => {
    it('initiates with the flat v2 body and stores a relative upload URL', async () => {
      const controller = buildController()
      const state = await controller.initiateAndStoreNewUpload(buildRequest(), baseState())

      expect(initiateSfdUpload).toHaveBeenCalledWith({ ...uploadMetadata, redirect: `/example-grant${path}` })
      expect(state.upload[path]).toEqual({
        files: [],
        upload: {
          uploadId,
          uploadUrl: `/upload-and-scan/${uploadId}`,
          statusUrl,
          metadata: uploadMetadata
        }
      })
      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.SFD_DOCUMENT_UPLOAD_INITIATED,
        expect.objectContaining({ uploadId, documentType: 'GS_Water_Management_Claim_Evidence' }),
        expect.anything()
      )
    })

    it('mints one UUID v4 submissionId for the application and reuses it', async () => {
      const controller = buildController()
      const { sfdSubmissionId, ...stateWithoutId } = baseState()

      const state = await controller.initiateAndStoreNewUpload(buildRequest(), stateWithoutId)
      await controller.initiateAndStoreNewUpload(buildRequest(), state)

      expect(state.sfdSubmissionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(state.sfdSubmissionId).not.toBe(sfdSubmissionId)
      const sent = vi.mocked(initiateSfdUpload).mock.calls.map(([body]) => body.submissionId)
      expect(sent).toEqual([state.sfdSubmissionId, state.sfdSubmissionId])
    })

    it('does not initiate once the maximum number of files is reached', async () => {
      const controller = buildController()
      const files = [1, 2, 3].map((n) => ({ uploadId: `u${n}` }))
      const state = await controller.initiateAndStoreNewUpload(buildRequest(), {
        ...baseState(),
        upload: { [path]: { files } }
      })

      expect(initiateSfdUpload).not.toHaveBeenCalled()
      expect(state.upload[path]).toEqual({ files, upload: undefined })
    })
  })

  describe('checkUploadStatus', () => {
    const stateWithUpload = () => ({
      ...baseState(),
      upload: { [path]: { files: [], upload: { uploadId, uploadUrl: '/u', statusUrl, metadata: uploadMetadata } } }
    })

    it('initiates a new upload when none exists', async () => {
      const controller = buildController()
      await controller.checkUploadStatus(buildRequest(), baseState())

      expect(getSfdUploadStatus).not.toHaveBeenCalled()
      expect(initiateSfdUpload).toHaveBeenCalled()
    })

    it('re-initiates when SFD has no such upload', async () => {
      vi.mocked(getSfdUploadStatus).mockResolvedValue(null)
      const controller = buildController()
      await controller.checkUploadStatus(buildRequest(), stateWithUpload())

      expect(getSfdUploadStatus).toHaveBeenCalledWith(statusUrl)
      expect(initiateSfdUpload).toHaveBeenCalled()
    })

    it('reuses an upload the user has not posted to yet', async () => {
      vi.mocked(getSfdUploadStatus).mockResolvedValue({
        uploadStatus: 'pending',
        stage: 'scanning',
        errors: null,
        metadata: {},
        form: {}
      })
      const controller = buildController()
      const state = stateWithUpload()

      await expect(controller.checkUploadStatus(buildRequest(), state)).resolves.toBe(state)
      expect(initiateSfdUpload).not.toHaveBeenCalled()
    })

    it('records held files as document references and starts the next upload', async () => {
      vi.mocked(getSfdUploadStatus).mockResolvedValue({
        uploadStatus: 'held',
        stage: 'held',
        errors: null,
        metadata: {},
        form: { file: completeFile }
      })
      const controller = buildController()
      const processSpy = vi.spyOn(controller, 'processUploadedFiles')

      const state = await controller.checkUploadStatus(buildRequest(), stateWithUpload())

      expect(state.sfdDocuments[path].documents).toEqual([
        expect.objectContaining({ fileId, filename: 'invoice.pdf', description: 'Invoice', uploadId, submissionId })
      ])
      expect(processSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ uploadId, status: expect.objectContaining({ uploadStatus: 'ready' }) }),
        [],
        expect.objectContaining({ uploadId })
      )
      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.SFD_DOCUMENT_UPLOAD_ACCEPTED,
        { uploadId, fileCount: 1 },
        expect.anything()
      )
      expect(initiateSfdUpload).toHaveBeenCalled()
    })

    it('logs rejected files without recording references', async () => {
      vi.mocked(getSfdUploadStatus).mockResolvedValue({
        uploadStatus: 'failure',
        stage: 'rejected-by-scanner',
        errors: null,
        metadata: {},
        form: { file: { ...completeFile, fileStatus: 'rejected', errorMessage: 'The selected file contains a virus' } }
      })
      const controller = buildController()

      const state = await controller.checkUploadStatus(buildRequest(), stateWithUpload())

      expect(state.sfdDocuments).toBeUndefined()
      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.SFD_DOCUMENT_UPLOAD_REJECTED,
        { uploadId, stage: 'rejected-by-scanner', errorMessage: 'The selected file contains a virus' },
        expect.anything()
      )
    })

    it('polls while scanning and then flags the page as processing', async () => {
      vi.useFakeTimers()
      vi.mocked(getSfdUploadStatus).mockResolvedValue({
        uploadStatus: 'pending',
        stage: 'scanning',
        errors: null,
        metadata: {},
        form: { file: { filename: 'a.pdf', contentType: 'application/pdf' } }
      })
      const controller = buildController()
      const request = buildRequest()
      const state = stateWithUpload()

      const promise = controller.checkUploadStatus(request, state)
      await vi.runAllTimersAsync()

      await expect(promise).resolves.toBe(state)
      expect(getSfdUploadStatus).toHaveBeenCalledTimes(SFD_POLL_DELAYS_MS.length + 1)
      expect(request.app.sfdUploadProcessing).toBe(true)
      expect(initiateSfdUpload).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.SFD_DOCUMENT_UPLOAD_TIMEOUT,
        expect.objectContaining({ uploadId, stage: 'scanning' }),
        expect.anything()
      )
    })
  })

  describe('document view', () => {
    const stateWithDocument = () => ({
      ...baseState(),
      sfdDocuments: {
        [path]: { documents: [{ fileId, filename: 'invoice.pdf', description: 'Invoice', submissionId }] }
      }
    })

    const buildToolkit = () => {
      const response = { header: vi.fn().mockReturnThis() }
      return { redirect: vi.fn().mockReturnValue(response), response }
    }

    it('redirects to a pre-signed URL for a document in this application', async () => {
      vi.mocked(getSfdDownloadUrl).mockResolvedValue('https://s3.example/presigned')
      const controller = buildController()
      const h = buildToolkit()

      const handler = controller.makeGetRouteHandler()
      await handler(buildRequest({ query: { view: fileId } }), { state: stateWithDocument() }, h)

      expect(getSfdDownloadUrl).toHaveBeenCalledWith({ sbi: '106284736', submissionId, fileId })
      expect(h.redirect).toHaveBeenCalledWith('https://s3.example/presigned')
      expect(h.response.header).toHaveBeenCalledWith('Cache-Control', 'no-store')
    })

    it('refuses a file that is not part of the application', async () => {
      const controller = buildController()
      const handler = controller.makeGetRouteHandler()
      const otherFile = '00000000-0000-4000-8000-000000000000'

      await expect(
        handler(buildRequest({ query: { view: otherFile } }), { state: stateWithDocument() }, buildToolkit())
      ).rejects.toBeInstanceOf(SfdDocumentAccessError)
      expect(getSfdDownloadUrl).not.toHaveBeenCalled()
    })

    it('returns not found when SFD cannot serve the file', async () => {
      vi.mocked(getSfdDownloadUrl).mockResolvedValue(null)
      const controller = buildController()
      const handler = controller.makeGetRouteHandler()

      await expect(
        handler(buildRequest({ query: { view: fileId } }), { state: stateWithDocument() }, buildToolkit())
      ).rejects.toMatchObject({
        details: expect.objectContaining({ status: 404, reason: 'sfd_document_not_available' })
      })
    })

    it('does not request a link for a file whose removal is unconfirmed', async () => {
      const controller = buildController()
      const handler = controller.makeGetRouteHandler()
      const state = stateWithDocument()
      state.sfdDocuments[path].documents[0].removalPending = true

      await expect(handler(buildRequest({ query: { view: fileId } }), { state }, buildToolkit())).rejects.toMatchObject(
        {
          details: expect.objectContaining({ status: 404, reason: 'sfd_document_not_available' })
        }
      )
      expect(getSfdDownloadUrl).not.toHaveBeenCalled()
    })

    it('delegates to the engine handler for normal page views', async () => {
      const controller = buildController()
      const handler = controller.makeGetRouteHandler()

      await expect(handler(buildRequest(), { state: {} }, buildToolkit())).resolves.toBe('base-get')
    })

    it('skips the upload refresh when only a document link is requested', async () => {
      const controller = buildController()
      QuestionPageController.prototype.getState = vi.fn().mockResolvedValue({ plain: true })

      await expect(controller.getState(buildRequest({ query: { view: fileId } }))).resolves.toEqual({ plain: true })
      await expect(controller.getState(buildRequest())).resolves.toEqual({ fromFileUploadGetState: true })
    })
  })

  describe('checkRemovedFiles', () => {
    const document = { fileId, submissionId }
    const other = { fileId: 'other', submissionId }
    const stateWithDocuments = () => ({ sfdDocuments: { [path]: { documents: [document, other] } } })
    const removeRequest = () => buildRequest({ params: { itemId: fileId } })
    const { setFlash } = getFormsCacheService(/** @type {any} */ ({}))

    it('deletes the file in SFD, then drops its reference and lets the engine remove the upload', async () => {
      const controller = buildController()
      const state = stateWithDocuments()

      await expect(controller.checkRemovedFiles(removeRequest(), state)).resolves.toBe('engine-removed')

      expect(removeSfdDocument).toHaveBeenCalledWith({ sbi: '106284736', submissionId, fileId })
      expect(state.sfdDocuments[path].documents).toEqual([other])
      expect(log).toHaveBeenCalledWith(LogCodes.SYSTEM.SFD_DOCUMENT_REMOVED, { fileId, path }, expect.anything())
    })

    const rejectRemoval = (upstreamStatus) =>
      vi
        .mocked(removeSfdDocument)
        .mockRejectedValue(new SfdDocumentsServiceError({ message: 'SFD request failed', status: 500, upstreamStatus }))

    const expectFlash = (text) =>
      expect(setFlash).toHaveBeenCalledWith(expect.anything(), {
        errors: [{ path: ['invoices'], href: '#invoices', name: 'invoices', text }]
      })

    it.each([[503], [undefined]])(
      'keeps the file listed as removal pending when SFD does not confirm the removal (%s)',
      async (upstreamStatus) => {
        rejectRemoval(upstreamStatus)
        const controller = buildController()
        const state = stateWithDocuments()

        await expect(controller.checkRemovedFiles(removeRequest(), state)).resolves.toBeUndefined()

        expect(state.sfdDocuments[path].documents).toEqual([{ ...document, removalPending: true }, other])
        expectFlash(REMOVAL_PENDING_MESSAGE)
      }
    )

    it('keeps the file listed unchanged when SFD refuses the removal', async () => {
      rejectRemoval(404)
      const controller = buildController()
      const state = stateWithDocuments()

      await expect(controller.checkRemovedFiles(removeRequest(), state)).resolves.toBeUndefined()

      expect(state.sfdDocuments[path].documents).toEqual([document, other])
      expectFlash(REMOVAL_FAILED_MESSAGE)
    })

    it('restores a pending file once SFD reports it was released first', async () => {
      rejectRemoval(409)
      const controller = buildController()
      const state = { sfdDocuments: { [path]: { documents: [{ ...document, removalPending: true }, other] } } }

      await expect(controller.checkRemovedFiles(removeRequest(), state)).resolves.toBeUndefined()

      expect(state.sfdDocuments[path].documents).toEqual([{ ...document, removalPending: false }, other])
      expectFlash(REMOVAL_SUBMITTED_MESSAGE)
    })

    it('drops a pending file once a repeat removal is confirmed', async () => {
      vi.mocked(removeSfdDocument).mockResolvedValue(undefined)
      const controller = buildController()
      const state = { sfdDocuments: { [path]: { documents: [{ ...document, removalPending: true }, other] } } }

      await expect(controller.checkRemovedFiles(removeRequest(), state)).resolves.toBe('engine-removed')

      expect(state.sfdDocuments[path].documents).toEqual([other])
    })
  })

  describe('getViewModel', () => {
    it('lists documents with view and remove actions', () => {
      const controller = buildController()
      const viewModel = controller.getViewModel(buildRequest({ app: { sfdUploadProcessing: true } }), {
        state: {
          sfdDocuments: { [path]: { documents: [{ fileId, filename: 'invoice.pdf', description: '<Invoice>' }] } }
        }
      })

      const upload = viewModel.formComponent.model.upload
      expect(upload.count).toBe(1)
      expect(upload.summaryList.rows[0].value.html).toContain('&lt;Invoice&gt;')
      expect(upload.summaryList.rows[0].actions.items.map((item) => item.href)).toEqual([
        `/example-grant${path}?view=${fileId}`,
        `/example-grant${path}/${fileId}/confirm-delete`
      ])
      expect(viewModel).toMatchObject({ documentTypeLabel: 'Invoice', sfdUploadProcessing: true })
    })

    it('marks a file whose removal is unconfirmed and offers only the remove action', () => {
      const controller = buildController()
      const viewModel = controller.getViewModel(buildRequest(), {
        state: {
          sfdDocuments: {
            [path]: {
              documents: [{ fileId, filename: 'invoice.pdf', description: 'Invoice', removalPending: true }]
            }
          }
        }
      })

      const [row] = viewModel.formComponent.model.upload.summaryList.rows
      expect(row.value.html).toContain('Removing')
      expect(row.actions.items.map((item) => item.text)).toEqual(['Remove'])
    })
  })
})
