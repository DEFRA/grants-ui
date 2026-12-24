import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuestionPageController } from '@defra/forms-engine-plugin/controllers/QuestionPageController.js'
import { config } from '~/src/config/config.js'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import {
  getSfdDownloadUrl,
  getSfdUploadStatus,
  initiateSfdUpload
} from '~/src/server/common/services/sfd-documents/sfd-documents.service.js'
import { SfdDocumentAccessError } from '~/src/server/common/utils/errors/SfdDocumentAccessError.js'
import SfdFileUploadPageController, { SFD_POLL_DELAYS_MS } from './sfd-file-upload-page.controller.js'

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
        state[key] = { ...(state[key] ?? {}), ...value }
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
  getSfdDownloadUrl: vi.fn()
}))

const uploadId = '11111111-2222-4333-8444-555555555555'
const fileId = '9fcaabe5-77ec-44db-8356-3a6e8dc51b13'
const path = '/upload-invoices'

const uploadMetadata = {
  sbi: 106284736,
  crn: 1102838829,
  frn: 1102658375,
  submissionId: 'EGWA-1234-ABCD',
  type: 'GS_Water_Management_Claim_Evidence',
  reference: 'EGWA-1234-ABCD',
  service: 'fcp-sfd-frontend',
  uosr: '106284736_EGWA-1234-ABCD'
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
  additionalAnswers: { applicant: { business: { reference: '1102658375' } } }
})

describe('SfdFileUploadPageController', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(config, 'get').mockImplementation((key) =>
      key === 'sfdDocuments.serviceName' ? 'fcp-sfd-frontend' : undefined
    )
    vi.mocked(initiateSfdUpload).mockResolvedValue({
      uploadId,
      uploadUrl: `http://localhost:7337/upload-and-scan/${uploadId}`,
      statusUrl: `/api/v1/uploader/status/${uploadId}`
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
    it('initiates with the mandatory metadata and stores a relative upload URL', async () => {
      const controller = buildController()
      const state = await controller.initiateAndStoreNewUpload(buildRequest(), baseState())

      expect(initiateSfdUpload).toHaveBeenCalledWith({ redirect: `/example-grant${path}`, metadata: uploadMetadata })
      expect(state.upload[path]).toEqual({
        files: [],
        upload: {
          uploadId,
          uploadUrl: `/upload-and-scan/${uploadId}`,
          statusUrl: `/api/v1/uploader/status/${uploadId}`,
          metadata: uploadMetadata
        }
      })
      expect(log).toHaveBeenCalledWith(
        LogCodes.SYSTEM.SFD_DOCUMENT_UPLOAD_INITIATED,
        expect.objectContaining({ uploadId, documentType: 'GS_Water_Management_Claim_Evidence' }),
        expect.anything()
      )
    })

    it('uses the configured reference', async () => {
      const controller = buildController({ documentType: 'GS_SIG_App_Evidence', reference: 'Planning' })
      await controller.initiateAndStoreNewUpload(buildRequest(), baseState())

      expect(vi.mocked(initiateSfdUpload).mock.calls[0][0].metadata.reference).toBe('Planning')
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
      upload: { [path]: { files: [], upload: { uploadId, uploadUrl: '/u', metadata: uploadMetadata } } }
    })

    it('initiates a new upload when none exists', async () => {
      const controller = buildController()
      await controller.checkUploadStatus(buildRequest(), baseState())

      expect(getSfdUploadStatus).not.toHaveBeenCalled()
      expect(initiateSfdUpload).toHaveBeenCalled()
    })

    it('re-initiates when the upload has expired', async () => {
      vi.mocked(getSfdUploadStatus).mockResolvedValue(null)
      const controller = buildController()
      await controller.checkUploadStatus(buildRequest(), stateWithUpload())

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

    it('records accepted files as document references and starts the next upload', async () => {
      vi.mocked(getSfdUploadStatus).mockResolvedValue({
        uploadStatus: 'success',
        stage: 'accepted',
        errors: null,
        metadata: {},
        form: { file: completeFile }
      })
      const controller = buildController()
      const processSpy = vi.spyOn(controller, 'processUploadedFiles')

      const state = await controller.checkUploadStatus(buildRequest(), stateWithUpload())

      expect(state.sfdDocuments[path].documents).toEqual([
        expect.objectContaining({ fileId, filename: 'invoice.pdf', description: 'Invoice', uploadId })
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
        form: { file: { fileId, filename: 'a.pdf', contentType: 'application/pdf' } }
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
      sfdDocuments: { [path]: { documents: [{ fileId, filename: 'invoice.pdf', description: 'Invoice' }] } }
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

      expect(getSfdDownloadUrl).toHaveBeenCalledWith(fileId)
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
    it('removes the document reference before the engine removes the upload', async () => {
      const controller = buildController()
      const state = {
        sfdDocuments: { [path]: { documents: [{ fileId }, { fileId: 'other' }] } }
      }

      await expect(controller.checkRemovedFiles(buildRequest({ params: { itemId: fileId } }), state)).resolves.toBe(
        'engine-removed'
      )
      expect(state.sfdDocuments[path].documents).toEqual([{ fileId: 'other' }])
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
  })
})
