import { beforeEach, describe, expect, it, vi } from 'vitest'
import { log, LogCodes } from '~/src/server/common/helpers/logging/log.js'
import { submitSfdDocuments } from './sfd-documents.service.js'
import { SfdDocumentsServiceError } from '~/src/server/common/utils/errors/SfdDocumentsServiceError.js'
import {
  applySfdDocumentReferences,
  getPagesWithUnconfirmedRemovals,
  getSfdSubmissionRetryMessage,
  releaseSfdDocuments,
  SUPPORTING_DOCUMENTS_KEY
} from './sfd-documents-submission.js'

vi.mock('~/src/server/common/helpers/logging/log.js', async () => {
  const { mockLogHelper } = await import('~/src/__mocks__')
  return mockLogHelper()
})
vi.mock('./sfd-documents.service.js', () => ({ submitSfdDocuments: vi.fn() }))

const reference = {
  fileId: '9fcaabe5-77ec-44db-8356-3a6e8dc51b13',
  filename: 'invoice.pdf',
  contentType: 'application/pdf',
  contentLength: 11264,
  uploadId: 'u1',
  documentType: 'GS_Water_Management_Claim_Evidence',
  description: 'Invoice',
  submissionId: 'EGWA-1234-ABCD',
  uosr: '106284736_EGWA-1234-ABCD'
}

const rawUploadValue = [
  { uploadId: 'u1', status: { uploadStatus: 'ready', form: { file: { fileId: reference.fileId } } } }
]

describe('applySfdDocumentReferences', () => {
  it('returns the answers unchanged when the journey has no SFD documents', () => {
    const answers = { projectName: 'Barn', files: rawUploadValue }
    expect(applySfdDocumentReferences(answers, {})).toBe(answers)
  })

  it('replaces raw engine upload values with slim document references', () => {
    const result = applySfdDocumentReferences(
      { projectName: 'Barn', invoices: rawUploadValue, tags: ['a'], empty: [] },
      {
        sfdDocuments: {
          '/upload-invoices': { documents: [reference] },
          '/upload-planning': { documents: [{ ...reference, fileId: 'f2', documentType: 'GS_SIG_App_Evidence' }] }
        }
      }
    )

    expect(result).toEqual({
      projectName: 'Barn',
      tags: ['a'],
      empty: [],
      [SUPPORTING_DOCUMENTS_KEY]: [
        {
          fileId: reference.fileId,
          filename: 'invoice.pdf',
          contentType: 'application/pdf',
          contentLength: 11264,
          documentType: 'GS_Water_Management_Claim_Evidence',
          description: 'Invoice',
          submissionId: 'EGWA-1234-ABCD',
          uosr: '106284736_EGWA-1234-ABCD'
        },
        expect.objectContaining({ fileId: 'f2', documentType: 'GS_SIG_App_Evidence' })
      ]
    })
  })

  it('sends an empty list when every document was removed', () => {
    expect(applySfdDocumentReferences({}, { sfdDocuments: { '/upload': { documents: [] } } })).toEqual({
      [SUPPORTING_DOCUMENTS_KEY]: []
    })
  })
})

describe('getPagesWithUnconfirmedRemovals', () => {
  it('lists each page holding a file whose removal SFD has not confirmed, once', () => {
    const pending = { ...reference, removalPending: true }

    expect(
      getPagesWithUnconfirmedRemovals({
        sfdDocuments: {
          '/upload-invoices': { documents: [reference, pending, { ...pending, fileId: 'f2' }] },
          '/upload-planning': { documents: [{ ...reference, removalPending: false }] },
          '/upload-photos': { documents: [] }
        }
      })
    ).toEqual([{ path: '/upload-invoices', description: 'Invoice' }])
    expect(getPagesWithUnconfirmedRemovals({})).toEqual([])
  })
})

describe('getSfdSubmissionRetryMessage', () => {
  const sfdError = (upstreamStatus, upstreamCode) =>
    new SfdDocumentsServiceError({
      message: 'SFD object processor request failed',
      source: 'test',
      reason: 'test',
      status: 500,
      upstreamStatus,
      upstreamCode
    })

  it.each(['REMOVAL_IN_PROGRESS', 'UPLOADS_INCOMPLETE'])('gives a retry message for a 409 %s', (code) => {
    expect(getSfdSubmissionRetryMessage(sfdError(409, code))).toMatch(/try again in a few minutes$/)
  })

  it.each([
    ['a 409 without a code (file saved under another SBI)', sfdError(409, undefined)],
    ['an unknown 409 code', sfdError(409, 'constructor')],
    ['another status carrying a retry code', sfdError(503, 'UPLOADS_INCOMPLETE')],
    ['an error from another service', new Error('UPLOADS_INCOMPLETE')]
  ])('gives none for %s', (_case, error) => {
    expect(getSfdSubmissionRetryMessage(error)).toBeUndefined()
  })
})

describe('releaseSfdDocuments', () => {
  const submissionId = '550e8400-e29b-41d4-a716-446655440000'
  const request = { auth: { credentials: { sbi: '106284736', crn: '1102838829' } } }
  const state = {
    sfdSubmissionId: submissionId,
    sfdDocuments: { '/upload-invoices': { documents: [reference] } }
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not submit an application without documents', async () => {
    await releaseSfdDocuments(request, {
      sfdSubmissionId: submissionId,
      sfdDocuments: { '/upload': { documents: [] } }
    })
    await releaseSfdDocuments(request, {})

    expect(submitSfdDocuments).not.toHaveBeenCalled()
  })

  it('submits with numeric SBI and CRN and logs the release', async () => {
    vi.mocked(submitSfdDocuments).mockResolvedValue({
      submissionId,
      alreadySubmitted: false,
      filesReleased: [{ fileId: reference.fileId, fileName: 'invoice.pdf' }]
    })

    await releaseSfdDocuments(request, state)

    expect(submitSfdDocuments).toHaveBeenCalledWith({ sbi: 106284736, submissionId, crn: 1102838829 })
    expect(log).toHaveBeenCalledWith(
      LogCodes.SYSTEM.SFD_DOCUMENTS_SUBMITTED,
      { submissionId, filesReleased: 1, alreadySubmitted: false },
      request
    )
    expect(log).not.toHaveBeenCalledWith(LogCodes.SYSTEM.SFD_DOCUMENTS_RELEASE_MISMATCH, expect.anything(), request)
  })

  it('logs files SFD released that the application does not list, and listed files it did not release', async () => {
    vi.mocked(submitSfdDocuments).mockResolvedValue({
      submissionId,
      alreadySubmitted: true,
      filesReleased: [{ fileId: 'orphan', fileName: 'left-behind.pdf' }]
    })

    await releaseSfdDocuments(request, state)

    expect(log).toHaveBeenCalledWith(
      LogCodes.SYSTEM.SFD_DOCUMENTS_RELEASE_MISMATCH,
      { submissionId, unexpected: 'orphan', missing: reference.fileId },
      request
    )
  })
})
